/**
 * The scan pipeline: fetch → detect → (ask for access) → discover pages →
 * browser pass → check modules → merge with checklist metadata → score.
 */
import { randomBytes } from 'node:crypto';
import { mergeRendered } from '../checks/detection.js';
import { MODULES } from '../checks/index.js';
import { accessNeeded, unlock } from './access.js';
import { createBrowserHandle, runWithSignal } from './browser.js';
import { config } from './config.js';
import { capturePage } from './crawl.js';
import { detectPlatform } from './detect.js';
import { addFixHints } from './fix-hints.js';
import { discoverPages } from './discover.js';
import { createHttpClient } from './http.js';
import { CHECKS, META, isPhase1 } from './meta.js';
import { result } from './result.js';
import { summarize } from './score.js';
import { BlockedTargetError, assertPublicTarget } from './ssrf.js';
import { artifactsFor, saveScan } from './store.js';
import {
  HOSTED_PLATFORMS, PLATFORM_CODES,
  type AccessSecrets, type CheckModule, type CheckResult, type Detection, type FullResult,
  type PageSnapshot, type ScanContext, type ScanOptions, type ScanRecord, type Status,
} from './types.js';

/** Section 2 rule: on hosted platforms these are the platform's job, never a Fail. */
export const PLATFORM_MANAGED_IDS = new Set([
  'SEC-03', 'SEC-05', 'SEC-06', 'SEC-07', 'SEC-08', 'SEC-09', 'SEC-10', 'SEC-11', 'SEC-13', 'SEC-48',
  'HTTP-08', 'HTTP-09', 'HTTP-10',
]);

/** https:// added if missing, #fragment and any user:password@ dropped (never stored or listed). */
export function normalizeUrl(input: string): string {
  let s = input.trim();
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  const u = new URL(s);
  u.hash = '';
  u.username = '';
  u.password = '';
  return u.toString();
}

export function newScanRecord(url: string, ownerHash?: string): ScanRecord {
  return {
    ...(ownerHash ? { ownerHash } : {}),
    id: `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`,
    url,
    state: 'queued',
    progress: { step: 'Waiting to start', pct: 0 },
    createdAt: new Date().toISOString(),
    pages: [],
    results: [],
    notes: [],
  };
}

/** Rejects after `ms`; `onTimeout` runs first so the work itself can be told to stop. */
function withTimeout<T>(p: Promise<T>, ms: number, label: string, onTimeout?: () => void): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<T>((_, rej) => {
    timer = setTimeout(() => {
      try { onTimeout?.(); } catch { /* stopping is best effort */ }
      rej(new Error(`${label} timed out after ${ms / 1000}s`));
    }, ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Bot protection (Vercel / Cloudflare / Akamai / Sucuri challenge pages) answers
 * every automated request with a challenge, so nothing real could be checked.
 * Returns the plain-language reason, or null. Pure.
 */
export function botWall(r: { status: number; headers: Record<string, string>; body: string }): string | null {
  const h = (k: string) => (r.headers[k] ?? '').toLowerCase();
  const head = r.body.slice(0, 20_000);
  let who: string | null = null;
  if (h('x-vercel-mitigated') === 'challenge' || /Vercel Security Checkpoint/i.test(head)) who = 'Vercel';
  else if (h('cf-mitigated') === 'challenge' || (h('server') === 'cloudflare' && /Just a moment\.\.\.|cf-chl-|challenge-platform/i.test(head))) who = 'Cloudflare';
  else if (/sucuri website firewall|Access Denied - Sucuri/i.test(head)) who = 'Sucuri';
  else if (r.status === 403 && /Reference #\d+\.[0-9a-f]+/i.test(head) && h('server').includes('akamai')) who = 'Akamai';
  if (!who || r.status < 400) return null;
  return `The site's bot protection (${who}) blocked SiteProof, so nothing could be checked. Allow-list SiteProof or pause the challenge (e.g. Attack Challenge Mode / Bot Protection) for the test, then scan again.`;
}

/** Does a checklist "Applies" list cover this site? */
export function applies(appliesTo: string[], d: Detection): boolean {
  if (appliesTo.includes('All')) return true;
  const codes = new Set(PLATFORM_CODES[d.platform]);
  if (d.isStore) codes.add('EC');
  return appliesTo.some((a) => codes.has(a));
}

/**
 * Runs one module with its own stop signal (ctx.signal, and the current signal every
 * browser context opened through ctx.browser follows). The signal fires when the module
 * times out — withTimeout alone only stops waiting — and again when it has finished, so
 * nothing it left running (tabs, Firefox / WebKit, loops) outlives it or the scan.
 * Module timings are recorded here only (each module has its own clock).
 */
export async function runModule(mod: CheckModule, ctx: ScanContext, timings?: Record<string, number>): Promise<CheckResult[]> {
  const t0 = Date.now();
  const stop = new AbortController();
  const modCtx: ScanContext = { ...ctx, signal: stop.signal };
  try {
    return await withTimeout(runWithSignal(stop.signal, () => mod.run(modCtx)), mod.timeoutMs ?? 120_000, mod.name, () => stop.abort(new Error(`${mod.name} timed out`)));
  } finally {
    if (!stop.signal.aborted) stop.abort(new Error(`${mod.name} finished`));
    if (timings) timings[`module: ${mod.name}`] = Math.round((Date.now() - t0) / 100) / 10;
  }
}

async function runModuleSafe(mod: CheckModule, ctx: ScanContext, timings?: Record<string, number>): Promise<CheckResult[]> {
  try {
    return await runModule(mod, ctx, timings);
  } catch (e) {
    ctx.log(`Module ${mod.name} failed: ${(e as Error).stack ?? e}`);
    return mod.covers.map((id) => result(id, 'error', `SiteProof couldn't run this check (${(e as Error).message}).`));
  }
}

/** Merges module output with checklist metadata and fills the gaps. */
export function finalize(raw: CheckResult[], detection: Detection, hosted: boolean): FullResult[] {
  const byId = new Map<string, CheckResult>();
  for (const r of raw) {
    if (!META.has(r.id)) continue; // unknown id from a module: ignore
    const prev = byId.get(r.id);
    // keep the first real result; a later one only replaces error / not_run
    if (!prev || prev.status === 'error' || prev.status === 'not_run') byId.set(r.id, r);
  }
  const out: FullResult[] = [];
  for (const meta of CHECKS) {
    let r = byId.get(meta.id);
    if (!r) {
      if (!applies(meta.applies, detection)) r = result(meta.id, 'na', `Doesn't apply to this site (${detection.platform}).`);
      else if (isPhase1(meta.id)) r = result(meta.id, 'not_run', 'Not checked automatically yet.');
      else r = result(meta.id, 'not_run', 'Planned for a later release.');
    }
    let status: Status = r.status;
    if (hosted && PLATFORM_MANAGED_IDS.has(meta.id) && (status === 'fail' || status === 'warn')) {
      r = { ...r, message: `${r.message} — controlled by ${detection.platform}, not something the site owner can change.` };
      status = 'platform_managed';
    }
    out.push({ ...r, status, meta, severity: r.severity ?? meta.severity });
  }
  return out;
}

export interface ScanHooks {
  update(rec: ScanRecord): Promise<void>;
  log?(msg: string): void;
}

/**
 * Runs one scan, updating `rec` as it goes. `secrets` come from the access
 * cookie (or the access form); they are never written into the record.
 */
export async function runScan(rec: ScanRecord, secretsIn: AccessSecrets, options: ScanOptions, hooks: ScanHooks): Promise<void> {
  const secrets: AccessSecrets = { ...secretsIn };
  rec.timings = {};
  // Phase timings for the sequential phases only (opening, discovery, page loads, "checks"):
  // `lap` closes the current phase and opens the next. Progress messages shown while modules
  // run in parallel use `say`, which never touches the clock — module times come from runModule.
  let mark = Date.now(), markName = 'start';
  const lap = (name: string) => {
    const now = Date.now();
    rec.timings![markName] = Math.round(((rec.timings![markName] ?? 0) + (now - mark) / 1000) * 10) / 10;
    mark = now; markName = name;
  };
  const progress = async (s: string, pct: number) => { rec.progress = { step: s, pct }; await hooks.update(rec); };
  const step = async (s: string, pct: number) => { lap(s.replace(/ \(\d+ of \d+\)$/, '')); await progress(s, pct); };
  const log = (m: string) => hooks.log?.(`[${rec.id}] ${m}`);
  rec.state = 'running';
  rec.access = undefined;
  rec.error = undefined;
  rec.notes = [];

  try {
    const startUrl = normalizeUrl(rec.url);
    rec.url = startUrl;
    await assertPublicTarget(startUrl);
    const origin = new URL(startUrl).origin;
    await step('Opening the site', 5);

    let http = createHttpClient(origin, secrets);
    let homeRaw = await http.request(startUrl, { follow: false });
    let home = await http.get(startUrl);
    if (home.error) throw new Error(`The site didn't answer (${home.error}). Check the address.`);
    const wall = botWall(home);
    if (wall) throw new Error(wall);

    const detection = detectPlatform(home);
    rec.detection = detection;
    let browser = await createBrowserHandle(origin, secrets);

    let need = accessNeeded(homeRaw, home, detection, secrets);
    if (need?.kind === 'password' && secrets.sitePassword) {
      await step('Unlocking the site with the password', 8);
      const cookie = await unlock(origin, need, secrets, browser);
      if (cookie) {
        secrets.cookieHeader = cookie;
        http = createHttpClient(origin, secrets);
        homeRaw = await http.request(startUrl, { follow: false });
        home = await http.get(startUrl);
        browser = await createBrowserHandle(origin, secrets);
        need = accessNeeded(homeRaw, home, detection, secrets);
      } else {
        need = { ...need, message: "That password didn't unlock the site. Check it and try again." };
      }
    }
    if (need) {
      rec.state = 'needs_access';
      rec.access = need;
      rec.progress = { step: 'Waiting for a password', pct: 8 };
      await hooks.update(rec);
      return;
    }
    // refresh detection with the unlocked home page
    Object.assign(detection, detectPlatform(home));

    await step('Finding key pages', 12);
    const notFound = await http.get(`${origin}/siteproof-check-${randomBytes(6).toString('hex')}`);
    const targets = await discoverPages(home, detection, http, options.maxPages);
    const artifacts = artifactsFor(rec.id);

    const pages: PageSnapshot[] = [];
    const perBatch = config.lowMemory ? 1 : config.pageBatch;
    for (let i = 0; i < targets.length; i += perBatch) {
      await step(`Loading pages in a browser (${Math.min(i + perBatch, targets.length)} of ${targets.length})`, 15 + Math.round((i / targets.length) * 25));
      const batch = targets.slice(i, i + perBatch).map((t, j) => capturePage(browser, t.url, t.kind, artifacts, i + j));
      pages.push(...(await Promise.all(batch)));
    }
    // the rendered home page shows what client-side sites hide from the raw HTML
    Object.assign(detection, mergeRendered(detection, pages[0]?.html, home));
    rec.pages = pages.map((p) => ({ url: p.finalUrl, kind: p.kind, status: p.status, screenshot: p.screenshot }));

    if (config.lowMemory) rec.notes.push('This is a small SiteProof server: the Lighthouse speed test and the Firefox / Safari checks are off, and pages load one at a time.');
    if (!config.keys.pagespeed) rec.notes.push('Real-visitor speed data (PERF-14) needs a PageSpeed API key on the server.');
    if (!config.keys.safeBrowsing) rec.notes.push('Google Safe Browsing (SEC-16) needs an API key on the server.');
    if (!config.keys.wpscan && ['wordpress', 'woocommerce'].includes(detection.platform)) {
      rec.notes.push('Known plugin vulnerabilities (SEC-28) need a WPScan token on the server.');
    }

    const ctx: ScanContext = {
      scanId: rec.id, startUrl, origin, host: new URL(origin).host, options, detection,
      hosted: HOSTED_PLATFORMS.includes(detection.platform),
      http, homeRaw, home, pages, notFound, browser, artifacts, secrets, keys: config.keys, log,
    };

    const light = MODULES.filter((m) => !m.heavy);
    const heavy = MODULES.filter((m) => m.heavy);
    await step('Running checks', 45);
    const raw: CheckResult[] = (await Promise.all(light.map((m) => runModuleSafe(m, ctx, rec.timings)))).flat();
    // Heavy groups run side by side (each in its own browser tabs); the Lighthouse speed test
    // runs on its own afterwards, because other work at the same time would skew its timings.
    lap('Running browser checks');
    const alone = heavy.filter((m) => m.name === 'Performance' && options.lighthouse);
    const together = heavy.filter((m) => !alone.includes(m));
    const width = Math.max(1, config.heavyParallel);
    const waiting = [...together];
    const active = new Set<string>();
    let done = 0;
    const total = heavy.length;
    // progress only: the heavy modules overlap, so their times come from runModule, not lap()
    const say = () => progress(`Running ${[...active].join(', ').replace(/, ([^,]*)$/, ' and $1')} checks`, 50 + Math.round((done / Math.max(total, 1)) * 45));
    const worker = async () => {
      for (let m = waiting.shift(); m; m = waiting.shift()) {
        active.add(m.name); await say();
        raw.push(...(await runModuleSafe(m, ctx, rec.timings)));
        active.delete(m.name); done++;
        if (active.size) await say();
      }
    };
    await Promise.all(Array.from({ length: Math.min(width, together.length) }, worker));
    for (const m of alone) {
      active.add(m.name); await say();
      raw.push(...(await runModuleSafe(m, ctx, rec.timings)));
      active.delete(m.name); done++;
    }

    lap('finish');
    rec.timings.total = Math.round((Date.now() - new Date(rec.createdAt).getTime()) / 100) / 10;
    log(`Timings: ${JSON.stringify(rec.timings)}`);
    rec.results = addFixHints(finalize(raw, detection, ctx.hosted), { detection, pages, home });
    rec.summary = summarize(rec.results);
    rec.state = 'done';
    rec.progress = { step: 'Done', pct: 100 };
    rec.finishedAt = new Date().toISOString();
    await hooks.update(rec);
  } catch (e) {
    rec.state = 'error';
    rec.error = e instanceof BlockedTargetError ? e.message : (e as Error).message;
    rec.finishedAt = new Date().toISOString();
    log(`Scan failed: ${(e as Error).stack ?? e}`);
    // a failing save here must not reject the queue job (Node exits on unhandled rejections)
    try { await hooks.update(rec); } catch (e2) { log(`Couldn't save the failed scan: ${(e2 as Error).message}`); }
  }
}

/** Simple queue so only N scans run at once. */
const queue: (() => Promise<void>)[] = [];
let running = 0;
/** Scans waiting for a free slot (not counting the ones running). */
export const queuedCount = () => queue.length;
export function enqueue(job: () => Promise<void>) {
  queue.push(job);
  const pump = () => {
    while (running < config.maxConcurrentScans && queue.length) {
      const next = queue.shift()!;
      running++;
      Promise.resolve()
        .then(next)
        .catch((e) => { console.error('Scan job failed:', e); })
        .finally(() => { running--; pump(); });
    }
  };
  pump();
}

export { saveScan };

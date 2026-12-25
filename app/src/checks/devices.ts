/**
 * Browsers & devices: RES-05..09. Opens the home page on a matrix of real
 * device profiles in Chrome (Chromium), Firefox and Safari (WebKit), takes
 * screenshots and runs functional tests in each; up to two more key pages get
 * a reduced matrix (iPhone Safari + desktop Firefox). Also compares engines
 * pixel by pixel and this run's home screenshots with the previous scan of
 * the same URL. Passive: no form submits, no POSTs, no cart / checkout / login.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser } from 'playwright';
import { result } from '../core/result.js';
import { getScan, listScans, scanDir } from '../core/store.js';
import type { CheckModule, CheckResult, ScanContext } from '../core/types.js';
import { decodePng, diffImages, type RawImage } from './lib/devices-png.js';
import { config } from '../core/config.js';
import { launchEngine, runCombo, type ComboJob } from './lib/devices-page.js';
import {
  COMPARE_PAIRS, MATRIX, REGRESSION_WARN, baselineKey, browsersResult, fontResult, pickExtraPages, regressionResult, stickyResult, tapTargetsResult,
  type ComboRun, type Engine, type EngineDiff, type RegressionRow,
} from './lib/devices-rules.js';

const COVERS = ['RES-05', 'RES-06', 'RES-07', 'RES-08', 'RES-09'];
/** Stop starting new page loads after this long; leaves room for closing and comparing. */
const BUDGET_MS = 170_000;

interface Baseline { scanId: string; createdAt: string; thumbs: Record<string, { thumb: string; shot?: string }> }

async function findBaseline(ctx: ScanContext): Promise<Baseline | null> {
  const key = baselineKey(ctx.startUrl);
  // only this person's own earlier scans: someone else's (maybe password-protected) screenshots never become our baseline
  const owner = (await getScan(ctx.scanId))?.ownerHash;
  const scans = (await listScans(500)).filter((s) => s.id !== ctx.scanId && s.state === 'done' && baselineKey(s.url) === key);
  for (const s of scans) {
    const rec = await getScan(s.id);
    if (!rec || rec.ownerHash !== owner) continue;
    const r = rec?.results.find((x) => x.id === 'RES-09');
    const thumbs = (r?.data?.thumbs ?? null) as Baseline['thumbs'] | null;
    if (thumbs && Object.keys(thumbs).length) return { scanId: s.id, createdAt: s.createdAt, thumbs };
  }
  return null;
}

async function readPrev(scanId: string, file: string | undefined): Promise<Buffer | null> {
  if (!file || !/^[\w.-]+$/.test(file)) return null;
  return readFile(join(scanDir(scanId), file)).catch(() => null);
}

export const devicesModule: CheckModule = {
  name: 'Browsers & devices',
  covers: COVERS,
  heavy: true,
  timeoutMs: 210_000,
  async run(ctx) {
    const started = Date.now();
    const deadline = started + BUDGET_MS;
    const home = ctx.pages[0]?.finalUrl ?? ctx.startUrl;
    const extra = pickExtraPages(ctx.pages, ctx.options.maxPages);

    const jobs = new Map<Engine, ComboJob[]>();
    const matrix = MATRIX.filter((c) => config.engines.includes(c.engine));
    const offEngines = [...new Set(MATRIX.filter((c) => !config.engines.includes(c.engine)).map((c) => c.engine))];
    for (const combo of matrix) {
      const list = jobs.get(combo.engine) ?? [];
      list.push({ combo, url: home, pageIndex: 0, isHome: true });
      jobs.set(combo.engine, list);
    }
    for (const [i, url] of extra.entries()) {
      for (const combo of matrix.filter((c) => c.reduced)) jobs.get(combo.engine)!.push({ combo, url, pageIndex: i + 1, isHome: false });
    }

    const runs: ComboRun[] = [];
    const thumbs = new Map<string, RawImage>();
    const skipped: { engine: Engine; reason: string }[] = [];
    let timedOut = 0;

    const signal = ctx.signal;
    const runEngine = async ([engine, list]: [Engine, ComboJob[]]) => {
      if (signal?.aborted) return;
      let browser: Browser;
      let release = () => {};
      const own = engine !== 'chromium';
      try {
        if (own) browser = await launchEngine(engine);
        else if (ctx.browser.lease) ({ browser, release } = await ctx.browser.lease()); // held so it isn't closed under us
        else browser = ctx.browser.browser;
      } catch (e) {
        const reason = (e as Error).message.split('\n')[0].slice(0, 200);
        ctx.log(`devices: ${engine} didn't start: ${reason}`);
        skipped.push({ engine, reason });
        return;
      }
      // the check ran out of time: Firefox / WebKit go at once (their tabs with them)
      const kill = () => { if (own) browser.close().catch(() => {}); };
      signal?.addEventListener('abort', kill, { once: true });
      try {
        // a few devices at once per engine (each in its own context); small servers one at a time
        const queue = [...list];
        const lane = async () => {
          for (let job = queue.shift(); job; job = queue.shift()) {
            if (signal?.aborted) return;
            if (Date.now() > deadline) { timedOut++; continue; }
            const { run, thumb } = await runCombo(browser, job, { origin: ctx.origin, secrets: ctx.secrets, artifacts: ctx.artifacts, signal });
            runs.push(run);
            if (thumb && job.isHome) thumbs.set(job.combo.key, thumb);
          }
        };
        await Promise.all(Array.from({ length: config.lowMemory ? 1 : Math.max(1, config.deviceParallel) }, lane));
      } finally {
        signal?.removeEventListener('abort', kill);
        if (own) await browser.close().catch(() => {});
        release();
      }
    };
    // small servers can't hold three browsers at once
    if (config.lowMemory) for (const entry of jobs.entries()) await runEngine(entry);
    else await Promise.all([...jobs.entries()].map(runEngine));

    const order = new Map(MATRIX.map((c, i) => [c.key, i]));
    runs.sort((a, b) => a.pageIndex - b.pageIndex || order.get(a.combo.key)! - order.get(b.combo.key)!);
    const homeRuns = new Map(runs.filter((r) => r.pageIndex === 0).map((r) => [r.combo.key, r]));

    // engines side by side
    const diffs: EngineDiff[] = [];
    for (const [a, b] of COMPARE_PAIRS) {
      const ta = thumbs.get(a);
      const tb = thumbs.get(b);
      if (!ta || !tb) continue;
      const d = diffImages(ta, tb);
      const ra = homeRuns.get(a)!;
      const rb = homeRuns.get(b)!;
      diffs.push({ a, b, page: home, ...d, shotA: ra.screenshot, shotB: rb.screenshot, labelA: ra.combo.label, labelB: rb.combo.label });
    }

    // this run vs the last one
    const savedThumbs: Record<string, { thumb: string; shot?: string }> = {};
    for (const [key, r] of homeRuns) if (r.thumb) savedThumbs[key] = { thumb: r.thumb, shot: r.screenshot };
    let regression: CheckResult;
    try {
      const baseline = await findBaseline(ctx);
      const rows: RegressionRow[] = [];
      if (baseline) {
        for (const [key, cur] of thumbs) {
          const prev = baseline.thumbs[key];
          const buf = await readPrev(baseline.scanId, prev?.thumb);
          if (!buf) continue;
          let prevImg: RawImage;
          try { prevImg = decodePng(buf); } catch { continue; }
          const d = diffImages(cur, prevImg);
          const run = homeRuns.get(key)!;
          const row: RegressionRow = { key, label: run.combo.label, changed: d.changed, after: run.screenshot };
          if (d.changed > REGRESSION_WARN) {
            const shot = await readPrev(baseline.scanId, prev.shot);
            if (shot) row.before = await ctx.artifacts.save(`dev-before-${key}.jpg`, shot);
          }
          rows.push(row);
        }
      }
      regression = regressionResult(rows, baseline && { scanId: baseline.scanId, createdAt: baseline.createdAt }, savedThumbs);
    } catch (e) {
      regression = result('RES-09', 'error', `SiteProof couldn't compare with the last run (${(e as Error).message}).`);
    }

    const browsers = browsersResult(runs, diffs, skipped);
    const ms = Date.now() - started;
    browsers.data = { ...browsers.data, durationMs: ms, extraPages: extra, skippedForTime: timedOut };
    if (offEngines.length) {
      const names = offEngines.map((e) => ({ chromium: 'Chrome', firefox: 'Firefox', webkit: 'Safari (WebKit)' })[e]).join(' and ');
      browsers.message += ` ${names} ${offEngines.length > 1 ? 'are' : 'is'} turned off on this SiteProof server (not enough memory).`;
      browsers.data = { ...browsers.data, enginesOff: offEngines };
    }
    if (timedOut) browsers.message += ` (${timedOut} combination${timedOut > 1 ? 's were' : ' was'} skipped to keep the scan quick.)`;
    ctx.log(`devices: ${runs.length} combinations in ${Math.round(ms / 1000)}s`);

    return [tapTargetsResult(runs), fontResult(runs), browsers, stickyResult(runs), regression];
  },
};

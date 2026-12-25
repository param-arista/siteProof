/**
 * Runs Lighthouse in a child process (perf-lighthouse-runner.ts) with a hard
 * timeout and boils the huge LHR down to what the PERF checks need.
 */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { canSandbox, minimalEnv } from '../../core/browser.js';
import { config } from '../../core/config.js';

// compiled build (dist/*.js) runs the .js runner with plain node; dev runs the .ts one through tsx
const COMPILED = import.meta.url.endsWith('.js');
const RUNNER = fileURLToPath(new URL(`./perf-lighthouse-runner.${COMPILED ? 'js' : 'ts'}`, import.meta.url));

export type FormFactor = 'mobile' | 'desktop';

export interface LhRunOptions {
  url: string;
  origin: string;
  formFactor: FormFactor;
  chromePath?: string;
  basic?: { username: string; password: string };
  cookieHeader?: string;
  timeoutMs?: number;
  /** Kills the run when the Performance check is stopped. */
  signal?: AbortSignal;
}

/** Runs one Lighthouse pass and returns the raw LHR. Throws with a short reason. */
export function runLighthouse(opts: LhRunOptions): Promise<Lhr> {
  const { timeoutMs = 120_000, signal, ...rest } = opts;
  const job = { ...rest, sandbox: canSandbox() };
  return new Promise((resolve, reject) => {
    // a minimal environment: the child (and its Chrome) never see SITEPROOF_SECRET or API keys
    const env = minimalEnv({
      NODE_OPTIONS: [process.env.NODE_OPTIONS, '--use-system-ca'].filter(Boolean).join(' '),
      SITEPROOF_ALLOW_PRIVATE: config.allowPrivate ? '1' : undefined, // same SSRF rule as the main browser
      NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS,
    });
    const child = spawn(process.execPath, COMPILED ? [RUNNER] : ['--import', 'tsx', RUNNER], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
    });
    const out: Buffer[] = [];
    let err = '';
    let done = false;
    const finish = (fn: () => void) => { if (!done) { done = true; clearTimeout(timer); fn(); } };
    const kill = (why: string) => {
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 5000).unref();
      finish(() => reject(new Error(why)));
    };
    const timer = setTimeout(() => kill(`Lighthouse took longer than ${Math.round(timeoutMs / 1000)} s`), timeoutMs);
    const onAbort = () => kill('Lighthouse was stopped (the speed check ran out of time)');
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    child.on('close', () => signal?.removeEventListener('abort', onAbort));
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.stderr.on('data', (c: Buffer) => { if (err.length < 2000) err += c.toString(); });
    child.on('error', (e) => finish(() => reject(e)));
    child.on('close', (code) => finish(() => {
      if (code !== 0) return reject(new Error(`Lighthouse failed: ${err.trim().split('\n').pop() || `exit ${code}`}`));
      try { resolve(JSON.parse(Buffer.concat(out).toString('utf8')) as Lhr); } catch { reject(new Error('Lighthouse output could not be read')); }
    }));
    child.stdin.end(JSON.stringify(job));
  });
}

/* ---------- LHR shape (only what we read) ---------- */

interface LhNode { selector?: string; snippet?: string; nodeLabel?: string }
interface LhAudit {
  score?: number | null;
  numericValue?: number;
  displayValue?: string;
  scoreDisplayMode?: string;
  metricSavings?: Record<string, number>;
  details?: { type?: string; items?: any[]; overallSavingsBytes?: number };
}
export interface Lhr {
  requestedUrl?: string;
  finalDisplayedUrl?: string;
  runtimeError?: { code: string; message: string };
  runWarnings?: string[];
  configSettings?: { formFactor?: string };
  categories?: { performance?: { score: number | null } };
  audits: Record<string, LhAudit | undefined>;
}

/** The compact summary the checks (and the developer view) use. */
export interface LhSummary {
  url: string;
  formFactor: FormFactor;
  score: number | null; // 0–100
  lcpMs?: number;
  cls?: number;
  tbtMs?: number;
  fcpMs?: number;
  speedIndexMs?: number;
  totalBytes?: number;
  requestCount?: number;
  biggest: { url: string; bytes: number }[];
  images: { wastedBytes: number; items: { url: string; selector?: string; wastedBytes: number; reasons: string[] }[] };
  unsizedImages: { url: string; selector?: string }[];
  lcpElement?: { selector?: string; snippet?: string; isImage: boolean; lazy?: boolean; priorityHinted?: boolean; discoverable?: boolean };
  renderBlocking: { savingsMs: number; items: { url: string; bytes: number; wastedMs: number }[] };
  unusedJs: { bytes: number; items: { url: string; wastedBytes: number }[] };
  unusedCss: { bytes: number; items: { url: string; wastedBytes: number }[] };
  thirdParties: { entity: string; bytes: number; mainThreadMs: number }[];
  fontDisplay: { url: string; wastedMs: number }[];
  warnings: string[];
  runtimeError?: string;
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const items = (a?: LhAudit): any[] => (Array.isArray(a?.details?.items) ? a!.details!.items! : []);
const nodeOf = (x: any): LhNode | undefined => (x && typeof x === 'object' && x.type === 'node' ? x : undefined);

/** Pure: LHR → LhSummary. Tolerates missing audits (Lighthouse versions differ). */
export function summarizeLhr(lhr: Lhr, formFactor: FormFactor): LhSummary {
  const A = lhr.audits ?? {};
  const catScore = lhr.categories?.performance?.score;
  const lcpDisc = items(A['lcp-discovery-insight']);
  const checklist = lcpDisc.find((i) => i?.type === 'checklist')?.items ?? {};
  const lcpNode = nodeOf(lcpDisc.find((i) => i?.type === 'node'))
    ?? nodeOf(items(A['lcp-breakdown-insight']).find((i) => i?.type === 'node'))
    ?? nodeOf(items(A['largest-contentful-paint-element'])[0]?.node);
  const lcpSnippet = lcpNode?.snippet ?? '';
  const isImage = /^<img\b/i.test(lcpSnippet) || /background-image|<image\b|<video\b/i.test(lcpSnippet) || lcpDisc.length > 0 && checklist.eagerlyLoaded !== undefined;
  const flag = (k: string): boolean | undefined => (typeof checklist[k]?.value === 'boolean' ? checklist[k].value : undefined);
  const eager = flag('eagerlyLoaded');

  const unused = (a?: LhAudit) => {
    const its = items(a).map((i) => ({ url: String(i.url ?? ''), wastedBytes: num(i.wastedBytes) ?? 0 }));
    return { bytes: num(a?.details?.overallSavingsBytes) ?? its.reduce((s, i) => s + i.wastedBytes, 0), items: its.slice(0, 10) };
  };

  return {
    url: lhr.finalDisplayedUrl ?? lhr.requestedUrl ?? '',
    formFactor,
    score: typeof catScore === 'number' ? Math.round(catScore * 100) : null,
    lcpMs: num(A['largest-contentful-paint']?.numericValue),
    cls: num(A['cumulative-layout-shift']?.numericValue),
    tbtMs: num(A['total-blocking-time']?.numericValue),
    fcpMs: num(A['first-contentful-paint']?.numericValue),
    speedIndexMs: num(A['speed-index']?.numericValue),
    totalBytes: num(A['total-byte-weight']?.numericValue),
    requestCount: items(A['network-requests']).length || undefined,
    biggest: items(A['total-byte-weight']).slice(0, 5).map((i) => ({ url: String(i.url ?? ''), bytes: num(i.totalBytes) ?? 0 })),
    images: (() => {
      const a = A['image-delivery-insight'];
      const its = items(a).map((i) => ({
        url: String(i.url ?? ''),
        selector: nodeOf(i.node)?.selector,
        wastedBytes: num(i.wastedBytes) ?? 0,
        reasons: (Array.isArray(i.subItems?.items) ? i.subItems.items : []).map((s: any) => String(s.reason ?? '')).filter(Boolean),
      }));
      return { wastedBytes: num(a?.numericValue) ?? its.reduce((s, i) => s + i.wastedBytes, 0), items: its.slice(0, 10) };
    })(),
    unsizedImages: items(A['unsized-images']).slice(0, 10).map((i) => ({ url: String(i.url ?? ''), selector: nodeOf(i.node)?.selector })),
    lcpElement: lcpNode ? {
      selector: lcpNode.selector,
      snippet: lcpSnippet.slice(0, 300),
      isImage,
      lazy: eager === undefined ? (/loading\s*=\s*["']?lazy/i.test(lcpSnippet) || undefined) : !eager,
      priorityHinted: flag('priorityHinted'),
      discoverable: flag('requestDiscoverable'),
    } : undefined,
    renderBlocking: (() => {
      const a = A['render-blocking-insight'] ?? A['render-blocking-resources'];
      return {
        savingsMs: num(a?.numericValue) ?? 0,
        items: items(a).slice(0, 10).map((i) => ({ url: String(i.url ?? ''), bytes: num(i.totalBytes) ?? 0, wastedMs: num(i.wastedMs) ?? 0 })),
      };
    })(),
    unusedJs: unused(A['unused-javascript']),
    unusedCss: unused(A['unused-css-rules']),
    thirdParties: items(A['third-parties-insight'] ?? A['third-party-summary']).map((i) => ({
      entity: typeof i.entity === 'string' ? i.entity : String(i.entity?.text ?? i.entity?.url ?? 'unknown'),
      bytes: num(i.transferSize) ?? 0,
      mainThreadMs: num(i.mainThreadTime) ?? num(i.blockingTime) ?? 0,
    })).sort((a, b) => b.bytes - a.bytes).slice(0, 15),
    fontDisplay: items(A['font-display-insight'] ?? A['font-display']).map((i) => ({ url: String(i.url ?? ''), wastedMs: num(i.wastedMs) ?? 0 })).slice(0, 10),
    warnings: (lhr.runWarnings ?? []).map(String).slice(0, 5),
    runtimeError: lhr.runtimeError ? `${lhr.runtimeError.code}: ${lhr.runtimeError.message}` : undefined,
  };
}

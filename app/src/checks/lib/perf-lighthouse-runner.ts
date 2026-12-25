/**
 * Child process that runs one Lighthouse pass (performance only) and prints the
 * LHR JSON to stdout. Started by perf-lighthouse.ts with `node --import tsx`,
 * with a minimal environment (no server secrets or API keys).
 *
 * Its job description comes on stdin (never argv, so credentials don't show up
 * in the process list):
 *   { url, chromePath?, formFactor: 'mobile' | 'desktop', origin,
 *     basic?: { username, password }, cookieHeader?, sandbox? }
 *
 * Every request the page makes goes through puppeteer request interception:
 *  - requests to private / internal addresses (cloud metadata, the scanner's own
 *    network) are aborted — the same rule as the main browser's SSRF guard;
 *  - basic-auth credentials are sent only as an Authorization header on requests
 *    to the scanned origin itself. page.authenticate() never gets them: it answers
 *    an auth challenge from ANY host, so a third-party script could harvest them
 *    (it only gets empty credentials, so unanswered challenges are cancelled).
 * Unlock cookies are set for the scanned origin only; service workers are bypassed.
 */
import * as chromeLauncher from 'chrome-launcher';
import lighthouse, { desktopConfig } from 'lighthouse';
import puppeteer, { type HTTPRequest } from 'puppeteer-core';
import { isBlockedBrowserUrl } from '../../core/ssrf.js';

interface Job {
  url: string;
  origin: string;
  chromePath?: string;
  formFactor: 'mobile' | 'desktop';
  basic?: { username: string; password: string };
  cookieHeader?: string;
  /** false when Chrome's sandbox can't work here (root in Docker). */
  sandbox?: boolean;
}

async function readStdin(): Promise<string> {
  let s = '';
  for await (const c of process.stdin) s += c;
  return s;
}

const job = JSON.parse(await readStdin()) as Job;
const FLAGS = ['--headless=new', '--disable-dev-shm-usage', '--no-first-run'];
// only the variables we were started with (already minimal) go on to Chrome
const launch = (noSandbox: boolean) => chromeLauncher.launch({
  chromePath: job.chromePath,
  chromeFlags: noSandbox ? [...FLAGS, '--no-sandbox'] : FLAGS,
  envVars: { ...process.env } as Record<string, string>,
  logLevel: 'silent',
});
let chrome: chromeLauncher.LaunchedChrome;
try {
  chrome = await launch(job.sandbox === false);
} catch (e) {
  if (job.sandbox === false) throw e;
  chrome = await launch(true); // sandbox unavailable (e.g. no user namespaces): run without it
}
const stop = () => { try { chrome.kill(); } catch { /* already gone */ } };
process.on('SIGTERM', () => { stop(); process.exit(143); });

try {
  const browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${chrome.port}`, defaultViewport: null });
  const page = await browser.newPage();
  await page.setBypassServiceWorker(true);
  const authHeader = job.basic ? `Basic ${Buffer.from(`${job.basic.username}:${job.basic.password}`).toString('base64')}` : undefined;
  const blockCache = new Map<string, Promise<boolean>>();
  // With interception on, an auth challenge nobody answers leaves the request hanging (and
  // Lighthouse times out). Empty credentials make puppeteer answer once with nothing secret
  // and then cancel; the real ones only ever go in the header below, to the scanned origin.
  await page.authenticate({ username: '', password: '' });
  await page.setRequestInterception(true);
  page.on('request', (req: HTTPRequest) => {
    if (req.isInterceptResolutionHandled()) return;
    void (async () => {
      const url = req.url();
      if (await isBlockedBrowserUrl(url, blockCache).catch(() => true)) return req.abort('blockedbyclient');
      let sameOrigin = false;
      try { sameOrigin = new URL(url).origin === job.origin; } catch { /* data:, blob: */ }
      if (authHeader && sameOrigin) return req.continue({ headers: { ...req.headers(), authorization: authHeader } });
      return req.continue();
    })().catch(() => { /* request already gone */ });
  });
  const host = new URL(job.origin).hostname;
  const secure = job.origin.startsWith('https:');
  const cookies = (job.cookieHeader ?? '').split(';').map((p) => p.trim()).filter((p) => p.includes('=')).map((p) => {
    const i = p.indexOf('=');
    return { name: p.slice(0, i), value: p.slice(i + 1), domain: host, path: '/', secure };
  });
  if (cookies.length) await browser.setCookie(...cookies);

  const flags = {
    port: chrome.port,
    output: 'json' as const,
    logLevel: 'error' as const,
    onlyCategories: ['performance'],
    // a storage reset would wipe the unlock cookie
    disableStorageReset: cookies.length > 0,
  };
  const config = job.formFactor === 'desktop'
    ? { ...desktopConfig, settings: { ...desktopConfig.settings, onlyCategories: ['performance'] } }
    : undefined;
  const res = await lighthouse(job.url, flags, config, page);
  if (!res) throw new Error('Lighthouse returned nothing');
  process.stdout.write(JSON.stringify(res.lhr));
  await browser.disconnect().catch(() => {});
} catch (e) {
  process.stderr.write(String((e as Error).message ?? e).slice(0, 500));
  process.exitCode = 1;
} finally {
  stop();
}

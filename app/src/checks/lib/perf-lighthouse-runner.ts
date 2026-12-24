/**
 * Child process that runs one Lighthouse pass (performance only) and prints the
 * LHR JSON to stdout. Started by perf-lighthouse.ts with `node --import tsx`.
 *
 * Its job description comes on stdin (never argv, so credentials don't show up
 * in the process list):
 *   { url, chromePath?, formFactor: 'mobile' | 'desktop', origin,
 *     basic?: { username, password }, cookieHeader? }
 *
 * Basic auth is answered through puppeteer's page.authenticate() (only replies
 * to an auth challenge, so the credentials never go to third-party hosts the way
 * a global Authorization header would) and unlock cookies are set for the scanned
 * origin only.
 */
import * as chromeLauncher from 'chrome-launcher';
import lighthouse, { desktopConfig } from 'lighthouse';
import puppeteer from 'puppeteer-core';

interface Job {
  url: string;
  origin: string;
  chromePath?: string;
  formFactor: 'mobile' | 'desktop';
  basic?: { username: string; password: string };
  cookieHeader?: string;
}

async function readStdin(): Promise<string> {
  let s = '';
  for await (const c of process.stdin) s += c;
  return s;
}

const job = JSON.parse(await readStdin()) as Job;
const chrome = await chromeLauncher.launch({
  chromePath: job.chromePath,
  chromeFlags: ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', '--no-first-run'],
  logLevel: 'silent',
});
const stop = () => { try { chrome.kill(); } catch { /* already gone */ } };
process.on('SIGTERM', () => { stop(); process.exit(143); });

try {
  const browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${chrome.port}`, defaultViewport: null });
  const page = await browser.newPage();
  if (job.basic) await page.authenticate(job.basic);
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

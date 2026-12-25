import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync } from 'node:fs';
import { guardBrowserContext, isBlockedBrowserUrl } from './ssrf.js';
import { chromium, type Browser, type BrowserContext, type LaunchOptions } from 'playwright';
import { config } from './config.js';
import type { AccessSecrets, BrowserHandle } from './types.js';

/* ───────────── environment and sandbox for every browser we start ───────────── */

/** Variables a browser (or the Lighthouse child) may see. Never secrets or API keys. */
const SAFE_ENV = [
  'PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'TZ',
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME',
  'DBUS_SESSION_BUS_ADDRESS', 'FONTCONFIG_PATH', 'FONTCONFIG_FILE', 'PLAYWRIGHT_BROWSERS_PATH',
  'SYSTEMROOT', 'WINDIR', 'LOCALAPPDATA', 'APPDATA', 'PROGRAMFILES', 'USERPROFILE', // Windows dev machines
];

/** A minimal environment: only SAFE_ENV (plus `extra`). */
export function minimalEnv(extra: Record<string, string | undefined> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of SAFE_ENV) { const v = process.env[k]; if (v !== undefined) out[k] = v; }
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) out[k] = v;
  return out;
}

/** Chrome's sandbox needs a non-root user (or user namespaces); root in Docker can't use it. */
export const canSandbox = (): boolean => typeof process.getuid !== 'function' || process.getuid() !== 0;

/** Which Chrome we drive: CHROME_PATH, else Playwright's Chromium, else installed Google Chrome. */
export function chromeLaunchOptions(): LaunchOptions {
  const base: LaunchOptions = { env: minimalEnv(), chromiumSandbox: canSandbox() };
  if (config.chromePath) return { ...base, executablePath: config.chromePath };
  if (existsSync(chromium.executablePath())) return base;
  return { ...base, channel: 'chrome' };
}

/** Launches Chromium with the sandbox when possible, falling back to no sandbox if it can't start. */
export async function launchChromium(extra: LaunchOptions = {}): Promise<Browser> {
  const opts: LaunchOptions = { headless: true, ...chromeLaunchOptions(), args: ['--disable-dev-shm-usage'], ...extra };
  try {
    return await chromium.launch(opts);
  } catch (e) {
    if (!opts.chromiumSandbox) throw e;
    return chromium.launch({ ...opts, chromiumSandbox: false });
  }
}

/** Path of the Chrome binary (for Lighthouse, which launches its own). */
export function chromeBinaryPath(): string | undefined {
  if (config.chromePath) return config.chromePath;
  if (existsSync(chromium.executablePath())) return chromium.executablePath();
  const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  for (const p of [mac, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (existsSync(p)) return p;
  return undefined;
}

/* ───────────── stopping work when a check runs out of time ───────────── */

const moduleSignal = new AsyncLocalStorage<AbortSignal>();

/** Runs `fn` with `signal` as the current check's stop signal (read by every context the handle opens). */
export function runWithSignal<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
  return moduleSignal.run(signal, fn);
}

/** The stop signal of the check that is running now, if any. */
export function currentSignal(): AbortSignal | undefined {
  return moduleSignal.getStore();
}

export class StoppedError extends Error {
  constructor() { super('Stopped: this check ran out of time'); }
}

/** Rejects with StoppedError as soon as `signal` fires (a call on a context being closed can hang). */
export function untilAborted<T>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) { p.catch(() => {}); return Promise.reject(new StoppedError()); }
  let onAbort = () => {};
  const stopped = new Promise<never>((_, rej) => { onAbort = () => rej(new StoppedError()); signal.addEventListener('abort', onAbort, { once: true }); });
  p.catch(() => {});
  return Promise.race([p, stopped]).finally(() => signal.removeEventListener('abort', onAbort));
}

/** Closes `context` as soon as `signal` fires (the check timed out or finished). */
export function closeOnAbort(context: BrowserContext, signal: AbortSignal | undefined): void {
  if (!signal) return;
  const close = () => { context.close().catch(() => {}); };
  if (signal.aborted) { close(); return; }
  signal.addEventListener('abort', close, { once: true });
  context.once('close', () => signal.removeEventListener('abort', close));
}

/* ───────────── extra guards every context gets ───────────── */

/**
 * Websockets aren't routed by guardBrowserContext's HTTP router, so a scanned page
 * could open ws://169.254.169.254 or ws://10.x. This closes those and passes the rest.
 * Register it on every context (a later routeWebSocket on the same context takes
 * over — that one must check isBlockedBrowserUrl itself).
 */
export async function guardWebSockets(context: BrowserContext): Promise<void> {
  if (config.allowPrivate) return;
  const cache = new Map<string, Promise<boolean>>();
  await context.routeWebSocket('**', async (ws) => {
    if (await isBlockedBrowserUrl(ws.url(), cache).catch(() => true)) {
      await ws.close({ code: 1008, reason: 'blocked by SiteProof' }).catch(() => {});
      return;
    }
    ws.connectToServer();
  });
}

/** Aborts every request that could change something on the site (POST, PUT, DELETE …). */
export async function blockWrites(context: BrowserContext): Promise<void> {
  await context.route('**/*', (route) => {
    const m = route.request().method();
    if (m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS') return route.abort('blockedbyclient').catch(() => {});
    return route.fallback().catch(() => {});
  });
}

/** SSRF guard + websocket guard (service workers are blocked when the context is created). */
export async function hardenContext(context: BrowserContext): Promise<void> {
  await guardBrowserContext(context);
  await guardWebSockets(context);
}

/* ───────────── the shared Chrome ───────────── */

let shared: Promise<Browser> | null = null;
let current: Browser | null = null;
/** Users of each Chrome: open contexts made through a handle, device-check leases, PDF exports. */
const users = new Map<Browser, number>();
let closeWhenIdle = false;

const CLOSED_RE = /Target page, context or browser has been closed|Browser has been closed|browser has disconnected|Target closed/i;
export const isClosedError = (e: unknown): boolean => CLOSED_RE.test(String((e as Error)?.message ?? e));

function launchShared(): Promise<Browser> {
  const p: Promise<Browser> = launchChromium().then((b) => {
    current = b;
    // Chrome crashed, was OOM-killed or closed: the next user starts a fresh one
    b.on('disconnected', () => {
      users.delete(b);
      if (current === b) current = null;
      if (shared === p) shared = null;
    });
    return b;
  });
  p.catch(() => { if (shared === p) shared = null; });
  return p;
}

/** The live shared Chrome (relaunched when the previous one died). */
async function currentBrowser(): Promise<Browser> {
  for (let attempt = 0; ; attempt++) {
    const p = shared ?? (shared = launchShared());
    let b: Browser | null = null;
    try { b = await p; } catch (e) { if (shared === p) shared = null; if (attempt >= 1) throw e; continue; }
    if (b.isConnected()) return b;
    if (shared === p) shared = null;
    if (current === b) current = null;
    if (attempt >= 2) throw new Error('Chrome could not be started');
  }
}

function maybeClose(b: Browser) {
  if (!closeWhenIdle || (users.get(b) ?? 0) > 0) return;
  const open = b.contexts();
  if (open.length > 0) {
    // e.g. a PDF export whose short lease ran out: look again when its context closes
    for (const c of open) c.once('close', () => maybeClose(b));
    return;
  }
  closeWhenIdle = false;
  users.delete(b);
  if (current === b) { current = null; shared = null; }
  void b.close().catch(() => {});
}

/** Takes the shared Chrome for a while; `release()` (idempotent) gives it back. */
export async function leaseBrowser(): Promise<{ browser: Browser; release: () => void }> {
  const browser = await currentBrowser();
  // someone needs Chrome again (the next scan, a PDF): a pending idle close no longer applies
  closeWhenIdle = false;
  users.set(browser, (users.get(browser) ?? 0) + 1);
  let released = false;
  return {
    browser,
    release: () => {
      if (released) return;
      released = true;
      if (!users.has(browser)) return; // that Chrome is gone
      users.set(browser, Math.max(0, (users.get(browser) ?? 1) - 1));
      maybeClose(browser);
    },
  };
}

/**
 * The shared Chrome (for callers such as the PDF export). Holds a short lease so an
 * idle close can't pull it away before the caller has opened its context.
 */
export async function sharedBrowser(): Promise<Browser> {
  const { browser, release } = await leaseBrowser();
  setTimeout(release, 10_000).unref();
  return browser;
}

/** Closes the shared Chrome — at once when nobody uses it, else when the last user is done. */
export async function closeSharedBrowser() {
  if (!shared) return;
  const b = await shared.catch(() => null);
  if (!b || !b.isConnected()) { if (!current) shared = null; return; }
  closeWhenIdle = true;
  maybeClose(b);
}

/** For tests and diagnostics: the shared Chrome right now (null when none is running). */
export function peekSharedBrowser(): Browser | null {
  return current;
}

/* ───────────── per-scan handle ───────────── */

/** Cookies from AccessSecrets.cookieHeader ("a=1; b=2") as Playwright cookies for the origin. */
function cookiesFor(origin: string, header?: string) {
  if (!header) return [];
  const u = new URL(origin);
  return header.split(';').map((p) => p.trim()).filter((p) => p.includes('=')).map((p) => {
    const i = p.indexOf('=');
    return { name: p.slice(0, i), value: p.slice(i + 1), domain: u.hostname, path: '/', secure: u.protocol === 'https:' };
  });
}

export async function createBrowserHandle(origin: string, secrets: AccessSecrets): Promise<BrowserHandle> {
  let last = await currentBrowser(); // start Chrome now so a broken install fails early

  const open = async (opts: Parameters<BrowserHandle['newContext']>[0] = {}): Promise<BrowserContext> => {
    const { browser, release } = await leaseBrowser();
    last = browser;
    let context: BrowserContext;
    try {
      context = await browser.newContext({
        viewport: opts.viewport ?? { width: 1280, height: 900 },
        isMobile: opts.isMobile,
        hasTouch: opts.isMobile,
        userAgent: opts.userAgent ?? config.userAgent,
        ignoreHTTPSErrors: false,
        serviceWorkers: 'block', // a service worker's fetches would skip the router (and the SSRF guard)
        httpCredentials: secrets.basicUser !== undefined
          ? { username: secrets.basicUser, password: secrets.basicPass ?? '', origin }
          : undefined,
      });
    } catch (e) {
      release();
      throw e;
    }
    context.once('close', release);
    try {
      await hardenContext(context);
      if (opts.allowWrites !== true) await blockWrites(context);
      const cookies = cookiesFor(origin, secrets.cookieHeader);
      if (cookies.length) await context.addCookies(cookies);
    } catch (e) {
      await context.close().catch(() => {});
      throw e;
    }
    return context;
  };

  const handle: BrowserHandle = {
    get browser() { return last; },
    async newContext(opts = {}) {
      const signal = currentSignal();
      if (signal?.aborted) throw new StoppedError();
      let context: BrowserContext;
      try {
        context = await open(opts);
      } catch (e) {
        if (!isClosedError(e)) throw e;
        // Chrome died under us: drop it and try once more with a fresh one
        if (!last.isConnected() && current === last) { current = null; shared = null; }
        context = await open(opts);
      }
      if (signal?.aborted) { await context.close().catch(() => {}); throw new StoppedError(); }
      closeOnAbort(context, signal);
      return context;
    },
    async newPage(opts) {
      const context = await handle.newContext(opts);
      const page = await untilAborted(context.newPage(), currentSignal());
      page.setDefaultTimeout(20000);
      page.setDefaultNavigationTimeout(30000);
      return { page, context };
    },
    lease: leaseBrowser,
  };
  return handle;
}

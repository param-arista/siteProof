import { existsSync } from 'node:fs';
import { guardBrowserContext } from './ssrf.js';
import { chromium, type Browser, type LaunchOptions } from 'playwright';
import { config } from './config.js';
import type { AccessSecrets, BrowserHandle } from './types.js';

let shared: Promise<Browser> | null = null;

/** Which Chrome we drive: CHROME_PATH, else Playwright's Chromium, else installed Google Chrome. */
export function chromeLaunchOptions(): LaunchOptions {
  if (config.chromePath) return { executablePath: config.chromePath };
  if (existsSync(chromium.executablePath())) return {};
  return { channel: 'chrome' };
}

/** Path of the Chrome binary (for Lighthouse, which launches its own). */
export function chromeBinaryPath(): string | undefined {
  if (config.chromePath) return config.chromePath;
  if (existsSync(chromium.executablePath())) return chromium.executablePath();
  const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  for (const p of [mac, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']) if (existsSync(p)) return p;
  return undefined;
}

export function sharedBrowser(): Promise<Browser> {
  if (!shared) {
    shared = chromium.launch({ headless: true, ...chromeLaunchOptions(), args: ['--disable-dev-shm-usage'] });
    shared.catch(() => { shared = null; });
  }
  return shared;
}

export async function closeSharedBrowser() {
  if (shared) { const b = await shared.catch(() => null); shared = null; await b?.close(); }
}

/** Cookies from AccessSecrets.cookieHeader ("a=1; b=2") as Playwright cookies for the origin. */
function cookiesFor(origin: string, header?: string) {
  if (!header) return [];
  const u = new URL(origin);
  return header.split(';').map((p) => p.trim()).filter(Boolean).map((p) => {
    const i = p.indexOf('=');
    return { name: p.slice(0, i), value: p.slice(i + 1), domain: u.hostname, path: '/', secure: u.protocol === 'https:' };
  });
}

export async function createBrowserHandle(origin: string, secrets: AccessSecrets): Promise<BrowserHandle> {
  const browser = await sharedBrowser();
  const handle: BrowserHandle = {
    browser,
    async newContext(opts = {}) {
      const context = await browser.newContext({
        viewport: opts.viewport ?? { width: 1280, height: 900 },
        isMobile: opts.isMobile,
        hasTouch: opts.isMobile,
        userAgent: opts.userAgent ?? config.userAgent,
        ignoreHTTPSErrors: false,
        httpCredentials: secrets.basicUser !== undefined
          ? { username: secrets.basicUser, password: secrets.basicPass ?? '', origin }
          : undefined,
      });
      await guardBrowserContext(context);
      const cookies = cookiesFor(origin, secrets.cookieHeader);
      if (cookies.length) await context.addCookies(cookies);
      return context;
    },
    async newPage(opts) {
      const context = await handle.newContext(opts);
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      page.setDefaultNavigationTimeout(30000);
      return { page, context };
    },
  };
  return handle;
}

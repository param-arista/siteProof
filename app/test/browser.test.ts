/**
 * Shared Chrome lifecycle and context guards (H7, H2, H6, M3). Runs a real Chrome.
 * SITEPROOF_ALLOW_PRIVATE is off here, so local addresses count as private.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import {
  closeSharedBrowser, createBrowserHandle, leaseBrowser, minimalEnv, peekSharedBrowser, sharedBrowser,
} from '../src/core/browser.js';
import { runModule } from '../src/core/scan.js';
import type { CheckModule, ScanContext } from '../src/core/types.js';

const crash = async () => {
  const b = peekSharedBrowser();
  if (!b) throw new Error('no shared browser');
  const cdp = await b.newBrowserCDPSession();
  await cdp.send('Browser.crash' as never).catch(() => {});
  for (let i = 0; i < 50 && b.isConnected(); i++) await new Promise((r) => setTimeout(r, 100));
  return b;
};

afterAll(async () => { await closeSharedBrowser(); });

describe('minimalEnv', () => {
  it('passes PATH / HOME but never secrets or API keys', () => {
    process.env.SITEPROOF_SECRET = 'x'.repeat(32);
    process.env.PAGESPEED_API_KEY = 'k';
    const env = minimalEnv({ NODE_OPTIONS: '--use-system-ca' });
    expect(env.PATH).toBe(process.env.PATH);
    expect(env.NODE_OPTIONS).toBe('--use-system-ca');
    expect(env.SITEPROOF_SECRET).toBeUndefined();
    expect(env.PAGESPEED_API_KEY).toBeUndefined();
    delete process.env.SITEPROOF_SECRET;
    delete process.env.PAGESPEED_API_KEY;
  });
});

describe('shared Chrome', () => {
  it('recovers after Chrome crashes (no "Target page, context or browser has been closed")', async () => {
    const handle = await createBrowserHandle('https://example.com', {});
    const first = await handle.newContext();
    await first.close();
    const dead = await crash();
    expect(dead.isConnected()).toBe(false);
    // the same handle (a running scan) and a new handle (the next scan) both work
    const again = await handle.newContext();
    const page = await again.newPage();
    await page.setContent('<p>ok</p>');
    expect(await page.textContent('p')).toBe('ok');
    await again.close();
    const next = await createBrowserHandle('https://example.com', {});
    const ctx2 = await next.newContext();
    await ctx2.close();
    expect(peekSharedBrowser()).not.toBe(dead);
  }, 60_000);

  it('closeSharedBrowser waits for the last user', async () => {
    const lease = await leaseBrowser();
    await closeSharedBrowser();
    expect(lease.browser.isConnected()).toBe(true); // still in use: not closed
    const ctx = await lease.browser.newContext();
    await ctx.close();
    lease.release();
    for (let i = 0; i < 50 && lease.browser.isConnected(); i++) await new Promise((r) => setTimeout(r, 100));
    expect(lease.browser.isConnected()).toBe(false);
    // the next caller gets a fresh one
    const next = await leaseBrowser();
    expect(next.browser.isConnected()).toBe(true);
    expect(next.browser).not.toBe(lease.browser);
    next.release();
  }, 60_000);

  it('a new user cancels a pending idle close', async () => {
    const a = await leaseBrowser();
    await closeSharedBrowser(); // deferred: a is using it
    const b = await leaseBrowser(); // the next scan starts
    a.release();
    expect(a.browser.isConnected()).toBe(true);
    b.release();
    expect(b.browser.isConnected()).toBe(true);
  }, 60_000);

  it('the PDF export path (sharedBrowser + its own context) is not closed under it', async () => {
    const b = await sharedBrowser();
    const ctx = await b.newContext();
    await closeSharedBrowser();
    const page = await ctx.newPage();
    await page.setContent('<p>pdf</p>');
    expect(b.isConnected()).toBe(true);
    await ctx.close();
  }, 60_000);

  it('an open handle context also keeps Chrome open', async () => {
    await new Promise((r) => setTimeout(r, 10_500)); // let the sharedBrowser() lease above run out
    const handle = await createBrowserHandle('https://example.com', {});
    const ctx = await handle.newContext();
    await closeSharedBrowser();
    expect(handle.browser.isConnected()).toBe(true);
    const page = await ctx.newPage();
    await page.setContent('<p>still here</p>');
    await ctx.close();
    for (let i = 0; i < 50 && handle.browser.isConnected(); i++) await new Promise((r) => setTimeout(r, 100));
    expect(handle.browser.isConnected()).toBe(false);
  }, 60_000);
});

describe('context guards', () => {
  let server: Server;
  let wsHits = 0;
  afterAll(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

  it('closes websockets to private addresses', async () => {
    server = createServer((_q, s) => { s.end('x'); });
    server.on('upgrade', (_req, socket) => { wsHits++; socket.destroy(); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as AddressInfo).port;
    const handle = await createBrowserHandle('https://example.com', {});
    const { page, context } = await handle.newPage();
    const outcome = await page.evaluate((u) => new Promise<string>((res) => {
      const ws = new WebSocket(u);
      ws.onopen = () => res('open');
      ws.onclose = (e) => res(`closed ${e.code}`);
      ws.onerror = () => res('error');
      setTimeout(() => res('timeout'), 5000);
    }), `ws://127.0.0.1:${port}/`);
    await context.close();
    expect(outcome).not.toBe('open');
    expect(wsHits).toBe(0);
  }, 30_000);

  it('blocks service workers on handle contexts', async () => {
    const handle = await createBrowserHandle('https://example.com', {});
    const context = await handle.newContext();
    expect(context.serviceWorkers().length).toBe(0);
    await context.close();
  }, 30_000);
});

describe('module stop signal (M3)', () => {
  it('aborts ctx.signal on timeout and closes the tabs the module left open', async () => {
    const browser = await createBrowserHandle('https://example.com', {});
    let seen: ScanContext | undefined;
    let opened = 0;
    let stoppedOpening = false;
    let leftOpen: import('playwright').BrowserContext | undefined;
    let leftClosed = false;
    const mod: CheckModule = {
      name: 'Slow',
      covers: [],
      timeoutMs: 6000,
      async run(ctx) {
        seen = ctx;
        const { context } = await ctx.browser.newPage();
        leftOpen = context;
        context.once('close', () => { leftClosed = true; });
        for (;;) {
          if (ctx.signal?.aborted) { stoppedOpening = true; return []; }
          const p = await ctx.browser.newPage().catch(() => null);
          if (!p) { stoppedOpening = true; return []; }
          opened++;
          await p.context.close();
          await new Promise((r) => setTimeout(r, 100));
        }
      },
    };
    const ctx = { browser, log: () => {} } as unknown as ScanContext;
    await expect(runModule(mod, ctx)).rejects.toThrow(/timed out/);
    expect(seen?.signal?.aborted).toBe(true);
    for (let i = 0; i < 50 && !stoppedOpening; i++) await new Promise((r) => setTimeout(r, 100));
    expect(stoppedOpening).toBe(true);
    expect(opened).toBeGreaterThan(0);
    for (let i = 0; i < 50 && !leftClosed; i++) await new Promise((r) => setTimeout(r, 100));
    expect(leftClosed).toBe(true);
    await expect(leftOpen!.newPage()).rejects.toThrow();
  }, 30_000);

  it('a finished module also closes what it forgot', async () => {
    const browser = await createBrowserHandle('https://example.com', {});
    let leftOpen: import('playwright').BrowserContext | undefined;
    const mod: CheckModule = {
      name: 'Forgetful', covers: [],
      async run(ctx) { leftOpen = (await ctx.browser.newPage()).context; return []; },
    };
    await runModule(mod, { browser, log: () => {} } as unknown as ScanContext);
    await new Promise((r) => setTimeout(r, 500));
    await expect(leftOpen!.newPage()).rejects.toThrow();
  }, 30_000);
});

/**
 * M7: browser contexts from the scan's handle abort non-GET requests unless
 * allowWrites is set (only the site-password unlock uses it). Needs a local
 * server, so private addresses are allowed in this file only.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

process.env.SITEPROOF_ALLOW_PRIVATE = '1';
const { closeSharedBrowser, createBrowserHandle } = await import('../src/core/browser.js');

let server: Server;
let origin = '';
const seen: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    if (req.url === '/form') {
      res.setHeader('content-type', 'text/html');
      res.end('<form method="post" action="/submit"><button aria-expanded="false">Menu</button></form>');
      return;
    }
    res.end('ok');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await closeSharedBrowser();
  await new Promise<void>((r) => server.close(() => r()));
});

describe('handle contexts block writes', () => {
  it('Enter on a button inside a form does not POST to the site', async () => {
    const handle = await createBrowserHandle(origin, {});
    const { page, context } = await handle.newPage();
    await page.goto(`${origin}/form`);
    await page.focus('button');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(800);
    const fetched = await page.evaluate(async (u) => fetch(u, { method: 'POST', body: 'x' }).then(() => 'sent', () => 'blocked'), `${origin}/api`);
    await context.close();
    expect(fetched).toBe('blocked');
    expect(seen.filter((s) => s.startsWith('POST'))).toEqual([]);
    expect(seen).toContain('GET /form');
  }, 30_000);

  it('allowWrites (password unlock) still POSTs', async () => {
    const handle = await createBrowserHandle(origin, {});
    const context = await handle.newContext({ allowWrites: true });
    const page = await context.newPage();
    await page.goto(`${origin}/form`);
    const r = await page.evaluate(async (u) => (await fetch(u, { method: 'POST', body: 'x' })).status, `${origin}/api`);
    await context.close();
    expect(r).toBe(200);
    expect(seen).toContain('POST /api');
  }, 30_000);
});

import type { Artifacts, BrowserHandle, PageKind, PageSnapshot } from './types.js';

/**
 * Loads one page in a fresh browser context and records what a visitor's
 * browser saw: rendered HTML, console errors, every request, load time and a
 * full-page screenshot at 1280 px.
 */
export async function capturePage(
  handle: BrowserHandle,
  url: string,
  kind: PageKind,
  artifacts: Artifacts,
  index: number,
): Promise<PageSnapshot> {
  // page capture = a normal visit: the page's own scripts may POST (GraphQL storefronts, carts). We never click or submit here.
  const { page, context } = await handle.newPage({ allowWrites: true });
  const consoleErrors: PageSnapshot['consoleErrors'] = [];
  const requests: PageSnapshot['requests'] = [];
  const byRequest = new Map<object, PageSnapshot['requests'][number]>();

  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push({ text: m.text().slice(0, 500), location: m.location()?.url });
  });
  page.on('pageerror', (e) => consoleErrors.push({ text: `Uncaught: ${e.message}`.slice(0, 500) }));
  page.on('request', (r) => {
    const entry = { url: r.url(), method: r.method(), resourceType: r.resourceType() };
    byRequest.set(r, entry);
    requests.push(entry);
  });
  page.on('requestfinished', async (r) => {
    const entry = byRequest.get(r);
    if (!entry) return;
    const res = await r.response().catch(() => null);
    (entry as PageSnapshot['requests'][number]).status = res?.status();
    const sizes = await r.sizes().catch(() => null);
    if (sizes) (entry as PageSnapshot['requests'][number]).bytes = sizes.responseBodySize + sizes.responseHeadersSize;
  });
  page.on('requestfailed', (r) => {
    const entry = byRequest.get(r);
    if (entry) (entry as PageSnapshot['requests'][number]).failure = r.failure()?.errorText ?? 'failed';
  });

  const started = Date.now();
  let status = 0;
  let headers: Record<string, string> = {};
  try {
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    status = res?.status() ?? 0;
    headers = (await res?.allHeaders()) ?? {};
    // wait for the load event, but don't sit out every slow tracker / ad script
    await page.waitForLoadState('load', { timeout: 20_000 }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 4_000 }).catch(() => {});
  } catch (e) {
    consoleErrors.push({ text: `Page didn't load: ${(e as Error).message.split('\n')[0]}` });
  }
  // the browser's own load time when it has one (not our waiting), else the time we waited
  const navLoad = await page.evaluate(() => {
    const n = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    return n && n.loadEventEnd > 0 ? Math.round(n.loadEventEnd) : 0;
  }).catch(() => 0);
  const loadMs = navLoad || Date.now() - started;

  let html = '';
  let title = '';
  let screenshot: string | undefined;
  try {
    html = await page.content();
    title = await page.title();
    const shot = await page.screenshot({ fullPage: true, type: 'jpeg', quality: 70, timeout: 20000 });
    screenshot = await artifacts.save(`page-${index}-desktop.jpg`, shot);
  } catch { /* page may have navigated away / crashed */ }

  const finalUrl = page.url();
  await context.close();
  return { url, finalUrl, kind, status, headers, html, title, consoleErrors, requests, loadMs, screenshot };
}

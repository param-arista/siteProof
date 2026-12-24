/**
 * Key-page discovery. STUB — owned by the detection agent.
 * Contract: returns up to `max` same-origin pages (home first) with a kind,
 * picked from the home page's links and the sitemap.
 */
import type { Detection, HttpClient, HttpResponse, PageKind } from './types.js';

export async function discoverPages(
  home: HttpResponse,
  _detection: Detection,
  _http: HttpClient,
  max: number,
): Promise<{ url: string; kind: PageKind }[]> {
  const origin = new URL(home.finalUrl).origin;
  const out: { url: string; kind: PageKind }[] = [{ url: home.finalUrl, kind: 'home' }];
  for (const m of home.body.matchAll(/href=["']([^"'#]+)["']/g)) {
    if (out.length >= max) break;
    try {
      const u = new URL(m[1], home.finalUrl);
      if (u.origin === origin && !out.some((p) => p.url === u.toString()) && !/\.(jpg|png|pdf|css|js)$/i.test(u.pathname)) {
        out.push({ url: u.toString(), kind: 'other' });
      }
    } catch { /* bad href */ }
  }
  return out;
}

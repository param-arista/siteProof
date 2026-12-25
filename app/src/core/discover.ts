/**
 * Key-page discovery: home first, then up to `max` same-origin key pages
 * picked from the home page's nav / header / footer / body links and the
 * sitemap (robots.txt Sitemap: lines, else /sitemap.xml; an index → its
 * first useful child). One page of each kind first, then the rest.
 */
import type { Detection, HttpClient, HttpResponse, PageKind, Platform } from './types.js';
import { capHtml, elementBlocks, removeComments, replaceBlocks, stripTags as stripMarkup } from './html-scan.js';

export interface Candidate {
  url: string;
  text: string;
  source: 'nav' | 'body' | 'sitemap';
}

const FILE_EXT = /\.(pdf|jpe?g|png|gif|webp|avif|svg|ico|bmp|tiff?|mp[34]|m4a|mov|avi|webm|wav|zip|rar|gz|tar|7z|docx?|xlsx?|pptx?|csv|txt|xml|json|rss|atom|css|js|mjs|map|woff2?|ttf|otf|eot|exe|dmg|apk)$/i;
const SKIP_PATH = /\/(log-?out|sign-?out|log-?in|sign-?in|sign-?up|register|account|my-account|customer|customers|user|wp-admin|wp-login\.php|admin|administrator|checkouts?|cart\/(add|change|clear|update)|wp-json|feed|xmlrpc\.php|cdn-cgi|search|wishlist|compare)(\/|$|\.)/i;
const SKIP_PARAMS = /^(add-to-cart|add_to_cart|replytocom|action|logout|redirect_to|s|q|search|sort|sort_by|orderby|filter|page|variant)$/i;

/** Normalised key for duplicate detection (no hash, no trailing slash). */
export function urlKey(u: string): string {
  try {
    const x = new URL(u);
    x.hash = '';
    let p = x.pathname.replace(/\/index\.html?$/i, '/');
    if (p.length > 1) p = p.replace(/\/+$/, '');
    return `${x.origin}${p}${x.search}`;
  } catch {
    return u;
  }
}

/** Should this link be loaded as a key page? */
export function acceptableUrl(raw: string, origin: string): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.origin !== origin) return false;
  if (!/^https?:$/.test(u.protocol)) return false;
  if (FILE_EXT.test(u.pathname)) return false;
  if (/\/checkout\/cart\/?$/i.test(u.pathname)) return true; // Magento cart
  if (SKIP_PATH.test(u.pathname)) return false;
  const params = [...u.searchParams.keys()];
  if (params.length > 1 || params.some((k) => SKIP_PARAMS.test(k))) return false;
  if (u.pathname.length > 200) return false;
  return true;
}

/** Page kind from the URL (platform-aware) and the link text. */
export function classifyUrl(raw: string, platform: Platform, text = '', source: Candidate['source'] = 'body'): PageKind {
  let path = '/';
  try { path = decodeURIComponent(new URL(raw).pathname).toLowerCase(); } catch { /* ignore */ }
  const t = text.toLowerCase().trim();

  if (/\/(cart|basket|bag|warenkorb|panier)\/?$|\/checkout\/cart\/?$/.test(path)) return 'cart';
  if (/\/(contact|contact-us|contactus|kontakt|contacto|contatti|get-in-touch|reach-us)(\/|$|\.html?)|\/pages\/contact/.test(path) || /^(contact( us)?|get in touch|kontakt)$/.test(t)) return 'contact';

  // product
  if (/\/collections\/[^/]+\/products\/[^/]+/.test(path)) return 'product';
  if (/\/products?\/[^/]+/.test(path) && !/\/products?\/?$/.test(path)) return 'product';
  if (/\/(p|item|items|dp)\/[^/]+/.test(path)) return 'product';
  if (platform === 'prestashop' && /\/\d+-[^/]+\.html$/.test(path)) return 'product';

  // category
  if (/\/collections(\/[^/]+)?\/?$/.test(path) && path !== '/collections/all/products') return 'category';
  if (/\/(product-category|product-categories|categories|catalog|c|shop-by|department)\/[^/]+/.test(path)) return 'category';
  if (/\/(shop|store|products|catalog|catalogue)\/?$/.test(path)) return 'category';
  if (platform === 'prestashop' && /\/\d+-[^/]+$/.test(path)) return 'category';

  // blog
  if (/\/(blog|blogs|news|articles?|posts?|journal|stories|insights|magazine|press)(\/|$)/.test(path)) return 'blog';
  if (/\/\d{4}\/\d{2}\//.test(path)) return 'blog';
  if ((platform === 'wordpress' || platform === 'woocommerce') && /\/(category|tag)\/[^/]+/.test(path)) return 'blog';
  if (/^(blog|news|journal|articles)$/.test(t)) return 'blog';

  // Magento / BigCommerce style .html or slug URLs: nav = category, elsewhere = product
  if (platform === 'magento' && /^\/[^/]+(\/[^/]+)*\.html$/.test(path)) return source === 'nav' ? 'category' : 'product';
  if (/^(shop|store|products|catalog|collections?)( all)?$/.test(t)) return 'category';
  return 'other';
}

function stripTags(s: string): string {
  return stripMarkup(s, ' ').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Links from the home page; links inside <nav>/<header>/<footer> are marked "nav". Pure. */
export function extractLinks(page: string, baseUrl: string): Candidate[] {
  // links written inside scripts / templates / code samples aren't real links.
  // Linear scans, not lazy regexes: a page of unclosed "<nav " / "<a>" made those quadratic.
  const noComments = removeComments(capHtml(page), ' ');
  const html = replaceBlocks(noComments, elementBlocks(noComments, ['script', 'style', 'template', 'textarea', 'pre', 'code']), () => ' ');
  // nav regions come in document order and don't overlap; so do the links
  const regions = elementBlocks(html, ['nav', 'header', 'footer'], { openTag: false });
  let r = 0;
  const inRegion = (i: number) => {
    while (r < regions.length && regions[r].end <= i) r++;
    return r < regions.length && i >= regions[r].start;
  };
  const out: Candidate[] = [];
  for (const b of elementBlocks(html, ['a'])) {
    const attrs = html.slice(b.start + 2, b.openEnd - 1);
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    const value = (href?.[1] ?? href?.[2] ?? href?.[3] ?? '').trim();
    if (!value || /[{}$<>`]/.test(value) || /^(#|mailto:|tel:|javascript:|sms:|whatsapp:)/i.test(value)) continue;
    if (/\brel=["'][^"']*nofollow/i.test(attrs) && /logout|cart\/add/i.test(value)) continue;
    let url: string;
    try { const u = new URL(value.replace(/&amp;/g, '&'), baseUrl); u.hash = ''; url = u.toString(); } catch { continue; }
    const label = /aria-label=["']([^"']+)["']/i.exec(attrs)?.[1] ?? stripTags(html.slice(b.openEnd, b.closeStart));
    out.push({ url, text: label.slice(0, 80), source: inRegion(b.start) ? 'nav' : 'body' });
  }
  return out;
}

/** <loc> values of a sitemap or sitemap index. Pure. */
export function parseSitemap(xml: string): { isIndex: boolean; locs: string[] } {
  const isIndex = /<sitemapindex\b/i.test(xml);
  // one \s* on each side of the optional CDATA markers: two adjacent \s* split a long whitespace run k² ways
  const locs = [...capHtml(xml).matchAll(/<loc>\s*(?:<!\[CDATA\[\s*)?([^<\]\s]+)\s*(?:\]\]>\s*)?<\/loc>/gi)].map((m) => m[1].replace(/&amp;/g, '&'));
  return { isIndex, locs };
}

/** Sitemap: lines in robots.txt. Pure. */
export function robotsSitemaps(robots: string): string[] {
  // leading blanks stay on the line: ^\s* crossed newlines, so every line of a blank run rescanned the rest
  return [...capHtml(robots).matchAll(/^[^\S\n\r\u2028\u2029]*sitemap\s*:\s*(\S+)/gim)].map((m) => m[1]);
}

/** Picks home + up to max-1 pages: one of each kind first, nav links preferred, then the rest. Pure. */
export function pickPages(
  homeUrl: string,
  candidates: Candidate[],
  platform: Platform,
  max: number,
): { url: string; kind: PageKind }[] {
  const origin = new URL(homeUrl).origin;
  const out: { url: string; kind: PageKind }[] = [{ url: homeUrl, kind: 'home' }];
  if (max <= 1) return out;
  const seen = new Set([urlKey(homeUrl), urlKey(origin + '/')]);
  const pool: { url: string; kind: PageKind; source: Candidate['source']; order: number }[] = [];
  candidates.forEach((c, order) => {
    if (!acceptableUrl(c.url, origin)) return;
    const k = urlKey(c.url);
    if (seen.has(k)) return;
    seen.add(k);
    pool.push({ url: c.url, kind: classifyUrl(c.url, platform, c.text, c.source), source: c.source, order });
  });
  const rank = (p: (typeof pool)[number]) => (p.source === 'nav' ? 0 : p.source === 'body' ? 1 : 2) * 100000 + p.order;
  // products are rarely in the nav: a body / sitemap product beats none
  pool.sort((a, b) => rank(a) - rank(b));

  const kinds: PageKind[] = ['category', 'product', 'blog', 'contact', 'cart'];
  const taken = new Set<string>();
  for (const kind of kinds) {
    if (out.length >= max) break;
    const p = pool.find((x) => x.kind === kind);
    if (p) { out.push({ url: p.url, kind: p.kind }); taken.add(p.url); }
  }
  // fill: "other" pages (about, services…) first, then second pages of each kind
  const rest = pool.filter((p) => !taken.has(p.url)).sort((a, b) => (a.kind === 'other' ? 0 : 1) - (b.kind === 'other' ? 0 : 1) || rank(a) - rank(b));
  for (const p of rest) {
    if (out.length >= max) break;
    if (p.kind === 'cart') continue; // one cart page is enough
    out.push({ url: p.url, kind: p.kind });
  }
  return out;
}

const SITEMAP_TIMEOUT = 8000;
const isXml = (r: HttpResponse) => r.status === 200 && /<(urlset|sitemapindex)\b/i.test(r.body);

/** Up to ~200 page URLs from the sitemap. Never throws. */
async function sitemapUrls(origin: string, http: HttpClient): Promise<string[]> {
  const opts = { timeoutMs: SITEMAP_TIMEOUT, maxBytes: 3_000_000 };
  const sameOrigin = (u: string) => { try { return new URL(u).origin === origin; } catch { return false; } };
  try {
    const robots = await http.get(`${origin}/robots.txt`, { timeoutMs: SITEMAP_TIMEOUT });
    const listed = robots.status === 200 ? robotsSitemaps(robots.body).filter(sameOrigin) : [];
    const tries = listed.length ? listed.slice(0, 2) : [`${origin}/sitemap.xml`, `${origin}/wp-sitemap.xml`, `${origin}/sitemap_index.xml`];
    for (const url of tries) {
      const res = await http.get(url, opts);
      if (!isXml(res)) continue;
      const map = parseSitemap(res.body);
      if (!map.isIndex) return map.locs.slice(0, 200);
      // index → fetch the most useful child (products / pages first), max 2
      const children = map.locs.filter(sameOrigin);
      const pref = (u: string) => (/product/i.test(u) ? 0 : /collection|categor|page/i.test(u) ? 1 : /post|blog|article/i.test(u) ? 2 : 3);
      const ordered = [children[0], ...[...children].sort((a, b) => pref(a) - pref(b))].filter(Boolean);
      const picked = [...new Set(ordered)].slice(0, 2);
      const out: string[] = [];
      for (const child of picked) {
        const c = await http.get(child, opts);
        if (isXml(c)) out.push(...parseSitemap(c.body).locs.slice(0, 150));
      }
      return out.slice(0, 300);
    }
  } catch { /* no sitemap */ }
  return [];
}

export async function discoverPages(
  home: HttpResponse,
  detection: Detection,
  http: HttpClient,
  max: number,
): Promise<{ url: string; kind: PageKind }[]> {
  const origin = new URL(home.finalUrl).origin;
  const links = extractLinks(home.body, home.finalUrl);
  // nav links first in candidate order
  const candidates: Candidate[] = [...links.filter((l) => l.source === 'nav'), ...links.filter((l) => l.source === 'body')];
  // the sitemap only matters when the home page didn't already give one of each kind
  const quick = pickPages(home.finalUrl, candidates, detection.platform, max);
  const kindsFound = new Set(quick.map((p) => p.kind));
  const needSitemap = quick.length < max || (detection.isStore && !kindsFound.has('product'));
  if (needSitemap && max > 1) {
    let timer: NodeJS.Timeout | undefined;
    const fromMap = await Promise.race([
      sitemapUrls(origin, http),
      new Promise<string[]>((r) => { timer = setTimeout(() => r([]), SITEMAP_TIMEOUT * 2); }),
    ]).finally(() => clearTimeout(timer));
    // a site scanned from a sub-folder (example.com/shop/) keeps to that folder
    const base = new URL(home.finalUrl).pathname.replace(/[^/]*$/, '');
    const inScope = (u: string) => base === '/' || new URL(u).pathname.startsWith(base);
    candidates.push(...fromMap.filter((u) => { try { return inScope(u); } catch { return false; } }).map((url) => ({ url, text: '', source: 'sitemap' as const })));
  }
  return pickPages(home.finalUrl, candidates, detection.platform, max);
}

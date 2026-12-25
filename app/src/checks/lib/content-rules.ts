/**
 * Pure rules for the content checks (FUN-01..07, FUN-13). No network, no
 * browser: everything here takes HTML / snapshot data and returns findings,
 * so it can be unit-tested (test/content-forms.test.ts).
 */
import { load } from 'cheerio';
import type { PageSnapshot } from '../../core/types.js';

export interface FoundLink {
  url: string; // absolute, no hash
  text: string;
  foundOn: string; // page URL
}

/** Links we never request: they change state or log the user out. */
const UNSAFE_LINK = /logout|log-out|signout|sign-out|add-to-cart|\/cart\/(add|clear|change|update)|[?&](action|delete|remove)=|customer_logout|unsubscribe/i;

/** Every http(s) link in a page, split into same-origin and external. */
export function extractLinks(html: string, pageUrl: string, origin: string): { internal: FoundLink[]; external: FoundLink[] } {
  const $ = load(html);
  const internal: FoundLink[] = [];
  const external: FoundLink[] = [];
  $('a[href], area[href]').each((_, el) => {
    const href = ($(el).attr('href') ?? '').trim();
    if (!href || href.startsWith('#') || /^(mailto|tel|javascript|data|sms|whatsapp|callto):/i.test(href)) return;
    let u: URL;
    try { u = new URL(href, pageUrl); } catch { return; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
    u.hash = '';
    const url = u.toString();
    if (UNSAFE_LINK.test(url)) return;
    const text = $(el).text().replace(/\s+/g, ' ').trim().slice(0, 80) || ($(el).attr('aria-label') ?? '').slice(0, 80);
    (u.origin === origin ? internal : external).push({ url, text, foundOn: pageUrl });
  });
  return { internal, external };
}

/** Dedupe links by URL (first page wins), keeping the list of pages each was seen on. */
export function dedupeLinks(links: FoundLink[], cap: number): (FoundLink & { pages: string[] })[] {
  const map = new Map<string, FoundLink & { pages: string[] }>();
  for (const l of links) {
    const e = map.get(l.url);
    if (e) { if (!e.pages.includes(l.foundOn)) e.pages.push(l.foundOn); continue; }
    if (map.size >= cap) continue;
    map.set(l.url, { ...l, pages: [l.foundOn] });
  }
  return [...map.values()];
}

export type LinkVerdict = 'ok' | 'broken' | 'blocked' | 'unknown';

/** Classifies an internal link's HTTP status. 0 = no response. */
export function internalVerdict(status: number): LinkVerdict {
  if (status >= 200 && status < 400) return 'ok';
  if (status === 401 || status === 429) return 'blocked';
  if (status >= 400 || status === 0) return 'broken';
  return 'unknown';
}

/** External links: sites that block bots (403/429/999…) or time out are a warning, never a fail. */
export function externalVerdict(status: number, error?: string): LinkVerdict {
  if (status >= 200 && status < 400) return 'ok';
  if (status === 0) {
    if (error && /ENOTFOUND|EAI_AGAIN|getaddrinfo|ECONNREFUSED|Couldn't find|certificate|CERT_/i.test(error)) return 'broken';
    return 'blocked';
  }
  if ([401, 403, 405, 406, 429, 451, 999].includes(status) || status === 503) return 'blocked';
  if (status >= 400) return 'broken';
  return 'unknown';
}

/** Network errors that only mean "the page was closed while this loaded" or an ad blocker. */
const IGNORED_FAILURE = /ERR_ABORTED|ERR_BLOCKED_BY_CLIENT|NS_BINDING_ABORTED|cancelled/i;
/** Bot-protection handshakes (Vercel checkpoint, Cloudflare challenge): not the site's own failures. */
const BOT_CHALLENGE = /\/\.well-known\/vercel\/security\/|\/cdn-cgi\/challenge-platform\//i;
const ASSET_TYPES = new Set(['image', 'stylesheet', 'script', 'font', 'media']);

export interface FailedRequest { url: string; resourceType: string; status?: number; failure?: string; pages: string[] }

function failedRequests(pages: PageSnapshot[], types: (t: string) => boolean): FailedRequest[] {
  const map = new Map<string, FailedRequest>();
  for (const p of pages) {
    for (const r of p.requests) {
      if (!types(r.resourceType)) continue;
      if (/^(data|blob|chrome-extension):/i.test(r.url) || BOT_CHALLENGE.test(r.url)) continue;
      const bad = (r.status !== undefined && r.status >= 400) || (r.failure !== undefined && !IGNORED_FAILURE.test(r.failure));
      if (!bad) continue;
      const e = map.get(r.url);
      const pageUrl = p.finalUrl || p.url;
      if (e) { if (!e.pages.includes(pageUrl)) e.pages.push(pageUrl); continue; }
      map.set(r.url, { url: r.url, resourceType: r.resourceType, status: r.status, failure: r.failure, pages: [pageUrl] });
    }
  }
  return [...map.values()];
}

/** FUN-03: images, CSS, JS, fonts and media that failed or returned ≥ 400. */
export function failedAssets(pages: PageSnapshot[]): FailedRequest[] {
  return failedRequests(pages, (t) => ASSET_TYPES.has(t));
}

/** FUN-05: XHR / fetch calls that failed or returned ≥ 400. */
export function failedXhr(pages: PageSnapshot[]): FailedRequest[] {
  return failedRequests(pages, (t) => t === 'xhr' || t === 'fetch');
}

export interface ConsoleGroup { text: string; count: number; pages: string[]; uncaught: boolean; firstParty: boolean; location?: string }

/**
 * FUN-04: groups console errors by their text (numbers and long ids
 * normalised). "Failed to load resource" lines are left out: they are the
 * failed requests FUN-03 / FUN-05 already report.
 */
export function groupConsoleErrors(pages: PageSnapshot[], origin: string): { groups: ConsoleGroup[]; resourceErrors: number } {
  const map = new Map<string, ConsoleGroup>();
  let resourceErrors = 0;
  for (const p of pages) {
    const pageUrl = p.finalUrl || p.url;
    for (const e of p.consoleErrors) {
      if (/^Page didn't load/.test(e.text)) continue;
      if (/Failed to load resource/i.test(e.text)) { resourceErrors++; continue; }
      const key = e.text.replace(/\d+/g, '#').replace(/\s+/g, ' ').slice(0, 200);
      const loc = e.location ?? '';
      const firstParty = !loc || loc.startsWith(origin);
      const g = map.get(key);
      if (g) {
        g.count++;
        if (!g.pages.includes(pageUrl)) g.pages.push(pageUrl);
        continue;
      }
      map.set(key, { text: e.text.slice(0, 300), count: 1, pages: [pageUrl], uncaught: e.text.startsWith('Uncaught'), firstParty, location: loc || undefined });
    }
  }
  return { groups: [...map.values()].sort((a, b) => b.count - a.count), resourceErrors };
}

/** Visible text of a page (scripts, styles, hidden elements removed). */
export function visibleText(html: string): string {
  const $ = load(html);
  $('script, style, noscript, template, svg, head, [hidden], [aria-hidden="true"]').remove();
  $('[style]').each((_, el) => {
    if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test($(el).attr('style') ?? '')) $(el).remove();
  });
  // Block elements → spaces so words from adjacent elements don't merge.
  $('p, div, li, td, th, h1, h2, h3, h4, h5, h6, br, section, article, footer, header').each((_, el) => { $(el).append(' '); });
  return ($('body').length ? $('body').text() : $.root().text()).replace(/\s+/g, ' ').trim();
}

const isWordChar = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
const isLocalChar = (c: number) => isWordChar(c) || c === 46 || c === 43 || c === 45; // [\w.+-]
const DEMO_LOCAL_WORDS = ['email', 'your', 'info', 'name', 'test']; // longest first: leftmost start wins

/**
 * Same result as DEMO_EMAIL.exec(text), in linear time. Both alternatives end
 * their local part right before an "@", so each "@" is checked once, walking
 * back over the run of [\w.+-] in front of it; the regex instead retried every
 * word boundary of a long "a.a.a…" run (quadratic).
 */
function findDemoEmail(text: string): { index: number; 0: string } | null {
  const exampleTail = /@example\.(com|org|net)\b/iy;
  const wordTail = /@(your)?(domain|email|website|company)\.(com|org|net)\b/iy;
  for (let at = text.indexOf('@'), floor = 0; at !== -1; floor = at + 1, at = text.indexOf('@', at + 1)) {
    let a = at;
    while (a > floor && isLocalChar(text.charCodeAt(a - 1))) a--;
    let best: { index: number; end: number } | null = null;
    exampleTail.lastIndex = at;
    const ex = exampleTail.exec(text);
    if (ex) {
      // \b[\w.+-]+ : the leftmost word boundary in the run
      for (let k = a; k < at; k++) {
        if (isWordChar(text.charCodeAt(k - 1)) !== isWordChar(text.charCodeAt(k))) { best = { index: k, end: at + ex[0].length }; break; }
      }
    }
    wordTail.lastIndex = at;
    const wt = wordTail.exec(text);
    if (wt) {
      for (const w of DEMO_LOCAL_WORDS) {
        const k = at - w.length;
        if (k < a || text.slice(k, at).toLowerCase() !== w || isWordChar(text.charCodeAt(k - 1))) continue;
        if (!best || k < best.index) best = { index: k, end: at + wt[0].length };
        break;
      }
    }
    if (best) return { index: best.index, 0: text.slice(best.index, best.end) };
  }
  return null;
}

/** Placeholder / demo phrases left over from themes, builders and page templates. `find` replaces `re.exec` where the regex is too slow on hostile text. */
export const PLACEHOLDER_PATTERNS: { label: string; re: RegExp; find?: (text: string) => { index: number; 0: string } | null }[] = [
  { label: 'Lorem ipsum', re: /\blorem ipsum\b|\bdolor sit amet\b|\bconsectetur adipiscing\b/i },
  { label: 'Sample product', re: /\bsample product\b/i },
  { label: 'Sample page', re: /\bsample page\b/i },
  { label: '"Hello world!" post', re: /\bhello world!/i },
  { label: '"Just another WordPress site"', re: /\bjust another wordpress site\b/i },
  { label: '"Add a Title"', re: /\badd a title\b/i },
  { label: '"I\'m a paragraph" (Wix)', re: /\bi['’]m a (paragraph|title)\b/i },
  { label: '"Your Site Title"', re: /\byour (site|website) title\b/i },
  { label: 'Demo email address', re: /\b[\w.+-]+@example\.(com|org|net)\b|\b(your|info|email|name|test)@(your)?(domain|email|website|company)\.(com|org|net)\b/i, find: findDemoEmail },
  { label: '"Your Company Name"', re: /\byour company name\b|\bcompany name here\b/i },
];

/** Demo / placeholder images (src or alt). */
const PLACEHOLDER_IMAGE = /via\.placeholder\.com|placehold\.(co|it)|dummyimage\.com|placekitten|picsum\.photos|woocommerce-placeholder|\/placeholder\.(png|jpe?g|svg|webp)|sample-image|demo-image/i;

export interface PlaceholderHit { label: string; snippet: string }

/** FUN-06: placeholder phrases in visible text plus demo images and demo mailto links. */
export function findPlaceholders(html: string): PlaceholderHit[] {
  const text = visibleText(html);
  const hits: PlaceholderHit[] = [];
  for (const p of PLACEHOLDER_PATTERNS) {
    const m = p.find ? p.find(text) : p.re.exec(text);
    if (m) {
      const start = Math.max(0, m.index - 40);
      hits.push({ label: p.label, snippet: (start > 0 ? '…' : '') + text.slice(start, m.index + m[0].length + 40).trim() + '…' });
    }
  }
  const $ = load(html);
  $('img').each((_, el) => {
    const src = $(el).attr('src') ?? $(el).attr('data-src') ?? '';
    if (PLACEHOLDER_IMAGE.test(src)) hits.push({ label: 'Demo / placeholder image', snippet: src.slice(0, 160) });
  });
  $('a[href^="mailto:"]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    if (/@example\.(com|org|net)/i.test(href) && !hits.some((h) => h.label === 'Demo email address')) hits.push({ label: 'Demo email address', snippet: href });
  });
  // One hit per label per page.
  return hits.filter((h, i) => h.label === 'Demo / placeholder image' ? hits.findIndex((x) => x.snippet === h.snippet) === i : hits.findIndex((x) => x.label === h.label) === i);
}

/** Text of the footer: <footer>, [role=contentinfo], or anything with "footer" in its id / class; else the end of the page. */
export function footerText(html: string): string {
  const $ = load(html);
  $('script, style, noscript, template').remove();
  let nodes = $('footer, [role="contentinfo"]');
  if (!nodes.length) nodes = $('[id*="footer" i], [class*="footer" i]');
  const t = nodes.length ? nodes.text() : '';
  if (t.trim()) return t.replace(/\s+/g, ' ').trim();
  const all = visibleText(html);
  return all.slice(-600);
}

/** Copyright years in a footer text. Returns the latest year next to a ©/copyright mark, or null. */
export function copyrightYear(text: string): { year: number; snippet: string } | null {
  const t = text.replace(/&copy;/gi, '©').replace(/\(c\)/gi, '©');
  const re = /(©|copyright)/gi;
  let best: { year: number; snippet: string } | null = null;
  for (let m = re.exec(t); m; m = re.exec(t)) {
    const window = t.slice(Math.max(0, m.index - 60), m.index + 80);
    const years = [...window.matchAll(/\b(19[89]\d|20\d\d)\b/g)].map((y) => Number(y[1]));
    if (!years.length) continue;
    const year = Math.max(...years);
    if (!best || year > best.year) best = { year, snippet: window.trim() };
  }
  return best;
}

/** Current year in UTC and IST: both are accepted around New Year. */
export function currentYears(now = new Date()): number[] {
  const utc = now.getUTCFullYear();
  const ist = new Date(now.getTime() + 5.5 * 3600_000).getUTCFullYear();
  return [...new Set([utc, ist])];
}

export type LegalKind = 'privacy' | 'terms' | 'refund' | 'shipping' | 'contact';

export const LEGAL_LABELS: Record<LegalKind, string> = {
  privacy: 'Privacy policy',
  terms: 'Terms and conditions',
  refund: 'Refund / returns policy',
  shipping: 'Shipping policy',
  contact: 'Contact page',
};

const LEGAL_RE: Record<LegalKind, RegExp> = {
  privacy: /privacy|datenschutz|confidentialit|privacidad/i,
  terms: /terms|conditions|\btos\b|nutzungsbedingungen|\bagb\b|legal-notice/i,
  refund: /refund|return|cancellation|widerruf/i,
  shipping: /shipping|delivery|versand/i,
  contact: /contact|get in touch|kontakt|reach us/i,
};

/** Classifies a link (text + URL path) as a legal / policy page. A link can match more than one ("Shipping & Returns"). */
export function legalKinds(text: string, url: string): LegalKind[] {
  let path = url;
  try { const u = new URL(url); path = u.pathname + u.search; } catch { /* keep */ }
  const hay = `${text} ${path}`;
  return (Object.keys(LEGAL_RE) as LegalKind[]).filter((k) => LEGAL_RE[k].test(hay));
}

/** First link found for each legal kind across all links. */
export function findLegalLinks(links: FoundLink[]): Partial<Record<LegalKind, FoundLink>> {
  const out: Partial<Record<LegalKind, FoundLink>> = {};
  for (const l of links) {
    for (const k of legalKinds(l.text, l.url)) if (!out[k]) out[k] = l;
  }
  return out;
}

/** Run fn over items with at most `limit` in flight. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

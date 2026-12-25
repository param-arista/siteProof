/**
 * Pure SEO helpers: read one page's HTML into the facts the SEO checks need,
 * and small rules over those facts. No network, no ScanContext — everything
 * here is covered by test/seo.test.ts.
 */
import * as cheerio from 'cheerio';
import { matchByGroup } from '../../core/html-scan.js';

export interface JsonLdBlock {
  raw: string;
  ok: boolean;
  error?: string;
  data?: unknown;
}

export interface PageSeo {
  url: string;
  title: string | null;
  titleCount: number;
  description: string | null;
  descriptionCount: number;
  h1: string[];
  /** Heading levels in document order (1–6) with their text. */
  headings: { level: number; text: string }[];
  /** Every <link rel=canonical href> value, as written. */
  canonicals: string[];
  /** content of <meta name=robots|googlebot>. */
  metaRobots: string[];
  hreflang: { lang: string; href: string }[];
  og: Record<string, string>;
  twitter: Record<string, string>;
  jsonLd: JsonLdBlock[];
  /** Microdata itemtypes (schema.org) found on the page. */
  microdataTypes: string[];
  images: { src: string; alt: string | null; decorative: boolean; tiny: boolean; snippet: string }[];
  lang: string | null;
  icons: { rel: string; href: string }[];
  /** Visible text of the main content (header/nav/footer/scripts removed). */
  mainText: string;
  wordCount: number;
  links: string[];
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

export function extractSeo(html: string, url: string): PageSeo {
  const $ = cheerio.load(html);
  const titles = $('head title, title').filter((_, el) => $(el).parents('svg').length === 0);
  const title = titles.length ? norm($(titles[0]).text()) : null;
  const descs = $('meta[name]').filter((_, el) => ($(el).attr('name') ?? '').toLowerCase() === 'description');
  const description = descs.length ? norm($(descs[0]).attr('content') ?? '') : null;

  const headings: PageSeo['headings'] = [];
  $('h1,h2,h3,h4,h5,h6').each((_, el) => {
    const $el = $(el);
    if ($el.attr('hidden') !== undefined || $el.attr('aria-hidden') === 'true') return;
    headings.push({ level: Number(el.tagName.slice(1)), text: norm($el.text()) });
  });

  const relHas = (el: Parameters<typeof $>[0], word: string) =>
    (($(el).attr('rel') ?? '').toLowerCase().split(/\s+/)).includes(word);

  const canonicals: string[] = [];
  const hreflang: PageSeo['hreflang'] = [];
  const icons: PageSeo['icons'] = [];
  $('link[rel]').each((_, el) => {
    const href = ($(el).attr('href') ?? '').trim();
    if (relHas(el, 'canonical')) canonicals.push(href);
    if (relHas(el, 'alternate') && $(el).attr('hreflang')) hreflang.push({ lang: ($(el).attr('hreflang') ?? '').trim(), href });
    const rel = ($(el).attr('rel') ?? '').toLowerCase();
    if (/(^|\s)(icon|apple-touch-icon|apple-touch-icon-precomposed|mask-icon)(\s|$)/.test(rel) && href) icons.push({ rel, href });
  });

  const metaRobots: string[] = [];
  const og: Record<string, string> = {};
  const twitter: Record<string, string> = {};
  $('meta').each((_, el) => {
    const name = ($(el).attr('name') ?? '').toLowerCase();
    const prop = ($(el).attr('property') ?? '').toLowerCase();
    const content = ($(el).attr('content') ?? '').trim();
    if (name === 'robots' || name === 'googlebot') metaRobots.push(content);
    if (prop.startsWith('og:') && !(prop in og)) og[prop] = content;
    const tw = name.startsWith('twitter:') ? name : prop.startsWith('twitter:') ? prop : '';
    if (tw && !(tw in twitter)) twitter[tw] = content;
  });

  const jsonLd: JsonLdBlock[] = [];
  $('script').each((_, el) => {
    if (($(el).attr('type') ?? '').toLowerCase().trim() !== 'application/ld+json') return;
    const raw = $(el).text().trim();
    if (!raw) return;
    try {
      jsonLd.push({ raw, ok: true, data: JSON.parse(raw) });
    } catch (e) {
      jsonLd.push({ raw, ok: false, error: (e as Error).message });
    }
  });

  const microdataTypes: string[] = [];
  $('[itemtype]').each((_, el) => {
    for (const t of ($(el).attr('itemtype') ?? '').split(/\s+/)) {
      const m = /schema\.org\/(\w+)/i.exec(t);
      if (m) microdataTypes.push(m[1]);
    }
  });

  const images: PageSeo['images'] = [];
  $('img, input[type=image]').each((_, el) => {
    const $el = $(el);
    const alt = $el.attr('alt');
    const w = Number($el.attr('width'));
    const h = Number($el.attr('height'));
    const src = $el.attr('src') ?? $el.attr('data-src') ?? '';
    const decorative =
      ['presentation', 'none'].includes(($el.attr('role') ?? '').toLowerCase()) ||
      $el.attr('aria-hidden') === 'true' ||
      $el.closest('[aria-hidden="true"]').length > 0;
    const tiny = (w > 0 && w <= 2 && h > 0 && h <= 2) || /^data:image\/gif/i.test(src);
    images.push({ src, alt: alt === undefined ? null : alt, decorative, tiny, snippet: ($.html(el) ?? '').slice(0, 200) });
  });

  const lang = $('html').attr('lang')?.trim() ?? null;

  const links: string[] = [];
  $('a[href]').each((_, el) => { links.push(($(el).attr('href') ?? '').trim()); });

  const $body = cheerio.load($('body').html() ?? '');
  $body('script,style,noscript,template,svg,header,nav,footer,iframe').remove();
  $body('p,div,li,td,th,h1,h2,h3,h4,h5,h6,br,section,article,a,span').after(' ');
  const mainText = norm(($body('main').length ? $body('main') : $body('body')).text());

  return {
    url,
    title,
    titleCount: titles.length,
    description,
    descriptionCount: descs.length,
    h1: headings.filter((h) => h.level === 1).map((h) => h.text),
    headings,
    canonicals,
    metaRobots,
    hreflang,
    og,
    twitter,
    jsonLd,
    microdataTypes,
    images,
    lang,
    icons,
    mainText,
    wordCount: mainText ? mainText.split(/\s+/).length : 0,
    links,
  };
}

// ---------- titles & descriptions ----------

export type LengthIssue = 'missing' | 'empty' | 'short' | 'long' | 'ok';

export function lengthIssue(text: string | null, min: number, max: number): LengthIssue {
  if (text === null) return 'missing';
  if (!text.trim()) return 'empty';
  const n = [...text].length;
  if (n < min) return 'short';
  if (n > max) return 'long';
  return 'ok';
}

/** Groups pages sharing the same (case/space-insensitive) text. Returns only groups of 2+. */
export function duplicateGroups(items: { url: string; text: string | null }[]): { text: string; urls: string[] }[] {
  const map = new Map<string, { text: string; urls: string[] }>();
  for (const it of items) {
    if (!it.text || !it.text.trim()) continue;
    const key = it.text.toLowerCase().replace(/\s+/g, ' ').trim();
    const g = map.get(key) ?? { text: it.text, urls: [] };
    if (!g.urls.includes(it.url)) g.urls.push(it.url);
    map.set(key, g);
  }
  return [...map.values()].filter((g) => g.urls.length > 1);
}

// ---------- headings ----------

/** Skipped levels, e.g. H2 followed by H4. The first heading may be any level. */
export function headingSkips(levels: number[]): { from: number; to: number; index: number }[] {
  const out: { from: number; to: number; index: number }[] = [];
  for (let i = 1; i < levels.length; i++) {
    if (levels[i] > levels[i - 1] + 1) out.push({ from: levels[i - 1], to: levels[i], index: i });
  }
  return out;
}

// ---------- robots directives ----------

/** True if a robots meta content / X-Robots-Tag value says noindex (incl. "none"), for all bots or Googlebot. */
export function saysNoindex(value: string | undefined | null): boolean {
  if (!value) return false;
  // X-Robots-Tag may be "googlebot: noindex, nofollow" or "otherbot: noindex"; several may be joined with ", " by fetch.
  const parts = value.split(/,(?=\s*[a-z-]+\s*:)/i);
  for (const p of parts) {
    const m = /^\s*([a-z][\w-]*)\s*:\s*(.*)$/i.exec(p);
    let directives = p;
    if (m && !/^(noindex|nofollow|none|all|index|follow|max-|noarchive|nosnippet|unavailable_after|noimageindex|notranslate)/i.test(m[1])) {
      const bot = m[1].toLowerCase();
      if (bot !== 'googlebot' && bot !== 'all') continue;
      directives = m[2];
    }
    if (directives.toLowerCase().split(/[\s,]+/).some((d) => d === 'noindex' || d === 'none')) return true;
  }
  return false;
}

/** Link header canonical, e.g. `<https://x/y>; rel="canonical"`. */
export function linkHeaderCanonical(link: string | undefined): string | null {
  if (!link) return null;
  for (const part of link.split(/,(?=\s*<)/)) {
    // same as /<([^>]+)>\s*;(.*)$/.exec(), without retrying every "<" of an unclosed run
    const m = matchByGroup(part.trim(), /</g, /<([^>]+)>\s*;(.*)$/, { needsStop: true, first: true })[0];
    if (m && /rel\s*=\s*"?canonical"?/i.test(m[2])) return m[1];
  }
  return null;
}

// ---------- URLs ----------

/** Compare URLs ignoring the hash and a trailing slash on the path. */
export function sameUrl(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    x.hash = ''; y.hash = '';
    const strip = (u: URL) => `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '') || '/'}${u.search}`;
    return strip(x) === strip(y);
  } catch {
    return a === b;
  }
}

export function isAbsoluteUrl(href: string): boolean {
  return /^https?:\/\//i.test(href);
}

export function resolveUrl(href: string, base: string): string | null {
  try { return new URL(href, base).toString(); } catch { return null; }
}

/** URL hygiene notes for SEO-15. */
export function urlHygiene(url: string): string[] {
  const out: string[] = [];
  let u: URL;
  try { u = new URL(url); } catch { return ['not a valid address']; }
  const path = decodeURIComponent(u.pathname);
  if (/[A-Z]/.test(path)) out.push('capital letters in the path');
  if (/_/.test(path)) out.push('underscores instead of hyphens');
  if (/\s|%20/.test(u.pathname) || /\s/.test(path)) out.push('spaces in the path');
  if (/\/\/+/.test(u.pathname)) out.push('double slashes');
  if (/;jsessionid=|phpsessid|[?&](sid|sessionid|session_id|jsessionid|osCsid|zenid)=/i.test(u.pathname + u.search)) out.push('session ID in the address');
  const params = [...u.searchParams.keys()];
  if (params.length >= 3) out.push(`${params.length} query parameters`);
  if (new Set(params).size !== params.length) out.push('repeated query parameter');
  if (path.length > 115) out.push(`long path (${path.length} characters)`);
  if (/\.(php|aspx?|jsp|cfm)$/i.test(path)) out.push('technology file extension in the address');
  return out;
}

// ---------- language codes ----------

const regionNames = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
const languageNames = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' });

/** Valid BCP 47-ish code for lang / hreflang: language[-Script][-REGION]. `x-default` only when allowed. */
export function validLangCode(code: string, allowXDefault = false): boolean {
  const c = code.trim();
  if (allowXDefault && c.toLowerCase() === 'x-default') return true;
  const m = /^([a-z]{2,3})(?:-([a-z]{4}))?(?:-([a-z]{2}|\d{3}))?$/i.exec(c);
  if (!m) return false;
  if (!languageNames.of(m[1].toLowerCase())) return false;
  if (m[3]) {
    const region = m[3].toUpperCase();
    if (region === 'UK' || region === 'EU') return false; // common mistakes (use GB); EU isn't a country for hreflang
    if (!/^\d{3}$/.test(region) && !regionNames.of(region)) return false;
  }
  return true;
}

/** Rough main script of a text: latin, cyrillic, greek, arabic, hebrew, devanagari, cjk, thai, other. */
export function dominantScript(text: string): string | null {
  const counts: Record<string, number> = {};
  const tests: [string, RegExp][] = [
    ['latin', /\p{Script=Latin}/u], ['cyrillic', /\p{Script=Cyrillic}/u], ['greek', /\p{Script=Greek}/u],
    ['arabic', /\p{Script=Arabic}/u], ['hebrew', /\p{Script=Hebrew}/u], ['devanagari', /\p{Script=Devanagari}/u],
    ['cjk', /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u], ['thai', /\p{Script=Thai}/u],
  ];
  let total = 0;
  for (const ch of text.slice(0, 5000)) {
    for (const [name, re] of tests) {
      if (re.test(ch)) { counts[name] = (counts[name] ?? 0) + 1; total++; break; }
    }
  }
  if (total < 40) return null;
  const [best, n] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return n / total >= 0.6 ? best : null;
}

const LANG_SCRIPT: Record<string, string> = {
  ru: 'cyrillic', uk: 'cyrillic', bg: 'cyrillic', sr: 'cyrillic', mk: 'cyrillic', be: 'cyrillic', kk: 'cyrillic',
  el: 'greek', ar: 'arabic', fa: 'arabic', ur: 'arabic', he: 'hebrew', iw: 'hebrew',
  hi: 'devanagari', mr: 'devanagari', ne: 'devanagari', sa: 'devanagari',
  zh: 'cjk', ja: 'cjk', ko: 'cjk', th: 'thai',
};

/** Does the declared lang plausibly match the text? null = can't tell. */
export function langMatchesText(lang: string, text: string): boolean | null {
  const script = dominantScript(text);
  if (!script) return null;
  const base = lang.toLowerCase().split('-')[0];
  const expected = LANG_SCRIPT[base] ?? 'latin';
  if (base === 'sr' || base === 'kk' || base === 'uz' || base === 'az') return null; // two scripts in use
  return expected === script;
}

// ---------- structured data ----------

/** Flattens JSON-LD (arrays, @graph, nested values) into a list of typed nodes. */
export function jsonLdNodes(data: unknown): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const seen = new Set<unknown>();
  const walk = (v: unknown, depth: number) => {
    if (depth > 8 || v === null || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    const o = v as Record<string, unknown>;
    if (o['@type'] !== undefined) out.push(o);
    for (const [k, x] of Object.entries(o)) if (k !== '@context') walk(x, depth + 1);
  };
  walk(data, 0);
  return out;
}

export function nodeTypes(node: Record<string, unknown>): string[] {
  const t = node['@type'];
  const list = Array.isArray(t) ? t : [t];
  return list.filter((x): x is string => typeof x === 'string').map((x) => x.replace(/^https?:\/\/schema\.org\//i, ''));
}

export function allTypes(blocks: JsonLdBlock[]): string[] {
  const types = new Set<string>();
  for (const b of blocks) if (b.ok) for (const n of jsonLdNodes(b.data)) for (const t of nodeTypes(n)) types.add(t);
  return [...types];
}

/** Organization and its common subtypes. */
export const ORG_TYPES = new Set([
  'Organization', 'Corporation', 'LocalBusiness', 'OnlineStore', 'OnlineBusiness', 'Store', 'NGO', 'EducationalOrganization',
  'MedicalOrganization', 'NewsMediaOrganization', 'SportsOrganization', 'GovernmentOrganization', 'Restaurant',
  'ProfessionalService', 'AutoDealer', 'ClothingStore', 'ElectronicsStore', 'FurnitureStore', 'JewelryStore', 'HomeGoodsStore',
  'Brand', 'Person',
]);
export const ARTICLE_TYPES = new Set(['Article', 'BlogPosting', 'NewsArticle', 'TechArticle', 'Report', 'ScholarlyArticle']);

export interface ProductSchemaCheck {
  found: boolean;
  source: 'json-ld' | 'microdata' | null;
  missing: string[];
  hasRating: boolean;
  name?: string;
}

const has = (v: unknown) => v !== undefined && v !== null && String(v).trim() !== '';

/** Checks Product schema in JSON-LD (or microdata as fallback) for price, priceCurrency, availability. */
export function checkProductSchema(page: Pick<PageSeo, 'jsonLd' | 'microdataTypes'>, html?: string): ProductSchemaCheck {
  const products: Record<string, unknown>[] = [];
  for (const b of page.jsonLd) if (b.ok) for (const n of jsonLdNodes(b.data)) if (nodeTypes(n).some((t) => t === 'Product' || t === 'ProductGroup')) products.push(n);
  if (products.length) {
    let best: ProductSchemaCheck | null = null;
    for (const p of products) {
      const missing: string[] = [];
      let offers = p.offers;
      if (!offers && Array.isArray(p.hasVariant)) offers = (p.hasVariant as Record<string, unknown>[]).map((v) => v?.offers).filter(Boolean);
      const offerList = (Array.isArray(offers) ? offers.flat() : offers ? [offers] : []) as Record<string, unknown>[];
      if (!offerList.length) missing.push('offers');
      else {
        const any = (fn: (o: Record<string, unknown>) => boolean) => offerList.some((o) => o && typeof o === 'object' && fn(o));
        const spec = (o: Record<string, unknown>) => (o.priceSpecification ?? {}) as Record<string, unknown>;
        if (!any((o) => has(o.price) || has(o.lowPrice) || has(spec(o).price))) missing.push('price');
        if (!any((o) => has(o.priceCurrency) || has(spec(o).priceCurrency))) missing.push('priceCurrency');
        if (!any((o) => has(o.availability))) missing.push('availability');
      }
      const r: ProductSchemaCheck = {
        found: true, source: 'json-ld', missing, hasRating: !!(p.aggregateRating || p.review),
        name: typeof p.name === 'string' ? p.name : undefined,
      };
      if (!best || r.missing.length < best.missing.length) best = r;
    }
    return best!;
  }
  if (page.microdataTypes.includes('Product') && html) {
    const $ = cheerio.load(html);
    const scope = $('[itemtype*="schema.org/Product"]').first();
    const prop = (n: string) => scope.find(`[itemprop="${n}"]`).length > 0;
    const missing: string[] = [];
    if (!prop('offers')) missing.push('offers');
    if (!prop('price') && !prop('lowPrice')) missing.push('price');
    if (!prop('priceCurrency')) missing.push('priceCurrency');
    if (!prop('availability')) missing.push('availability');
    return { found: true, source: 'microdata', missing, hasRating: prop('aggregateRating') || prop('review') };
  }
  return { found: false, source: null, missing: ['Product'], hasRating: false };
}

// ---------- duplicates / thin ----------

function shingles(text: string, size = 5): Set<string> {
  const words = text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i + size <= words.length; i++) out.add(words.slice(i, i + size).join(' '));
  if (!out.size && words.length) out.add(words.join(' '));
  return out;
}

/** Jaccard similarity of 5-word shingles (0–1). */
export function textSimilarity(a: string, b: string): number {
  const x = shingles(a);
  const y = shingles(b);
  if (!x.size || !y.size) return 0;
  let inter = 0;
  for (const s of x) if (y.has(s)) inter++;
  return inter / (x.size + y.size - inter);
}

/** Similarity of two titles (word Jaccard) after dropping a shared " | Site name" segment. */
export function titleSimilarity(a: string, b: string): number {
  const segs = (s: string) => s.split(/\s+[|\-–—·:]\s+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  let x = segs(a);
  let y = segs(b);
  if (x.length > 1 && y.length > 1 && x[x.length - 1] === y[y.length - 1]) { x = x.slice(0, -1); y = y.slice(0, -1); }
  if (x.length > 1 && y.length > 1 && x[0] === y[0]) { x = x.slice(1); y = y.slice(1); }
  const words = (l: string[]) => new Set(l.join(' ').split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  const sx = words(x);
  const sy = words(y);
  let inter = 0;
  for (const w of sx) if (sy.has(w)) inter++;
  const union = sx.size + sy.size - inter;
  return union ? inter / union : 1;
}

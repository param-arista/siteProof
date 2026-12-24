/**
 * "How to fix" guidance for every failed / needs-attention result: WHAT to change
 * (plain steps + suggested code with the site's real values), and WHERE (theme file,
 * line in the page source, admin screen, server config).
 *
 * Pure: works only on data the scan already collected (rendered page HTML, the raw
 * served home page, evidence, detection). No network. Never invents a line number:
 * a line is only given when the text was actually found in the HTML we hold, and a
 * file that is a best guess says "likely" in its note.
 */
import { load, type CheerioAPI } from 'cheerio';
import type { Detection, Evidence, FixHint, FixWhere, FullResult, HttpResponse, PageSnapshot } from './types.js';

export interface FixContext {
  detection: Detection;
  /** Browser-rendered pages (home first). */
  pages: Pick<PageSnapshot, 'url' | 'finalUrl' | 'html'>[];
  /** Home page as served (raw HTML, headers). */
  home?: Pick<HttpResponse, 'url' | 'finalUrl' | 'body' | 'headers'>;
  /** Clock for dates in suggestions (tests pass a fixed one). */
  now?: Date;
}

type Code = NonNullable<FixHint['code']>;
type Lang = Code['lang'];

// ---------- small text helpers ----------

export function pathOf(url: string | undefined): string {
  if (!url) return '/';
  try { const u = new URL(url); return (u.pathname + u.search) || '/'; } catch { return url; }
}

function normUrl(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    let s = `${u.protocol}//${u.host.toLowerCase()}${u.pathname}${u.search}`;
    if (s.endsWith('/') && u.pathname !== '/') s = s.slice(0, -1);
    return s;
  } catch { return url; }
}

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const q = (s: string) => s.replace(/"/g, '&quot;');
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Cut at a word boundary so the result is at most `max` characters. */
export function cutWords(s: string, max: number): string {
  const t = squash(s);
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  const sp = cut.lastIndexOf(' ');
  return (sp > max * 0.5 ? cut.slice(0, sp) : t.slice(0, max)).replace(/[\s,;:–|-]+$/, '');
}

function titleCase(s: string): string {
  if (s !== s.toUpperCase() || !/[A-Z]/.test(s)) return s;
  return s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

function lineOf(html: string, idx: number): number {
  let n = 1;
  for (let i = html.indexOf('\n'); i !== -1 && i < idx; i = html.indexOf('\n', i + 1)) n++;
  return n;
}

function attrOf(tag: string | undefined, name: string): string | undefined {
  if (!tag) return undefined;
  const m = new RegExp(`\\s${escRe(name)}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
}

const openTag = (snippet: string) => (snippet.trim().startsWith('<') ? snippet.trim().slice(0, snippet.indexOf('>') + 1 || undefined) : '');

/** Last simple part of a CSS selector, without :nth-* — a readable rule target. */
export function cssTarget(selector?: string, snippet?: string): string {
  const cls = attrOf(openTag(snippet ?? ''), 'class')?.split(/\s+/).filter(Boolean)[0];
  if (cls) return `.${cls}`;
  if (!selector) return '.your-element';
  const clean = (c: string) => c.replace(/:nth-(child|of-type)\([^)]*\)/g, '').replace(/>>.*$/, '').trim();
  const parts = selector.split(/\s*[>+~]\s*|\s+/).filter(Boolean).map(clean).filter(Boolean);
  const last = parts.pop() ?? clean(selector);
  const named = (c: string) => /[.#[]/.test(c) || /^[a-z]+-[a-z-]+/.test(c);
  if (named(last)) {
    if (last.startsWith('#') || last.startsWith('[')) return last;
    const first = /\.([\w-]+)/.exec(last)?.[1];
    return first ? `.${first}` : last;
  }
  // bare tag ("button"): qualify it with the nearest named ancestor
  for (let i = parts.length - 1; i >= 0; i--) {
    if (!named(parts[i])) continue;
    const c = /\.([\w-]+)/.exec(parts[i])?.[1];
    return `${c && !parts[i].startsWith('#') ? `.${c}` : parts[i]} ${last}`;
  }
  return last;
}

// ---------- colour contrast ----------

type RGB = [number, number, number];
export function parseHex(hex: string): RGB | null {
  let h = hex.trim().replace(/^#/, '');
  if (h.length === 3 || h.length === 4) h = h.slice(0, 3).split('').map((c) => c + c).join('');
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(h)) return null;
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
const toHex = (c: RGB) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
function luminance([r, g, b]: RGB): number {
  const f = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
export function contrastRatio(a: RGB, b: RGB): number {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

/**
 * The colour closest to `fg` (same hue, mixed toward black or white) that reaches
 * `target` contrast on `bg`. Returns null when the colours can't be read.
 */
export function passingColour(fgHex: string, bgHex: string, target = 4.5): { hex: string; ratio: number } | null {
  const fg = parseHex(fgHex), bg = parseHex(bgHex);
  if (!fg || !bg) return null;
  if (contrastRatio(fg, bg) >= target) return { hex: toHex(fg), ratio: +contrastRatio(fg, bg).toFixed(2) };
  const towards: RGB = luminance(bg) > 0.4 ? [0, 0, 0] : [255, 255, 255];
  for (let t = 0.01; t <= 1.0001; t += 0.01) {
    const c: RGB = [0, 1, 2].map((i) => fg[i] + (towards[i] - fg[i]) * t) as RGB;
    const rounded = parseHex(toHex(c))!;
    const ratio = contrastRatio(rounded, bg);
    if (ratio >= target + 0.05) return { hex: toHex(rounded), ratio: +ratio.toFixed(2) };
  }
  return null;
}

// ---------- the HTML we hold, with locations ----------

interface Doc { url: string; html: string; served: boolean; $?: CheerioAPI }
interface Located { doc: Doc; line: number; el?: any; ambiguous?: number }

class Sources {
  private cache = new Map<string, Doc[]>();
  /** Facts other results already recorded (used when we hold no HTML for a page). */
  known = { titles: new Map<string, string>(), descs: new Map<string, string>(), text: '' };
  key = normUrl;
  constructor(private ctx: FixContext) {}

  /** Served HTML first (home page only), then the rendered DOM. */
  docs(url?: string): Doc[] {
    const key = url ? normUrl(url) : normUrl(this.ctx.home?.finalUrl ?? this.ctx.pages[0]?.url ?? '');
    const hit = this.cache.get(key);
    if (hit) return hit;
    const out: Doc[] = [];
    const h = this.ctx.home;
    const isHome = !url || (h && [h.url, h.finalUrl].some((u) => u && normUrl(u) === key));
    if (isHome && h?.body && /<html|<head|<body/i.test(h.body)) out.push({ url: h.finalUrl || h.url, html: h.body, served: true });
    const p = this.ctx.pages.find((x) => normUrl(x.finalUrl || x.url) === key || normUrl(x.url) === key)
      ?? (isHome ? this.ctx.pages[0] : undefined);
    if (p?.html) out.push({ url: p.finalUrl || p.url, html: p.html, served: false });
    this.cache.set(key, out);
    return out;
  }

  all(): Doc[] {
    const urls = [this.ctx.home?.finalUrl, ...this.ctx.pages.map((p) => p.finalUrl || p.url)].filter(Boolean) as string[];
    const seen = new Set<Doc>();
    for (const u of urls) for (const d of this.docs(u)) seen.add(d);
    return [...seen];
  }

  $(doc: Doc): CheerioAPI {
    if (!doc.$) doc.$ = load(doc.html, { sourceCodeLocationInfo: true } as Parameters<typeof load>[1]);
    return doc.$;
  }

  private elementAt(doc: Doc, offset: number): any {
    const $ = this.$(doc);
    let best: any;
    $.root().find('*').each((_, el: any) => {
      const loc = el.sourceCodeLocation;
      if (loc && loc.startOffset <= offset && offset < loc.endOffset && (!best || loc.startOffset >= best.sourceCodeLocation.startOffset)) best = el;
    });
    return best;
  }

  /** Index of the first place `needle` (or a URL variant of it) appears. */
  static find(html: string, needle: string): number {
    if (!needle || needle.length < 3) return -1;
    const tries = [needle, needle.replace(/&/g, '&amp;')];
    if (/^(https?:)?\/\//i.test(needle)) {
      try {
        const u = new URL(needle, 'https://x.invalid');
        tries.push(`//${u.host}${u.pathname}${u.search}`, `${u.pathname}${u.search}`.replace(/&/g, '&amp;'), `${u.pathname}${u.search}`);
        if (u.pathname.length > 8) tries.push(u.pathname);
      } catch { /* not a URL */ }
    }
    for (const t of tries) {
      const i = html.indexOf(t);
      if (i !== -1) return i;
    }
    return -1;
  }

  /** Find an evidence item's element / text in the HTML of its page. */
  locate(ev: Pick<Evidence, 'url' | 'selector' | 'snippet'>, extra?: string): Located | null {
    for (const doc of this.docs(ev.url)) {
      const sel = ev.selector;
      if (sel && !sel.includes('>>')) {
        try {
          const $ = this.$(doc);
          const found = $(sel).toArray() as any[];
          if (found.length) {
            const tag = openTag(ev.snippet ?? '');
            const pick = (tag && found.find((e) => $.html(e).startsWith(tag.slice(0, 30)))) || found[0];
            if (pick?.sourceCodeLocation) return { doc, line: pick.sourceCodeLocation.startLine, el: pick, ambiguous: found.length > 1 && !(tag && pick !== found[0]) ? found.length : undefined };
          }
        } catch { /* selector cheerio can't read */ }
      }
      const needles: string[] = [];
      const snip = ev.snippet?.trim() ?? '';
      if (snip.startsWith('<')) {
        const t = openTag(snip);
        needles.push(t);
        for (const a of ['id', 'src', 'href', 'name', 'class']) {
          const v = attrOf(t, a);
          if (v && v.length > 2) needles.push(`${a}="${v}"`, `${a}='${v}'`);
        }
      } else if (snip && !snip.includes(' | ') && snip.length <= 300) needles.push(snip);
      if (extra) needles.push(extra);
      for (const n of needles) {
        const i = Sources.find(doc.html, n);
        if (i === -1) continue;
        return { doc, line: lineOf(doc.html, i), el: this.elementAt(doc, i) };
      }
    }
    return null;
  }

  /** Every line in a page where `needle` appears (max `limit`). */
  linesOf(url: string | undefined, needle: string | RegExp, limit = 8): { doc: Doc; lines: number[] } | null {
    for (const doc of this.docs(url)) {
      const lines: number[] = [];
      const re = typeof needle === 'string' ? new RegExp(escRe(needle), 'g') : new RegExp(needle.source, needle.flags.includes('g') ? needle.flags : needle.flags + 'g');
      let m: RegExpExecArray | null;
      while ((m = re.exec(doc.html)) && lines.length < limit) {
        lines.push(lineOf(doc.html, m.index));
        if (m[0] === '') re.lastIndex++;
      }
      if (lines.length) return { doc, lines };
    }
    return null;
  }
}

// ---------- WHERE: platform knowledge ----------

const SHOPIFY_MAIN_SECTION: Record<string, string> = {
  products: 'main-product', collections: 'main-collection-product-grid', pages: 'main-page', blogs: 'main-article',
  cart: 'main-cart-items', search: 'main-search', account: 'main-account',
};
function shopifyTemplate(url: string | undefined): string {
  const seg = pathOf(url).split('?')[0].split('/').filter(Boolean);
  if (!seg.length) return 'templates/index.json';
  const map: Record<string, string> = { products: 'product', collections: 'collection', pages: 'page', blogs: seg.length > 2 ? 'article' : 'blog', cart: 'cart', search: 'search' };
  const t = map[seg[0]];
  if (!t) return 'templates/<page type>.json';
  return t === 'page' ? 'templates/page.json (or the page’s own template, e.g. page.<name>.json)' : `templates/${t}.json`;
}

/** Shopify section key → most likely section file name ("wndr_drop_details_4pALK7" → "wndr-drop-details"). */
export function sectionTypeFromKey(key: string, url?: string): { type: string; sure: boolean } {
  if (key === 'main') {
    const seg = pathOf(url).split('/').filter(Boolean)[0] ?? '';
    return { type: SHOPIFY_MAIN_SECTION[seg] ?? 'main', sure: false };
  }
  let k = key;
  const suf = /_([A-Za-z0-9]{6})$/.exec(k);
  if (suf && /[0-9A-Z]/.test(suf[1]) && k.length > 7) k = k.slice(0, -7);
  if (/^\d{6,}[a-z0-9]*$/i.test(k)) return { type: '', sure: false };
  return { type: k.replace(/_/g, '-'), sure: false };
}

function shopifySectionWhere($: CheerioAPI, el: any, url?: string): FixWhere[] {
  const node = $(el);
  const wrap = node.closest('[id^="shopify-section-"]');
  const typed = node.closest('[data-section-type]').attr('data-section-type');
  const out: FixWhere[] = [];
  const id = wrap.attr('id')?.replace(/^shopify-section-/, '');
  if (!id && !typed) return out;
  let key = id ?? '';
  let json = '';
  const tm = /^template--\d+__(.+)$/.exec(key);
  const gm = /^sections--\d+__(.+)$/.exec(key);
  if (tm) { key = tm[1]; json = shopifyTemplate(url); }
  else if (gm) {
    key = gm[1];
    const group = /shopify-section-group-([a-z0-9_-]+)/i.exec(wrap.attr('class') ?? '')?.[1];
    json = group ? `sections/${group}.json` : 'sections/header-group.json or sections/footer-group.json';
  }
  if (typed) {
    out.push({ label: 'Theme section file', file: `sections/${typed}.liquid`, note: `From data-section-type="${typed}" on the section.` });
  } else if (!tm && !gm && key) {
    out.push({ label: 'Theme section file', file: `sections/${key}.liquid`, note: `Static section id "shopify-section-${key}".` });
  } else {
    const guess = sectionTypeFromKey(key, url);
    if (guess.type) out.push({ label: 'Theme section file', file: `sections/${guess.type}.liquid`, note: `likely — the section's key is "${key}"; its real file is the "type" of "${key}" in ${json}.` });
  }
  if (json && key) out.push({ label: 'Section settings', file: json.split(' ')[0], note: `Key "${key}"${json.includes(' ') ? ` (${json.slice(json.indexOf(' ') + 1)})` : ''}. Text and colours set in the theme editor live here.` });
  return out;
}

function themeName(ctx: FixContext): string {
  const t = ctx.detection.theme ?? '';
  return t.split(' (with')[0].trim() || '<your-theme>';
}

/** File / owner of an asset, from its URL. */
export function assetWhere(url: string, ctx: FixContext): FixWhere | null {
  let u: URL;
  try { u = new URL(url, ctx.home?.finalUrl ?? 'https://x.invalid'); } catch { return null; }
  const p = u.pathname;
  const homeHost = (() => { try { return new URL(ctx.home?.finalUrl ?? ctx.pages[0]?.url ?? '').host; } catch { return ''; } })();
  let m: RegExpExecArray | null;
  if ((m = /\/t\/\d+\/assets\/([^/?#]+)$/.exec(p))) return { label: 'Theme file', file: `assets/${decodeURIComponent(m[1])}`, url: u.href };
  if (/\/t\/\d+\/compiled_assets\//.test(p)) return { label: 'Theme code', file: '{% stylesheet %} / {% javascript %} tags in sections/ and snippets/', url: u.href, note: 'Shopify bundles those tags into compiled_assets/; edit the section or snippet that has the rule.' };
  if (p.startsWith('/cdn/shopifycloud/') || u.host === 'cdn.shopify.com' && p.startsWith('/shopifycloud/')) return { label: 'Shopify’s own file', url: u.href, note: 'Added by Shopify (checkout, wallets, analytics); it can’t be edited. Turn off the feature in the theme editor if you don’t use it (e.g. dynamic checkout buttons).' };
  if (/\/extensions\//.test(p) && /shopify/.test(u.host + p)) return { label: 'Shopify app file', url: u.href, note: 'Comes from a theme app extension: turn the app block / embed off in the theme editor, or ask the app vendor.' };
  if (/\/(cdn\/shop|s\/files\/[^/]+\/[^/]+\/[^/]+)\/(files|products|collections)\//.test(p)) return { label: 'Uploaded image', url: u.href, note: 'Uploaded in Shopify admin (Content → Files, or the product / section image). Replace it there with a smaller version.' };
  if ((m = /\/wp-content\/themes\/([^/]+)\/(.+)$/.exec(p))) return { label: 'Theme file', file: `wp-content/themes/${m[1]}/${m[2]}`, url: u.href };
  if ((m = /\/wp-content\/plugins\/([^/]+)\//.exec(p))) return { label: 'WordPress plugin', file: `wp-content/plugins/${m[1]}/`, url: u.href, note: `Loaded by the "${m[1]}" plugin: change it in that plugin's settings (or replace the plugin), not by editing its files.` };
  if (p.includes('/wp-includes/')) return { label: 'WordPress core file', url: u.href, note: 'Part of WordPress itself: don’t edit it; keep WordPress updated.' };
  if ((m = /\/static\/(?:version\d+\/)?frontend\/([^/]+)\/([^/]+)\/[^/]+\/(.+)$/.exec(p))) {
    const mod = /^([A-Z][A-Za-z0-9]+_[A-Z][A-Za-z0-9]+)\/(.+)$/.exec(m[3]);
    return { label: 'Theme file', file: mod ? `app/design/frontend/${m[1]}/${m[2]}/${mod[1]}/web/${mod[2]}` : `app/design/frontend/${m[1]}/${m[2]}/web/${m[3]}`, url: u.href, note: 'likely — or the module’s own view/frontend/web folder if the theme doesn’t override it.' };
  }
  if ((m = /\/((?:sites\/[^/]+\/)?(?:themes|modules)\/(?:contrib\/|custom\/)?[^/]+)\/(.+)$/.exec(p)) && ['drupal'].includes(ctx.detection.platform)) return { label: 'Drupal file', file: `${m[1]}/${m[2]}`, url: u.href };
  if (homeHost && u.host !== homeHost && !u.host.endsWith(`.${homeHost.replace(/^www\./, '')}`)) {
    return { label: `Outside service: ${u.host}`, url: u.href, note: 'Loaded from another company’s server, usually by an app, plugin or tag manager. Change it in that tool, or remove it if unused.' };
  }
  return null;
}

/** Admin screen / template for <head> fields, per platform. */
function headWhere(ctx: FixContext, url: string | undefined, field: 'title' | 'description' | 'canonical' | 'og' | 'lang' | 'viewport' | 'robots' | 'icon' | 'schema' | 'head'): FixWhere[] {
  const d = ctx.detection;
  const path = pathOf(url);
  const seg = path.split('?')[0].split('/').filter(Boolean);
  const out: FixWhere[] = [];
  const seoField = field === 'title' || field === 'description';
  const words = field === 'title' ? 'Page title' : 'Meta description';
  switch (d.platform) {
    case 'shopify': {
      if (seoField) {
        const screen = !seg.length ? 'Online Store → Preferences → Homepage title / Homepage meta description'
          : seg[0] === 'products' ? `Products → open “${seg[1] ?? 'the product'}” → Search engine listing → Edit → ${words}`
          : seg[0] === 'collections' ? `Products → Collections → open “${seg[1] ?? 'the collection'}” → Search engine listing → Edit → ${words}`
          : seg[0] === 'pages' ? `Online Store → Pages → open “${seg[1] ?? 'the page'}” → Search engine listing → Edit → ${words}`
          : seg[0] === 'blogs' ? `Content → Blog posts → open the post → Search engine listing → Edit → ${words}`
          : `The page’s Search engine listing in Shopify admin → ${words}`;
        out.push({ label: 'Shopify admin', url, note: screen });
      }
      if (field === 'og') out.push({ label: 'Theme file', file: 'snippets/meta-tags.liquid', note: 'likely — Dawn-based themes print the Open Graph tags here; otherwise in layout/theme.liquid. The image comes from Online Store → Preferences → Social sharing image.' });
      else if (field === 'icon') out.push({ label: 'Theme editor', note: 'Online Store → Themes → Customize → Theme settings → Logo → Favicon image (32 × 32 px or larger PNG).' });
      else out.push({ label: 'Theme file', file: 'layout/theme.liquid', note: seoField ? 'The <head> of the theme: only change this if the admin field above doesn’t show up on the page.' : 'Inside <head> … </head>.' });
      break;
    }
    case 'wordpress': case 'woocommerce': {
      const yoast = d.plugins.some((p) => /wordpress-seo|yoast/i.test(p));
      const rank = d.plugins.some((p) => /rank-?math|seo-by-rank-math/i.test(p));
      if (seoField || field === 'og' || field === 'canonical' || field === 'schema' || field === 'robots') {
        if (yoast) out.push({ label: 'Yoast SEO', url, note: `Edit the page in WordPress → Yoast SEO box below the editor → ${field === 'og' ? 'Social tab' : field === 'robots' ? 'Advanced → Allow search engines to show this page' : seoField ? (field === 'title' ? 'SEO title' : 'Meta description') : 'Advanced'}.` });
        else if (rank) out.push({ label: 'Rank Math', url, note: `Edit the page in WordPress → Rank Math panel → ${field === 'og' ? 'Social' : field === 'robots' ? 'Advanced → Robots meta' : 'Edit snippet'}.` });
        else out.push({ label: 'WordPress', url, note: 'No SEO plugin detected. Install Yoast SEO or Rank Math and fill in the SEO fields per page; or print the tag in the theme’s header.php.' });
      }
      if (field === 'icon') out.push({ label: 'WordPress admin', note: 'Appearance → Customize → Site Identity → Site Icon.' });
      if (field === 'robots') out.push({ label: 'WordPress admin', note: 'Settings → Reading → untick “Discourage search engines from indexing this site”.' });
      out.push({ label: 'Theme file', file: `wp-content/themes/${themeName(ctx)}/header.php`, note: 'Inside <head>; tags from plugins are added by wp_head().' });
      break;
    }
    case 'magento':
      if (seoField) out.push({ label: 'Magento admin', url, note: 'Catalog → Products / Categories (or Content → Pages) → open it → Search Engine Optimization → Meta Title / Meta Description.' });
      out.push({ label: 'Magento admin', note: 'Content → Design → Configuration → (store view) → HTML Head — default title, description, scripts in <head>, favicon.' });
      out.push({ label: 'Theme file', file: `app/design/frontend/${themeName(ctx)}/Magento_Theme/layout/default_head_blocks.xml`, note: 'likely — for tags added by the theme.' });
      break;
    case 'drupal':
      if (seoField || field === 'og' || field === 'canonical') out.push({ label: 'Drupal admin', url, note: 'Install / configure the Metatag module (Configuration → Search and metadata → Metatag), then set it per content type or per page.' });
      out.push({ label: 'Theme file', file: `themes/custom/${themeName(ctx)}/templates/html.html.twig`, note: 'likely — the theme’s <head> template.' });
      break;
    case 'wix': out.push({ label: 'Wix editor', note: 'Pages menu → the page → SEO basics (title, description, indexing); Settings → Custom code for other <head> tags.' }); break;
    case 'squarespace': out.push({ label: 'Squarespace', note: 'Pages → gear icon on the page → SEO; site-wide: Settings → Advanced → Code Injection → Header.' }); break;
    case 'webflow': out.push({ label: 'Webflow Designer', note: 'Pages panel → page settings → SEO / Open Graph settings; site-wide: Project settings → Custom code → Head code.' }); break;
    case 'bigcommerce': out.push({ label: 'BigCommerce admin', note: 'Product / category / web page → SEO section; theme: templates/layout/base.html.' }); break;
    default: {
      const fe = d.frontEnd.join(' ');
      if (/next\.?js/i.test(fe)) out.push({ label: 'Next.js', file: 'app/layout.tsx (or the page’s page.tsx)', note: 'likely — set it with export const metadata / generateMetadata (App Router) or next/head (Pages Router).' });
      else if (/nuxt/i.test(fe)) out.push({ label: 'Nuxt', file: 'nuxt.config / the page’s useHead()', note: 'likely' });
      else out.push({ label: 'Site template', note: 'The template or layout file that prints <head> for this page (for example header.php, layout.html, base template).' });
    }
  }
  return out;
}

type Host = 'shopify-hosted' | 'vercel' | 'netlify' | 'cloudflare' | 'nginx' | 'apache' | 'iis' | 'unknown';
function hostKind(ctx: FixContext): Host {
  const d = ctx.detection;
  if (['shopify', 'bigcommerce', 'wix', 'squarespace', 'webflow'].includes(d.platform)) return 'shopify-hosted';
  if (d.hosting.includes('Vercel')) return 'vercel';
  if (d.hosting.includes('Netlify')) return 'netlify';
  const server = (ctx.home?.headers?.server ?? '').toLowerCase();
  if (/nginx|openresty/.test(server)) return 'nginx';
  if (/apache|litespeed/.test(server)) return 'apache';
  if (/iis/.test(server)) return 'iis';
  if (d.hosting.includes('Cloudflare')) return 'cloudflare';
  if (['wordpress', 'woocommerce', 'joomla', 'drupal', 'magento'].includes(d.platform)) return 'apache';
  return 'unknown';
}

/** Where + code to send a response header from this site's server / host. */
function headerFix(ctx: FixContext, headers: [string, string][]): { where: FixWhere[]; code: Code; steps: string[] } {
  const k = hostKind(ctx);
  const plat = ctx.detection.platform;
  const apache = `<IfModule mod_headers.c>\n${headers.map(([n, v]) => `  Header always set ${n} "${v.replace(/"/g, '\\"')}"`).join('\n')}\n</IfModule>`;
  const nginx = headers.map(([n, v]) => `add_header ${n} "${v.replace(/"/g, '\\"')}" always;`).join('\n');
  switch (k) {
    case 'shopify-hosted':
      return {
        where: [{ label: plat === 'shopify' ? 'Shopify' : 'Hosted platform', note: `${plat === 'shopify' ? 'Shopify' : 'The platform'} sets the response headers; a store can’t add most of them. If the shop sits behind your own Cloudflare, add them there (Rules → Transform Rules → Modify response header).` }],
        code: { lang: 'http', after: headers.map(([n, v]) => `${n}: ${v}`).join('\n') },
        steps: ['This header is controlled by the platform. You can only add it if the domain goes through your own proxy (e.g. Cloudflare).'],
      };
    case 'vercel':
      return {
        where: [{ label: 'Vercel', file: 'vercel.json', note: 'In the project root (or headers() in next.config.js for Next.js).' }],
        code: { lang: 'text', after: JSON.stringify({ headers: [{ source: '/(.*)', headers: headers.map(([key, value]) => ({ key, value })) }] }, null, 2) },
        steps: ['Add the "headers" block to vercel.json (merge with what is already there) and redeploy.'],
      };
    case 'netlify':
      return {
        where: [{ label: 'Netlify', file: '_headers', note: 'In the publish folder (or [[headers]] in netlify.toml).' }],
        code: { lang: 'text', after: `/*\n${headers.map(([n, v]) => `  ${n}: ${v}`).join('\n')}` },
        steps: ['Add these lines to the _headers file and redeploy.'],
      };
    case 'cloudflare':
      return {
        where: [{ label: 'Cloudflare', note: 'Dashboard → your domain → Rules → Transform Rules → Modify Response Header → Set static.' }],
        code: { lang: 'http', after: headers.map(([n, v]) => `${n}: ${v}`).join('\n') },
        steps: ['Create a response header rule for all requests with each header below (or set it on the origin server).'],
      };
    case 'nginx':
      return { where: [{ label: 'nginx', file: '/etc/nginx/sites-available/<site> (server { … } block)', note: 'Then run nginx -t and reload nginx.' }], code: { lang: 'text', after: nginx }, steps: ['Add the lines inside the site’s server { } block, test the config and reload nginx.'] };
    case 'apache':
      return {
        where: [{ label: 'Apache / LiteSpeed', file: '.htaccess (in the site root)', note: ['wordpress', 'woocommerce'].includes(plat) ? 'Above the “# BEGIN WordPress” block; or use a headers plugin if you can’t edit files.' : 'Or the VirtualHost config.' }],
        code: { lang: 'text', after: apache }, steps: ['Add the block to .htaccess in the site root and reload a page to check the header is sent.'],
      };
    case 'iis':
      return { where: [{ label: 'IIS', file: 'web.config', note: '<system.webServer><httpProtocol><customHeaders>' }], code: { lang: 'text', after: headers.map(([n, v]) => `<add name="${n}" value="${q(v)}" />`).join('\n') }, steps: ['Add each header under customHeaders in web.config.'] };
    default:
      return {
        where: [{ label: 'Web server / host', note: 'Wherever the site’s responses are served: the hosting control panel, nginx / Apache config, or the CDN.' }],
        code: { lang: 'text', after: `# nginx\n${nginx}\n\n# Apache (.htaccess)\n${apache}` },
        steps: ['Send the header on every page response from the server or CDN.'],
      };
  }
}

// ---------- page facts used to fill suggestions ----------

function pageFacts(src: Sources, url?: string) {
  const doc = src.docs(url)[0];
  const k = url ? normUrl(url) : '';
  if (!doc) return { title: src.known.titles.get(k) ?? '', description: src.known.descs.get(k) ?? [...src.known.descs.values()][0] ?? '', h1: '', para: '', siteName: '', lang: '' };
  const $ = src.$(doc);
  const para = $('main p, article p, p').toArray().map((p) => squash($(p).text())).find((t) => t.length >= 60 && !/cookie|subscribe|newsletter|©/i.test(t)) ?? '';
  return {
    title: squash($('head title').first().text()),
    description: squash($('meta[name="description" i]').attr('content') ?? ''),
    h1: squash($('h1').first().text()),
    para,
    siteName: squash($('meta[property="og:site_name"]').attr('content') ?? ''),
    lang: $('html').attr('lang') ?? '',
  };
}

function siteNameOf(src: Sources, ctx: FixContext, titles: string[]): string {
  const og = pageFacts(src).siteName;
  if (og) return og;
  const tails = titles.map((t) => t.split(/\s+[–|—-]\s+/).pop()?.trim()).filter(Boolean) as string[];
  const freq = new Map<string, number>();
  for (const t of tails) freq.set(t, (freq.get(t) ?? 0) + 1);
  const best = [...freq.entries()].sort((a, b) => b[1] - a[1])[0];
  if (best && best[1] > 1) return best[0];
  const homeTitle = pageFacts(src, ctx.home?.finalUrl ?? ctx.pages[0]?.url).title || titles[0] || '';
  if (homeTitle) { const ps = homeTitle.split(/\s+[–|—-]\s+/); return (ps.length > 1 ? ps[ps.length - 1] : ps[0]).trim(); }
  try { return new URL(ctx.home?.finalUrl ?? ctx.pages[0]?.url ?? '').host.replace(/^www\./, ''); } catch { return ''; }
}

/** A 30–60 character title built from the current one, the site name and the description. */
export function suggestTitle(current: string, siteName: string, description: string, h1 = ''): string {
  const parts = current.split(/\s+[–|—-]\s+/).map((s) => s.trim()).filter(Boolean);
  const isSite = (s: string) => s.toLowerCase() === siteName.toLowerCase();
  let base = titleCase(parts.find((p) => !isSite(p)) ?? (current && !isSite(current) ? current : '') ?? '');
  if (!base && h1 && !isSite(h1)) base = titleCase(h1);
  const desc = squash(description)
    .replace(new RegExp(`^${escRe(siteName)}(['’]s)?\\s*`, 'i'), '')
    .split(/(?<=[.!?])\s/)[0].replace(/[.!?]+$/, '');
  if (current.length > 60) {
    const keep = siteName && !isSite(base) ? ` | ${siteName}` : '';
    return cutWords(base || current, 60 - keep.length) + keep;
  }
  const head = base || siteName;
  let t = base && siteName ? `${base} – ${siteName}` : head;
  if (t.length < 30 && desc) {
    t = base && siteName ? `${base} – ${titleCase(desc)} | ${siteName}` : `${head} – ${titleCase(desc)}`;
    if (t.length > 60) t = base && siteName ? `${cutWords(`${base} – ${titleCase(desc)}`, 60 - siteName.length - 3)} | ${siteName}` : cutWords(t, 60);
  }
  return t;
}

/** A 70–160 character description from the current one and the page's own text. */
export function suggestDescription(current: string, title: string, para: string): string {
  const cur = squash(current);
  const body = squash(para);
  if (cur.length > 160) return cutWords(cur, 155);
  let t = cur;
  if (t.length < 70) {
    if (body) t = t ? `${t.replace(/[.\s]*$/, '.')} ${body}` : body;
    else if (title && !t.toLowerCase().includes(title.toLowerCase())) t = `${title} – [say in one sentence what visitors find on this page]. ${t}`.trim();
    else t = `${t ? `${t.replace(/[.\s]*$/, '.')} ` : ''}[Add what visitors find on this page.]`;
  }
  if (t.length > 160) t = cutWords(t, 155).replace(/[,;:]$/, '') + '…';
  return t;
}

// ---------- building blocks ----------

interface H {
  ctx: FixContext;
  src: Sources;
  r: FullResult;
  ev: Evidence[];
  /** "Where" entries for one evidence item: line in the page + theme file. */
  at(ev: Evidence, opts?: { extra?: string; head?: Parameters<typeof headWhere>[2] }): FixWhere[];
  head(url: string | undefined, field: Parameters<typeof headWhere>[2]): FixWhere[];
  header(headers: [string, string][]): { where: FixWhere[]; code: Code; steps: string[] };
  shopify: boolean;
  wp: boolean;
}

function lineWhere(loc: Located, pageUrl?: string, servedChecked = false): FixWhere {
  const path = pathOf(loc.doc.url || pageUrl);
  if (loc.doc.served) return { label: `View source of ${path}, line ${loc.line}`, line: loc.line, url: loc.doc.url, note: loc.ambiguous ? `The selector matches ${loc.ambiguous} elements; this is the first.` : undefined };
  return {
    label: `Rendered HTML of ${path}, line ${loc.line}`, line: loc.line, url: loc.doc.url,
    note: [servedChecked ? 'Not in the HTML the server sends: added by JavaScript (an app, a tag or a theme script).' : 'Line in the page after its scripts ran (as SiteProof saved it); View source can differ.',
      loc.ambiguous ? `The selector matches ${loc.ambiguous} elements; this is the first.` : ''].filter(Boolean).join(' '),
  };
}

function makeH(r: FullResult, ctx: FixContext, src: Sources): H {
  const shopify = ctx.detection.platform === 'shopify';
  const wp = ['wordpress', 'woocommerce'].includes(ctx.detection.platform);
  const h: H = {
    ctx, src, r, ev: r.evidence ?? [], shopify, wp,
    head: (url, field) => headWhere(ctx, url, field),
    header: (hs) => headerFix(ctx, hs),
    at(ev, opts) {
      const out: FixWhere[] = [];
      const loc = src.locate(ev, opts?.extra);
      if (loc) {
        const docs = src.docs(ev.url);
        out.push(lineWhere(loc, ev.url, !loc.doc.served && docs.some((d) => d.served)));
        if (loc.el) {
          const $ = src.$(loc.doc);
          if (shopify) out.push(...shopifySectionWhere($, loc.el, ev.url));
          if ($(loc.el).closest('head').length && opts?.head !== undefined) out.push(...headWhere(ctx, ev.url, opts.head));
        }
      }
      const asset = [ev.snippet, ev.url].find((s) => s && /^(https?:)?\/\//.test(s) && /\.(css|js|mjs|png|jpe?g|gif|webp|avif|svg|woff2?|ttf)(\?|$)/i.test(s));
      if (asset) { const a = assetWhere(asset, ctx); if (a) out.push(a); }
      if (!out.length && ev.url) out.push({ label: 'Page', url: ev.url });
      return out;
    },
  };
  return h;
}

function dedupeWhere(list: FixWhere[], max = 8): FixWhere[] {
  const seen = new Set<string>();
  const out: FixWhere[] = [];
  for (const w of list) {
    const k = `${w.label}|${w.file ?? ''}|${w.line ?? ''}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(w);
    if (out.length >= max) break;
  }
  return out;
}

const more = (n: number, word: string) => (n > 0 ? ` The same applies to ${n} more ${word}${n === 1 ? '' : 's'} listed in the evidence.` : '');

// ---------- WHAT: per-check builders ----------

type Builder = (h: H) => Partial<FixHint> | null;

function contrastFix(h: H, evs: Evidence[]): Partial<FixHint> | null {
  const ev = evs.find((e) => /#[0-9a-f]{3,8}\s+on\s+#[0-9a-f]{3,8}/i.test(e.detail));
  if (!ev) return null;
  const m = /(#[0-9a-f]{3,8})\s+on\s+(#[0-9a-f]{3,8})/i.exec(ev.detail)!;
  const need = Number(/needs\s+([\d.]+)/.exec(ev.detail)?.[1]) || 4.5;
  const fixC = passingColour(m[1], m[2], need);
  const target = cssTarget(ev.selector, ev.snippet);
  const where = [...h.at(ev)];
  const cls = target.startsWith('.') ? target.slice(1) : '';
  if (cls) {
    const css = h.src.linesOf(ev.url, new RegExp(`\\.${escRe(cls)}\\s*[{,:]`));
    if (css) where.unshift({ label: `CSS rule for ${target} — ${css.doc.served ? 'View source' : 'Rendered HTML'} of ${pathOf(css.doc.url)}, line ${css.lines[0]}`, line: css.lines[0], url: css.doc.url, note: 'Inside a <style> block on the page.' });
    else if (h.shopify) where.push({ label: 'Where the CSS lives', note: `Search the theme for “${target}”: usually the section’s {% stylesheet %} / <style> block or an assets/*.css file. If the colour is a theme-editor setting, change it there instead.` });
  }
  return {
    summary: `Make the text darker (or lighter on dark backgrounds) so it reaches ${need}:1 contrast: ${m[1]} on ${m[2]} is too faint.`,
    steps: [
      `Change the text colour of ${target} from ${m[1]} to ${fixC?.hex ?? 'a darker shade'}${fixC ? ` (contrast ${fixC.ratio}:1 on ${m[2]})` : ''}.`,
      'If the colour comes from a theme / page-builder colour setting, change it there so every place using it is fixed.',
      `Re-check the other ${evs.length > 1 ? `${evs.length - 1} places listed` : 'states (hover, disabled)'} the same way.`,
    ],
    code: fixC ? { lang: 'css', before: `${target} {\n  color: ${m[1]};\n}`, after: `${target} {\n  color: ${fixC.hex}; /* ${fixC.ratio}:1 on ${m[2]} */\n}` } : undefined,
    where,
  };
}

function altFix(h: H, evs: Evidence[]): Partial<FixHint> | null {
  const ev = evs.find((e) => /^<img/i.test(e.snippet ?? '')) ?? evs[0];
  if (!ev) return null;
  const tag = openTag(ev.snippet ?? '');
  const src = attrOf(tag, 'src') ?? '';
  const file = decodeURIComponent(src.split('?')[0].split('/').pop() ?? '').replace(/\.[a-z0-9]+$/i, '');
  const words = file.replace(/[-_]+/g, ' ').replace(/\b\d+x\d+\b|\b\d{3,}\b/g, '').replace(/\s+/g, ' ').trim();
  const altText = words ? `${words.charAt(0).toUpperCase()}${words.slice(1)} — describe what the image shows` : 'Describe what the image shows';
  const after = tag ? (/\salt\s*=/.test(tag) ? tag.replace(/\salt\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i, ` alt="${q(altText)}"`) : tag.replace(/\s*\/?>$/, ` alt="${q(altText)}">`)) : `<img src="…" alt="${altText}">`;
  return {
    summary: 'Give each meaningful image a short text description (alt text); purely decorative images get alt="".',
    steps: [
      'Write what the image shows or does, in a few words (e.g. “Black work jacket, front view”). Don’t start with “image of”.',
      h.shopify ? 'Shopify: Products / Content → Files → open the image → Add alt text. Theme images: the section’s image setting has an alt field.' : h.wp ? 'WordPress: Media → Library → the image → Alternative Text.' : 'Add the alt attribute in the page template or CMS image field.',
      'If the image is only decoration, use alt="" so screen readers skip it.' + more(evs.length - 1, 'image'),
    ],
    code: { lang: 'html', before: tag || undefined, after },
    where: evs.slice(0, 4).flatMap((e) => h.at(e)),
  };
}

function nameFix(h: H, evs: Evidence[], kind: 'button' | 'link'): Partial<FixHint> | null {
  const ev = evs[0];
  if (!ev) return null;
  const tag = openTag(ev.snippet ?? '') || `<${kind === 'button' ? 'button' : 'a href="…"'}>`;
  const href = attrOf(tag, 'href');
  const guess = kind === 'link' && href ? `Go to ${href.split('?')[0].split('/').filter(Boolean).pop()?.replace(/[-_]/g, ' ') ?? 'page'}` : 'What this button does (e.g. Open menu)';
  return {
    summary: `Give the ${kind} a name screen readers can say: visible text, or an aria-label when it only shows an icon.`,
    steps: [`Add a short aria-label saying what the ${kind} does${kind === 'link' ? ' or where it goes' : ''}.`, 'Mark the icon inside as decorative (aria-hidden="true") so it isn’t read out.' + more(evs.length - 1, kind)],
    code: { lang: 'html', before: tag, after: tag.replace(/>$/, ` aria-label="${q(guess)}">`).replace('<svg', '<svg aria-hidden="true"') },
    where: evs.slice(0, 4).flatMap((e) => h.at(e)),
  };
}

function labelFix(h: H, evs: Evidence[]): Partial<FixHint> | null {
  const ev = evs[0];
  if (!ev) return null;
  const loc = h.src.locate(ev);
  let tag = openTag(ev.snippet ?? '');
  if (!tag && loc?.el) { const $ = h.src.$(loc.doc); tag = openTag($.html(loc.el)); }
  const selId = /^#([\w-]+)$/.exec(ev.selector ?? '')?.[1] ?? /\[name="([^"]+)"\]/.exec(ev.selector ?? '')?.[1];
  if (!tag) tag = /^#/.test(ev.selector ?? '') ? `<input type="${/mail/i.test(ev.detail) ? 'email' : 'text'}" id="${selId}" placeholder="…">` : `<input type="text" name="${selId ?? 'field'}" placeholder="…">`;
  const name = /"([^"]+)"\s+(field|has|is)/.exec(ev.detail)?.[1] ?? attrOf(tag, 'placeholder') ?? attrOf(tag, 'name') ?? 'Field name';
  const id = attrOf(tag, 'id') ?? (attrOf(tag, 'name') ?? 'field').replace(/[^\w-]/g, '-');
  const withId = attrOf(tag, 'id') ? tag : tag.replace(/^<(\w+)/, `<$1 id="${id}"`);
  return {
    summary: `Add a visible label to the “${name}” field (placeholder text disappears when typing and isn’t a label).`,
    steps: ['Put a <label for="…"> with the field’s name right before the field, matching the field’s id.', 'If the design has no room for a visible label, add aria-label with the same words (visible is better).' + more(evs.length - 1, 'field')],
    code: { lang: 'html', before: tag, after: `<label for="${id}">${name}</label>\n${withId}` },
    where: evs.slice(0, 4).flatMap((e) => h.at(e)),
  };
}

const B: Record<string, Builder> = {
  // ----- SEO -----
  'SEO-01': (h) => {
    const items = h.ev.filter((e) => e.url).slice(0, 6);
    const titles = items.map((e) => e.snippet ?? '').filter(Boolean);
    const site = siteNameOf(h.src, h.ctx, titles);
    const lines: string[] = [], before: string[] = [];
    for (const e of items) {
      const f = pageFacts(h.src, e.url);
      const cur = e.snippet ?? f.title;
      const s = suggestTitle(cur, site, f.description, pathOf(e.url) === '/' ? '' : f.h1);
      before.push(`<!-- ${pathOf(e.url)} (${cur.length} chars) -->\n<title>${cur}</title>`);
      lines.push(`<!-- ${pathOf(e.url)} (${s.length} chars) -->\n<title>${s}</title>`);
    }
    return {
      summary: 'Rewrite the page titles to 30–60 characters: what the page is, then the brand.',
      steps: [
        'Use the suggestions below as a starting point and adjust the words; keep each page’s title unique.',
        h.shopify ? 'In Shopify, set the title per page under its “Search engine listing” (see Where) — no code change is needed.' : 'Set the title in the CMS SEO field for each page, or in the template that prints <title>.',
        `Pages: ${items.map((e) => pathOf(e.url)).join(', ')}${h.ev.length > items.length ? ` and ${h.ev.length - items.length} more` : ''}.`,
      ],
      code: { lang: 'html', before: before.join('\n'), after: lines.join('\n') },
      where: [...h.head(items[0]?.url, 'title'), ...items.slice(0, 3).flatMap((e) => h.at({ ...e, selector: 'head > title', snippet: undefined }, { extra: '<title' }))],
    };
  },
  'SEO-02': (h) => {
    const items = h.ev.filter((e) => e.url).slice(0, 5);
    const out: string[] = [], before: string[] = [];
    for (const e of items) {
      const f = pageFacts(h.src, e.url);
      const cur = e.snippet ?? f.description;
      const name = f.h1 || f.title.split(/\s+[–|-]\s+/)[0] || titleCase(decodeURIComponent(pathOf(e.url).split('?')[0].split('/').filter(Boolean).pop() ?? '').replace(/[-_]+/g, ' ').toUpperCase());
      const s = suggestDescription(cur, pathOf(e.url) === '/' ? '' : titleCase(name), f.para);
      if (cur) before.push(`<!-- ${pathOf(e.url)} -->\n<meta name="description" content="${q(cur)}">`);
      out.push(`<!-- ${pathOf(e.url)} (${s.length} chars) -->\n<meta name="description" content="${q(s || 'Describe this page in 70–160 characters: what it offers and why to click.')}">`);
    }
    const dup = /sharing one description|same description/i.test(h.r.message);
    return {
      summary: 'Give every page its own description of 70–160 characters that says what is on the page.',
      steps: [
        'Start from the suggestions below (built from each page’s own text) and edit them so they read well.',
        dup ? 'Several pages share one description: write a different one for each, or Google will pick its own text.' : 'Avoid repeating the same text on several pages.',
        h.shopify ? 'Shopify: fill in “Meta description” in each page’s Search engine listing (see Where).' : 'Fill in the CMS / SEO-plugin description field, or print it in the page template.',
      ],
      code: { lang: 'html', before: before.join('\n') || undefined, after: out.join('\n') },
      where: [...h.head(items[0]?.url, 'description'), ...items.slice(0, 3).flatMap((e) => h.at({ url: e.url, selector: 'meta[name="description" i]', detail: '' }, { extra: 'name="description"' }))],
    };
  },
  'SEO-03': (h) => {
    const ev = h.ev[0];
    if (!ev) return null;
    const heads = (ev.snippet ?? '').split(' | ').filter(Boolean);
    const lines = h.src.linesOf(ev.url, /<h1[\s>]/i, 6);
    const none = /empty|no h1/i.test(ev.detail);
    return {
      summary: none ? 'Give the page one H1 heading with real text.' : `Keep one H1 on the page; turn the other ${Math.max(heads.length - 1, 1)} into H2 (or styled text).`,
      steps: [
        none ? 'Add one <h1> that names the page.' : `Keep “${heads[0] ?? 'the main heading'}” as the H1.`,
        'Change the others to <h2> (or <p class="…"> if they aren’t headings); keep the same class so the look doesn’t change.',
        h.shopify ? 'In the theme, the heading tag is usually hard-coded in the section file: change h1 to h2 in the repeated block.' : 'Change it in the template that repeats the heading.',
      ],
      code: none ? { lang: 'html', after: '<h1>Page name</h1>' } : { lang: 'html', before: heads.slice(1, 3).map((t) => `<h1>${t}</h1>`).join('\n'), after: heads.slice(1, 3).map((t) => `<h2>${t}</h2>`).join('\n') },
      where: [...(lines ? [{ label: `${lines.doc.served ? 'View source' : 'Rendered HTML'} of ${pathOf(lines.doc.url)}, H1 on line${lines.lines.length > 1 ? 's' : ''} ${lines.lines.join(', ')}`, line: lines.lines[1] ?? lines.lines[0], url: lines.doc.url } as FixWhere] : []),
        ...h.at({ url: ev.url, selector: 'h1', detail: '' })],
    };
  },
  'SEO-04': (h) => {
    const ev = h.ev[0];
    const m = /H(\d) is followed by H(\d)/.exec(ev?.detail ?? '');
    const to = m ? `h${Number(m[1]) + 1}` : 'h3';
    const tag = m ? `h${m[2]}` : 'h4';
    return {
      summary: `Don’t skip heading levels: use <${to}> here instead of <${tag}> (style it with CSS if it should look smaller).`,
      steps: ['Headings work like a table of contents: H1 → H2 → H3, one level at a time.', `Change the tag, keep the class so the look stays the same.`],
      code: { lang: 'html', before: `<${tag}>${ev?.snippet ?? 'Heading'}</${tag}>`, after: `<${to} class="${tag}">${ev?.snippet ?? 'Heading'}</${to}>` },
      where: h.ev.slice(0, 3).flatMap((e) => h.at(e)),
    };
  },
  'SEO-05': (h) => {
    const ev = h.ev[0];
    const url = ev?.url ?? h.ctx.home?.finalUrl ?? '';
    const abs = (() => { try { const u = new URL(url); u.search = ''; u.hash = ''; return u.href; } catch { return url; } })();
    return {
      summary: 'Each page needs one canonical tag with its full https address.',
      steps: ['Add (or fix) one <link rel="canonical"> in <head> with the page’s own absolute URL.', /relative/i.test(h.r.message) ? 'Use the full address (https://…), not a relative path.' : 'Only one canonical per page.',
        h.shopify ? 'Shopify themes print it with {{ canonical_url }} in layout/theme.liquid — restore that line if it was removed.' : h.wp ? 'Yoast / Rank Math add it automatically once installed.' : 'Print it from the page template with the page’s URL.'],
      code: h.shopify ? { lang: 'liquid', after: `<link rel="canonical" href="{{ canonical_url }}">\n{%- comment -%} renders e.g. <link rel="canonical" href="${abs}"> {%- endcomment -%}` } : { lang: 'html', after: `<link rel="canonical" href="${abs}">` },
      where: [...h.head(url, 'canonical'), ...(ev ? h.at({ ...ev, selector: 'link[rel="canonical"]' }, { extra: 'rel="canonical"' }) : [])],
    };
  },
  'SEO-06': (h) => {
    const ev = h.ev[0];
    return {
      summary: 'Remove the “noindex” instruction so Google can show the page.',
      steps: ['Delete the robots meta tag (or the X-Robots-Tag header) that says noindex.', h.wp ? 'WordPress: Settings → Reading → untick “Discourage search engines”, and check the SEO plugin’s per-page setting.' : h.shopify ? 'Shopify: check the theme for a noindex meta tag and remove the “seo.hidden” metafield if it was set on the page.' : 'Check the CMS page setting “hide from search engines”.'],
      code: { lang: 'html', before: ev?.snippet ?? '<meta name="robots" content="noindex">', after: '<!-- removed: let search engines index this page -->' },
      where: [...h.head(ev?.url, 'robots'), ...h.ev.slice(0, 3).flatMap((e) => h.at(e))],
    };
  },
  'SEO-08': (h) => {
    const origin = (() => { try { return new URL(h.ctx.home?.finalUrl ?? '').origin; } catch { return ''; } })();
    const where: FixWhere[] = h.shopify ? [{ label: 'Theme file', file: 'templates/robots.txt.liquid', note: 'Shopify creates robots.txt itself; add this template only to change the rules.' }]
      : h.wp ? [{ label: 'WordPress', file: 'robots.txt (site root)', note: 'Or Yoast → Tools → File editor.' }]
      : hostKind(h.ctx) === 'vercel' || hostKind(h.ctx) === 'netlify' ? [{ label: 'Project', file: 'public/robots.txt', note: 'likely — the folder that is served as the site root.' }]
      : [{ label: 'Web root', file: 'robots.txt', note: 'In the folder served at the site root.' }];
    return {
      summary: 'Add a robots.txt file at the site root that allows crawling and points to the sitemap.',
      steps: ['Create the file below at /robots.txt.', 'On a staging copy, use “Disallow: /” instead — never on the live site.'],
      code: { lang: 'text', after: `User-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml` },
      where,
    };
  },
  'SEO-09': (h) => ({
    summary: 'Keep the sitemap to live pages only: no redirects, errors or noindex pages.',
    steps: ['Remove or fix each address listed in the evidence (update the link to the final URL, or let the page be indexed).', h.shopify ? 'Shopify builds sitemap.xml itself: fix the page (publish it / remove noindex / delete the redirect source) and it updates.' : h.wp ? 'Yoast / Rank Math build the sitemap: exclude the page there or fix it.' : 'Regenerate the sitemap after the fixes.'],
    where: h.ev.slice(0, 5).flatMap((e) => h.at(e)),
  }),
  'SEO-10': (h) => {
    const bad = h.ev.map((e) => /"([a-z]{2,3}-[A-Za-z]{2,})" is not a valid/.exec(e.detail)?.[1]).filter(Boolean) as string[];
    const fixCode = (c: string) => c.replace(/^en-UK$/i, 'en-GB').replace(/^([a-z]{2,3})-([a-z]{2})$/i, (_, a, b) => `${a.toLowerCase()}-${b.toUpperCase()}`);
    const home = h.ctx.home?.finalUrl ?? '';
    return {
      summary: 'Use valid language-region codes in hreflang and add an x-default fallback.',
      steps: [bad.length ? `Change ${bad.map((b) => `“${b}” to “${fixCode(b)}”`).join(', ')} (language ISO 639-1, region ISO 3166-1).` : 'Use language codes like en, en-GB, de-DE.', 'Every language version must list all the others and itself.', 'Add an x-default line pointing to the page for everyone else.'],
      code: { lang: 'html', before: h.ev.find((e) => e.snippet)?.snippet ? `<link rel="alternate" ${h.ev.find((e) => e.snippet)!.snippet}>` : undefined, after: `${bad.length ? `<link rel="alternate" hreflang="${fixCode(bad[0])}" href="…">\n` : ''}<link rel="alternate" hreflang="x-default" href="${home}">` },
      where: h.ev.slice(0, 3).flatMap((e) => h.at(e, { extra: 'hreflang', head: 'head' })),
    };
  },
  'SEO-11': (h) => {
    const url = h.ev[0]?.url ?? h.ctx.home?.finalUrl;
    const f = pageFacts(h.src, url);
    const img = (() => { const d = h.src.docs(url)[0]; if (!d) return ''; const $ = h.src.$(d); return $('img[src]').toArray().map((e) => $(e).attr('src') ?? '').find((s) => /\.(jpe?g|png|webp)/i.test(s) && !/logo|icon|sprite/i.test(s)) ?? ''; })();
    const absImg = img ? (img.startsWith('//') ? `https:${img}` : (() => { try { return new URL(img, url).href; } catch { return img; } })()) : 'https://…/share-image-1200x630.jpg';
    return {
      summary: 'Add Open Graph tags so shared links show a title, description and picture.',
      steps: ['Add the tags below to <head> (title and description can match the SEO ones).', 'Use a 1200 × 630 px image for og:image.', h.shopify ? 'Shopify: set the social sharing image in Online Store → Preferences; the theme prints the tags from snippets/meta-tags.liquid.' : h.wp ? 'Yoast / Rank Math add these from the Social tab.' : 'Print them from the page template.'],
      code: h.shopify ? { lang: 'liquid', after: `{%- render 'meta-tags' -%}\n{%- comment -%} or, if the theme has no meta-tags snippet: {%- endcomment -%}\n<meta property="og:title" content="{{ page_title | escape }}">\n<meta property="og:description" content="{{ page_description | escape }}">\n<meta property="og:url" content="{{ canonical_url }}">\n<meta property="og:image" content="https:{{ settings.share_image | default: page_image | image_url: width: 1200 }}">` }
        : { lang: 'html', after: `<meta property="og:type" content="website">\n<meta property="og:title" content="${q(f.title || 'Page title')}">\n<meta property="og:description" content="${q(f.description || 'Short description of the page')}">\n<meta property="og:url" content="${q(url ?? '')}">\n<meta property="og:image" content="${q(absImg)}">\n<meta name="twitter:card" content="summary_large_image">` },
      where: h.head(url, 'og'),
    };
  },
  'SEO-12': (h) => {
    const url = h.ctx.home?.finalUrl ?? '';
    const site = siteNameOf(h.src, h.ctx, [pageFacts(h.src).title]);
    return {
      summary: 'Add structured data (JSON-LD) describing the business, so Google can show richer results.',
      steps: ['Add an Organization (or LocalBusiness / Store) block to the home page <head>.', 'Test it with Google’s Rich Results Test.', h.wp ? 'Yoast / Rank Math add this from their Site Representation settings.' : h.shopify ? 'Most Shopify themes print this in layout/theme.liquid or snippets/meta-tags.liquid.' : ''].filter(Boolean),
      code: { lang: 'html', after: `<script type="application/ld+json">\n${JSON.stringify({ '@context': 'https://schema.org', '@type': 'Organization', name: site, url, logo: `${url.replace(/\/$/, '')}/logo.png` }, null, 2)}\n</script>` },
      where: h.head(url, 'schema'),
    };
  },
  'SEO-13': (h) => ({
    summary: 'Give product pages complete Product structured data (name, image, price, currency, availability).',
    steps: ['Fill the missing fields listed in the evidence.', h.shopify ? 'Shopify: in sections/main-product.liquid output {{ product | structured_data }} inside a JSON-LD script (Dawn does this).' : h.wp ? 'WooCommerce adds Product schema; check an SEO plugin isn’t removing it.' : 'Print a JSON-LD Product block from the product template.'],
    code: h.shopify ? { lang: 'liquid', after: '<script type="application/ld+json">\n  {{ product | structured_data }}\n</script>' } : undefined,
    where: h.shopify ? [{ label: 'Theme section file', file: 'sections/main-product.liquid', note: 'likely — the product page’s main section.' }, ...h.ev.slice(0, 2).flatMap((e) => h.at(e))] : h.ev.slice(0, 3).flatMap((e) => h.at(e)),
  }),
  'SEO-14': (h) => altFix(h, h.ev),
  'SEO-16': (h) => {
    const langs = (h.r.data?.langs as string[] | undefined) ?? [];
    const lang = langs.find((l) => /^[a-z]{2}/i.test(l)) ?? pageFacts(h.src).lang ?? 'en';
    return {
      summary: `Set the page language on the <html> tag (lang="${lang || 'en'}").`,
      steps: ['Add a valid lang attribute to <html> on every page (en, en-GB, de …).', h.shopify ? 'Shopify: layout/theme.liquid — use {{ request.locale.iso_code }}.' : h.wp ? 'WordPress: the theme’s header.php should use <?php language_attributes(); ?>.' : 'Change it in the base template.'],
      code: h.shopify ? { lang: 'liquid', before: '<html class="no-js">', after: '<html class="no-js" lang="{{ request.locale.iso_code }}">' } : h.wp ? { lang: 'php', before: '<html>', after: '<html <?php language_attributes(); ?>>' } : { lang: 'html', before: '<html>', after: `<html lang="${lang || 'en'}">` },
      where: [...h.head(h.ev[0]?.url, 'lang'), ...h.ev.slice(0, 2).flatMap((e) => h.at({ ...e, selector: 'html' }, { extra: '<html' }))],
    };
  },
  'SEO-17': (h) => ({
    summary: 'Add a browser tab icon (favicon) and an Apple touch icon.',
    steps: ['Upload a square PNG (at least 180 × 180 px).', 'Add the tags below to <head>, or use the platform setting (see Where).'],
    code: h.shopify ? { lang: 'liquid', after: `{%- if settings.favicon != blank -%}\n  <link rel="icon" type="image/png" href="{{ settings.favicon | image_url: width: 32, height: 32 }}">\n  <link rel="apple-touch-icon" href="{{ settings.favicon | image_url: width: 180, height: 180 }}">\n{%- endif -%}` }
      : { lang: 'html', after: '<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">\n<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">' },
    where: h.head(h.ctx.home?.finalUrl, 'icon'),
  }),
  'SEO-20': (h) => ({
    summary: 'Link to products with their main address (/products/…), not the collection-scoped one (/collections/…/products/…).',
    steps: ['In the product card snippet, use product.url without the “within: collection” filter.', 'Shopify already adds a canonical tag, but plain links save crawl budget and avoid duplicates.'],
    code: { lang: 'liquid', before: '<a href="{{ product.url | within: collection }}">', after: '<a href="{{ product.url }}">' },
    where: [{ label: 'Theme file', file: 'snippets/card-product.liquid', note: 'likely — search the theme for “within: collection”.' }, ...h.ev.slice(0, 2).flatMap((e) => h.at(e))],
  }),

  // ----- Accessibility -----
  'A11Y-01': (h) => {
    const by = (re: RegExp) => h.ev.filter((e) => re.test(e.detail));
    const sub = [
      contrastFix(h, by(/contrast/i)),
      by(/images? with no description|alt attribute/i).length ? altFix(h, by(/images? with no description|alt attribute/i)) : null,
      by(/buttons? with no name/i).length ? nameFix(h, by(/buttons? with no name/i), 'button') : null,
      by(/links? with no name/i).length ? nameFix(h, by(/links? with no name/i), 'link') : null,
      by(/with no label/i).length ? labelFix(h, by(/with no label/i)) : null,
    ].filter(Boolean) as Partial<FixHint>[];
    const first = sub[0];
    const kinds = new Set(h.ev.map((e) => e.detail.split(' — ')[0].replace(/Contrast .*/, 'Text contrast')));
    return {
      summary: first?.summary ? `${first.summary}${kinds.size > 1 ? ` (${kinds.size} kinds of problem in total — see each in the evidence.)` : ''}` : 'Fix each problem listed in the evidence, element by element.',
      steps: [...(first?.steps ?? []), ...(kinds.size > 1 ? [`Other kinds found: ${[...kinds].slice(1, 6).join('; ')}.`] : [])],
      code: first?.code,
      where: [...(first?.where ?? []), ...h.ev.slice(0, 4).flatMap((e) => h.at(e))],
    };
  },
  'A11Y-02': (h) => contrastFix(h, h.ev),
  'A11Y-03': (h) => {
    const btn = h.ev.filter((e) => /button/i.test(e.detail));
    const img = h.ev.filter((e) => !/button/i.test(e.detail));
    return img.length ? altFix(h, img) : nameFix(h, btn, 'button');
  },
  'A11Y-04': (h) => labelFix(h, h.ev),
  'FORM-04': (h) => labelFix(h, h.ev),
  'A11Y-05': (h) => ({
    summary: 'Wrap the page’s main content in a <main> element (and the header / footer in <header> / <footer>).',
    steps: ['Put <main id="MainContent"> around everything between the header and the footer.', 'Content outside the landmarks (banners, bars) should go inside <header> or <main>.'],
    code: { lang: 'html', before: '<div class="content">…</div>', after: '<main id="MainContent" role="main">…</main>' },
    where: [...(h.shopify ? [{ label: 'Theme file', file: 'layout/theme.liquid', note: 'Around {{ content_for_layout }}.' }] : h.wp ? [{ label: 'Theme files', file: `wp-content/themes/${themeName(h.ctx)}/header.php / footer.php`, note: 'likely — where the main wrapper opens and closes.' }] : []), ...h.ev.slice(0, 3).flatMap((e) => h.at(e))],
  }),
  'A11Y-06': (h) => {
    const has = h.src.docs(h.ctx.home?.finalUrl).some((d) => /class="[^"]*skip[^"]*"|href="#(main|MainContent|content)"/i.test(d.html))
      || /skip-to-content|skip-link|skip to content/i.test(h.src.known.text);
    const first = h.ev[0];
    return {
      summary: has ? 'The page has a skip link, but something else is reached first with the Tab key: move the skip link to the very start of <body>.'
        : 'Add a “Skip to content” link as the first thing inside <body>.',
      steps: [
        first ? `Right now the first Tab stop is: ${first.detail.replace(/^First thing the Tab key reaches:\s*/, '')}.` : 'Press Tab once on the home page to see what is reached first.',
        has ? 'Make the skip link the first element in <body>, or move the earlier element (often an app widget) after it.' : 'Add the link and target below; it can stay hidden until it gets keyboard focus.',
      ],
      code: has ? { lang: 'html', after: `<body>\n  <!-- 1st thing in <body>: the skip link -->\n  <a class="skip-to-content-link" href="#MainContent">Skip to content</a>\n  <!-- after it: everything else${first ? `, including what Tab reaches first today (${first.detail.replace(/^First thing the Tab key reaches:\s*/, '').replace(/-->/g, '')})` : ''} -->` } : { lang: 'html', after: '<a class="skip-link" href="#MainContent">Skip to content</a>\n<!-- … header … -->\n<main id="MainContent" tabindex="-1">\n\n<style>\n  .skip-link { position: absolute; left: 8px; top: -60px; z-index: 1000; padding: 8px 12px; background: #000; color: #fff; }\n  .skip-link:focus { top: 8px; }\n</style>' },
      where: [...(h.shopify ? [{ label: 'Theme file', file: 'layout/theme.liquid', note: 'Right after <body …>.' }] : h.wp ? [{ label: 'Theme file', file: `wp-content/themes/${themeName(h.ctx)}/header.php`, note: 'Right after wp_body_open().' }] : []),
        ...(first ? h.at(first) : [])],
    };
  },
  'A11Y-09': (h) => {
    const ev = h.ev.find((e) => e.snippet?.includes('viewport'));
    return {
      summary: 'Let visitors zoom: remove maximum-scale and user-scalable=no from the viewport tag.',
      steps: ['Replace the viewport meta tag with the one below.'],
      code: { lang: 'html', before: ev?.snippet, after: '<meta name="viewport" content="width=device-width, initial-scale=1">' },
      where: [...h.head(ev?.url, 'viewport'), ...(ev ? h.at(ev) : [])],
    };
  },
  'A11Y-10': (h) => {
    const where: FixWhere[] = [];
    const ids: string[] = [];
    for (const e of h.ev.slice(0, 4)) {
      const id = /id="([^"]+)"/.exec(e.detail)?.[1] ?? e.selector?.replace(/^#/, '');
      if (!id) continue;
      ids.push(id);
      const l = h.src.linesOf(e.url, new RegExp(`\\sid=["']${escRe(id)}["']`), 6);
      if (l) where.push({ label: `id="${id}" — ${l.doc.served ? 'View source' : 'Rendered HTML'} of ${pathOf(l.doc.url)}, lines ${l.lines.join(', ')}`, line: l.lines[0], url: l.doc.url });
      where.push(...h.at({ ...e, selector: `[id="${id}"]` }).filter((w) => !w.line));
    }
    const id = ids[0] ?? 'element-id';
    return {
      summary: 'Make every id unique on the page (an element is probably rendered twice, e.g. a drawer or a repeated block).',
      steps: ['Give each copy its own id, and update the aria-labelledby / for / aria-controls that points to it.', h.shopify ? 'Shopify: add {{ section.id }} (or block.id) to ids in the section / snippet so each instance is unique.' : 'Add a suffix per instance in the template.', `IDs: ${ids.join(', ')}${h.ev.length > ids.length ? ` and ${h.ev.length - ids.length} more` : ''}.`],
      code: h.shopify ? { lang: 'liquid', before: `<h2 id="${id}">…</h2>\n<div aria-labelledby="${id}">`, after: `<h2 id="${id}-{{ section.id }}">…</h2>\n<div aria-labelledby="${id}-{{ section.id }}">` }
        : { lang: 'html', before: `<h2 id="${id}">…</h2>`, after: `<h2 id="${id}-2">…</h2> <!-- and update aria-labelledby="${id}-2" -->` },
      where,
    };
  },
  'A11Y-11': (h) => {
    const empty = h.ev.filter((e) => /no name/i.test(e.detail));
    if (empty.length) return nameFix(h, empty, 'link');
    const ev = h.ev[0];
    const text = /says "([^"]+)"/i.exec(ev?.detail ?? '')?.[1] ?? 'Read more';
    return {
      summary: `Make link text say where it goes, not just “${text}”.`,
      steps: ['Rewrite the link text (best), or add hidden extra words for screen readers.'],
      code: { lang: 'html', before: `<a href="${ev?.snippet ?? '…'}">${text}</a>`, after: `<a href="${ev?.snippet ?? '…'}">${text}<span class="visually-hidden"> about …the article title…</span></a>` },
      where: h.ev.slice(0, 3).flatMap((e) => h.at(e, { extra: e.snippet ? `href="${pathOf(e.snippet)}"` : undefined })),
    };
  },
  'A11Y-16': (h) => ({
    summary: 'Stop the page scrolling sideways on narrow screens: find the element wider than the screen and let it shrink.',
    steps: ['Open the page at 320 px wide (browser dev tools) and find what sticks out.', 'Give images / tables / embeds max-width: 100%; let long words wrap.'],
    code: { lang: 'css', after: 'img, video, iframe, table { max-width: 100%; height: auto; }\n.rte, p, li { overflow-wrap: anywhere; }' },
    where: h.ev.filter((e) => !/^Fits/.test(e.detail)).slice(0, 3).flatMap((e) => h.at(e)),
  }),
  'A11Y-17': (h) => {
    const ev = h.ev[0];
    const t = cssTarget(ev?.selector, ev?.snippet);
    return {
      summary: 'Let boxes grow with the text: avoid fixed heights and hidden overflow on text containers.',
      steps: [`Change ${t} from a fixed height to min-height, and don’t clip its overflow.`, 'Check with a text-spacing bookmarklet (line-height 1.5, letter-spacing 0.12em).' + more(h.ev.length - 1, 'element')],
      code: { lang: 'css', before: `${t} {\n  height: 32px;\n  overflow: hidden;\n}`, after: `${t} {\n  min-height: 32px;\n  height: auto;\n  overflow: visible;\n}` },
      where: h.ev.slice(0, 3).flatMap((e) => h.at(e)),
    };
  },
  'A11Y-18': (h) => ({
    summary: 'Keep the focused item visible under sticky bars: add scroll padding the height of the bar.',
    steps: ['Set scroll-padding on html to the sticky header / bar height.', 'Or make the bar not sticky on small screens.'],
    code: { lang: 'css', after: 'html {\n  scroll-padding-top: 80px;    /* height of the sticky header */\n  scroll-padding-bottom: 80px; /* height of a sticky bottom bar, if any */\n}' },
    where: h.ev.slice(0, 3).flatMap((e) => h.at(e)),
  }),
  'A11Y-19': (h) => {
    const ev = h.ev[0];
    const t = cssTarget(ev?.selector, ev?.snippet);
    return {
      summary: 'Give keyboard focus a clearly visible outline (3:1 contrast against the background).',
      steps: [`Add a :focus-visible style to ${t} (or to all links and buttons).`, 'Don’t remove outlines with outline: none unless you add a stronger style.' + more(h.ev.length - 1, 'element')],
      code: { lang: 'css', after: `${[...new Set([`${t}:focus-visible`, 'a:focus-visible', 'button:focus-visible'])].join(',\n')} {\n  outline: 3px solid currentColor;\n  outline-offset: 2px;\n}` },
      where: h.ev.slice(0, 3).flatMap((e) => h.at(e)),
    };
  },
  'A11Y-21': (h) => ({
    summary: 'Underline links inside text so they don’t rely on colour alone.',
    steps: ['Add text-decoration: underline to links in body text (keep it on hover/focus).'],
    code: { lang: 'css', after: 'p a, li a, .rte a {\n  text-decoration: underline;\n  text-underline-offset: 2px;\n}' },
    where: h.ev.slice(0, 3).flatMap((e) => h.at(e)),
  }),
  'A11Y-25': (h) => {
    const frame = h.ev.find((e) => /frame/i.test(e.detail));
    const tag = openTag(frame?.snippet ?? '');
    return frame ? {
      summary: 'Give every embedded frame a title that says what it contains.',
      steps: ['Add a title attribute to the <iframe> (e.g. “Map of our shop”, “Product video”).'],
      code: { lang: 'html', before: tag || undefined, after: (tag || '<iframe src="…">').replace(/>$/, ' title="What this frame shows">') },
      where: h.ev.slice(0, 3).flatMap((e) => h.at(e)),
    } : {
      summary: 'Mark the header row / column of data tables with <th>.',
      steps: ['Change the first row’s <td> to <th scope="col">.'],
      code: { lang: 'html', before: '<tr><td>Plan</td><td>Price</td></tr>', after: '<tr><th scope="col">Plan</th><th scope="col">Price</th></tr>' },
      where: h.ev.slice(0, 3).flatMap((e) => h.at(e, { extra: '<table' })),
    };
  },
  'A11Y-28': (h) => ({
    summary: 'Don’t start sound automatically: autoplaying video must be muted (or not autoplay), and remove blinking elements.',
    steps: ['Add muted (and playsinline) to autoplaying videos, or drop autoplay.', 'Replace <marquee>/<blink> with static text.'],
    code: { lang: 'html', before: '<video autoplay src="…">', after: '<video autoplay muted playsinline loop src="…">' },
    where: h.ev.slice(0, 3).flatMap((e) => h.at(e)),
  }),
  'A11Y-30': (h) => ({
    summary: 'Plan to remove the accessibility overlay and fix the underlying issues in the site itself.',
    steps: ['Fix the problems in this report directly in the theme / templates.', 'Then remove the overlay script or app (it doesn’t prevent lawsuits).'],
    where: [...h.ev.slice(0, 2).flatMap((e) => h.at(e, { extra: 'acsbapp' })), ...(h.shopify ? [{ label: 'Shopify admin', note: 'Apps → the overlay app → uninstall (and Theme editor → App embeds → turn it off).' }] : [])],
  }),

  // ----- Forms -----
  'FORM-03': (h) => {
    const ev = h.ev[0];
    return {
      summary: 'Send forms to an https:// address so what visitors type is encrypted.',
      steps: ['Change the form’s action to https://, and make sure the whole site redirects to https.'],
      code: { lang: 'html', before: `<form action="${ev?.snippet ?? 'http://…'}">`, after: `<form action="${(ev?.snippet ?? 'http://…').replace(/^http:/, 'https:')}">` },
      where: h.ev.slice(0, 3).flatMap((e) => h.at(e)),
    };
  },
  'FORM-05': (h) => {
    const ev = h.ev.find((e) => /"([^"]+)" is required/.test(e.detail)) ?? h.ev[0];
    const name = /"([^"]+)" is required/.exec(ev?.detail ?? '')?.[1] ?? 'Email';
    return {
      summary: 'Mark required fields: show an asterisk with an explanation, and add the required attribute.',
      steps: [`Add required (and aria-required="true") to “${name}”, and a visible * after its label.`, 'Say once above the form: “Fields marked * are required.”' + more(h.ev.length - 1, 'form')],
      code: { lang: 'html', before: `<input type="${/email/i.test(name) ? 'email' : /phone/i.test(name) ? 'tel' : 'text'}" name="…" placeholder="${name}">`, after: `<label for="f-${name.toLowerCase().replace(/\W+/g, '-')}">${name} <span aria-hidden="true">*</span></label>\n<input id="f-${name.toLowerCase().replace(/\W+/g, '-')}" type="${/email/i.test(name) ? 'email' : /phone/i.test(name) ? 'tel' : 'text'}" name="…" required aria-required="true">` },
      where: h.ev.slice(0, 3).flatMap((e) => h.at(e)),
    };
  },
  'FORM-06': (h) => {
    const ev = h.ev[0];
    const name = /"([^"]+)"/.exec(ev?.detail ?? '')?.[1] ?? 'Email';
    const type = /should be type="(\w+)"/.exec(ev?.detail ?? '')?.[1] ?? (/mail/i.test(name) ? 'email' : /phone|tel/i.test(name) ? 'tel' : 'text');
    const ac = /mail/i.test(name) ? 'email' : /phone|tel/i.test(name) ? 'tel' : /first/i.test(name) ? 'given-name' : /last|sur/i.test(name) ? 'family-name' : /name/i.test(name) ? 'name' : /zip|post/i.test(name) ? 'postal-code' : 'on';
    return {
      summary: `Use the right input type and an autocomplete hint on “${name}”, so phones show the right keyboard and can autofill.`,
      steps: [`Set type="${type}" and autocomplete="${ac}" on the field.` + more(h.ev.length - 1, 'field')],
      code: { lang: 'html', before: `<input type="text" name="…">`, after: `<input type="${type}" name="…" autocomplete="${ac}">` },
      where: h.ev.slice(0, 3).flatMap((e) => h.at(e)),
    };
  },
  'FORM-07': (h) => ({
    summary: 'Add spam protection to public forms: a hidden honeypot field and / or a captcha (Cloudflare Turnstile, reCAPTCHA).',
    steps: ['Add the honeypot below and reject submissions where it is filled in (server side).', h.wp ? 'WordPress form plugins have a honeypot / captcha switch in their settings.' : h.shopify ? 'Shopify: turn on hCaptcha in Settings → Customer privacy / Online store preferences → Spam protection.' : 'Or add a captcha widget.'],
    code: { lang: 'html', after: '<div style="position:absolute;left:-9999px" aria-hidden="true">\n  <label for="website">Leave this empty</label>\n  <input type="text" id="website" name="website" tabindex="-1" autocomplete="off">\n</div>' },
    where: h.ev.slice(0, 3).flatMap((e) => h.at(e)),
  }),
  'FORM-09': (h) => ({
    summary: 'Check fields before sending: required fields and a valid email must be enforced, with a message next to each field.',
    steps: ['Add required / type="email" to the fields and validate again on the server.', 'Show the error text next to the field and link it with aria-describedby.'],
    code: { lang: 'html', after: '<label for="email">Email *</label>\n<input id="email" type="email" name="email" required aria-describedby="email-error">\n<p id="email-error" class="field-error" hidden>Please enter a valid email address.</p>' },
    where: h.ev.slice(0, 3).flatMap((e) => h.at(e)),
  }),
  'FORM-10': (h) => ({
    summary: 'Make error messages reach screen readers: link them to the field and announce them.',
    steps: ['Give each error an id, put it in the field’s aria-describedby, and set aria-invalid="true".', 'Show a summary with role="alert" when the form is sent with errors.'],
    code: { lang: 'html', after: '<input id="email" type="email" aria-invalid="true" aria-describedby="email-error">\n<p id="email-error" role="alert">Please enter a valid email address.</p>' },
    where: h.ev.slice(0, 3).flatMap((e) => h.at(e)),
  }),

  // ----- Responsive -----
  'RES-02': (h) => B['A11Y-16'](h),
  'RES-03': (h) => {
    const ev = h.ev[0];
    const t = cssTarget(ev?.selector, ev?.snippet);
    const offscreen = /99999|-9999/.test(ev?.detail ?? '');
    return offscreen ? {
      summary: `${t} is hidden by pushing it far off the screen, which makes the page wider than the screen. Hide it the clip way instead.`,
      steps: ['Replace the large negative left / right offset with the visually-hidden pattern below; it still appears on keyboard focus.'],
      code: { lang: 'css', before: `${t} { position: absolute; left: -99999px; }`, after: `${t}:not(:focus) {\n  position: absolute;\n  width: 1px; height: 1px;\n  overflow: hidden;\n  clip: rect(0 0 0 0);\n  white-space: nowrap;\n}` },
      where: h.ev.slice(0, 3).flatMap((e) => h.at(e)),
    } : {
      summary: `Let ${t} fit small screens: allow it to shrink or wrap instead of being cut off.`,
      steps: ['Remove fixed widths / white-space: nowrap on the element, or let it scroll in its own box.' + more(h.ev.length - 1, 'element')],
      code: { lang: 'css', after: `${t} {\n  max-width: 100%;\n  white-space: normal;\n  overflow-wrap: anywhere;\n}` },
      where: h.ev.slice(0, 3).flatMap((e) => h.at(e)),
    };
  },
  'RES-04': (h) => ({
    summary: 'Add the viewport meta tag so phones show the page at their own width.',
    steps: ['Add the tag to <head> on every page (in the shared layout).'],
    code: { lang: 'html', after: '<meta name="viewport" content="width=device-width, initial-scale=1">' },
    where: [...h.head(h.ev[0]?.url, 'viewport'), ...h.ev.slice(0, 3).map((e) => ({ label: 'Page', url: e.url }))],
  }),
  'RES-05': (h) => {
    const ev = h.ev[0];
    const t = cssTarget(ev?.selector, ev?.snippet);
    return {
      summary: 'Make small buttons and links easier to tap: at least 24 × 24 px (44 × 44 px is better), with space between them.',
      steps: [`Add padding to ${t} so its tap area grows (the look can stay the same).`, 'Keep 8 px between neighbouring tap targets; check pop-ups / app widgets don’t sit on top of menu links.' + more(h.ev.length - 1, 'target')],
      code: { lang: 'css', after: `${t} {\n  display: inline-flex;\n  align-items: center;\n  min-height: 44px;\n  min-width: 44px;\n  padding: 10px 8px;\n}` },
      where: h.ev.slice(0, 3).flatMap((e) => h.at(e)),
    };
  },
  'RES-06': (h) => {
    const input = h.ev.find((e) => /form field/i.test(e.detail));
    const small = h.ev.find((e) => /px text/i.test(e.detail));
    const ti = cssTarget(input?.selector), ts = cssTarget(small?.selector);
    return {
      summary: 'Use at least 16 px text in form fields (stops iPhone zooming in) and at least 12 px for small text on phones.',
      steps: [input ? `Set font-size: 16px on ${ti} for small screens.` : 'Form fields are fine.', small ? `Raise ${ts} to 12 px or more.` : ''].filter(Boolean),
      code: { lang: 'css', after: `@media (max-width: 749px) {\n${input ? `  ${ti}, input, select, textarea { font-size: 16px; }\n` : ''}${small ? `  ${ts} { font-size: 12px; }\n` : ''}}` },
      where: [input, small].filter(Boolean).flatMap((e) => h.at(e!)),
    };
  },

  // ----- Security (headers & files) -----
  'SEC-04': (h) => {
    const ev = h.ev[0];
    const u = ev?.snippet && /^http:/.test(ev.snippet) ? ev.snippet : /http:\/\/\S+/.exec(ev?.detail ?? '')?.[0] ?? 'http://…';
    return {
      summary: 'Load every file over https:// — change the http:// addresses listed.',
      steps: ['Replace http:// with https:// (or a relative path) in the template, CMS content or settings where the file is referenced.', h.wp ? 'WordPress: a search-and-replace (Better Search Replace plugin) fixes old content.' : ''].filter(Boolean),
      code: { lang: 'html', before: `src="${u}"`, after: `src="${u.replace(/^http:/, 'https:')}"` },
      where: h.ev.slice(0, 3).flatMap((e) => h.at(e, { extra: u })),
    };
  },
  'SEC-05': (h) => hdr(h, 'Tell browsers to always use https (HSTS).', [['Strict-Transport-Security', 'max-age=31536000; includeSubDomains']], 'Start with a short max-age (e.g. 300) to test, then raise it. Only add includeSubDomains when every subdomain has https.'),
  'SEC-06': (h) => hdr(h, 'Add a Content-Security-Policy so only trusted scripts can run. Start in report-only mode to see what would break.', [['Content-Security-Policy-Report-Only', cspFor(h)]], 'This starter policy was built from the outside hosts the pages actually loaded; check the browser console for violations, then rename the header to Content-Security-Policy.'),
  'SEC-07': (h) => hdr(h, 'Stop other sites from showing this site in a frame (clickjacking).', [['Content-Security-Policy', "frame-ancestors 'self'"], ['X-Frame-Options', 'SAMEORIGIN']], ''),
  'SEC-08': (h) => hdr(h, 'Stop browsers guessing file types.', [['X-Content-Type-Options', 'nosniff']], ''),
  'SEC-09': (h) => hdr(h, 'Limit how much of the page address is sent to other sites.', [['Referrer-Policy', 'strict-origin-when-cross-origin']], 'Or add <meta name="referrer" content="strict-origin-when-cross-origin"> to <head>.'),
  'SEC-10': (h) => hdr(h, 'Switch off browser features the site doesn’t use (camera, microphone, location…).', [['Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(self)']], 'Leave a feature on (e.g. geolocation=(self)) only if a page uses it.'),
  'SEC-11': (h) => {
    const k = hostKind(h.ctx);
    const code = k === 'nginx' ? 'server_tokens off;\n# PHP: in php.ini\nexpose_php = Off'
      : k === 'apache' ? 'ServerTokens Prod\nServerSignature Off\n# .htaccess (with mod_headers):\nHeader unset X-Powered-By\n# PHP: in php.ini\nexpose_php = Off'
      : '# Remove version numbers from Server / X-Powered-By headers and generator meta tags';
    return {
      summary: 'Hide software version numbers (server, PHP, CMS) from headers and the page source.',
      steps: ['Turn off the version output in the server config (below).', h.wp ? 'WordPress: remove the generator tag with remove_action(\'wp_head\', \'wp_generator\'); in functions.php.' : 'Remove any <meta name="generator"> with a version.'],
      code: { lang: 'text', after: code + (h.wp ? "\n\n// functions.php\nremove_action('wp_head', 'wp_generator');" : '') },
      where: [...headerFix(h.ctx, [['X', 'x']]).where.map((w) => ({ ...w, note: undefined })), ...h.ev.slice(0, 3).flatMap((e) => h.at(e))],
    };
  },
  'SEC-12': (h) => {
    const names = h.ev.map((e) => /^([\w.-]+)[:\s]/.exec(e.detail)?.[1] ?? /cookie "?([\w.-]+)"?/i.exec(e.detail)?.[1]).filter(Boolean) as string[];
    const n = names[0] ?? 'session';
    return {
      summary: 'Set cookies with the Secure, HttpOnly and SameSite flags.',
      steps: [`Change where “${names.length ? names.join(', ') : n}” is set (app code or framework session config) to add the flags.`, 'HttpOnly only for cookies that JavaScript doesn’t need to read.'],
      code: { lang: 'http', before: `Set-Cookie: ${n}=…; Path=/`, after: `Set-Cookie: ${n}=…; Path=/; Secure; HttpOnly; SameSite=Lax` },
      where: h.ev.slice(0, 3).flatMap((e) => h.at(e)),
    };
  },
  'SEC-15': (h) => {
    const LATEST: Record<string, string> = { jquery: '3.7.1', 'jquery ui': '1.14.1', bootstrap: '5.3.3', lodash: '4.17.21', moment: '2.30.1', angularjs: '(end of life — migrate)', 'vue': '3.5', 'handlebars': '4.7.8' };
    const libs = ((h.r.data?.libraries as { name: string; version: string }[] | undefined) ?? []);
    const evUrl = h.ev.find((e) => e.url && /\.js/.test(e.url));
    const lib = libs[0];
    const latest = lib ? LATEST[lib.name.toLowerCase()] : undefined;
    return {
      summary: `Update the old code libraries: ${libs.map((l) => `${l.name} ${l.version}${LATEST[l.name.toLowerCase()] ? ` → ${LATEST[l.name.toLowerCase()]}` : ''}`).join(', ') || 'see the evidence'}.`,
      steps: ['Replace the file with the current version, then test menus, sliders and forms (major updates can break old code).', h.wp ? 'WordPress: usually loaded by a plugin or the theme — update that plugin / theme.' : h.shopify ? 'Shopify: usually loaded by an app or the theme’s theme.liquid; update or remove it there.' : 'Update it in the template or package.json.'],
      code: evUrl && latest && /^\d/.test(latest) ? { lang: 'html', before: `<script src="${evUrl.url}"></script>`, after: `<script src="${evUrl.url!.replace(lib!.version, latest)}"></script>` } : undefined,
      where: h.ev.filter((e) => e.url).slice(0, 3).flatMap((e) => h.at({ ...e, snippet: e.url })),
    };
  },
  'SEC-23': (h) => ({
    summary: 'Turn off error display on the live site; log errors to a file instead.',
    steps: ['Fix the error shown, then switch error display off.'],
    code: h.wp ? { lang: 'php', after: "// wp-config.php\ndefine( 'WP_DEBUG', false );\ndefine( 'WP_DEBUG_DISPLAY', false );\n@ini_set( 'display_errors', 0 );" } : { lang: 'text', after: '; php.ini\ndisplay_errors = Off\nlog_errors = On' },
    where: [...(h.wp ? [{ label: 'WordPress', file: 'wp-config.php' }] : []), ...h.ev.slice(0, 3).flatMap((e) => h.at(e))],
  }),
  'SEC-41': (h) => ({
    summary: 'Treat the exposed key as leaked: revoke it, create a new one, and keep it on the server only.',
    steps: ['Revoke / rotate the key in the provider’s dashboard first.', 'Remove it from the page or JavaScript; call the service from the server instead.', 'Publishable keys (Stripe pk_, Google Maps with referrer limits) are fine; secret keys never are.'],
    where: h.ev.slice(0, 3).flatMap((e) => h.at(e)),
  }),
  'SEC-42': (h) => fileBlock(h, 'Don’t publish source maps (.map files) on the live site.', ['\\.map$'], 'Or stop the build from uploading them (e.g. productionBrowserSourceMaps: false in Next.js, build.sourcemap: false in Vite).'),
  'SEC-50': (h) => {
    const origin = (() => { try { return new URL(h.ctx.home?.finalUrl ?? '').origin; } catch { return ''; } })();
    const host = (() => { try { return new URL(origin).host.replace(/^www\./, ''); } catch { return 'example.com'; } })();
    const exp = new Date((h.ctx.now ?? new Date()).getTime() + 365 * 86400000).toISOString().slice(0, 10);
    return {
      summary: 'Publish a security.txt so people who find a security problem know whom to tell.',
      steps: ['Create /.well-known/security.txt with a contact address and an expiry date within a year.'],
      code: { lang: 'text', after: `Contact: mailto:security@${host}\nExpires: ${exp}T00:00:00.000Z\nPreferred-Languages: en\nCanonical: ${origin}/.well-known/security.txt` },
      where: h.shopify ? [{ label: 'Shopify', note: 'Shopify doesn’t let stores add files under /.well-known/; skip this or use a Cloudflare Worker.' }] : [{ label: 'Web root', file: '.well-known/security.txt' }],
    };
  },

  // ----- HTTP -----
  'HTTP-02': (h) => {
    const k = hostKind(h.ctx);
    const host = (() => { try { return new URL(h.ctx.home?.finalUrl ?? '').host; } catch { return 'example.com'; } })();
    const code = k === 'nginx' ? `server {\n  listen 80;\n  server_name ${host};\n  return 301 https://$host$request_uri;\n}`
      : k === 'apache' ? 'RewriteEngine On\nRewriteCond %{HTTPS} off\nRewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [L,R=301]'
      : k === 'cloudflare' ? 'SSL/TLS → Edge Certificates → Always Use HTTPS: On' : '# Turn on "Force HTTPS" / "Redirect HTTP to HTTPS" in the hosting panel';
    return { summary: 'Send every http:// request to the https:// address with a 301 redirect.', steps: ['Add the redirect below (or switch on the host’s “Force HTTPS” setting).', 'Then add HSTS (SEC-05).'], code: { lang: 'text', after: code }, where: headerFix(h.ctx, [['X', 'x']]).where.map((w) => ({ ...w, note: undefined })) };
  },
  'HTTP-03': (h) => ({ summary: 'Pick one address (with or without www) and 301-redirect the other one to it.', steps: [h.shopify ? 'Shopify: Settings → Domains → set the primary domain; Shopify redirects the others.' : 'Set the redirect at the host / CDN, and use the same address in the canonical tags and sitemap.'], where: h.shopify ? [{ label: 'Shopify admin', note: 'Settings → Domains → Change primary domain.' }] : headerFix(h.ctx, [['X', 'x']]).where.map((w) => ({ ...w, note: undefined })) }),
  'HTTP-04': (h) => ({ summary: 'Redirect straight to the final address in one step (no chains).', steps: ['Change the first redirect so it points to the final URL listed in the evidence.', 'Update internal links to the final URL.'], where: h.ev.slice(0, 3).map((e) => ({ label: `Redirect from ${pathOf(e.url)}`, url: e.url, note: h.shopify ? 'Shopify admin → Online Store → Navigation → URL Redirects.' : h.wp ? 'The redirect plugin (Redirection / Yoast Premium) or .htaccess.' : undefined })) }),
  'HTTP-06': (h) => ({ summary: 'Missing pages must answer with status 404 (not 200, 302 or 403).', steps: [h.wp ? 'WordPress: check a plugin isn’t redirecting all 404s to the home page.' : 'Return a real 404 status from the “not found” page.', 'Keep a helpful 404 page with search and links.'], where: h.ev.slice(0, 2).map((e) => ({ label: 'Test address', url: e.url })) }),
  'HTTP-08': (h) => {
    const k = hostKind(h.ctx);
    return { summary: 'Turn on compression (gzip or Brotli) for HTML, CSS and JavaScript.', steps: ['Enable it on the server or CDN.'], code: { lang: 'text', after: k === 'nginx' ? 'gzip on;\ngzip_types text/plain text/css application/javascript application/json image/svg+xml;\ngzip_min_length 1024;' : k === 'apache' ? '<IfModule mod_deflate.c>\n  AddOutputFilterByType DEFLATE text/html text/css application/javascript application/json image/svg+xml\n</IfModule>' : '# Enable gzip / Brotli in the host or CDN settings' }, where: headerFix(h.ctx, [['X', 'x']]).where.map((w) => ({ ...w, note: undefined })) };
  },
  'HTTP-10': (h) => {
    const k = hostKind(h.ctx);
    return { summary: 'Cache images, CSS and JavaScript for a long time (they change name / version when updated).', steps: ['Send Cache-Control: public, max-age=31536000, immutable for versioned files.'], code: { lang: 'text', after: k === 'nginx' ? 'location ~* \\.(css|js|png|jpe?g|webp|avif|svg|woff2)$ {\n  add_header Cache-Control "public, max-age=31536000, immutable";\n}' : k === 'apache' ? '<IfModule mod_expires.c>\n  ExpiresActive On\n  ExpiresByType image/webp "access plus 1 year"\n  ExpiresByType text/css "access plus 1 year"\n  ExpiresByType application/javascript "access plus 1 year"\n</IfModule>' : 'Cache-Control: public, max-age=31536000, immutable' }, where: [...headerFix(h.ctx, [['X', 'x']]).where.map((w) => ({ ...w, note: undefined })), ...h.ev.slice(0, 3).map((e) => ({ label: 'File', url: e.url }))] };
  },
  'HTTP-11': (h) => h.shopify ? {
    summary: 'Nothing to change in the theme: Shopify answers both forms and the canonical tag already points to one. Just link without the trailing slash.',
    steps: ['Use the address without a trailing slash in menus and links (Shopify’s own format).', 'Shopify doesn’t let stores add a slash redirect.'],
    where: h.ev.slice(0, 2).map((e) => ({ label: 'Address with slash', url: e.url })),
  } : {
    summary: 'Pick one form (with or without a trailing slash) and 301-redirect the other.',
    steps: ['Add a redirect rule at the server / framework (e.g. trailingSlash in next.config.js, or a rewrite rule).'],
    code: { lang: 'text', after: hostKind(h.ctx) === 'apache' ? 'RewriteCond %{REQUEST_FILENAME} !-d\nRewriteRule ^(.+)/$ /$1 [R=301,L]' : hostKind(h.ctx) === 'nginx' ? 'rewrite ^/(.*)/$ /$1 permanent;' : '# redirect /path/ → /path (301)' },
    where: h.ev.slice(0, 2).map((e) => ({ label: 'Address with slash', url: e.url })),
  },
  'HTTP-12': (h) => ({ summary: 'Fix the server errors (5xx) on the addresses listed.', steps: ['Check the server / application error log at the times of the scan for these URLs.', 'If it is a third-party endpoint, report it to that vendor.'], where: h.ev.slice(0, 4).map((e) => ({ label: `Failed request on ${pathOf(e.url)}`, url: e.snippet ?? e.url })) }),

  // ----- Speed -----
  'PERF-06': (h) => perfFiles(h, 'Make the page lighter: shrink the biggest files listed (images first), and remove scripts you don’t need.'),
  'PERF-07': (h) => perfFiles(h, 'Load fewer files: remove unused apps / tags, and combine or lazy-load the rest.'),
  'PERF-11': (h) => perfFiles(h, 'Stop loading code the page doesn’t use: remove it, or load it only on the pages that need it.'),
  'PERF-12': (h) => ({ summary: 'Cut down outside services: remove the ones you don’t use, and load the rest after the page shows.', steps: ['Review each service in the evidence with the marketing team; remove unused ones.', 'Load chat / review / pop-up scripts after interaction or with defer.', h.shopify ? 'Shopify: uninstall unused apps and turn off their App embeds (Theme editor → App embeds).' : 'Load them via the tag manager with a delay.'], where: h.ev.slice(0, 6).map((e) => ({ label: e.detail.split(':')[0], note: e.detail })) }),
  'PERF-08': (h) => {
    const ev = h.ev.find((e) => /width|height/i.test(e.detail)) ?? h.ev[0];
    const src = ev?.snippet ?? '';
    const isUnsized = /width|height/i.test(ev?.detail ?? '');
    return {
      summary: isUnsized ? 'Give images width and height attributes so the page doesn’t jump while they load.' : 'Serve smaller images: modern formats (WebP / AVIF) at the size they are shown.',
      steps: [isUnsized ? 'Add the image’s real pixel width and height (CSS still controls the shown size).' : 'Resize and convert the images listed; use srcset for different screens.', h.shopify ? 'Shopify: render images with image_url + image_tag — it adds width, height and srcset automatically.' : h.wp ? 'WordPress adds width / height for images inserted from the Media Library; an image plugin can convert to WebP.' : ''].filter(Boolean),
      code: h.shopify ? { lang: 'liquid', before: isUnsized && /^https?:|^\/\//.test(src) ? `<img src="${src}">` : undefined, after: "{{ image | image_url: width: 1200 | image_tag: widths: '400, 800, 1200', sizes: '(min-width: 750px) 50vw, 100vw', loading: 'lazy' }}" }
        : { lang: 'html', before: src ? `<img src="${src}">` : undefined, after: `<img src="${src || 'image.webp'}" width="800" height="600" alt="…" loading="lazy">` },
      where: h.ev.slice(0, 3).flatMap((e) => h.at(e, { extra: e.snippet })),
    };
  },
  'PERF-09': (h) => {
    const ev = h.ev.find((e) => e.snippet?.startsWith('<img')) ?? h.ev[0];
    const tag = openTag(ev?.snippet ?? '');
    const fixed = tag ? tag.replace(/\sloading=("lazy"|'lazy'|lazy)/i, '').replace(/>$/, ' fetchpriority="high">') : '<img src="…" fetchpriority="high">';
    return {
      summary: 'Load the main (largest) image first: remove loading="lazy" from it and add fetchpriority="high".',
      steps: ['Only the first big image (hero / product image) should change; keep lazy loading for images further down.'],
      code: h.shopify ? { lang: 'liquid', before: tag || undefined, after: "{{ section.settings.image | image_url: width: 1500 | image_tag: loading: 'eager', fetchpriority: 'high' }}" } : { lang: 'html', before: tag || undefined, after: fixed },
      where: h.ev.slice(0, 2).flatMap((e) => h.at(e)),
    };
  },
  'PERF-10': (h) => {
    const files = h.ev.map((e) => e.snippet ?? e.url).filter(Boolean) as string[];
    const css = files.find((f) => /\.css/.test(f) && !/shopifycloud|\/(base|theme|main|styles?|global|app|application)\.css/i.test(f) && !/compiled_assets/.test(f));
    const js = files.find((f) => /\.js/.test(f));
    const after = [css ? `<!-- non-critical CSS: load without blocking -->\n<link rel="preload" href="${css}" as="style" onload="this.onload=null;this.rel='stylesheet'">\n<noscript><link rel="stylesheet" href="${css}"></noscript>` : '', js ? `<!-- scripts: don't block the first view -->\n<script src="${js}" defer></script>` : ''].filter(Boolean).join('\n\n');
    return {
      summary: 'Stop files in <head> from holding up the first view: defer scripts, and load non-critical CSS without blocking.',
      steps: ['Add defer to scripts in <head> (keep their order).', 'Keep the main stylesheet; load the rest (fonts, app CSS, widgets) with preload or only on pages that use them.', h.shopify ? 'Shopify: files under /cdn/shopifycloud/ come from Shopify features (e.g. dynamic checkout buttons) — turn the feature off if unused; theme files are in assets/.' : '', `${files.length} files listed; the first few are shown under Where.`].filter(Boolean),
      code: after ? { lang: 'html', before: [css ? `<link rel="stylesheet" href="${css}">` : '', js ? `<script src="${js}"></script>` : ''].filter(Boolean).join('\n'), after } : undefined,
      where: h.ev.slice(0, 5).flatMap((e) => h.at({ ...e, snippet: e.snippet ?? e.url })),
    };
  },
  'PERF-13': (h) => ({
    summary: 'Show text while web fonts load (font-display: swap) and preload the main font.',
    steps: ['Add font-display: swap to each @font-face.', 'Preload the one font file used above the fold.'],
    code: { lang: 'css', after: "@font-face {\n  font-family: 'Brand';\n  src: url('/fonts/brand.woff2') format('woff2');\n  font-display: swap;\n}\n/* in <head>: <link rel=\"preload\" href=\"/fonts/brand.woff2\" as=\"font\" type=\"font/woff2\" crossorigin> */" },
    where: h.ev.slice(0, 3).flatMap((e) => h.at({ ...e, snippet: e.snippet ?? e.url })),
  }),
  'PERF-15': (h) => perfFiles(h, 'Speed up this page type: the same steps as the home page (images, apps, blocking files) on its template.'),

  // ----- Content -----
  'FUN-01': (h) => brokenLink(h, 'link'),
  'FUN-02': (h) => brokenLink(h, 'link'),
  'FUN-03': (h) => brokenLink(h, 'image'),
  'FUN-04': (h) => ({ summary: 'Fix the JavaScript errors shown in the browser console.', steps: ['Open the page, press F12 → Console, and reload to see the error with its file and line.', 'If the file belongs to an app or tag, update or remove it; if it is the theme, fix the code.'], where: h.ev.slice(0, 4).flatMap((e) => [{ label: `Error on ${pathOf(e.url)}`, url: e.url, note: e.snippet }]) }),
  'FUN-05': (h) => ({ summary: 'Fix or remove the background requests that fail.', steps: ['Check each address in the evidence: wrong URL, removed endpoint, or a blocked app request.'], where: h.ev.slice(0, 4).map((e) => ({ label: `On ${pathOf(e.url)}`, url: e.snippet ?? e.url, note: e.detail })) }),
  'FUN-06': (h) => {
    const where = h.ev.slice(0, 4).flatMap((e) => {
      const core = (e.snippet ?? '').replace(/^…|…$/g, '');
      const needle = e.detail === 'Lorem ipsum' ? 'Lorem ipsum' : /example@example\.com/.exec(core)?.[0] ?? core.split(/\s+/).slice(4, 9).join(' ');
      return h.at({ url: e.url, detail: '', snippet: needle });
    });
    return { summary: 'Replace the dummy / demo text with real content.', steps: [`Found: ${[...new Set(h.ev.map((e) => e.detail))].join(', ')}.`, h.shopify ? 'Usually in a theme-editor text setting or a page’s content.' : 'Edit the page or widget in the CMS.'], where };
  },
  'FUN-07': (h) => {
    const ev = h.ev[0];
    const year = /\b(19|20)\d{2}\b/.exec(ev?.snippet ?? '')?.[0];
    return {
      summary: `Update the copyright year in the footer${year ? ` (now ${year})` : ''} — better, make it update itself.`,
      steps: ['Replace the fixed year with code that prints the current year.'],
      code: h.shopify ? { lang: 'liquid', before: year ? `© ${year}` : undefined, after: "© {{ 'now' | date: '%Y' }} {{ shop.name }}" } : h.wp ? { lang: 'php', before: year ? `© ${year}` : undefined, after: "&copy; <?php echo esc_html( date( 'Y' ) ); ?> <?php bloginfo( 'name' ); ?>" } : { lang: 'html', before: year ? `© ${year}` : undefined, after: '© <span id="year"></span> …\n<script>document.getElementById("year").textContent = new Date().getFullYear();</script>' },
      where: [...h.ev.slice(0, 2).flatMap((e) => h.at({ url: e.url, detail: '', snippet: year ? `${year}` : e.snippet }, { extra: year ? `© ${year}` : undefined })),
        ...(h.shopify ? [{ label: 'Theme', file: 'sections/footer.liquid', note: 'likely — or the footer’s copyright text setting in the theme editor.' }] : h.wp ? [{ label: 'Theme file', file: `wp-content/themes/${themeName(h.ctx)}/footer.php`, note: 'likely — or Appearance → Customize → Footer.' }] : [])],
    };
  },
  'FUN-13': (h) => {
    const miss = h.ev.map((e) => e.detail.split(':')[0]).filter(Boolean);
    return {
      summary: `Add and link the missing pages: ${miss.join(', ') || 'see the evidence'}.`,
      steps: [h.shopify ? 'Shopify: Settings → Policies → create the privacy / refund / shipping / terms policies; then add them to the footer menu (Online Store → Navigation → Footer).' : h.wp ? 'WordPress: Settings → Privacy creates a privacy page; add the pages to the footer menu (Appearance → Menus).' : 'Create the pages and link them from the footer on every page.'],
      where: h.shopify ? [{ label: 'Shopify admin', note: 'Settings → Policies; Online Store → Navigation → Footer menu.' }] : [{ label: 'Footer menu', note: 'Link the pages from the footer.' }],
    };
  },
};

function hdr(h: H, summary: string, headers: [string, string][], extra: string): Partial<FixHint> {
  const f = h.header(headers);
  return { summary, steps: [...f.steps, extra].filter(Boolean), code: f.code, where: f.where };
}

function cspFor(h: H): string {
  const hosts = new Set<string>();
  for (const d of h.src.all()) {
    const $ = h.src.$(d);
    $('script[src]').each((_, e) => { try { const u = new URL($(e).attr('src')!, d.url); if (u.origin !== new URL(d.url).origin) hosts.add(u.origin); } catch { /* skip */ } });
    if (hosts.size > 12) break;
  }
  const list = [...hosts].slice(0, 12).join(' ');
  return `default-src 'self'; script-src 'self'${list ? ` ${list}` : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; frame-ancestors 'self'; base-uri 'self'; form-action 'self'`;
}

function fileBlock(h: H, summary: string, patterns: string[], extra: string): Partial<FixHint> {
  const k = hostKind(h.ctx);
  const code = k === 'nginx' ? `location ~* (${patterns.join('|')}) {\n  deny all;\n  return 404;\n}`
    : `<FilesMatch "(${patterns.join('|')})">\n  Require all denied\n</FilesMatch>`;
  return { summary, steps: ['Delete the files from the server if they aren’t needed.', 'Block the pattern in the server config so they can’t come back by accident.', extra].filter(Boolean), code: { lang: 'text', after: code }, where: [...headerFix(h.ctx, [['X', 'x']]).where.map((w) => ({ ...w, note: undefined })), ...h.ev.slice(0, 3).map((e) => ({ label: 'Exposed address', url: e.url }))] };
}

const EXPOSED: Record<string, [string, string[]]> = {
  'SEC-20': ['Remove version-control and environment files (.git, .env, .DS_Store) from the public site.', ['/\\.git', '/\\.svn', '/\\.env', '\\.DS_Store']],
  'SEC-21': ['Remove backup and database dump files from the public site.', ['\\.(sql|bak|old|zip|tar|gz)$']],
  'SEC-22': ['Turn off directory listing so folders don’t show their files.', []],
  'SEC-27': ['Remove WordPress readme.html, license.txt and debug.log from the public site.', ['readme\\.html', 'license\\.txt', 'debug\\.log']],
  'SEC-29': ['Remove or block Drupal’s CHANGELOG.txt and install / update scripts.', ['CHANGELOG\\.txt', 'install\\.php', 'update\\.php']],
  'SEC-33': ['Block public access to Magento’s app/etc, var/log and downloader folders.', ['^/app/etc', '^/var/log', '^/downloader']],
  'SEC-43': ['Block or remove the admin tools that are open to the internet (phpMyAdmin, Adminer…).', ['phpmyadmin', 'adminer']],
  'SEC-25': ['Block xmlrpc.php if no app uses it (Jetpack and the mobile app do).', ['xmlrpc\\.php']],
};
for (const [id, [s, pats]] of Object.entries(EXPOSED)) {
  B[id] = (h) => id === 'SEC-22'
    ? { summary: s, steps: ['Add the line below (Apache) or make sure autoindex is off (nginx).'], code: { lang: 'text', after: hostKind(h.ctx) === 'nginx' ? 'autoindex off;' : 'Options -Indexes' }, where: [...headerFix(h.ctx, [['X', 'x']]).where.map((w) => ({ ...w, note: undefined })), ...h.ev.slice(0, 3).map((e) => ({ label: 'Folder', url: e.url }))] }
    : fileBlock(h, s, pats, id === 'SEC-25' ? 'Or use a security plugin’s “disable XML-RPC” switch.' : '');
}
B['SEC-26'] = (h) => ({
  summary: 'Stop WordPress listing user names (?author=1 and /wp-json/wp/v2/users).',
  steps: ['Add the snippet to the theme’s functions.php (or a small plugin), or turn on the security plugin’s user-enumeration setting.'],
  code: { lang: 'php', after: "// functions.php\nadd_filter( 'rest_endpoints', function ( $e ) {\n  if ( ! is_user_logged_in() ) { unset( $e['/wp/v2/users'], $e['/wp/v2/users/(?P<id>[\\d]+)'] ); }\n  return $e;\n} );\nadd_action( 'template_redirect', function () {\n  if ( is_author() && ! is_user_logged_in() ) { wp_redirect( home_url(), 301 ); exit; }\n} );" },
  where: [{ label: 'Theme file', file: `wp-content/themes/${themeName(h.ctx)}/functions.php`, note: 'Use a child theme so updates don’t remove it.' }],
});

function perfFiles(h: H, summary: string): Partial<FixHint> {
  const files = h.ev.filter((e) => (e.snippet ?? e.url) && /^(https?:)?\/\//.test(e.snippet ?? e.url ?? '') && /\.\w{2,5}(\?|$)/.test(e.snippet ?? e.url ?? ''));
  const where = files.slice(0, 6).map((e) => {
    const u = e.snippet ?? e.url!;
    const a = assetWhere(u, h.ctx);
    return a ? { ...a, label: `${a.label}${a.file ? '' : ''} (${e.detail})` } : { label: `File (${e.detail})`, url: u };
  });
  return {
    summary,
    steps: [
      'Start with the largest files under Where.',
      'Images: resize to the size shown and use WebP / AVIF.',
      h.shopify ? 'Apps: every installed app can add scripts to every page; remove unused apps and their App embeds.' : 'Scripts: remove unused plugins / tags; defer the rest.',
      'Re-run the check to see the new total.',
    ],
    where: where.length ? where : h.ev.slice(0, 3).flatMap((e) => h.at(e)),
  };
}

function brokenLink(h: H, kind: 'link' | 'image'): Partial<FixHint> {
  const ev = h.ev[0];
  const target = ev?.snippet ?? '';
  const text = /^"([^"]+)"/.exec(ev?.detail ?? '')?.[1];
  const attr = kind === 'image' ? 'src' : 'href';
  const rel = (() => { try { const u = new URL(target); const home = new URL(h.ctx.home?.finalUrl ?? target); return u.origin === home.origin ? u.pathname + u.search : target; } catch { return target; } })();
  return {
    summary: kind === 'image' ? 'Replace or remove the images / files that fail to load.' : 'Point each broken link to the right page, or remove it.',
    steps: [`${text ? `“${text}” → ` : ''}${target} doesn’t work${ev ? ` (${ev.detail.replace(/^"[^"]+"\s*→\s*/, '')})` : ''}.`, kind === 'image' ? 'Upload the file again or change the address.' : h.shopify ? 'Menu links: Online Store → Navigation. Text links: the page / product description. Or add a URL redirect (Navigation → URL Redirects).' : 'Fix it where the link was written (menu, page content, template), or add a 301 redirect.', ...(h.ev.length > 1 ? [`${h.ev.length - 1} more listed in the evidence.`] : [])],
    code: target ? { lang: 'html', before: `<${kind === 'image' ? 'img' : 'a'} ${attr}="${rel}">`, after: `<${kind === 'image' ? 'img' : 'a'} ${attr}="${kind === 'image' ? '/path/to/existing-image.webp' : '/the-correct-page'}">` } : undefined,
    where: h.ev.slice(0, 4).flatMap((e) => {
      const t = e.snippet ?? '';
      let r = t;
      try { const u = new URL(t); r = u.pathname + u.search; } catch { /* keep */ }
      return h.at({ url: e.url, detail: '', snippet: `${attr}="${t}"` }, { extra: r.length > 3 ? `${attr}="${r}` : undefined });
    }),
  };
}

/** Fallback from the checklist metadata. */
function fallback(h: H): Partial<FixHint> {
  const m = h.r.meta;
  return {
    summary: m.plain || h.r.message,
    steps: [m.rule ? `Aim for: ${m.rule}` : '', m.fixBy && m.fixBy !== '—' ? `Who usually fixes this: ${m.fixBy}${m.effort ? ` (${m.effort.toLowerCase()} job)` : ''}.` : '', 'Work through each item in the evidence, then scan again.'].filter(Boolean),
    where: h.ev.slice(0, 4).flatMap((e) => h.at(e)),
  };
}

// ---------- entry point ----------

/** Adds `fix` to every fail / warn result. Pure (no network); never throws. */
export function addFixHints<T extends FullResult>(results: T[], ctx: FixContext): T[] {
  const src = new Sources(ctx);
  for (const r of results) {
    if (r.id === 'SEO-01') {
      for (const t of (r.data?.titles as { url: string; title: string }[] | undefined) ?? []) if (t?.url && t.title) src.known.titles.set(normUrl(t.url), t.title);
      for (const e of r.evidence ?? []) if (e.url && e.snippet) src.known.titles.set(normUrl(e.url), e.snippet);
    }
    if (r.id === 'SEO-02') for (const e of r.evidence ?? []) if (e.url && e.snippet) src.known.descs.set(normUrl(e.url), e.snippet);
  }
  src.known.text = results.flatMap((r) => (r.evidence ?? []).map((e) => `${e.selector ?? ''} ${e.snippet ?? ''}`)).join('\n').slice(0, 200_000);
  return results.map((r) => {
    if (r.status !== 'fail' && r.status !== 'warn') return r;
    try {
      const h = makeH(r, ctx, src);
      const built = B[r.id]?.(h) ?? null;
      const fb = fallback(h);
      const part = built ?? fb;
      const fix: FixHint = {
        summary: squash(part.summary || fb.summary || r.message),
        steps: (part.steps?.length ? part.steps : fb.steps ?? []).filter(Boolean).map((s) => s.trim()),
        where: dedupeWhere((part.where?.length ? part.where : fb.where) ?? []),
      };
      if (part.code?.after) fix.code = { lang: part.code.lang as Lang, ...(part.code.before ? { before: part.code.before } : {}), after: part.code.after };
      return { ...r, fix };
    } catch {
      return r;
    }
  });
}

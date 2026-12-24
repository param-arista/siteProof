/**
 * Pure rules for the PERF checks: thresholds, formatting and the request-based
 * measurements used when Lighthouse is off (and for the platform checks).
 */
import * as cheerio from 'cheerio';
import type { PageSnapshot, Status } from '../../core/types.js';

export type Grade = Extract<Status, 'pass' | 'warn' | 'fail'>;
type Req = PageSnapshot['requests'][number];

/** Grades a "lower is better" value: ≤ good → pass, ≤ poor → warn, else fail. */
export function gradeLower(value: number, good: number, poor: number): Grade {
  if (value <= good) return 'pass';
  if (value <= poor) return 'warn';
  return 'fail';
}

export const THRESHOLDS = {
  score: { good: 90, poor: 50 },
  lcpMs: { good: 2500, poor: 4000 },
  cls: { good: 0.1, poor: 0.25 },
  tbtMs: { good: 200, poor: 600 },
  inpMs: { good: 200, poor: 500 },
  fcpMs: { good: 1800, poor: 3000 },
  bytes: { good: 2 * 1024 * 1024, poor: 4 * 1024 * 1024 },
  requests: 80,
} as const;

/** Lighthouse score 0–100: ≥ 90 pass, 50–89 warn, < 50 fail. */
export function gradeScore(score: number): Grade {
  if (score >= THRESHOLDS.score.good) return 'pass';
  if (score >= THRESHOLDS.score.poor) return 'warn';
  return 'fail';
}

export function worst(...grades: (Grade | undefined)[]): Grade {
  if (grades.includes('fail')) return 'fail';
  if (grades.includes('warn')) return 'warn';
  return 'pass';
}

export const fmtSeconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
export function fmtBytes(b: number): string {
  if (b >= 1024 * 1024) return `${(b / 1024 / 1024).toFixed(1)} MB`;
  if (b >= 1024) return `${Math.round(b / 1024)} KB`;
  return `${b} bytes`;
}
export const fmtMs = (ms: number) => `${Math.round(ms)} ms`;

/**
 * Registrable domain, roughly: last two labels, or three for two-part public
 * suffixes like co.uk / com.au. Good enough to tell first- from third-party.
 */
export function baseDomain(host: string): string {
  const h = host.toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':') || !h.includes('.')) return h;
  const parts = h.split('.');
  if (parts.length <= 2) return h;
  const sld = parts[parts.length - 2];
  const tld = parts[parts.length - 1];
  const twoPart = tld.length === 2 && (['co', 'com', 'net', 'org', 'gov', 'ac', 'edu', 'ltd', 'plc', 'gen', 'firm', 'ind'].includes(sld) || sld.length <= 2);
  return parts.slice(twoPart ? -3 : -2).join('.');
}

export function isThirdParty(url: string, siteHost: string): boolean {
  try { return baseDomain(new URL(url).hostname) !== baseDomain(siteHost); } catch { return false; }
}

/** Totals from the browser pass (used when Lighthouse is off). */
export function requestTotals(reqs: Req[]): { count: number; bytes: number; biggest: { url: string; bytes: number }[] } {
  const ok = reqs.filter((r) => !r.url.startsWith('data:'));
  const bytes = ok.reduce((s, r) => s + (r.bytes ?? 0), 0);
  const biggest = [...ok].filter((r) => r.bytes).sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0)).slice(0, 5).map((r) => ({ url: r.url, bytes: r.bytes ?? 0 }));
  return { count: ok.length, bytes, biggest };
}

/** Bytes and request count per third-party domain, biggest first. */
export function thirdPartyByDomain(reqs: Req[], siteHost: string): { domain: string; requests: number; bytes: number }[] {
  const m = new Map<string, { domain: string; requests: number; bytes: number }>();
  for (const r of reqs) {
    if (!/^https?:/.test(r.url) || !isThirdParty(r.url, siteHost)) continue;
    const d = baseDomain(new URL(r.url).hostname);
    const e = m.get(d) ?? { domain: d, requests: 0, bytes: 0 };
    e.requests++;
    e.bytes += r.bytes ?? 0;
    m.set(d, e);
  }
  return [...m.values()].sort((a, b) => b.bytes - a.bytes);
}

const IMG_MODERN = /\.(webp|avif|svg)(\?|$)|[?&](format|fm|auto)=(webp|avif|auto)|format=pjpg/i;

/** Heavy images in old formats seen in the browser pass (no Lighthouse). */
export function heavyOldImages(reqs: Req[], minBytes = 150 * 1024): { url: string; bytes: number }[] {
  return reqs
    .filter((r) => r.resourceType === 'image' && (r.bytes ?? 0) >= minBytes && !IMG_MODERN.test(r.url))
    .sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0))
    .map((r) => ({ url: r.url, bytes: r.bytes ?? 0 }));
}

/** Facts read from a page's HTML for PERF-08/09/10/13 without Lighthouse. */
export interface HtmlPerfFacts {
  blockingCss: string[];
  blockingJs: string[];
  imgCount: number;
  imgsWithoutSize: string[];
  firstImgLazy: boolean;
  firstImgSrc?: string;
  preconnects: string[];
  fontFaceSwapMissing: number;
}

/**
 * Pure: HTML → render-blocking candidates in <head>, unsized images, the first
 * image's loading attribute, preconnect hosts. The first image is a stand-in
 * for the LCP image when Lighthouse doesn't run.
 */
export function htmlPerfFacts(html: string): HtmlPerfFacts {
  const $ = cheerio.load(html);
  const blockingCss = $('head link[rel~="stylesheet"]').filter((_, el) => {
    const media = ($(el).attr('media') ?? 'all').trim().toLowerCase();
    return !$(el).attr('disabled') && (media === 'all' || media === 'screen' || media === '');
  }).map((_, el) => $(el).attr('href') ?? '').get();
  const blockingJs = $('head script[src]').filter((_, el) => {
    const s = $(el);
    return s.attr('async') === undefined && s.attr('defer') === undefined && (s.attr('type') ?? '').toLowerCase() !== 'module';
  }).map((_, el) => $(el).attr('src') ?? '').get();
  const imgs = $('body img');
  const imgsWithoutSize = imgs.filter((_, el) => !$(el).attr('width') || !$(el).attr('height')).map((_, el) => $(el).attr('src') ?? '').get().filter(Boolean);
  const first = imgs.first();
  const css = $('style').map((_, el) => $(el).text()).get().join('\n');
  const faces = css.match(/@font-face\s*{[^}]*}/gi) ?? [];
  return {
    blockingCss,
    blockingJs,
    imgCount: imgs.length,
    imgsWithoutSize,
    firstImgLazy: (first.attr('loading') ?? '').toLowerCase() === 'lazy',
    firstImgSrc: first.attr('src'),
    preconnects: $('link[rel~="preconnect"], link[rel~="dns-prefetch"]').map((_, el) => $(el).attr('href') ?? '').get(),
    fontFaceSwapMissing: faces.filter((f) => !/font-display\s*:\s*(swap|optional|fallback)/i.test(f)).length,
  };
}

/** Font files and the hosts they come from. */
export function fontRequests(reqs: Req[]): { urls: string[]; hosts: string[] } {
  const urls = reqs.filter((r) => r.resourceType === 'font' || /\.(woff2?|ttf|otf|eot)(\?|$)/i.test(r.url)).map((r) => r.url);
  const hosts = [...new Set(urls.map((u) => { try { return new URL(u).host; } catch { return ''; } }).filter(Boolean))];
  return { urls: [...new Set(urls)], hosts };
}

/** Font hosts other than the site that have no preconnect hint. */
export function missingPreconnects(fontHosts: string[], preconnects: string[], siteHost: string): string[] {
  const hinted = new Set(preconnects.map((h) => { try { return new URL(h, 'https://x.invalid').host; } catch { return ''; } }));
  return fontHosts.filter((h) => h !== siteHost && !hinted.has(h));
}

/* ---------- Platform checks ---------- */

export interface ShopifyApps {
  /** App scripts grouped by app (theme app extension id, ScriptTag host, or third-party host). */
  apps: { app: string; scripts: string[]; pages: number }[];
  totalScripts: number;
  onEveryPage: string[];
}

/**
 * Pure: Shopify app scripts across the pages. Recognises theme app extensions
 * (cdn.shopify.com/extensions/<id>/…), ScriptTag scripts (`?shop=x.myshopify.com`)
 * and other third-party scripts (most are apps on a Shopify store).
 */
export function shopifyAppScripts(pages: { requests: Req[] }[], siteHost: string): ShopifyApps {
  const byApp = new Map<string, { scripts: Set<string>; pages: Set<number> }>();
  pages.forEach((p, idx) => {
    for (const r of p.requests) {
      if (r.resourceType !== 'script' || !/^https?:/.test(r.url)) continue;
      let u: URL;
      try { u = new URL(r.url); } catch { continue; }
      let app: string | undefined;
      const ext = u.pathname.match(/^\/extensions\/([^/]+)\/(?:[^/]+\/)?/);
      if (u.hostname === 'cdn.shopify.com' && ext) {
        // /extensions/<uuid>/<version>/assets/<file>: name by the file stem
        const file = u.pathname.split('/').pop() ?? ext[1];
        app = `extension ${ext[1].slice(0, 8)} (${file})`;
      } else if (/[?&]shop=[^&]+\.myshopify\.com/i.test(u.search)) {
        app = `ScriptTag: ${u.hostname}`;
      } else if (isThirdParty(r.url, siteHost) && !/(^|\.)(shopify\.com|shopifycdn\.com|shopifysvc\.com|shopifycloud\.com)$/i.test(u.hostname) && u.hostname !== 'cdn.shopify.com') {
        app = baseDomain(u.hostname);
      }
      if (!app) continue;
      const e = byApp.get(app) ?? { scripts: new Set(), pages: new Set() };
      e.scripts.add(r.url.split('?')[0]);
      e.pages.add(idx);
      byApp.set(app, e);
    }
  });
  const apps = [...byApp.entries()].map(([app, e]) => ({ app, scripts: [...e.scripts], pages: e.pages.size }))
    .sort((a, b) => b.scripts.length - a.scripts.length);
  return {
    apps,
    totalScripts: apps.reduce((s, a) => s + a.scripts.length, 0),
    onEveryPage: pages.length > 1 ? apps.filter((a) => a.pages === pages.length).map((a) => a.app) : [],
  };
}

/** Pure: WordPress plugin CSS / JS files on a page, grouped by plugin slug. */
export function wpPluginAssets(reqs: Req[]): { plugins: { slug: string; css: number; js: number }[]; css: number; js: number } {
  const m = new Map<string, { slug: string; css: number; js: number }>();
  for (const r of reqs) {
    const mt = r.url.match(/\/wp-content\/plugins\/([^/?#]+)\/[^?#]*\.(css|js)(\?|#|$)/i);
    if (!mt) continue;
    const e = m.get(mt[1]) ?? { slug: mt[1], css: 0, js: 0 };
    if (mt[2].toLowerCase() === 'css') e.css++; else e.js++;
    m.set(mt[1], e);
  }
  const plugins = [...m.values()].sort((a, b) => b.css + b.js - (a.css + a.js));
  return { plugins, css: plugins.reduce((s, p) => s + p.css, 0), js: plugins.reduce((s, p) => s + p.js, 0) };
}

/** Pure: Magento static-content signing, JS bundling / merging, minification. */
export function magentoStatic(reqs: Req[]): {
  signed: boolean; staticJs: number; bundled: boolean; merged: boolean; minifiedShare: number; cssMerged: boolean; samples: string[];
} {
  const statics = reqs.filter((r) => /\/static\//.test(r.url));
  const js = statics.filter((r) => /\.js(\?|$)/i.test(r.url));
  const signed = statics.some((r) => /\/static\/version\d+\//.test(r.url));
  const bundled = js.some((r) => /\/js\/bundle\/bundle\d*\.(min\.)?js|\/magepack\/|bundle-[^/]+\.js/i.test(r.url));
  const merged = js.some((r) => /\/_cache\/merged\//.test(r.url));
  const cssMerged = statics.some((r) => /\/_cache\/merged\/[^/]+\.css/i.test(r.url));
  const app = js.filter((r) => !/requirejs-config|requirejs\/require/.test(r.url));
  const minifiedShare = app.length ? app.filter((r) => /\.min\.js(\?|$)/i.test(r.url)).length / app.length : 0;
  return { signed, staticJs: js.length, bundled, merged, minifiedShare, cssMerged, samples: js.slice(0, 5).map((r) => r.url) };
}

/* ---------- PageSpeed Insights (CrUX field data) ---------- */

export interface FieldData {
  source: 'page' | 'origin';
  overall?: string; // FAST / AVERAGE / SLOW
  lcp?: { p75: number; category: string };
  cls?: { p75: number; category: string };
  inp?: { p75: number; category: string };
}

/** Pure: PSI response → field metrics, or null when Google has no data. */
export function parsePsiField(json: any): FieldData | null {
  const pick = (le: any, source: 'page' | 'origin'): FieldData | null => {
    const m = le?.metrics;
    if (!m || !Object.keys(m).length) return null;
    const metric = (k: string, scale = 1) => (m[k] && typeof m[k].percentile === 'number' ? { p75: m[k].percentile / scale, category: String(m[k].category ?? '') } : undefined);
    const fd: FieldData = {
      source,
      overall: le.overall_category,
      lcp: metric('LARGEST_CONTENTFUL_PAINT_MS'),
      cls: metric('CUMULATIVE_LAYOUT_SHIFT_SCORE', 100),
      inp: metric('INTERACTION_TO_NEXT_PAINT'),
    };
    return fd.lcp || fd.cls || fd.inp ? fd : null;
  };
  const le = json?.loadingExperience;
  if (le && !le.origin_fallback) {
    const p = pick(le, 'page');
    if (p) return p;
  }
  return pick(json?.originLoadingExperience, 'origin') ?? (le?.origin_fallback ? pick(le, 'origin') : null);
}

/** Pure: grades field data — all three "good" → pass, any "poor" → fail, else warn. */
export function gradeField(fd: FieldData): Grade {
  const cats = [fd.lcp, fd.cls, fd.inp].filter(Boolean).map((m) => m!.category);
  if (cats.includes('SLOW')) return 'fail';
  if (cats.length === 3 && cats.every((c) => c === 'FAST')) return 'pass';
  return 'warn';
}

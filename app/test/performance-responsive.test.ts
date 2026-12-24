import { describe, expect, it } from 'vitest';
import { summarizeLhr, type Lhr } from '../src/checks/lib/perf-lighthouse.js';
import {
  baseDomain, fmtBytes, fontRequests, gradeField, gradeLower, gradeScore, heavyOldImages, htmlPerfFacts,
  isThirdParty, magentoStatic, missingPreconnects, parsePsiField, requestTotals, shopifyAppScripts,
  thirdPartyByDomain, worst, wpPluginAssets,
} from '../src/checks/lib/perf-rules.js';
import {
  gradeViewport, horizontalScroll, mergeBySelector, parseViewportContent, screenshotHeight, viewportFromHtml,
  type LayoutReport,
} from '../src/checks/lib/res-rules.js';

const req = (url: string, resourceType = 'script', bytes = 1000) => ({ url, method: 'GET', resourceType, status: 200, bytes });

describe('perf grading', () => {
  it('grades Lighthouse score bands', () => {
    expect(gradeScore(95)).toBe('pass');
    expect(gradeScore(90)).toBe('pass');
    expect(gradeScore(89)).toBe('warn');
    expect(gradeScore(50)).toBe('warn');
    expect(gradeScore(49)).toBe('fail');
  });
  it('grades lower-is-better metrics', () => {
    expect(gradeLower(2500, 2500, 4000)).toBe('pass');
    expect(gradeLower(3000, 2500, 4000)).toBe('warn');
    expect(gradeLower(4100, 2500, 4000)).toBe('fail');
    expect(worst('pass', undefined, 'warn')).toBe('warn');
    expect(worst('pass', 'fail')).toBe('fail');
  });
  it('formats bytes', () => {
    expect(fmtBytes(500)).toBe('500 bytes');
    expect(fmtBytes(2048)).toBe('2 KB');
    expect(fmtBytes(3.4 * 1024 * 1024)).toBe('3.4 MB');
  });
});

describe('first / third party', () => {
  it('finds the registrable domain', () => {
    expect(baseDomain('www.shop.example.com')).toBe('example.com');
    expect(baseDomain('cdn.example.co.uk')).toBe('example.co.uk');
    expect(baseDomain('shop.example.com.au')).toBe('example.com.au');
    expect(baseDomain('127.0.0.1')).toBe('127.0.0.1');
    expect(baseDomain('127.0.0.1:4320')).toBe('127.0.0.1');
    expect(isThirdParty('http://127.0.0.1:4320/a.png', '127.0.0.1:4320')).toBe(false);
  });
  it('tells third-party requests apart', () => {
    expect(isThirdParty('https://static.example.com/a.js', 'www.example.com')).toBe(false);
    expect(isThirdParty('https://www.googletagmanager.com/gtm.js', 'www.example.com')).toBe(true);
    const tp = thirdPartyByDomain([
      req('https://www.example.com/a.js'),
      req('https://www.googletagmanager.com/gtm.js', 'script', 5000),
      req('https://www.google-analytics.com/g.js', 'script', 2000),
      req('https://ssl.google-analytics.com/c.gif', 'image', 100),
    ], 'www.example.com');
    expect(tp.map((t) => t.domain)).toEqual(['googletagmanager.com', 'google-analytics.com']);
    expect(tp[1]).toMatchObject({ requests: 2, bytes: 2100 });
  });
  it('totals requests and ignores data URLs', () => {
    const t = requestTotals([req('https://a.com/x.js', 'script', 300), req('data:image/png;base64,xx', 'image', 0), req('https://a.com/y.png', 'image', 700)]);
    expect(t).toMatchObject({ count: 2, bytes: 1000 });
    expect(t.biggest[0].url).toBe('https://a.com/y.png');
  });
});

describe('HTML facts without Lighthouse', () => {
  const html = `<html><head>
    <link rel="stylesheet" href="/a.css"><link rel="stylesheet" href="/print.css" media="print">
    <script src="/blocking.js"></script><script src="/async.js" async></script><script type="module" src="/m.js"></script>
    <link rel="preconnect" href="https://fonts.gstatic.com">
    <style>@font-face{font-family:A;src:url(a.woff2)} @font-face{font-family:B;font-display:swap;src:url(b.woff2)}</style>
    </head><body><img src="/hero.jpg" loading="lazy"><img src="/b.jpg" width="10" height="10"></body></html>`;
  it('finds blocking files, unsized images, lazy first image, preconnects', () => {
    const f = htmlPerfFacts(html);
    expect(f.blockingCss).toEqual(['/a.css']);
    expect(f.blockingJs).toEqual(['/blocking.js']);
    expect(f.imgsWithoutSize).toEqual(['/hero.jpg']);
    expect(f.firstImgLazy).toBe(true);
    expect(f.preconnects).toEqual(['https://fonts.gstatic.com']);
    expect(f.fontFaceSwapMissing).toBe(1);
  });
  it('flags heavy old-format images only', () => {
    const imgs = heavyOldImages([
      req('https://a.com/big.jpg', 'image', 500_000),
      req('https://a.com/big.webp', 'image', 500_000),
      req('https://cdn.a.com/x.jpg?format=webp', 'image', 500_000),
      req('https://a.com/small.png', 'image', 10_000),
    ]);
    expect(imgs.map((i) => i.url)).toEqual(['https://a.com/big.jpg']);
  });
  it('counts fonts and missing preconnects', () => {
    const f = fontRequests([req('https://fonts.gstatic.com/a.woff2', 'font'), req('https://use.typekit.net/b.woff', 'other'), req('https://site.com/c.woff2', 'font')]);
    expect(f.urls).toHaveLength(3);
    expect(missingPreconnects(f.hosts, ['https://fonts.gstatic.com'], 'site.com')).toEqual(['use.typekit.net']);
  });
});

describe('platform scripts', () => {
  it('groups Shopify app scripts and finds those on every page', () => {
    const p1 = { requests: [
      req('https://cdn.shopify.com/extensions/0123456789abcdef/1.0.0/assets/reviews.js'),
      req('https://cdn.shopify.com/s/files/1/t/2/assets/theme.js'),
      req('https://static.klaviyo.com/onsite/js/klaviyo.js'),
      req('https://app.example-app.com/widget.js?shop=store.myshopify.com'),
    ] };
    const p2 = { requests: [req('https://static.klaviyo.com/onsite/js/klaviyo.js')] };
    const a = shopifyAppScripts([p1, p2], 'store.com');
    expect(a.apps.map((x) => x.app).sort()).toEqual(['ScriptTag: app.example-app.com', 'extension 01234567 (reviews.js)', 'klaviyo.com'].sort());
    expect(a.onEveryPage).toEqual(['klaviyo.com']);
    expect(a.totalScripts).toBe(3);
  });
  it('counts WordPress plugin files by slug', () => {
    const w = wpPluginAssets([
      req('https://s.com/wp-content/plugins/contact-form-7/includes/css/styles.css?ver=5', 'stylesheet'),
      req('https://s.com/wp-content/plugins/contact-form-7/includes/js/index.js?ver=5'),
      req('https://s.com/wp-content/plugins/elementor/assets/js/frontend.min.js'),
      req('https://s.com/wp-content/themes/astra/style.css', 'stylesheet'),
    ]);
    expect(w.plugins[0]).toEqual({ slug: 'contact-form-7', css: 1, js: 1 });
    expect(w).toMatchObject({ css: 1, js: 2 });
  });
  it('reads Magento signing, bundling and minification', () => {
    const m = magentoStatic([
      req('https://m.com/static/version1700000000/frontend/Magento/luma/en_US/requirejs/require.min.js'),
      req('https://m.com/static/version1700000000/frontend/Magento/luma/en_US/js/bundle/bundle0.min.js'),
      req('https://m.com/static/version1700000000/frontend/Magento/luma/en_US/mage/common.js'),
    ]);
    expect(m).toMatchObject({ signed: true, bundled: true, merged: false, staticJs: 3 });
    expect(m.minifiedShare).toBe(0.5);
    expect(magentoStatic([req('https://m.com/static/frontend/x/y.js')]).signed).toBe(false);
  });
});

describe('PageSpeed field data', () => {
  const metrics = (lcp: string, cls: string, inp: string) => ({
    LARGEST_CONTENTFUL_PAINT_MS: { percentile: 2100, category: lcp },
    CUMULATIVE_LAYOUT_SHIFT_SCORE: { percentile: 5, category: cls },
    INTERACTION_TO_NEXT_PAINT: { percentile: 180, category: inp },
  });
  it('parses page-level data and scales CLS', () => {
    const fd = parsePsiField({ loadingExperience: { metrics: metrics('FAST', 'FAST', 'FAST'), overall_category: 'FAST' } })!;
    expect(fd.source).toBe('page');
    expect(fd.cls!.p75).toBe(0.05);
    expect(gradeField(fd)).toBe('pass');
  });
  it('falls back to origin data and returns null with none', () => {
    const fd = parsePsiField({ loadingExperience: { origin_fallback: true, metrics: metrics('FAST', 'SLOW', 'AVERAGE') }, originLoadingExperience: { metrics: metrics('FAST', 'SLOW', 'AVERAGE') } })!;
    expect(fd.source).toBe('origin');
    expect(gradeField(fd)).toBe('fail');
    expect(gradeField({ ...fd, cls: { p75: 0.15, category: 'AVERAGE' } })).toBe('warn');
    expect(parsePsiField({ loadingExperience: { id: 'x' } })).toBeNull();
  });
});

describe('Lighthouse summary', () => {
  const lhr: Lhr = {
    finalDisplayedUrl: 'https://s.com/',
    categories: { performance: { score: 0.42 } },
    audits: {
      'largest-contentful-paint': { numericValue: 5200 },
      'cumulative-layout-shift': { numericValue: 0.02 },
      'total-blocking-time': { numericValue: 340 },
      'first-contentful-paint': { numericValue: 2100 },
      'total-byte-weight': { numericValue: 3_000_000, details: { items: [{ url: 'https://s.com/hero.png', totalBytes: 1_900_000 }] } },
      'network-requests': { details: { items: [{}, {}, {}] } },
      'lcp-discovery-insight': { details: { items: [
        { type: 'checklist', items: { priorityHinted: { value: false }, requestDiscoverable: { value: true }, eagerlyLoaded: { value: false } } },
        { type: 'node', selector: 'main > img', snippet: '<img src="/hero.png" loading="lazy">' },
      ] } },
      'image-delivery-insight': { numericValue: 1_500_000, details: { items: [{ url: 'https://s.com/hero.png', wastedBytes: 1_500_000, node: { type: 'node', selector: 'main > img' }, subItems: { items: [{ reason: 'Use WebP.' }] } }] } },
      'render-blocking-insight': { numericValue: 900, details: { items: [{ url: 'https://s.com/a.js', totalBytes: 300_000, wastedMs: 900 }] } },
      'unused-javascript': { details: { overallSavingsBytes: 200_000, items: [{ url: 'https://s.com/a.js', wastedBytes: 200_000 }] } },
      'third-parties-insight': { details: { items: [{ entity: 'Google Tag Manager', transferSize: 90_000, mainThreadTime: 120 }, { entity: { text: 'Hotjar' }, transferSize: 200_000, mainThreadTime: 50 }] } },
      'font-display-insight': { details: { items: [{ url: 'https://f.com/a.woff2', wastedMs: 80 }] } },
    },
  };
  it('extracts metrics, LCP element and opportunities', () => {
    const s = summarizeLhr(lhr, 'mobile');
    expect(s).toMatchObject({ score: 42, lcpMs: 5200, cls: 0.02, tbtMs: 340, fcpMs: 2100, totalBytes: 3_000_000, requestCount: 3 });
    expect(s.lcpElement).toMatchObject({ isImage: true, lazy: true, priorityHinted: false, discoverable: true, selector: 'main > img' });
    expect(s.images.items[0].reasons).toEqual(['Use WebP.']);
    expect(s.renderBlocking.savingsMs).toBe(900);
    expect(s.unusedJs.bytes).toBe(200_000);
    expect(s.unusedCss.bytes).toBe(0);
    expect(s.thirdParties.map((t) => t.entity)).toEqual(['Hotjar', 'Google Tag Manager']);
    expect(s.fontDisplay[0].wastedMs).toBe(80);
  });
  it('copes with an empty report', () => {
    const s = summarizeLhr({ audits: {}, runtimeError: { code: 'NO_FCP', message: 'no paint' } }, 'desktop');
    expect(s.score).toBeNull();
    expect(s.lcpElement).toBeUndefined();
    expect(s.runtimeError).toContain('NO_FCP');
  });
});

describe('viewport meta (RES-04)', () => {
  it('passes the standard tag', () => {
    expect(gradeViewport(parseViewportContent('width=device-width, initial-scale=1')).status).toBe('pass');
  });
  it('fails a missing tag or fixed width', () => {
    expect(gradeViewport(viewportFromHtml('<html><head></head></html>')).status).toBe('fail');
    expect(gradeViewport(parseViewportContent('width=1024')).status).toBe('fail');
  });
  it('warns on zoom disabled or missing initial-scale', () => {
    const v = viewportFromHtml('<meta name="Viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">');
    expect(v).toMatchObject({ width: 'device-width', initialScale: 1, maximumScale: 1, userScalable: false });
    const g = gradeViewport(v);
    expect(g.status).toBe('warn');
    expect(g.problems).toHaveLength(2);
    expect(gradeViewport(parseViewportContent('width=device-width')).status).toBe('warn');
    expect(gradeViewport(parseViewportContent('width=device-width; initial-scale=1.0')).status).toBe('pass');
  });
});

describe('layout rules (RES-02 / RES-03)', () => {
  const base: LayoutReport = { innerWidth: 375, docScrollWidth: 375, bodyClipsX: false, offenders: [], clipped: [], textOverflow: [], wideTables: [] };
  it('detects page and main sideways scroll', () => {
    expect(horizontalScroll(base)).toEqual({ page: false, main: false, byPx: 0 });
    expect(horizontalScroll({ ...base, docScrollWidth: 376 }).page).toBe(false); // 1 px tolerance
    expect(horizontalScroll({ ...base, docScrollWidth: 1216 })).toMatchObject({ page: true, byPx: 841 });
    expect(horizontalScroll({ ...base, mainScroll: { scrollWidth: 500, clientWidth: 375, selector: 'main' } })).toMatchObject({ main: true, byPx: 125 });
  });
  it('merges offenders across widths', () => {
    const m = mergeBySelector([
      { width: 375, url: 'u', items: [{ selector: '#a', overflowPx: 825 }] },
      { width: 768, url: 'u', items: [{ selector: '#a', overflowPx: 432 }, { selector: '#b', overflowPx: 10 }] },
    ]);
    expect(m[0]).toMatchObject({ selector: '#a', overflowPx: 825, widths: [375, 768] });
    expect(m).toHaveLength(2);
  });
  it('caps screenshot height', () => {
    expect(screenshotHeight(20000, 812)).toBe(6000);
    expect(screenshotHeight(300, 812)).toBe(812);
    expect(screenshotHeight(2400.4, 812)).toBe(2401);
  });
});

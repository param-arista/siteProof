import { describe, expect, it } from 'vitest';
import {
  addFixHints, assetWhere, contrastRatio, cssTarget, cutWords, parseHex, passingColour, sectionTypeFromKey,
  suggestDescription, suggestTitle, type FixContext,
} from '../src/core/fix-hints.js';
import { META } from '../src/core/meta.js';
import type { Detection, Evidence, FullResult, Status } from '../src/core/types.js';

const det = (over: Partial<Detection> = {}): Detection => ({
  platform: 'custom', plugins: [], frontEnd: [], hosting: [], isStore: false, environment: 'live', signals: [], ...over,
});

const res = (id: string, status: Status, message: string, evidence: Evidence[] = [], data?: Record<string, unknown>): FullResult => {
  const meta = META.get(id)!;
  return { id, status, message, evidence, data, meta, severity: meta.severity };
};

// A Shopify-style page: the served HTML has the sections; the rendered DOM adds an app widget.
const SERVED = [
  '<!doctype html>', // 1
  '<html lang="en">', // 2
  '<head>', // 3
  '  <title>8THWNDR</title>', // 4
  '  <meta name="description" content="8THWNDR\'s Official Online Store. EST 2017.">', // 5
  '  <link rel="stylesheet" href="//shop.example/cdn/shop/t/29/assets/base.css?v=1">', // 6
  '  <style>.wndr-drop__time-zone { color: #b8b8b8; }</style>', // 7
  '</head>', // 8
  '<body>', // 9
  '<div id="shopify-section-template--27899865071840__wndr_drop_details_4pALK7" class="shopify-section">', // 10
  '  <h1>HOLIDAY DROP</h1>', // 11
  '  <h1>BLACK FRIDAY DROP</h1>', // 12
  '  <p class="x"><span class="wndr-drop__time-zone">EST</span></p>', // 13
  '</div>', // 14
  '<div id="shopify-section-sections--27899865071840__wndr_footer" class="shopify-section shopify-section-group-footer-group">', // 15
  '  <h2 id="cart-drawer-heading">Cart</h2>', // 16
  '  <h2 id="cart-drawer-heading">Cart</h2>', // 17
  '  <input id="mce-EMAIL" type="text" placeholder="Email Address">', // 18
  '</div>', // 19
  '</body></html>',
].join('\n');
const RENDERED = SERVED.replace('</body>', '<div class="app-widget"><img src="https://cdn.app.example/flag.svg"></div>\n</body>');

const shopCtx = (over: Partial<FixContext> = {}): FixContext => ({
  detection: det({ platform: 'shopify', isStore: true, hosting: ['Shopify (hosted)'] }),
  home: { url: 'https://shop.example/', finalUrl: 'https://shop.example/', body: SERVED, headers: {} },
  pages: [{ url: 'https://shop.example/', finalUrl: 'https://shop.example/', html: RENDERED }],
  now: new Date('2026-12-24T00:00:00Z'),
  ...over,
});

describe('colour contrast', () => {
  it('finds the nearest colour that passes', () => {
    const c = passingColour('#b8b8b8', '#f2f2f2', 4.5)!;
    expect(c.ratio).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(parseHex(c.hex)!, parseHex('#f2f2f2')!)).toBeGreaterThanOrEqual(4.5);
    expect(parseHex(c.hex)![0]).toBeLessThan(0xb8); // darker on a light background
  });
  it('lightens on dark backgrounds', () => {
    const c = passingColour('#444444', '#111111', 4.5)!;
    expect(parseHex(c.hex)![0]).toBeGreaterThan(0x44);
  });
});

describe('small helpers', () => {
  it('maps a Shopify section key to its likely file', () => {
    expect(sectionTypeFromKey('wndr_drop_details_4pALK7').type).toBe('wndr-drop-details');
    expect(sectionTypeFromKey('wndr_footer').type).toBe('wndr-footer');
    expect(sectionTypeFromKey('main', 'https://x.com/products/a').type).toBe('main-product');
  });
  it('turns selectors into readable CSS targets', () => {
    expect(cssTarget('div > span', '<span class="wndr-drop__time-zone">EST</span>')).toBe('.wndr-drop__time-zone');
    expect(cssTarget('div > wndr-quick-add > ul > li:nth-of-type(5) > button')).toBe('wndr-quick-add button');
    expect(cssTarget('body.page > a.skip-to-content-link.button-secondary')).toBe('.skip-to-content-link');
    expect(cssTarget('#mce-EMAIL')).toBe('#mce-EMAIL');
  });
  it('suggests titles of 30–60 characters', () => {
    const home = suggestTitle('8THWNDR', '8THWNDR', "8THWNDR's Official Online Store. EST 2017.");
    expect(home).toBe('8THWNDR – Official Online Store');
    const coll = suggestTitle('ALL PRODUCTS – 8THWNDR', '8THWNDR', "8THWNDR's Official Online Store. EST 2017.");
    expect(coll).toBe('All Products – Official Online Store | 8THWNDR');
    const long = suggestTitle('A very long product title that goes on and on about the jacket and its pockets – 8THWNDR', '8THWNDR', '');
    expect(long.length).toBeLessThanOrEqual(60);
    expect(long.endsWith('| 8THWNDR')).toBe(true);
  });
  it('suggests descriptions from the page text', () => {
    const d = suggestDescription('Short.', 'Contact', 'Write to us any time about orders, returns and sizing; we answer within one working day.');
    expect(d.length).toBeGreaterThanOrEqual(70);
    expect(d.length).toBeLessThanOrEqual(160);
    expect(cutWords('one two three four', 9)).toBe('one two');
  });
  it('names the file behind an asset URL', () => {
    const ctx = shopCtx();
    expect(assetWhere('https://shop.example/cdn/shop/t/29/assets/base.css?v=1', ctx)?.file).toBe('assets/base.css');
    expect(assetWhere('//shop.example/cdn/shop/t/29/compiled_assets/styles.css', ctx)?.file).toMatch(/stylesheet/);
    expect(assetWhere('https://shop.example/cdn/shopifycloud/portable-wallets/x.css', ctx)?.label).toMatch(/Shopify’s own/);
    const wp = { ...ctx, detection: det({ platform: 'wordpress' }) };
    expect(assetWhere('https://shop.example/wp-content/plugins/contact-form-7/includes/css/styles.css', wp)?.file).toBe('wp-content/plugins/contact-form-7/');
    expect(assetWhere('https://shop.example/wp-content/themes/astra/assets/css/main.css', wp)?.file).toBe('wp-content/themes/astra/assets/css/main.css');
  });
});

describe('addFixHints', () => {
  it('only touches fail / warn results', () => {
    const out = addFixHints([res('SEO-01', 'pass', 'ok'), res('SEO-02', 'info', 'x')], shopCtx());
    expect(out.every((r) => !r.fix)).toBe(true);
  });

  it('finds the line, the section file and a passing colour for a contrast problem', () => {
    const [r] = addFixHints([res('A11Y-02', 'fail', 'Too light', [{
      url: 'https://shop.example/', detail: 'Contrast 1.77:1, needs 4.5:1 (text #b8b8b8 on #f2f2f2)',
      selector: '.x > .wndr-drop__time-zone', snippet: '<span class="wndr-drop__time-zone">EST</span>',
    }])], shopCtx());
    const fix = r.fix!;
    const line = fix.where.find((w) => w.label.startsWith('View source of /, line'));
    expect(line?.line).toBe(13);
    expect(fix.where.find((w) => w.label.startsWith('CSS rule'))?.line).toBe(7);
    const file = fix.where.find((w) => w.file === 'sections/wndr-drop-details.liquid');
    expect(file?.note).toMatch(/^likely/);
    expect(fix.where.some((w) => w.file === 'templates/index.json')).toBe(true);
    expect(fix.code?.lang).toBe('css');
    expect(fix.code?.after).toMatch(/\.wndr-drop__time-zone \{\n {2}color: #[0-9a-f]{6};/);
  });

  it('says when an element is only in the rendered page (added by JavaScript)', () => {
    const [r] = addFixHints([res('PERF-08', 'warn', 'Unsized', [{
      url: 'https://shop.example/', detail: 'Image has no width / height attributes', snippet: 'https://cdn.app.example/flag.svg',
    }])], shopCtx());
    const w = r.fix!.where.find((x) => x.line);
    expect(w?.label).toMatch(/^Rendered HTML of \/, line 20/);
    expect(w?.note).toMatch(/added by JavaScript/);
    expect(r.fix!.where.some((x) => /Outside service: cdn\.app\.example/.test(x.label))).toBe(true);
  });

  it('lists every line of a duplicate id', () => {
    const [r] = addFixHints([res('A11Y-10', 'warn', 'dup', [{ url: 'https://shop.example/', detail: 'id="cart-drawer-heading" is used more than once', selector: '#cart-drawer-heading' }])], shopCtx());
    expect(r.fix!.where[0].label).toContain('lines 16, 17');
    expect(r.fix!.where.some((w) => w.file === 'sections/footer-group.json')).toBe(true);
    expect(r.fix!.code?.after).toContain('{{ section.id }}');
  });

  it('builds a label with the field’s real id', () => {
    const [r] = addFixHints([res('FORM-04', 'fail', 'no label', [{ url: 'https://shop.example/', detail: 'newsletter form: "Email Address" field has only placeholder text, no label', selector: '#mce-EMAIL' }])], shopCtx());
    expect(r.fix!.code?.after).toContain('<label for="mce-EMAIL">Email Address</label>');
    expect(r.fix!.where.find((w) => w.line)?.line).toBe(18);
  });

  it('points SEO titles to the Shopify admin field and fills real suggestions', () => {
    const [r] = addFixHints([res('SEO-01', 'warn', 'short', [{ url: 'https://shop.example/', detail: 'Title is 7 characters', snippet: '8THWNDR' }])], shopCtx());
    expect(r.fix!.where[0].note).toMatch(/Online Store → Preferences/);
    expect(r.fix!.where.some((w) => w.line === 4)).toBe(true);
    expect(r.fix!.code?.after).toContain('<title>8THWNDR – Official Online Store</title>');
  });

  it('marks extra H1s with their lines', () => {
    const [r] = addFixHints([res('SEO-03', 'warn', '2 H1', [{ url: 'https://shop.example/', detail: '2 H1 headings', snippet: 'HOLIDAY DROP | BLACK FRIDAY DROP' }])], shopCtx());
    expect(r.fix!.where[0].label).toContain('lines 11, 12');
    expect(r.fix!.code?.after).toBe('<h2>BLACK FRIDAY DROP</h2>');
  });

  it('never invents a line number', () => {
    const [r] = addFixHints([res('A11Y-02', 'fail', 'x', [{ url: 'https://shop.example/pages/other', detail: 'Contrast 2:1, needs 4.5:1 (text #999999 on #ffffff)', selector: '.nope' }])], shopCtx());
    expect(r.fix!.where.every((w) => w.line === undefined)).toBe(true);
  });

  it('gives header lines per host', () => {
    const vercel = addFixHints([res('SEC-08', 'fail', 'no nosniff')], shopCtx({ detection: det({ hosting: ['Vercel'] }) }))[0].fix!;
    expect(vercel.where[0].file).toBe('vercel.json');
    expect(vercel.code?.after).toContain('"X-Content-Type-Options"');
    const nginx = addFixHints([res('SEC-08', 'fail', 'no nosniff')], shopCtx({ detection: det(), home: { url: 'https://a.example/', finalUrl: 'https://a.example/', body: '', headers: { server: 'nginx/1.25' } } }))[0].fix!;
    expect(nginx.code?.after).toBe('add_header X-Content-Type-Options "nosniff" always;');
    const wp = addFixHints([res('SEC-05', 'fail', 'no hsts')], shopCtx({ detection: det({ platform: 'wordpress' }) }))[0].fix!;
    expect(wp.where[0].file).toMatch(/\.htaccess/);
    expect(wp.code?.after).toContain('Header always set Strict-Transport-Security');
    const shop = addFixHints([res('SEC-12', 'warn', 'cookie')], shopCtx())[0].fix!;
    expect(shop.code?.after).toContain('Secure; HttpOnly; SameSite=Lax');
  });

  it('uses Yoast fields on WordPress', () => {
    const ctx = shopCtx({ detection: det({ platform: 'wordpress', plugins: ['wordpress-seo'], theme: 'astra' }) });
    const [r] = addFixHints([res('SEO-02', 'fail', 'missing', [{ url: 'https://shop.example/', detail: 'No meta description' }])], ctx);
    expect(r.fix!.where[0].label).toBe('Yoast SEO');
    expect(r.fix!.where.some((w) => w.file === 'wp-content/themes/astra/header.php')).toBe(true);
  });

  it('falls back to the checklist rule for checks without a builder', () => {
    const [r] = addFixHints([res('FUN-12', 'warn', 'Menu problem')], shopCtx());
    expect(r.fix!.summary.length).toBeGreaterThan(5);
    expect(r.fix!.steps.length).toBeGreaterThan(0);
  });
});

import { describe, expect, it } from 'vitest';
import { accessNeeded, basicRealm } from '../src/core/access.js';
import { detectPlatform, hostingFromHeaders, lockedPage, maintenancePage, stagingHost } from '../src/core/detect.js';
import { acceptableUrl, classifyUrl, extractLinks, parseSitemap, pickPages, robotsSitemaps, urlKey } from '../src/core/discover.js';
import type { HttpResponse } from '../src/core/types.js';

function res(body: string, extra: Partial<HttpResponse> = {}): HttpResponse {
  const url = extra.finalUrl ?? 'https://shop.example.com/';
  return {
    url, finalUrl: url, status: 200, headers: {}, setCookies: [], body, redirects: [], ttfbMs: 1, totalMs: 1, ...extra,
  };
}

describe('detectPlatform', () => {
  it('WordPress with version, theme, plugins', () => {
    const d = detectPlatform(res(`<meta name="generator" content="WordPress 6.4.2">
      <link rel="stylesheet" href="/wp-content/themes/astra-child/style.css"><link href="/wp-content/themes/astra/x.css">
      <link href="/wp-content/themes/astra-child/y.css">
      <script src="/wp-content/plugins/elementor/a.js"></script><script src="/wp-includes/js/jquery/jquery.min.js?ver=3.7.1"></script>`));
    expect(d.platform).toBe('wordpress');
    expect(d.version).toBe('6.4.2');
    expect(d.theme).toBe('astra-child (with astra)');
    expect(d.plugins).toContain('elementor');
    expect(d.frontEnd).toContain('jQuery 3.7.1');
    expect(d.isStore).toBe(false);
  });

  it('WordPress version from ?ver= when there is no generator', () => {
    const d = detectPlatform(res(`<script src="/wp-includes/js/wp-emoji-release.min.js?ver=6.3.1"></script><link href="/wp-content/themes/twentytwentyfour/style.css">`));
    expect(d.platform).toBe('wordpress');
    expect(d.version).toBe('6.3.1');
  });

  it('WooCommerce beats WordPress and is a store', () => {
    const d = detectPlatform(res(`<body class="home woocommerce"><link href="/wp-content/plugins/woocommerce/a.css"><link href="/wp-includes/x.css">`));
    expect(d.platform).toBe('woocommerce');
    expect(d.isStore).toBe(true);
  });

  it('Shopify with theme and apps', () => {
    const d = detectPlatform(res(`<script>window.Shopify = window.Shopify || {}; Shopify.shop = "x.myshopify.com";
      Shopify.theme = {"name":"Dawn","id":123,"theme_store_id":887,"role":"main"};</script>
      <link href="//cdn.shopify.com/s/files/1/theme.css">
      <script>(function(){function asyncLoad(){var urls = ["https:\\/\\/static.klaviyo.com\\/onsite\\/js\\/klaviyo.js?company_id=1","https:\\/\\/cdn.judge.me\\/widget.js"];}})()</script>`,
    { headers: { 'x-shopid': '1', 'powered-by': 'Shopify', 'cf-ray': 'abc' }, setCookies: ['_shopify_y=abc; Path=/'] }));
    expect(d.platform).toBe('shopify');
    expect(d.theme).toBe('Dawn');
    expect(d.plugins).toEqual(expect.arrayContaining(['static.klaviyo.com', 'cdn.judge.me']));
    expect(d.hosting).toEqual(expect.arrayContaining(['Cloudflare', 'Shopify (hosted)']));
    expect(d.isStore).toBe(true);
    expect(d.environment).toBe('live');
  });

  it('Magento 2 with frontend theme', () => {
    const d = detectPlatform(res(`<link href="/static/version1700000000/frontend/Smartwave/porto/en_US/css/styles.css">
      <script type="text/x-magento-init">{"*":{"Magento_Ui/js/core/app":{}, "Amasty_Label/js/x":{}}}</script>`,
    { headers: { 'x-magento-tags': 'cms' } }));
    expect(d.platform).toBe('magento');
    expect(d.theme).toBe('Smartwave/porto');
    expect(d.plugins).toContain('Amasty_Label');
  });

  it('Drupal from header, modules and theme', () => {
    const d = detectPlatform(res(`<script type="application/json" data-drupal-selector="drupal-settings-json">{}</script>
      <link href="/core/modules/system/css/x.css"><link href="/modules/contrib/webform/css/a.css"><link href="/themes/custom/acme/css/s.css">`,
    { headers: { 'x-generator': 'Drupal 10 (https://www.drupal.org)' } }));
    expect(d.platform).toBe('drupal');
    expect(d.version).toBe('10');
    expect(d.plugins).toContain('webform');
    expect(d.plugins).not.toContain('system');
    expect(d.theme).toBe('acme');
  });

  it('Joomla, BigCommerce, PrestaShop', () => {
    expect(detectPlatform(res(`<meta name="generator" content="Joomla! - Open Source Content Management"><script src="/media/system/js/core.js"></script><link href="/templates/cassiopeia/css/t.css">`)).platform).toBe('joomla');
    expect(detectPlatform(res(`<script src="https://cdn11.bigcommerce.com/s-abc/stencil/x.js"></script>`)).platform).toBe('bigcommerce');
    const ps = detectPlatform(res(`<script>var prestashop = {"cart":{}};</script><link href="/modules/ps_shoppingcart/x.css"><link href="/themes/classic/assets/css/theme.css">`));
    expect(ps.platform).toBe('prestashop');
    expect(ps.theme).toBe('classic');
    expect(ps.isStore).toBe(true);
  });

  it('Wix, Squarespace, Webflow', () => {
    expect(detectPlatform(res(`<meta name="generator" content="Wix.com Website Builder"><img src="https://static.wixstatic.com/media/a.jpg">`)).platform).toBe('wix');
    expect(detectPlatform(res(`<script>Static.SQUARESPACE_CONTEXT = {};</script><img src="https://images.squarespace-cdn.com/x"><link href="https://static1.squarespace.com/static/x.css">`)).platform).toBe('squarespace');
    expect(detectPlatform(res(`<html data-wf-page="1" data-wf-site="2"><meta content="Webflow" name="generator"><script src="https://cdn.prod.website-files.com/x/js/webflow.abc.js"></script>`)).platform).toBe('webflow');
  });

  it('headless Next.js is custom with a front-end stack', () => {
    const d = detectPlatform(res(`<script id="__NEXT_DATA__" type="application/json">{}</script><script src="/_next/static/chunks/main.js"></script>`,
      { headers: { 'x-vercel-id': 'bom1::abc', server: 'Vercel', 'x-powered-by': 'Next.js' } }));
    expect(d.platform).toBe('custom');
    expect(d.frontEnd).toEqual(expect.arrayContaining(['Next.js', 'React']));
    expect(d.hosting).toContain('Vercel');
  });

  it('plain site is custom with no stack, and a single weak signal is not enough', () => {
    const d = detectPlatform(res('<html><body><h1>Hi</h1><a href="/wp-json/">api</a></body></html>'));
    expect(d.platform).toBe('custom');
    expect(d.frontEnd).toEqual([]);
  });

  it('a page that only mentions fingerprints in scripts or code is not that platform', () => {
    const d = detectPlatform(res(`<html><body><code>/wp-content/plugins/woocommerce/</code><pre>cdn.shopify.com</pre>
      <script>const data = {"x":"<td><code>/wp-content/</code> window.Shopify Shopify.theme = {} cdn.shopify.com <link href=\\"/wp-content/themes/a/\\"></td>"};</script></body></html>`));
    expect(d.platform).toBe('custom');
    expect(d.plugins).toEqual([]);
  });

  it('environment: password, staging host, maintenance', () => {
    expect(detectPlatform(res('<body class="template-password"><script src="//cdn.shopify.com/x.js"></script>', { finalUrl: 'https://x.com/password' })).environment).toBe('password');
    expect(detectPlatform(res('<h1>Hi</h1>', { finalUrl: 'https://staging.acme.com/' })).environment).toBe('staging');
    expect(detectPlatform(res('<title>Coming soon</title><h1>We launch soon</h1>', { status: 200 })).environment).toBe('maintenance');
    expect(detectPlatform(res('<h1>Hi</h1>', { finalUrl: 'https://siteproof-weld-kappa.vercel.app/' })).environment).toBe('live');
  });
});

describe('helpers', () => {
  it('hostingFromHeaders', () => {
    expect(hostingFromHeaders({ server: 'nginx/1.24.0', 'x-powered-by': 'PHP/8.1.2' })).toEqual(['Nginx 1.24.0', 'PHP 8.1.2']);
    expect(hostingFromHeaders({ 'x-served-by': 'cache-bom4741-BOM', 'x-amz-cf-id': 'x' })).toEqual(expect.arrayContaining(['Fastly', 'Amazon CloudFront']));
    expect(hostingFromHeaders({ server: 'LiteSpeed', 'x-kinsta-cache': 'HIT' })).toEqual(expect.arrayContaining(['Kinsta', 'LiteSpeed']));
  });
  it('stagingHost', () => {
    expect(stagingHost('dev.acme.com')).toBe(true);
    expect(stagingHost('acme-git-feature-x-team.vercel.app')).toBe(true);
    expect(stagingHost('acme.wpengine.com')).toBe(true);
    expect(stagingHost('www.acme.com')).toBe(false);
    expect(stagingHost('devon-tours.com')).toBe(false);
  });
  it('lockedPage and maintenancePage', () => {
    expect(lockedPage('<input type="hidden" name="form_type" value="storefront_password">', 'https://x.com/')?.platform).toBe('shopify');
    expect(lockedPage('<form action="/.wf_auth"><input type="password" name="pass"></form>', 'https://x.webflow.io/')?.platform).toBe('webflow');
    expect(lockedPage('<p>This site is password protected</p><input type="password">', 'https://x.com/')).not.toBeNull();
    expect(lockedPage('<form><input type="email" name="email"><input type="password"></form><p>Enter password</p>', 'https://x.com/')).toBeNull();
    expect(maintenancePage(503, '<h1>Briefly unavailable for scheduled maintenance</h1>')).not.toBeNull();
    expect(maintenancePage(200, '<h1>Welcome</h1><p>Our products</p>')).toBeNull();
  });
});

describe('accessNeeded', () => {
  const det = detectPlatform(res('<h1>x</h1>'));
  it('basic auth (with realm), and wrong credentials', () => {
    const r = res('Authentication required', { status: 401, headers: { 'www-authenticate': 'Basic realm="Staging"' } });
    expect(accessNeeded(r, r, det, {})).toMatchObject({ kind: 'basic', realm: 'Staging' });
    expect(accessNeeded(r, r, det, { basicUser: 'qa', basicPass: 'x' })?.message).toMatch(/didn't open/);
    expect(basicRealm('Digest realm=Intranet, nonce="x"')).toBe('Intranet');
  });
  it('Shopify 401 password page is not basic auth', () => {
    const r = res('<body class="template-password">cdn.shopify.com', { status: 401, finalUrl: 'https://s.com/password' });
    const need = accessNeeded(r, r, detectPlatform(r), {});
    expect(need).toMatchObject({ kind: 'password', platform: 'shopify', passwordUrl: 'https://s.com/password' });
  });
  it('wrong password after unlock attempt', () => {
    const r = res('<body class="template-password">', { finalUrl: 'https://s.com/password' });
    expect(accessNeeded(r, r, det, { sitePassword: 'x', cookieHeader: 'a=1' })?.message).toMatch(/didn't unlock/);
  });
  it('coming-soon page asks for a bypass; open site needs nothing', () => {
    const r = res('<html><body class="seedprod"><h1>Coming soon</h1></body></html>');
    expect(accessNeeded(r, r, det, {})?.kind).toBe('bypass');
    const ok = res('<h1>Welcome</h1>');
    expect(accessNeeded(ok, ok, det, {})).toBeNull();
  });
});

describe('discover', () => {
  it('classifies URLs per platform', () => {
    expect(classifyUrl('https://s.com/collections/shoes', 'shopify')).toBe('category');
    expect(classifyUrl('https://s.com/products/red-shoe', 'shopify')).toBe('product');
    expect(classifyUrl('https://s.com/collections/shoes/products/red', 'shopify')).toBe('product');
    expect(classifyUrl('https://s.com/cart', 'shopify')).toBe('cart');
    expect(classifyUrl('https://s.com/blogs/news/hello', 'shopify')).toBe('blog');
    expect(classifyUrl('https://s.com/pages/contact', 'shopify')).toBe('contact');
    expect(classifyUrl('https://w.com/product-category/shoes/', 'woocommerce')).toBe('category');
    expect(classifyUrl('https://w.com/product/red/', 'woocommerce')).toBe('product');
    expect(classifyUrl('https://w.com/2024/05/hello/', 'wordpress')).toBe('blog');
    expect(classifyUrl('https://m.com/women.html', 'magento', 'Women', 'nav')).toBe('category');
    expect(classifyUrl('https://m.com/red-shoe.html', 'magento', '', 'sitemap')).toBe('product');
    expect(classifyUrl('https://m.com/checkout/cart/', 'magento')).toBe('cart');
    expect(classifyUrl('https://x.com/about-us', 'custom')).toBe('other');
  });

  it('skips files, account pages, other hosts and query-heavy URLs', () => {
    const o = 'https://s.com';
    expect(acceptableUrl('https://s.com/a.pdf', o)).toBe(false);
    expect(acceptableUrl('https://s.com/account/login', o)).toBe(false);
    expect(acceptableUrl('https://s.com/checkout', o)).toBe(false);
    expect(acceptableUrl('https://s.com/wp-admin/', o)).toBe(false);
    expect(acceptableUrl('https://other.com/x', o)).toBe(false);
    expect(acceptableUrl('https://s.com/x?a=1&b=2', o)).toBe(false);
    expect(acceptableUrl('https://s.com/?add-to-cart=1', o)).toBe(false);
    expect(acceptableUrl('https://s.com/checkout/cart/', o)).toBe(true);
    expect(acceptableUrl('https://s.com/about', o)).toBe(true);
    expect(urlKey('https://s.com/a/#x')).toBe(urlKey('https://s.com/a'));
  });

  it('extracts links with nav context and parses sitemaps / robots', () => {
    const links = extractLinks('<nav><a href="/a">A</a></nav><p><a href=\'/b\'>B <b>x</b></a><a href="mailto:x@y">m</a></p>', 'https://s.com/');
    expect(extractLinks('<script>h(`<a href="${x}">x</a>`)</script><code><a href="/doc">d</a></code>', 'https://s.com/')).toEqual([]);
    expect(links).toEqual([
      { url: 'https://s.com/a', text: 'A', source: 'nav' },
      { url: 'https://s.com/b', text: 'B x', source: 'body' },
    ]);
    expect(parseSitemap('<sitemapindex><sitemap><loc>https://s.com/sitemap_products_1.xml?from=1&amp;to=2</loc></sitemap></sitemapindex>'))
      .toEqual({ isIndex: true, locs: ['https://s.com/sitemap_products_1.xml?from=1&to=2'] });
    expect(robotsSitemaps('User-agent: *\nDisallow: /admin\nSitemap: https://s.com/sitemap.xml\nsitemap:https://s.com/2.xml')).toEqual(['https://s.com/sitemap.xml', 'https://s.com/2.xml']);
  });

  it('picks one of each kind first, no duplicates, home first', () => {
    const pages = pickPages('https://s.com/', [
      { url: 'https://s.com/', text: 'Home', source: 'nav' },
      { url: 'https://s.com/about', text: 'About', source: 'nav' },
      { url: 'https://s.com/collections/all', text: 'Shop', source: 'nav' },
      { url: 'https://s.com/collections/all/', text: 'Shop', source: 'body' },
      { url: 'https://s.com/pages/contact', text: 'Contact', source: 'nav' },
      { url: 'https://s.com/cart', text: 'Cart', source: 'nav' },
      { url: 'https://s.com/account/login', text: 'Log in', source: 'nav' },
      { url: 'https://s.com/products/a', text: '', source: 'sitemap' },
      { url: 'https://s.com/products/b', text: '', source: 'sitemap' },
    ], 'shopify', 6);
    expect(pages.map((p) => p.kind)).toEqual(['home', 'category', 'product', 'contact', 'cart', 'other']);
    expect(new Set(pages.map((p) => urlKey(p.url))).size).toBe(pages.length);
    expect(pickPages('https://s.com/', [], 'shopify', 5)).toEqual([{ url: 'https://s.com/', kind: 'home' }]);
  });
});

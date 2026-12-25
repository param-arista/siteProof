/**
 * Platform detection (DET-01..08).
 * Pure function over the home page's HTTP response (HTML, headers, cookies,
 * asset URLs); no network. Fingerprints follow QA-CHECKLIST.md section 0.
 */
import type { Detection, HttpResponse, Platform } from './types.js';
import { capHtml, elementBlocks, matchByGroup, removeComments, replaceBlocks, stripTags, tagList, tagsStartingWith, testByGroup } from './html-scan.js';

interface Sources {
  /** Every HTML tag (attributes included) outside script / style / code bodies. */
  tags: string;
  /** Inline script bodies joined. */
  scripts: string;
  headers: Record<string, string>;
  cookies: string; // "name=value; …" from set-cookie
  host: string;
  generator: string; // every <meta name="generator"> content joined with " | "
}

/**
 * Strong signals (tags, headers, cookies, generator) can decide a platform on
 * their own; weak ones (text inside inline scripts) only add weight, so a page
 * that merely *mentions* "/wp-content/" or "window.Shopify" in its content or
 * JavaScript data isn't mistaken for that platform.
 */
type Rule = { platform: Platform; weight: number; label: string; strong: boolean; test: (s: Sources) => boolean };
type Spec = { strong: boolean; test: (s: Sources) => boolean };

const h = (s: Sources, name: string) => s.headers[name] ?? '';
const hasHeaderPrefix = (s: Sources, prefix: string) => Object.keys(s.headers).some((k) => k.startsWith(prefix));
const tag = (r: RegExp): Spec => ({ strong: true, test: (s) => r.test(s.tags) });
const js = (r: RegExp): Spec => ({ strong: false, test: (s) => r.test(s.scripts) });
const gen = (r: RegExp): Spec => ({ strong: true, test: (s) => r.test(s.generator) });
const cookie = (r: RegExp): Spec => ({ strong: true, test: (s) => r.test(s.cookies) });
const hdr = (test: (s: Sources) => boolean): Spec => ({ strong: true, test });
const rule = (platform: Platform, weight: number, label: string, spec: Spec): Rule => ({ platform, weight, label, ...spec });

/**
 * Same as /webflow(\.[a-z0-9]+)*\.js/.test(s), linear: some ".segment" in the
 * dotted chain after "webflow" starts with "js". The regex re-walked the
 * chain from every "webflow" inside it.
 */
function webflowJs(s: string): boolean {
  const isSeg = (c: number) => (c >= 97 && c <= 122) || (c >= 48 && c <= 57);
  for (let i = s.indexOf('webflow'); i !== -1;) {
    let p = i + 7;
    while (s.charCodeAt(p) === 46) { // "."
      if (s.startsWith('js', p + 1)) return true;
      let q = p + 1;
      while (isSeg(s.charCodeAt(q))) q++;
      if (q === p + 1) break;
      p = q;
    }
    i = s.indexOf('webflow', Math.max(p, i + 1));
  }
  return false;
}

/** Leftmost name=["']robots["'] / property=["']og:type["'] style test inside one tag's text: attribute A, then (after at least one character) B. */
function attrThenAttr(tag: string, prefixLen: number, a: RegExp, b: RegExp): boolean {
  const am = new RegExp(a.source, 'gi');
  am.lastIndex = prefixLen + 1;
  const m = am.exec(tag);
  if (!m) return false;
  const bm = new RegExp(b.source, 'gi');
  bm.lastIndex = m.index + m[0].length + 1;
  return bm.test(tag);
}

const RULES: Rule[] = [
  // WordPress
  rule('wordpress', 3, '/wp-content/ assets', tag(/\/wp-content\//)),
  rule('wordpress', 3, '/wp-includes/ assets', tag(/\/wp-includes\//)),
  rule('wordpress', 5, 'generator meta "WordPress"', gen(/wordpress/i)),
  rule('wordpress', 2, 'api.w.org link', hdr((s) => /api\.w\.org/.test(s.tags) || /api\.w\.org/.test(h(s, 'link')))),
  rule('wordpress', 1, '/wp-json/ link', tag(/\/wp-json\//)),
  // WooCommerce (on top of WordPress, decided below)
  rule('woocommerce', 4, '/plugins/woocommerce/ assets', tag(/\/wp-content\/plugins\/woocommerce\//)),
  rule('woocommerce', 3, '"woocommerce" body class', { strong: true, test: (s) => testByGroup(s.tags, /<body/gi, /<body[^>]*class=["'][^"']*\bwoocommerce/i) }),
  rule('woocommerce', 2, 'wc-ajax / Store API', js(/wc-ajax|\/wp-json\/wc\/store|wc_add_to_cart_params/)),
  rule('woocommerce', 3, 'generator meta "WooCommerce"', gen(/woocommerce/i)),
  rule('woocommerce', 2, 'WooCommerce cookie', cookie(/woocommerce_|wp_woocommerce_session/)),
  // Shopify
  rule('shopify', 4, 'cdn.shopify.com assets', tag(/cdn\.shopify\.com|\/cdn\/shop\//)),
  rule('shopify', 4, 'window.Shopify', js(/window\.Shopify\b|Shopify\.shop\s*=|Shopify\.theme\s*=/)),
  rule('shopify', 5, 'x-shopid / x-shopify-stage header', hdr((s) => !!(h(s, 'x-shopid') || h(s, 'x-shopify-stage')))),
  rule('shopify', 3, 'powered-by: Shopify', hdr((s) => /shopify/i.test(h(s, 'powered-by')))),
  rule('shopify', 3, 'Shopify cookie (_shopify_y …)', cookie(/_shopify_[ysa]\b|secure_customer_sig|storefront_digest/)),
  rule('shopify', 2, 'myshopify.com address', hdr((s) => /\.myshopify\.com$/.test(s.host))),
  // one character before is the same test as [a-z0-9-]+ (which retried every start of a long run)
  rule('shopify', 1, 'myshopify.com mentioned', js(/[a-z0-9-]\.myshopify\.com/)),
  // Magento 2
  rule('magento', 4, '/static/version… assets', tag(/\/static\/(version\d+\/)?frontend\/|\/static\/version\d+\//)),
  rule('magento', 3, 'Magento_ modules in RequireJS', js(/Magento_[A-Z][A-Za-z]+/)),
  rule('magento', 3, 'text/x-magento-init', tag(/text\/x-magento-init|data-mage-init/)),
  rule('magento', 1, 'form_key', { strong: false, test: (s) => /name=["']form_key["']/.test(s.tags) }),
  rule('magento', 4, 'X-Magento-* header', hdr((s) => hasHeaderPrefix(s, 'x-magento'))),
  rule('magento', 3, 'mage-cache cookie', cookie(/mage-cache-|mage-messages/)),
  // Drupal
  rule('drupal', 5, 'X-Generator: Drupal', hdr((s) => /drupal/i.test(h(s, 'x-generator')) || !!h(s, 'x-drupal-cache') || !!h(s, 'x-drupal-dynamic-cache'))),
  rule('drupal', 5, 'generator meta "Drupal"', gen(/drupal/i)),
  rule('drupal', 3, 'drupal-settings-json / data-drupal-*', tag(/drupal-settings-json|data-drupal-selector|data-drupal-link/)),
  rule('drupal', 2, 'Drupal.settings', js(/Drupal\.settings|drupalSettings/)),
  rule('drupal', 2, '/sites/default/files/', tag(/\/sites\/(default|all)\/(files|themes|modules)\//)),
  // Joomla
  rule('joomla', 5, 'generator meta "Joomla!"', gen(/joomla/i)),
  rule('joomla', 3, '/media/system/js/', tag(/\/media\/(system|jui|templates)\/(js|css)\//)),
  rule('joomla', 2, 'joomla-script-options', tag(/joomla-script-options/)),
  // BigCommerce
  rule('bigcommerce', 5, 'cdn11.bigcommerce.com assets', tag(/cdn\d*\.bigcommerce\.com/)),
  rule('bigcommerce', 3, 'Stencil config', js(/stencilUtils|stencil-utils|BCData\s*=/)),
  rule('bigcommerce', 3, 'BigCommerce cookie / header', hdr((s) => /SHOP_SESSION_TOKEN|fornax_anonymousId/.test(s.cookies) || hasHeaderPrefix(s, 'x-bc-'))),
  // PrestaShop
  rule('prestashop', 4, 'prestashop JS var', js(/var\s+prestashop\s*=|prestashop\s*=\s*\{/)),
  rule('prestashop', 3, '/modules/ps_ assets', tag(/\/modules\/ps_[a-z]/)),
  rule('prestashop', 5, 'generator meta "PrestaShop"', gen(/prestashop/i)),
  rule('prestashop', 3, 'PrestaShop cookie', cookie(/PrestaShop-[a-f0-9]/)),
  // Wix
  rule('wix', 4, 'static.wixstatic.com / parastorage assets', tag(/static\.wixstatic\.com|static\.parastorage\.com/)),
  rule('wix', 2, 'Wix scripts', js(/static\.parastorage\.com|wixBiSession|wix-thunderbolt/)),
  rule('wix', 5, 'x-wix-request-id header', hdr((s) => hasHeaderPrefix(s, 'x-wix-'))),
  rule('wix', 5, 'generator meta "Wix.com"', gen(/wix\.com/i)),
  // Squarespace
  rule('squarespace', 4, 'static1.squarespace.com assets', tag(/static\d*\.squarespace\.com|assets\.squarespace\.com/)),
  rule('squarespace', 4, 'SQUARESPACE_CONTEXT', js(/SQUARESPACE_CONTEXT/)),
  rule('squarespace', 5, 'generator meta "Squarespace"', gen(/squarespace/i)),
  rule('squarespace', 3, 'server: Squarespace', hdr((s) => /squarespace/i.test(h(s, 'server')))),
  // Webflow
  rule('webflow', 5, 'data-wf-site / data-wf-page', tag(/data-wf-(site|page)=/)),
  rule('webflow', 3, 'webflow.js / website-files.com', { strong: true, test: (s) => webflowJs(s.tags) || /website-files\.com|uploads-ssl\.webflow\.com/.test(s.tags) }),
  rule('webflow', 5, 'generator meta "Webflow"', gen(/webflow/i)),
];

type SplitHtml = { markup: string; tags: string; scripts: string; ldJson: string };
// detectPlatform splits the same page up to four times (lockedPage, maintenancePage, frontEndStack): keep the last one
let lastSplit: { html: string; parts: SplitHtml } | undefined;

/** Splits a page into markup (tags only, no script / code text) and inline script bodies. Pure. */
export function splitHtml(html: string): SplitHtml {
  if (lastSplit?.html === html) return { ...lastSplit.parts };
  const parts = splitHtmlUncached(html);
  lastSplit = { html, parts };
  return { ...parts };
}

function splitHtmlUncached(html: string): SplitHtml {
  const scripts: string[] = [];
  const ld: string[] = [];
  // linear scans (html-scan.ts): the lazy-regex versions were quadratic on unclosed "<script" / "<!--" / "<a "
  const noComments = removeComments(capHtml(html), ' ');
  const noScripts = replaceBlocks(noComments, elementBlocks(noComments, ['script']), (b) => {
    const open = noComments.slice(b.start, b.openEnd);
    const body = noComments.slice(b.openEnd, b.closeStart);
    if (/application\/ld\+json/i.test(open)) ld.push(body);
    else scripts.push(body);
    return `${open}</script>`;
  });
  const markup = replaceBlocks(noScripts, elementBlocks(noScripts, ['style', 'textarea', 'pre', 'code', 'template', 'xmp']), (b) => `${noScripts.slice(b.start, b.openEnd)}</${b.name}>`);
  const tags = tagList(markup).join('\n');
  return { markup, tags, scripts: scripts.join('\n'), ldJson: ld.join('\n') };
}

const STORE_PLATFORMS: Platform[] = ['shopify', 'woocommerce', 'magento', 'bigcommerce', 'prestashop'];

function metaGenerators(html: string): string[] {
  const out: string[] = [];
  for (const m of matchByGroup(html, /<meta\b/gi, /<meta\b[^>]*>/i, { needsStop: true })) {
    if (!/name=["']?generator["']?/i.test(m[0])) continue;
    const c = /content=["']([^"']*)["']/i.exec(m[0]);
    if (c) out.push(c[1].trim());
  }
  return out;
}

const uniq = <T>(xs: T[]): T[] => [...new Set(xs)];

function captureAll(text: string, r: RegExp, group = 1): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(r)) if (m[group]) out.push(m[group]);
  return out;
}

/** Unique items, most frequent first. */
function byFrequency(xs: string[]): string[] {
  const n = new Map<string, number>();
  for (const x of xs) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
}

function versionFromGenerator(gens: string[], name: RegExp): string | undefined {
  for (const g of gens) {
    if (!name.test(g)) continue;
    const v = /(\d+(?:\.\d+){0,3})/.exec(g.replace(name, ''));
    if (v) return v[1];
  }
  return undefined;
}

/** Hosts of third-party <script src> on the page. */
function scriptHosts(html: string, ownHost: string): string[] {
  const out: string[] = [];
  for (const [, src] of matchByGroup(html, /<script\b/gi, /<script\b[^>]*\bsrc=["']([^"']+)["']/i)) {
    try {
      const u = new URL(src, `https://${ownHost || 'example.invalid'}/`);
      if (u.hostname && u.hostname !== ownHost) out.push(u.hostname);
    } catch { /* bad src */ }
  }
  return uniq(out);
}

/** Analytics, CDNs and the platforms' own hosts — not apps. */
const COMMON_HOSTS = /(^|\.)(googletagmanager\.com|google-analytics\.com|google\.com|gstatic\.com|googleapis\.com|facebook\.net|facebook\.com|doubleclick\.net|jsdelivr\.net|cloudflare\.com|cloudflareinsights\.com|unpkg\.com|jquery\.com|shopify\.com|shopifycdn\.com|shopifysvc\.com|shopifycloud\.com|myshopify\.com|bootstrapcdn\.com|fontawesome\.com|youtube\.com|ytimg\.com|vimeo\.com|bing\.com|tiktok\.com|pinterest\.com|twitter\.com|x\.com|linkedin\.com|licdn\.com|recaptcha\.net)$/;

function shopifyApps(html: string, ownHost: string): string[] {
  const out: string[] = [];
  // Shopify's asyncLoad list holds the app script tags
  const asyncBlock = matchByGroup(html, /var\s+urls\s*=\s*\[/g, /var\s+urls\s*=\s*(\[[^\]]*\])/, { stop: ']', needsStop: true, first: true })[0];
  if (asyncBlock) {
    for (const u of captureAll(asyncBlock[1].replace(/\\\//g, '/'), /"(https?:[^"]+)"/g)) {
      try { out.push(new URL(u).hostname); } catch { /* ignore */ }
    }
  }
  // theme app extensions: cdn.shopify.com/extensions/<uuid>/<app-slug>-<version>/
  out.push(...captureAll(html, /\/extensions\/[0-9a-f-]{20,}\/([a-z][a-z0-9-]*?)-\d[\d.]*\//gi));
  out.push(...scriptHosts(html, ownHost));
  return uniq(out).filter((x) => !COMMON_HOSTS.test(x));
}

export function frontEndStack(page: string, headers: Record<string, string> = {}): string[] {
  const out: string[] = [];
  // markup only, plus framework bootstrap assignments in inline scripts
  const p = splitHtml(page);
  const boot = (p.scripts.match(/self\.__next_f\.push|window\.__NUXT__\s*=|__sveltekit_[a-z0-9]+\s*=/g) ?? []).join(' ');
  const html = `${p.tags}\n${boot}`;
  const powered = headers['x-powered-by'] ?? '';
  if (/__NEXT_DATA__|\/_next\/static\/|self\.__next_f/.test(html) || /next\.js/i.test(powered)) {
    const v = /next\.js\s*([\d.]+)/i.exec(powered);
    out.push(v ? `Next.js ${v[1]}` : 'Next.js');
  }
  if (/window\.__NUXT__|\/_nuxt\/|id=["']__nuxt["']/.test(html) || /nuxt/i.test(powered)) out.push('Nuxt');
  if (/__sveltekit|\/_app\/immutable\//.test(html)) out.push('SvelteKit');
  if (/id=["']___gatsby["']/.test(html)) out.push('Gatsby');
  if (/<astro-island\b/.test(html)) out.push('Astro');
  if (/hydrogen/i.test(headers['powered-by'] ?? '') || /shopify-hydrogen/.test(html)) out.push('Shopify Hydrogen');
  if (/data-reactroot|react-dom(\.production)?(\.min)?\.js|_reactRootContainer/.test(html) || out.some((x) => /Next\.js|Gatsby|Hydrogen/.test(x))) {
    const v = /react(?:-dom)?@(\d+\.\d+\.\d+)/.exec(html) ?? /react(?:-dom)?\/(\d+\.\d+\.\d+)\//.exec(html);
    out.push(v ? `React ${v[1]}` : 'React');
  }
  const ng = /ng-version=["']([\d.]+)["']/.exec(html);
  if (ng) out.push(`Angular ${ng[1]}`);
  if (/\sdata-v-[0-9a-f]{8}\b|\bvue(\.runtime)?(\.global)?(\.prod)?(\.min)?\.js/.test(html) || out.includes('Nuxt')) {
    const v = /vue@(\d+\.\d+\.\d+)/.exec(html) ?? /vue\/(\d+\.\d+\.\d+)\//.exec(html);
    out.push(v ? `Vue ${v[1]}` : 'Vue');
  }
  if (/alpinejs|alpine(\.min)?\.js/i.test(html)) out.push('Alpine.js');
  const jq =
    /jquery[.-](\d+\.\d+\.\d+)(?:\.slim)?(?:\.min)?\.js/i.exec(html) ??
    /jquery\/(\d+\.\d+\.\d+)\//i.exec(html) ??
    /jquery(?:\.min)?\.js\?ver=(\d+\.\d+\.\d+)/i.exec(html) ??
    /jquery@(\d+\.\d+\.\d+)/i.exec(html);
  if (jq) out.push(`jQuery ${jq[1]}`);
  else if (/jquery(\.min)?\.js|jquery-migrate|\/jquery\//i.test(html)) out.push('jQuery');
  const bs = /bootstrap(?:@|\/)(\d+\.\d+\.\d+)/i.exec(html);
  if (bs) out.push(`Bootstrap ${bs[1]}`);
  else if (/bootstrap(\.bundle)?(\.min)?\.(js|css)/i.test(html)) out.push('Bootstrap');
  if (/cdn\.tailwindcss\.com/i.test(html)) out.push('Tailwind CSS');
  return uniq(out);
}

/** Hosting / CDN / server software from response headers. */
export function hostingFromHeaders(headers: Record<string, string>): string[] {
  const out: string[] = [];
  const has = (k: string) => headers[k] !== undefined;
  const server = headers['server'] ?? '';
  const via = headers['via'] ?? '';
  const servedBy = headers['x-served-by'] ?? '';
  const powered = headers['x-powered-by'] ?? '';
  if (has('cf-ray') || /cloudflare/i.test(server)) out.push('Cloudflare');
  if (has('x-vercel-id') || /vercel/i.test(server)) out.push('Vercel');
  if (has('x-nf-request-id') || /netlify/i.test(server)) out.push('Netlify');
  if (has('x-amz-cf-id') || /cloudfront/i.test(via)) out.push('Amazon CloudFront');
  if (/AmazonS3/i.test(server)) out.push('Amazon S3');
  if (/^awselb/i.test(server)) out.push('AWS load balancer');
  if (has('x-fastly-request-id') || /\bcache-[a-z]{3}\d/i.test(servedBy)) out.push('Fastly');
  if (/akamai/i.test(server) || has('x-akamai-transformed') || has('akamai-grn')) out.push('Akamai');
  if (has('x-github-request-id') || /github\.com/i.test(server)) out.push('GitHub Pages');
  if (has('x-kinsta-cache')) out.push('Kinsta');
  if (has('wpe-backend') || /wp engine/i.test(powered)) out.push('WP Engine');
  if (has('x-sucuri-id') || /sucuri/i.test(server)) out.push('Sucuri');
  if (has('x-pantheon-styx-hostname') || /pantheon/i.test(server)) out.push('Pantheon');
  if (has('x-ah-environment')) out.push('Acquia');
  if (has('x-render-origin-server') || /^render$/i.test(server)) out.push('Render');
  if (has('fly-request-id') || /^fly\//i.test(server)) out.push('Fly.io');
  if (has('x-azure-ref') || has('x-msedge-ref')) out.push('Azure Front Door');
  if (/google frontend/i.test(server) || /1\.1 google/i.test(via)) out.push('Google Cloud');
  if (has('x-shopid') || has('x-shopify-stage') || /shopify/i.test(headers['powered-by'] ?? '')) out.push('Shopify (hosted)');
  if (Object.keys(headers).some((k) => k.startsWith('x-wix-')) || /pepyaka/i.test(server)) out.push('Wix (hosted)');
  if (/squarespace/i.test(server)) out.push('Squarespace (hosted)');
  if (has('x-litespeed-cache') || /litespeed/i.test(server)) out.push('LiteSpeed');
  if (has('x-hcdn-request-id') || /hostinger/i.test(server) || /hostinger/i.test(headers['platform'] ?? '')) out.push('Hostinger');
  if (has('x-siteground-optimizer') || has('x-sg-id')) out.push('SiteGround');
  const sw = /^(nginx|apache|openresty|microsoft-iis|caddy|envoy|gunicorn|cowboy|lighttpd)(?:\/([\d.]+))?/i.exec(server);
  if (sw) out.push(`${sw[1][0].toUpperCase()}${sw[1].slice(1)}${sw[2] ? ' ' + sw[2] : ''}`);
  const php = /php\/([\d.]+)/i.exec(powered);
  if (php) out.push(`PHP ${php[1]}`);
  else if (/asp\.net/i.test(powered)) out.push('ASP.NET');
  else if (/^express$/i.test(powered)) out.push('Express (Node.js)');
  return uniq(out);
}

function visibleText(html: string): string {
  const s = capHtml(html);
  return stripTags(replaceBlocks(s, elementBlocks(s, ['script', 'style', 'noscript'], { openTag: false, boundary: false }), () => ' '), ' ');
}

/** Is this a password / site-lock page? Pure; shared by detection and access. */
export function lockedPage(page: string, finalUrl: string): { platform?: Platform; reason: string } | null {
  const html = splitHtml(page).markup;
  let path = '/';
  try { path = new URL(finalUrl).pathname; } catch { /* ignore */ }
  if (/value=["']storefront_password["']|\btemplate-password\b/.test(html) || (/\/password\/?$/.test(path) && /shopify/i.test(html))) {
    return { platform: 'shopify', reason: 'Shopify store password page' };
  }
  if (/\.wf_auth|w-password-page/.test(html)) return { platform: 'webflow', reason: 'Webflow password page' };
  const hasPasswordInput = testByGroup(html, /<input\b/gi, /<input\b[^>]*type=["']?password/i);
  const hasUserInput = testByGroup(html, /<input\b/gi, /<input\b[^>]*(type=["']?email|name=["']?(user(name)?|login|email|log)\b|autocomplete=["']?username)/i);
  if (/squarespace/i.test(html) && (/sqs-password|password-page|lock-screen|"isSiteLocked"\s*:\s*true/i.test(html) || (hasPasswordInput && !hasUserInput))) {
    return { platform: 'squarespace', reason: 'Squarespace password page' };
  }
  if (/wixstatic|parastorage/.test(html) && hasPasswordInput && /password/i.test(visibleText(html))) {
    return { platform: 'wix', reason: 'Wix password page' };
  }
  if (/\/password\/?$/.test(path) && hasPasswordInput) return { reason: 'Password page' };
  // Generic: the only field is a password box, with site-lock wording.
  if (hasPasswordInput && !hasUserInput) {
    const text = visibleText(html);
    const words = text.split(/\s+/).filter(Boolean).length;
    if (words < 400 && /password[- ]protected|enter (the |store |site )?password|this (site|store|page) is (private|protected|password)|opening soon|coming soon/i.test(text)) {
      return { reason: 'Password-protected page' };
    }
  }
  return null;
}

/** Maintenance / coming-soon page (not a password page). Pure. */
export function maintenancePage(status: number, html: string): { reason: string } | null {
  const text = visibleText(html);
  const words = text.split(/\s+/).filter(Boolean).length;
  const wording = /under maintenance|maintenance mode|scheduled maintenance|we(?:'|’| a)?re (?:doing|performing) (?:some )?maintenance|we(?:'|’)ll be back soon|be right back|coming soon|launching soon|under construction/i;
  if (status === 503 && wording.test(text)) return { reason: '503 with maintenance wording' };
  const plugin = /seedprod|wp-maintenance-mode|cmp-coming-soon|elementor-maintenance-mode|underconstructionpage|wpmm-|csp4-/i;
  if (plugin.test(splitHtml(html).tags) && wording.test(text) && words < 600) return { reason: 'coming-soon / maintenance plugin page' };
  if (words < 150 && /<title>[^<]*(coming soon|under construction|maintenance|launching soon)/i.test(html)) return { reason: 'coming-soon page' };
  return null;
}

/** Host names that look like staging / preview copies. */
export function stagingHost(host: string): boolean {
  return (
    /(^|[.-])(staging|stage|stg|dev|develop|test|testing|qa|uat|preview|sandbox)([.-]|\d)/i.test(host) ||
    /-git-[a-z0-9-]+\.vercel\.app$/.test(host) ||
    /^deploy-preview-\d+--/.test(host) ||
    /\.(wpengine|wpenginepowered)\.com$/.test(host) ||
    /\.kinsta\.cloud$/.test(host) ||
    /^(dev|test)-[a-z0-9-]+\.pantheonsite\.io$/.test(host) ||
    /\.webflow\.io$/.test(host) ||
    /\.(cloudwaysapps|stackstaging)\.com$/.test(host) ||
    /\.local$/.test(host)
  );
}

function environmentOf(home: HttpResponse, host: string, html: string): { env: Detection['environment']; signal?: string } {
  if (lockedPage(html, home.finalUrl)) return { env: 'password', signal: 'password page' };
  if (home.status === 401 && /basic|digest/i.test(home.headers['www-authenticate'] ?? '')) return { env: 'staging', signal: 'HTTP login box (401)' };
  if (maintenancePage(home.status, html)) return { env: 'maintenance', signal: 'maintenance / coming-soon page' };
  if (stagingHost(host)) return { env: 'staging', signal: `staging-style address (${host})` };
  if (/preview_theme_id=/.test(home.finalUrl) || /Shopify\.designMode\s*=\s*true/.test(html)) return { env: 'staging', signal: 'Shopify theme preview' };
  // = /<meta[^>]+name=["']robots["'][^>]+noindex/i, checked per tag (two [^>] runs are quadratic inside one long tag)
  const noindex = tagsStartingWith(capHtml(html), /<meta/gi).some((t) => attrThenAttr(t.text, 5, /name=["']robots["']/, /noindex/));
  if (noindex && /staging|preview/i.test(html.slice(0, 5000))) return { env: 'staging', signal: 'noindex + staging wording' };
  if (home.status >= 200 && home.status < 400) return { env: 'live' };
  return { env: 'unknown' };
}

function storeSignals(html: string, parts = splitHtml(html)): string[] {
  const out: string[] = [];
  if (/"@type"\s*:\s*"(Product|ProductGroup)"/.test(parts.ldJson)) out.push('Product schema');
  // = /<meta[^>]+property=["']og:type["'][^>]+content=["']product/i, checked per tag
  if (tagsStartingWith(parts.tags, /<meta/gi).some((t) => attrThenAttr(t.text, 5, /property=["']og:type["']/, /content=["']product/))) out.push('og:type product');
  if (testByGroup(parts.tags, /<a\b/gi, /<a\b[^>]*href=["'][^"']*\/(cart|basket|checkout\/cart)\/?["']/i)) out.push('cart link');
  if (/(class|id|name)=["'][^"']*add[-_]?to[-_]?(cart|basket)|action=["'][^"']*\/cart\/add/i.test(parts.tags)) out.push('add-to-cart button');
  if (/w-commerce|data-commerce-type|wix-stores|sqs-add-to-cart|ecwid|snipcart/i.test(parts.tags)) out.push('store widgets');
  return out;
}

/**
 * The Shopify store's own address (name.myshopify.com), read from the page:
 * Shopify.shop, the shop JSON, app script URLs (?shop=…) or the host itself.
 * QA pastes the live domain; this finds the .myshopify.com address for them.
 */
/**
 * Same as captureAll(text, /\b([a-z0-9][a-z0-9-]*\.myshopify\.com)\b/gi), linear:
 * from each ".myshopify.com", walk back over the name. The regex retried every
 * word boundary of a long "a-a-a-…" run.
 */
function myshopifyNames(text: string): string[] {
  const isWord = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
  const isName = (c: number) => (c >= 48 && c <= 57) || ((c | 32) >= 97 && (c | 32) <= 122) || c === 45;
  const out: string[] = [];
  const re = /\.myshopify\.com\b/gi;
  let floor = 0; // matches don't overlap
  for (let m = re.exec(text); m; m = re.exec(text)) {
    let a = m.index;
    while (a > floor && isName(text.charCodeAt(a - 1))) a--;
    // leftmost start: a word boundary on a letter / digit
    let st = -1;
    for (let k = a; k < m.index; k++) {
      const c = text.charCodeAt(k);
      if (c !== 45 && !isWord(text.charCodeAt(k - 1))) { st = k; break; }
    }
    if (st === -1) continue;
    out.push(text.slice(st, m.index + m[0].length));
    floor = m.index + m[0].length;
  }
  return out;
}

export function shopifyStoreAddress(html: string, host = ''): string | undefined {
  if (/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(host)) return host.toLowerCase();
  const text = html.replace(/\\\//g, '/');
  const strong =
    /Shopify\.shop\s*=\s*["']([a-z0-9][a-z0-9-]*\.myshopify\.com)["']/i.exec(text)?.[1] ??
    /["'](?:myshopify_domain|permanent_domain|shop|shopDomain|shop_domain)["']\s*:\s*["']([a-z0-9][a-z0-9-]*\.myshopify\.com)["']/i.exec(text)?.[1] ??
    /[?&](?:amp;)?shop=([a-z0-9][a-z0-9-]*\.myshopify\.com)/i.exec(text)?.[1];
  if (strong) return strong.toLowerCase();
  const all = myshopifyNames(text).map((x) => x.toLowerCase());
  return byFrequency(all)[0];
}

export function detectPlatform(home: HttpResponse): Detection {
  const html = home.body ?? '';
  const headers = home.headers ?? {};
  let host = '';
  try { host = new URL(home.finalUrl || home.url).hostname; } catch { /* ignore */ }
  const parts = splitHtml(html);
  const gens = metaGenerators(parts.tags);
  const src: Sources = {
    tags: parts.tags,
    scripts: parts.scripts,
    headers,
    host,
    cookies: (home.setCookies ?? []).map((c) => c.split(';')[0]).join('; '),
    generator: gens.join(' | '),
  };

  const score = new Map<Platform, number>();
  const strong = new Set<Platform>();
  const signals: string[] = [];
  for (const r of RULES) {
    if (!r.test(src)) continue;
    score.set(r.platform, (score.get(r.platform) ?? 0) + r.weight);
    if (r.strong) strong.add(r.platform);
    signals.push(`${r.platform}: ${r.label}${r.strong ? '' : ' (script)'}`);
  }
  // WooCommerce is a WordPress plugin: it adds to WordPress's score.
  const woo = score.get('woocommerce') ?? 0;
  const wp = score.get('wordpress') ?? 0;
  if (woo > 0) score.set('woocommerce', wp + woo);
  if (strong.has('wordpress') && woo > 0) strong.add('woocommerce');

  let platform: Platform = 'custom';
  let best = 0;
  for (const [p, sc] of score) if (strong.has(p) && sc > best) { best = sc; platform = p; }
  if (best < 3) platform = 'custom';
  // asset paths for theme / plugin names: tags + inline scripts (once the platform is known)
  const assets = `${parts.tags}\n${parts.scripts}`;

  // DET-02 version
  let version: string | undefined;
  if (platform === 'wordpress' || platform === 'woocommerce') {
    version =
      versionFromGenerator(gens, /wordpress/i) ??
      /wp-emoji-release\.min\.js\?ver=(\d+\.\d+(?:\.\d+)?)/.exec(assets)?.[1] ??
      matchByGroup(assets, /\/wp-includes\/(?:css|js)\//g, /\/wp-includes\/(?:css|js)\/[^"'?]+\?ver=(\d+\.\d+(?:\.\d+)?)/, { stop: `"'?`, needsStop: true, first: true })[0]?.[1];
  } else if (platform === 'drupal') {
    version = versionFromGenerator(gens, /drupal/i) ?? /drupal\s*(\d+)/i.exec(headers['x-generator'] ?? '')?.[1];
  } else if (platform === 'joomla') {
    version = versionFromGenerator(gens, /joomla!?/i);
  } else if (platform === 'prestashop') {
    version = versionFromGenerator(gens, /prestashop/i);
  } else if (platform === 'magento') {
    version = '2';
  }

  // DET-03 theme
  let theme: string | undefined;
  if (platform === 'wordpress' || platform === 'woocommerce') {
    const themes = byFrequency(captureAll(assets, /\/wp-content\/themes\/([A-Za-z0-9_.-]+)\//g));
    theme = themes.length > 1 ? `${themes[0]} (with ${themes[1]})` : themes[0];
  } else if (platform === 'shopify') {
    theme =
      matchByGroup(assets, /Shopify\.theme\s*=\s*\{/g, /Shopify\.theme\s*=\s*\{[^}]*?"name"\s*:\s*"([^"]+)"/, { stop: '}', first: true })[0]?.[1] ??
      /"theme_name"\s*:\s*"([^"]+)"/.exec(assets)?.[1] ??
      /data-theme-name=["']([^"']+)["']/.exec(assets)?.[1];
    if (theme) theme = theme.replace(/\\u0026/g, '&').replace(/\\\//g, '/');
  } else if (platform === 'magento') {
    const m = /\/static\/(?:version\d+\/)?frontend\/([A-Za-z0-9_]+)\/([A-Za-z0-9_-]+)\//.exec(assets);
    if (m) theme = `${m[1]}/${m[2]}`;
  } else if (platform === 'drupal') {
    theme = byFrequency(captureAll(assets, /(?<!\/core)\/themes\/(?:contrib\/|custom\/)?([a-z0-9_]+)\//g).filter((t) => !['contrib', 'custom'].includes(t)))[0];
  } else if (platform === 'joomla') {
    theme = byFrequency(captureAll(assets, /\/templates\/([A-Za-z0-9_-]+)\//g).filter((t) => t !== 'system'))[0];
  } else if (platform === 'prestashop') {
    theme = byFrequency(captureAll(assets, /\/themes\/([A-Za-z0-9_-]+)\/(?:assets|css|js)\//g))[0];
  }

  // DET-04 plugins / apps / modules
  let plugins: string[] = [];
  if (platform === 'wordpress' || platform === 'woocommerce') {
    plugins = byFrequency(captureAll(assets, /\/wp-content\/plugins\/([A-Za-z0-9_.-]+)\//g));
    plugins.push(...byFrequency(captureAll(assets, /\/wp-content\/mu-plugins\/([A-Za-z0-9_.-]+)\//g)).map((p) => `${p} (must-use)`));
  } else if (platform === 'shopify') {
    plugins = shopifyApps(assets, host);
  } else if (platform === 'drupal') {
    plugins = byFrequency(captureAll(assets, /(?<!\/core)\/modules\/(?:contrib\/|custom\/)?([a-z0-9_]+)\//g)).filter((m) => !['contrib', 'custom'].includes(m));
  } else if (platform === 'magento') {
    plugins = byFrequency(captureAll(assets, /\b([A-Z][A-Za-z0-9]+_[A-Z][A-Za-z0-9]+)\//g)).filter((m) => !m.startsWith('Magento_'));
  } else if (platform === 'joomla') {
    plugins = byFrequency(captureAll(assets, /\/(?:components|modules)\/((?:com|mod)_[a-z0-9_]+)\//g));
  } else if (platform === 'prestashop') {
    plugins = byFrequency(captureAll(assets, /\/modules\/([a-z0-9_]+)\//g));
  } else if (platform === 'bigcommerce' || platform === 'wix' || platform === 'squarespace' || platform === 'webflow') {
    plugins = scriptHosts(parts.tags, host).filter((x) => !COMMON_HOSTS.test(x) && !/bigcommerce|wixstatic|parastorage|squarespace|website-files|webflow/.test(x));
  }
  plugins = uniq(plugins).slice(0, 60);

  const frontEnd = frontEndStack(html, headers);
  const hosting = hostingFromHeaders(headers);
  const store = storeSignals(html, parts);
  const isStore = STORE_PLATFORMS.includes(platform) || store.length > 0;
  for (const s of store) signals.push(`store: ${s}`);
  if (platform === 'custom' && frontEnd.length) signals.push(`front end: ${frontEnd.join(', ')}`);

  const env = environmentOf(home, host, html);
  if (env.signal) signals.push(`environment: ${env.signal}`);

  const storeAddress = platform === 'shopify' ? shopifyStoreAddress(html, host) : undefined;
  if (storeAddress) signals.push(`shopify: store address ${storeAddress}`);

  return { platform, version, theme, storeAddress, plugins, frontEnd, hosting, isStore, environment: env.env, signals };
}

/** Friendly platform names for messages. */
export const PLATFORM_NAMES: Record<Platform, string> = {
  wordpress: 'WordPress',
  woocommerce: 'WooCommerce (WordPress)',
  shopify: 'Shopify',
  magento: 'Magento 2 / Adobe Commerce',
  drupal: 'Drupal',
  joomla: 'Joomla',
  bigcommerce: 'BigCommerce',
  prestashop: 'PrestaShop',
  wix: 'Wix',
  squarespace: 'Squarespace',
  webflow: 'Webflow',
  custom: 'a custom build',
};

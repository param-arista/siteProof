# SiteProof — QA checklist (planning spec)

Goal: QA pastes one URL, the tool works out the platform (WordPress, Shopify,
Magento, Drupal, …), runs every check it can, and returns one report with a
pass / warn / fail per point, evidence, and how to fix it.

This file lists what to check. Each point has an ID, so the code, the report
and QA's bug tickets can all refer to the same thing.

**Legend**

- **Auto**: **A** = fully automatic · **P** = automatic flag, a person confirms
  · **M** = can't be automated; listed in the report as a manual tick-box for QA
- **Sev** (default severity if it fails): **C** critical · **H** high ·
  **M** medium · **L** low
- **Applies**: **All**, or the platforms it applies to (WP = WordPress,
  WC = WooCommerce, SH = Shopify, MG = Magento, DR = Drupal, JM = Joomla,
  BC = BigCommerce, WX = Wix, SQ = Squarespace, WF = Webflow,
  EC = any e-commerce)

**Ground rule: passive and safe by default.** The tool reads pages the way a
visitor does. It never brute-forces logins or sends attack payloads, and
security checks only look for things that are visibly exposed. Anything that
writes to the site is opt-in and labelled as a test:

- **Form test submissions** (FORM-10, FORM-11): only when QA ticks the box.
- **Test orders** (EC-13c, EC-13d): only when the store is visibly in test mode.
- **Active security scans** (DEEP-xx): only after the client proves they own
  the domain.

---

## 0. Detection (runs first, decides which checks run)

| ID | Check | How | Auto |
|---|---|---|---|
| DET-01 | Platform | Fingerprints in HTML, headers, cookies, asset URLs (table below) | A |
| DET-02 | Platform version | `generator` meta, asset `?ver=`, `/wp-json/`, Drupal `CHANGELOG.txt`, Magento `/magento_version` | P |
| DET-03 | Theme | WP `/wp-content/themes/<name>/style.css`, Shopify `Shopify.theme`, Magento `/static/frontend/<Vendor>/<theme>/` | A |
| DET-04 | Plugins / apps / modules | Asset paths (`/wp-content/plugins/x/`), Shopify app script domains, Drupal `/modules/x/` | P |
| DET-05 | Front-end stack | React / Next.js / Vue / jQuery version, headless storefront | A |
| DET-06 | Hosting, CDN, server | `server`, `cf-ray`, `x-served-by`, `x-vercel-id` headers; IP → provider | A |
| DET-07 | Site type | E-commerce (cart, product schema, price markup) vs content / brochure site | A |
| DET-08 | Environment | Staging / preview / password page / maintenance mode | A |

**Fingerprints**

| Platform | Signals |
|---|---|
| WordPress | `/wp-content/`, `/wp-includes/`, `<meta name="generator" content="WordPress x">`, `/wp-json/`, `link rel="https://api.w.org/"` |
| WooCommerce | `woocommerce` body class, `/wp-content/plugins/woocommerce/`, `wc-ajax`, Store API `/wp-json/wc/store/` |
| Shopify | `cdn.shopify.com`, `window.Shopify`, `x-shopid` / `x-shopify-stage` headers, `_shopify_y` cookie, `/cart.js` |
| Magento 2 | `/static/version<n>/`, `Magento_` in RequireJS config, `form_key`, `X-Magento-*` headers, `mage-cache-storage` |
| Drupal | `X-Generator: Drupal`, `data-drupal-selector`, `drupal-settings-json`, `/sites/default/files/` |
| Joomla | `/media/system/js/`, `generator` "Joomla!", `/administrator/` |
| BigCommerce | `cdn11.bigcommerce.com`, `stencil` config |
| PrestaShop | `prestashop` JS var, `/modules/ps_` |
| Wix | `static.wixstatic.com`, `static.parastorage.com`, `x-wix-request-id` header, `generator` "Wix.com Website Builder" |
| Squarespace | `static1.squarespace.com`, `Static.SQUARESPACE_CONTEXT`, `generator` "Squarespace" |
| Webflow | `webflow.js`, `data-wf-site` / `data-wf-page` on `<html>`, `generator` "Webflow" |
| Custom / headless | none of the above; Next.js `__NEXT_DATA__`, Nuxt `__NUXT__` |

The open-source Wappalyzer rule set (`webappanalyzer`) covers about 3,000
technologies and can replace most of the hand-written table.

---

## 1. Availability and HTTP

| ID | Check | Pass rule | Auto | Sev | Applies |
|---|---|---|---|---|---|
| HTTP-01 | Home page responds | 200 within 10 s | A | C | All |
| HTTP-02 | HTTP → HTTPS | `http://` 301s to `https://` | A | H | All |
| HTTP-03 | www vs apex | One is primary, the other 301s to it (not both 200) | A | M | All |
| HTTP-04 | Redirect chain | ≤ 2 hops, no loops, 301 not 302 for permanent moves | A | M | All |
| HTTP-05 | TTFB | < 800 ms (warn), < 1.8 s (fail above) | A | M | All |
| HTTP-06 | Real 404 | `/<random-string>` returns 404 status, not 200 ("soft 404") or a redirect to home | A | M | All |
| HTTP-07 | 404 page is branded | Has site header / navigation / search | P | L | All |
| HTTP-08 | Compression | gzip or brotli on HTML / CSS / JS | A | M | All |
| HTTP-09 | HTTP/2 or HTTP/3 | Negotiated | A | L | All |
| HTTP-10 | Cache headers | Static assets have long `max-age` / immutable | A | L | All |
| HTTP-11 | Trailing slash consistency | `/page` and `/page/` don't both return 200 | A | L | All |
| HTTP-12 | Server errors while crawling | No 5xx on any crawled URL | A | C | All |

---

## 2. Security (passive)

### 2a. Transport and headers

| ID | Check | Pass rule | Auto | Sev | Applies |
|---|---|---|---|---|---|
| SEC-01 | SSL certificate valid | Trusted chain, matches host, not expired | A | C | All |
| SEC-02 | Certificate expiry | > 30 days left (warn < 30, fail < 7) | A | H | All |
| SEC-03 | TLS versions | TLS 1.2+ only; TLS 1.0 / 1.1 off | A | H | All |
| SEC-04 | Mixed content | No `http://` scripts, styles, images or iframes on HTTPS pages | A | H | All |
| SEC-05 | HSTS | `Strict-Transport-Security` with `max-age` ≥ 6 months | A | M | All |
| SEC-06 | Content-Security-Policy | Present (at least `frame-ancestors`) | A | M | All |
| SEC-07 | Clickjacking | `X-Frame-Options` or CSP `frame-ancestors` | A | M | All |
| SEC-08 | `X-Content-Type-Options: nosniff` | Present | A | L | All |
| SEC-09 | `Referrer-Policy` | Present | A | L | All |
| SEC-10 | `Permissions-Policy` | Present | A | L | All |
| SEC-11 | Version disclosure | No version in `Server` / `X-Powered-By` / `X-AspNet-Version` | A | L | All |
| SEC-12 | Cookies | Session cookies `Secure`, `HttpOnly`, `SameSite` | A | M | All |
| SEC-13 | CORS | No `Access-Control-Allow-Origin: *` with credentials | A | M | All |
| SEC-14 | Third-party scripts | Listed by domain; flag external scripts without SRI | P | L | All |
| SEC-15 | Outdated JS libraries | Known-vulnerable versions (jQuery < 3.5, etc.) via retire.js database | A | M | All |
| SEC-16 | Blacklists | Google Safe Browsing / malware listing | A | C | All |
| SEC-17 | Spam / injected content | Hidden links, casino / pharma keywords, unexpected redirects for Googlebot user agent | P | C | All |

### 2b. Exposed files and endpoints (one GET each, no exploitation)

| ID | Check | Pass rule | Auto | Sev | Applies |
|---|---|---|---|---|---|
| SEC-20 | `/.git/HEAD`, `/.svn/`, `/.env`, `/.DS_Store` | Not readable | A | C | All |
| SEC-21 | Backups / dumps | `/backup.zip`, `/db.sql`, `/site.tar.gz`, `wp-config.php.bak` … not found | A | C | All |
| SEC-22 | Directory listing | `/uploads/`, `/wp-content/uploads/`, `/media/` don't list files | A | H | All |
| SEC-23 | Debug output | No stack traces / PHP warnings / `phpinfo()` in pages | A | H | All |
| SEC-24 | Admin login path | Note whether it's the default path; check it's HTTPS and has rate limiting / captcha (observed, not tested) | P | M | All |
| SEC-25 | WP `xmlrpc.php` | Disabled or blocked | A | M | WP |
| SEC-26 | WP user enumeration | `/wp-json/wp/v2/users` and `/?author=1` don't reveal usernames | A | H | WP |
| SEC-27 | WP `readme.html`, `license.txt`, `/wp-content/debug.log` | Not exposed | A | M / H | WP |
| SEC-28 | Known vulnerabilities | Core / plugin / theme versions vs WPScan / CVE database | P | H | WP, DR, JM, MG |
| SEC-29 | Drupal `CHANGELOG.txt`, `/core/install.php`, `update.php` | Not exposed | A | M | DR |
| SEC-30 | Drupal open registration | `/user/register` closed unless intended | P | M | DR |
| SEC-31 | Magento admin at `/admin` | Custom admin path | A | M | MG |
| SEC-32 | Magento developer mode | No developer-mode errors / unminified static paths on live | A | H | MG |
| SEC-33 | Magento `/downloader/`, `/app/etc/env.php`, `/var/log/` | Not exposed | A | C | MG |
| SEC-34 | Joomla `/administrator/manifests/files/joomla.xml` | Not exposed | A | M | JM |

### 2c. Domain and email DNS

| ID | Check | Pass rule | Auto | Sev | Applies |
|---|---|---|---|---|---|
| DNS-01 | SPF | One valid SPF record, not `+all` | A | M | All |
| DNS-02 | DMARC | Record present (`p=none` = warn) | A | M | All |
| DNS-03 | DKIM | Found on common selectors (google, selector1, k1, …) | P | L | All |
| DNS-04 | MX | Present if the site lists an email address on its domain | A | L | All |
| DNS-05 | CAA | Present | A | L | All |
| DNS-06 | Domain expiry | > 30 days (WHOIS / RDAP) | A | H | All |
| DNS-07 | DNSSEC | Enabled | A | L | All |
| DNS-08 | Spam blacklists | Domain / mail server IP not on Spamhaus and other common blocklists (emails would land in spam) | A | M | All |

### 2d. More passive checks

| ID | Check | Pass rule | Auto | Sev | Applies |
|---|---|---|---|---|---|
| SEC-40 | Card skimmer (Magecart) on checkout | Script inventory of cart / checkout pages: no unknown or newly added domains, no obfuscated inline JS, no known skimmer domains (PCI DSS 4.0 6.4.3 / 11.6.1) | P | C | EC |
| SEC-41 | Secrets in page source / JS | No AWS keys (`AKIA…`), Stripe `sk_live_`, private tokens; Google / Firebase keys flagged for a restriction check | A | C | All |
| SEC-42 | Source maps exposed | `.js.map` files not public on live | A | M | All |
| SEC-43 | Other admin tools exposed | phpMyAdmin, Adminer, `/server-status`, cPanel, Jenkins not reachable | A | H | All |
| SEC-44 | API docs / GraphQL open | `/swagger.json`, `/api-docs`, `/openapi.json` not public; GraphQL introspection off (except Shopify's public Storefront API) | A | M | All |
| SEC-45 | Subdomains in certificate logs | Subdomains from crt.sh listed; staging / dev / old ones not reachable without a password | A | H | All |
| SEC-46 | Subdomain takeover | No CNAME pointing to an unclaimed Heroku / S3 / GitHub Pages / Netlify / Shopify / Azure resource | A | C | All |
| SEC-47 | Cloaked malware | Same page fetched as a browser, as Googlebot, as a phone and with a Google referrer: no hidden redirects, Japanese keyword spam or crypto-miner scripts in any version | A | C | All |
| SEC-48 | Allowed HTTP methods | One OPTIONS request: TRACE / PUT / DELETE not enabled | A | L | All |
| SEC-49 | Login / signup forms | HTTPS, captcha or rate-limit sign visible on public login / registration forms | P | M | All |
| SEC-50 | security.txt | `/.well-known/security.txt` present with a contact | A | L | All |
| SEC-51 | WAF / CDN in front | Cloudflare, Sucuri, Akamai, Fastly etc. detected (info; recommended when none) | A | L | All |
| SEC-52 | WooCommerce REST API | `/wp-json/wc/v3/orders` and `/customers` refuse requests without a login | A | C | WC |

### 2e. Authorised deep scan (phase 2, opt-in)

| ID | Check | Pass rule | Auto | Sev | Applies |
|---|---|---|---|---|---|
| DEEP-01 | Ownership proof | Client adds a DNS TXT record or uploads a file (like Google Search Console) before any DEEP check runs; every deep scan logged with who ran it | A | — | All |
| DEEP-02 | Active web scan | OWASP ZAP active scan (SQL injection, XSS and similar): no high-risk findings | A | C | All |
| DEEP-03 | Open ports | Common ports (FTP 21, SSH 22, MySQL 3306, Postgres 5432, Redis 6379…) closed to the internet unless intended | A | H | All |
| DEEP-04 | Login rate limiting | Repeated failed logins are throttled or locked (small, controlled number of attempts) | A | H | All |

**Never by default, on any site:** brute-forcing logins, SQL injection / XSS
scanning, port scans, load tests, exploit attempts. On a site the client
doesn't own these are attacks, and they get our server's IP blocked.

**Hosted platforms** (Shopify, BigCommerce, Wix, Squarespace, Webflow): the
client can't change TLS versions, security headers, server caching or HTTP
methods. On those platforms SEC-03, SEC-05 to SEC-11, SEC-13, SEC-48 and
HTTP-08 to HTTP-10 are reported as **Platform-managed (info)**, never Fail.

---

## 3. SEO

| ID | Check | Pass rule | Auto | Sev | Applies |
|---|---|---|---|---|---|
| SEO-01 | `<title>` | Present, 30–60 characters, unique across crawled pages | A | H | All |
| SEO-02 | Meta description | Present, 70–160 characters, unique | A | M | All |
| SEO-03 | H1 | Exactly one per page | A | M | All |
| SEO-04 | Heading order | No skipped levels (H2 → H4) | A | L | All |
| SEO-05 | Canonical | Present, absolute, self-referencing or intentional, returns 200 | A | H | All |
| SEO-06 | Indexing on live | No `noindex` meta / `X-Robots-Tag` on live pages | A | C | All |
| SEO-07 | Indexing on staging | Staging / preview **is** `noindex` or password-protected | A | H | All |
| SEO-08 | robots.txt | Exists, doesn't `Disallow: /` on live, lists sitemap | A | C | All |
| SEO-09 | sitemap.xml | Exists, valid XML, URLs return 200 and aren't noindexed or redirected | A | H | All |
| SEO-10 | hreflang | Reciprocal, valid language codes, `x-default` (multi-language sites only) | A | M | All |
| SEO-11 | Open Graph / Twitter | `og:title`, `og:description`, `og:image` (image loads, ≥ 1200×630) | A | L | All |
| SEO-12 | Structured data | JSON-LD parses; Organization / WebSite on home; Breadcrumb; Article on posts | A | M | All |
| SEO-13 | Product schema | Product with `price`, `priceCurrency`, `availability`; reviews only if real | A | H | EC |
| SEO-14 | Image alt text | Content images have alt | A | M | All |
| SEO-15 | URL hygiene | Lowercase, hyphens, no session IDs, no duplicate parameter URLs indexed | P | L | All |
| SEO-16 | `lang` attribute | `<html lang>` set and matches the content | A | M | All |
| SEO-17 | Favicon / touch icon | Present and loads | A | L | All |
| SEO-18 | Thin / duplicate pages | Near-duplicate titles or bodies across pages | P | L | All |
| SEO-19 | Pagination / filters | Filtered collection URLs canonicalised or noindexed | P | M | EC |
| SEO-20 | Shopify duplicates | `/collections/x/products/y` canonicalises to `/products/y` | A | M | SH |
| SEO-21 | WP leftovers | Attachment pages, `?p=` ID URLs, tag archives not thin-indexed | P | L | WP |

---

## 4. Performance

Run Lighthouse (lab) for mobile and desktop, and read Chrome UX Report (field
data) for the origin when Google has it.

| ID | Check | Pass rule (mobile) | Auto | Sev | Applies |
|---|---|---|---|---|---|
| PERF-01 | Lighthouse performance score | ≥ 90 good, 50–89 warn, < 50 fail | A | H | All |
| PERF-02 | LCP | ≤ 2.5 s | A | H | All |
| PERF-03 | CLS | ≤ 0.1 | A | H | All |
| PERF-04 | INP (field) / TBT (lab) | INP ≤ 200 ms / TBT ≤ 200 ms | A | H | All |
| PERF-05 | FCP | ≤ 1.8 s | A | M | All |
| PERF-06 | Page weight | < 2 MB home page (warn), < 4 MB | A | M | All |
| PERF-07 | Requests | < 80 (warn) | A | L | All |
| PERF-08 | Images | Modern format (WebP / AVIF), sized to display, `loading="lazy"` below the fold, `width` / `height` set | A | M | All |
| PERF-09 | LCP image | Not lazy-loaded; preloaded or `fetchpriority="high"` | A | M | All |
| PERF-10 | Render-blocking resources | Few blocking CSS / JS in `<head>` | A | M | All |
| PERF-11 | Unused JS / CSS | Lighthouse unused-bytes audit | A | L | All |
| PERF-12 | Third-party weight | Per-domain bytes and main-thread time (apps, chat, pixels) | A | M | All |
| PERF-13 | Fonts | `font-display: swap`, ≤ 4 font files, preconnect to font host | A | L | All |
| PERF-14 | Field data | CrUX "good" on all three Core Web Vitals | A | H | All |
| PERF-15 | Key templates | Same checks on product, collection / category, blog post, cart — not just home | A | H | EC |
| PERF-16 | Shopify apps | Count of app scripts; flag apps loading on every page | P | M | SH |
| PERF-17 | WP plugin bloat | Count of plugin CSS / JS files on home | P | M | WP |
| PERF-18 | Magento bundling / minification | JS bundling / merge on, static content signed | A | M | MG |

Lab numbers vary run to run: take the median of 3 runs.

---

## 5. Accessibility (WCAG 2.2 AA)

axe-core finds roughly 30–40% of WCAG issues automatically. The rest go in the
report as manual tick-boxes.

| ID | Check | How | Auto | Sev | Applies |
|---|---|---|---|---|---|
| A11Y-01 | axe-core scan | Violations grouped by rule, impact and element | A | H | All |
| A11Y-02 | Colour contrast | 4.5:1 text, 3:1 large text / UI | A | H | All |
| A11Y-03 | Image alternatives | `alt` on `<img>`, labels on icon buttons / SVG links | A | H | All |
| A11Y-04 | Form labels | Every input has a label / `aria-label` | A | H | All |
| A11Y-05 | Landmarks | `header`, `nav`, `main`, `footer`; one `main` | A | M | All |
| A11Y-06 | Skip link | First focusable element skips to main content | A | M | All |
| A11Y-07 | Keyboard reachability | Tab through the page; every link / button reached, focus visible, no trap | P | H | All |
| A11Y-08 | Menus and modals | Open with keyboard, Esc closes, focus returns (cart drawer, mega menu, popups) | P | H | All |
| A11Y-09 | Zoom | `user-scalable=no` / `maximum-scale=1` not set; layout holds at 200% | A | M | All |
| A11Y-10 | Duplicate IDs / invalid ARIA | None | A | M | All |
| A11Y-11 | Link text | No "click here" / empty links | A | L | All |
| A11Y-12 | Media | Autoplay video muted, has controls; captions | P | M | All |
| A11Y-13 | Motion | Carousels pausable; respects `prefers-reduced-motion` | P | L | All |
| A11Y-14 | Screen reader pass | NVDA / VoiceOver reading order, announcements | M | H | All |
| A11Y-15 | Accessibility statement | Page present (EAA / ADA exposure for EU / US stores) | P | L | All |

---

## 6. Content and functional

| ID | Check | How | Auto | Sev | Applies |
|---|---|---|---|---|---|
| FUN-01 | Broken internal links | Crawl; any 4xx / 5xx | A | H | All |
| FUN-02 | Broken external links | HEAD / GET each; 4xx / 5xx (some sites block bots → warn, not fail) | A | M | All |
| FUN-03 | Broken images / assets | Failed image, CSS, JS, font requests | A | H | All |
| FUN-04 | JavaScript console errors | Errors and uncaught exceptions on each page | A | H | All |
| FUN-05 | Failed network calls | XHR / fetch returning 4xx / 5xx | A | H | All |
| FUN-06 | Placeholder content | "Lorem ipsum", "Sample product", "Hello world!", "Just another WordPress site", demo images | A | H | All |
| FUN-07 | Copyright year | Footer year = current year | A | L | All |
| FUN-08 | Contact details | Phone / email / address consistent across pages; `tel:` / `mailto:` links work | P | M | All |
| FUN-11 | Site search | Search a word from the page; results page loads with results | A | M | All |
| FUN-12 | Navigation | Every menu link resolves; no `#` dead links | A | M | All |
| FUN-13 | Legal pages | Privacy, Terms; for stores also Refund / Returns, Shipping, Contact (Shopify / payment-gateway requirement) | A | H | All |
| FUN-14 | Spelling | Dictionary check per `lang` (warn only) | P | L | All |
| FUN-15 | Social links | Point to real profiles, open in new tab | A | L | All |
| FUN-16 | Embedded maps / videos | Load without errors | A | L | All |
| FUN-17 | Print / PDF links | Downloadable files return 200 | A | L | All |

### 6a. Forms (FUN-09 / FUN-10 moved here)

| ID | Check | How | Auto | Sev | Applies |
|---|---|---|---|---|---|
| FORM-01 | Forms found | Every form listed with its type: contact / enquiry, newsletter, search, login, registration, checkout | A | — | All |
| FORM-02 | Form plugin / builder | Contact Form 7, WPForms, Gravity Forms, Elementor, Shopify contact, Magento contact, Drupal Webform, Wix Forms, HubSpot / Typeform embeds | A | — | All |
| FORM-03 | Secure destination | Posts over HTTPS; destination domain listed (own site or a third party) | A | H | All |
| FORM-04 | Labels | Every field has a label or `aria-label` | A | H | All |
| FORM-05 | Required fields | Marked visibly and with `required` / `aria-required` | A | M | All |
| FORM-06 | Input types | `type="email"` / `tel`, `autocomplete` attributes set | A | L | All |
| FORM-07 | Spam protection | Captcha (reCAPTCHA / hCaptcha / Turnstile) or honeypot on public forms | A | M | All |
| FORM-08 | Consent | Privacy / consent checkbox or notice where personal data is collected | P | M | All |
| FORM-09 | Validation | Submit empty and wrong values (bad email, short phone): errors appear. **The outgoing request is blocked in the browser, so nothing reaches the site** | A | H | All |
| FORM-10 | Error messages accessible | Errors linked to fields (`aria-invalid`, `aria-describedby`) or announced; focus moves to the first error | A | M | All |
| FORM-11 | Test submission (opt-in) | One submission per contact / enquiry form with test data ("SiteProof QA test – please ignore", QA inbox email): success message or thank-you page, no error | A | H | All |
| FORM-12 | Auto-reply | The form's auto-reply reaches the QA inbox (only for forms that send one) | A | M | All |
| FORM-13 | Owner notification | Site owner's notification email / CRM / Sheet entry received: automatic only if the client adds the QA inbox as a recipient | M | H | All |

**Form safety rules**

- Never submitted: login, registration, password reset, checkout, payment,
  unsubscribe, delete or account forms. At most one submission per form per run.
- Newsletter forms are skipped by default: on Shopify a signup creates a
  customer, on Klaviyo / Mailchimp it adds a list contact.
- A real reCAPTCHA / hCaptcha can't be solved by a bot. Those forms are
  reported **Blocked**, not Fail. Staging can use Google's test reCAPTCHA keys,
  which always pass.
- Shopify's contact form often shows a bot challenge, so it usually reports
  Blocked.

---

## 7. Responsive and cross-browser

| ID | Check | How | Auto | Sev | Applies |
|---|---|---|---|---|---|
| RES-01 | Screenshots | 375 / 768 / 1280 / 1920 px, full page, per key template | A | — | All |
| RES-02 | Horizontal scroll | `scrollWidth` > viewport at any width | A | H | All |
| RES-03 | Clipped content | Elements wider than their container with `overflow: hidden`; text overflow | A | M | All |
| RES-04 | Viewport meta | `width=device-width, initial-scale=1` | A | H | All |
| RES-05 | Tap targets | ≥ 24×24 px (WCAG 2.2) / 48 px recommended, not overlapping | A | M | All |
| RES-06 | Font size on mobile | Body text ≥ 16 px; inputs ≥ 16 px (stops iOS zoom) | A | L | All |
| RES-07 | Browsers | Chromium, Firefox, WebKit (Safari engine) — console errors and screenshot diff | A | M | All |
| RES-08 | Sticky / fixed elements | Header, chat widget, cookie banner don't cover content or buttons on mobile | P | M | All |
| RES-09 | Visual regression | Compare screenshots with a previous run of the same URL | A | M | All |

---

## 8. Analytics, tracking and privacy

| ID | Check | How | Auto | Sev | Applies |
|---|---|---|---|---|---|
| TRK-01 | Tags detected | GA4, GTM, Meta Pixel, TikTok, Clarity, Hotjar, Google Ads, Klaviyo | A | — | All |
| TRK-02 | Duplicates | Same GA4 ID / pixel loaded twice | A | M | All |
| TRK-03 | Universal Analytics leftovers | `UA-` tags (dead since 2023) | A | L | All |
| TRK-04 | Cookie consent banner | Present (for EU / UK / India DPDP audiences) | A | H | All |
| TRK-05 | Tracking before consent | Cookies / network calls to trackers before the banner is accepted | A | H | All |
| TRK-06 | Consent Mode v2 | Google consent signals present when the banner exists | P | M | All |
| TRK-07 | Cookie inventory | Every cookie set: name, domain, expiry, first / third party | A | — | All |
| TRK-08 | Staging tracking | Staging doesn't send to the live GA4 property | P | M | All |

---

## 9. E-commerce flow (only when DET-07 = store)

Non-destructive: adds one item to a guest cart, never enters payment details,
never places an order.

| ID | Check | How | Auto | Sev | Applies |
|---|---|---|---|---|---|
| EC-01 | Product page | Find one product (sitemap / `products.json` / category link); price, title, image, add-to-cart button visible | A | C | EC |
| EC-02 | Variants | Choosing a variant updates price / image / availability | P | H | EC |
| EC-03 | Add to cart | Click add-to-cart; cart count / drawer updates; cart API shows the item | A | C | EC |
| EC-04 | Cart page | Loads, shows the item, quantity change and remove work | A | H | EC |
| EC-05 | Checkout reachable | "Checkout" leads to the checkout page (stop there) | A | C | EC |
| EC-06 | Out of stock | An unavailable product shows "Sold out" and can't be added | P | M | EC |
| EC-07 | Currency / price format | Symbol and format consistent across product, cart, checkout | P | M | EC |
| EC-08 | Category / collection | Loads, products listed, sort / filter work, pagination works | A | H | EC |
| EC-09 | Empty states | Empty cart and no-results search show a helpful message | A | L | EC |
| EC-10 | Trust and policies | Payment icons, returns / shipping info near add-to-cart | P | L | EC |
| EC-11 | Customer account | Login / register pages load (no submission) | A | M | EC |
| EC-12 | Price consistency | Schema price = displayed price = cart price | A | H | EC |
| EC-13a | Checkout loads | Checkout shows item, price, total, shipping and payment sections, express buttons (Shop Pay, PayPal, Apple Pay). Nothing typed in | A | C | EC |
| EC-13b | Checkout calculates | Dummy QA email + address: shipping rates appear, tax and total add up, payment methods listed. Stops before "Pay". Live only if QA ticks the box (Shopify keeps an abandoned checkout) | A | H | EC |
| EC-13c | Test order | Only when the store is visibly in test mode (table below): test-card order, thank-you page, order number, confirmation email in the QA inbox | A | C | EC |
| EC-13d | Cancel / refund test order | Cancels or refunds the EC-13c order through the admin API, if QA gives an admin API key | A | M | EC |
| EC-13e | Real order on live | Real payment (low-value product or 100% discount code), then refund. Needs the client's permission | M | C | EC |

Per-platform cart method:

| Platform | Product discovery | Cart check |
|---|---|---|
| Shopify | `/products.json`, `/collections/all` | `POST /cart/add.js`, `GET /cart.js` |
| WooCommerce | `/wp-json/wc/store/v1/products` | Store API `cart/add-item`, `GET cart` |
| Magento 2 | sitemap / category page | Guest cart REST `/rest/V1/guest-carts` (or click through) |
| BigCommerce | sitemap | Storefront `/api/storefront/carts` |
| Wix Stores / Squarespace Commerce | sitemap / shop page | Click add-to-cart in the browser (no public cart API) |
| Others | sitemap + Product schema | Click the add-to-cart button in the browser |

**Test-mode signals for EC-13c.** If none is found, the tool stops at EC-13b and
reports "test order skipped: store not in test mode".

| Platform / gateway | Test-mode signal | Test payment |
|---|---|---|
| Shopify | Checkout shows the "test mode" banner (Bogus Gateway or Shopify Payments test mode) | Bogus card `1`, or test cards |
| Stripe (Woo, Magento, custom) | Page key starts with `pk_test_` | `4242 4242 4242 4242` |
| Razorpay | Key starts with `rzp_test_` | Razorpay test card / UPI `success@razorpay` |
| PayPal | Sandbox domain or sandbox client ID | Sandbox buyer account |
| WooCommerce / Magento offline methods | Cash on delivery / Check / Money order on staging | No card needed |

**Limits:** Shopify's checkout and some gateways show hCaptcha or block
headless browsers; that's reported **Blocked**, not Fail. 3-D Secure / OTP
pop-ups can't be automated on real cards (test cards skip them). Checking the
confirmation email needs a QA inbox the tool can read (IMAP or a service such
as Mailosaur).

---

## 10. Platform-specific extras

| ID | Check | How | Auto | Sev | Applies |
|---|---|---|---|---|---|
| WP-01 | WordPress core up to date | Detected version vs latest release | A | H | WP |
| WP-02 | Plugins / theme with known CVEs | Same as SEC-28 | P | H | WP |
| WP-03 | "Search engine visibility" off on live | Same as SEO-06 | A | C | WP |
| WP-04 | Default content still public | "Uncategorized", "Sample Page", "Hello world!" | A | M | WP |
| WP-05 | SEO plugin | Yoast / Rank Math present, sitemap from it | A | L | WP |
| WP-06 | Page caching | Caching plugin / page cache headers present | A | M | WP |
| WP-07 | WooCommerce pages not cached | Cart, checkout, my-account send no-cache | A | H | WC |
| WP-08 | PHP version | If disclosed, not end-of-life | A | M | WP |
| SH-01 | Password page | Store not still behind the password page on launch | A | C | SH |
| SH-02 | Preview links | No preview bar / theme preview links shared publicly | A | M | SH |
| SH-03 | Theme | Name, Theme Store theme or custom, version | A | — | SH |
| SH-04 | Apps | Apps detected and their script weight | P | M | SH |
| SH-05 | `/products.json` | Exposure noted (informational) | A | L | SH |
| SH-06 | "Powered by Shopify" | Default footer credit still shown | A | L | SH |
| SH-07 | Policies | Settings → Policies pages exist | A | H | SH |
| SH-08 | Markets | Currency / country selector and `hreflang` per market | P | M | SH |
| SH-09 | Payment buttons | Shopify Payments / accelerated checkout buttons render | A | M | SH |
| MG-01 | Production mode | No developer-mode artefacts | A | H | MG |
| MG-02 | Version and patch level | vs Adobe security bulletins | P | H | MG |
| MG-03 | Full-page cache | Varnish / FPC hit headers | A | M | MG |
| MG-04 | Static content versioning | `/static/version<n>/` in asset URLs | A | L | MG |
| MG-05 | Admin path | Not the default `/admin` (same as SEC-31) | A | M | MG |
| MG-06 | Exposed setup files | Setup / downloader / env files (same as SEC-33) | A | C | MG |
| DR-01 | Core version | vs Drupal security advisories | P | H | DR |
| DR-02 | Exposed install files | `CHANGELOG.txt` / `install.php` | A | M | DR |
| DR-03 | Open registration | `/user/register` closed unless intended | P | M | DR |
| DR-04 | Page cache | `X-Drupal-Cache`, `X-Drupal-Dynamic-Cache` headers | A | M | DR |
| DR-05 | Error messages | No PHP / Drupal errors shown to visitors | A | H | DR |

| ID | Check | How | Auto | Sev | Applies |
|---|---|---|---|---|---|
| WX-01 | Free plan in use | Site at `*.wixsite.com/...` or the "made with Wix" ad banner shown | A | H | WX |
| WX-02 | Custom domain connected | Not served from a `wixsite.com` address | A | H | WX |
| WX-03 | Site published | Not Wix's "site not published / under construction" page | A | C | WX |
| WX-04 | Template text left in | "I'm a paragraph. Click here to add your own text", "Add a Title", template stock images | A | H | WX |
| WX-05 | Default SEO settings | Title like "Home \| My Site", site name "My Site", Wix default favicon | A | H | WX |
| WX-06 | Search engines allowed | "Let search engines index" setting on (no `noindex`); sitemap lists all pages | A | C | WX |
| WX-07 | Mobile layout | Separate mobile editor: overlapping / hidden elements, text cut off at 375 px | A | H | WX |
| WX-08 | Cookie banner | Wix's consent banner on for EU / UK / India visitors | A | H | WX |
| WX-09 | Apps detected | Wix Stores, Bookings, Forms, Members, Chat, Blog listed; each one's page loads | A | M | WX |
| WX-10 | Wix Stores flow | Product → add to cart → cart → checkout by browser clicks | A | C | WX |
| WX-11 | Wix Bookings flow | Booking page loads with available slots; stops before booking | A | H | WX |
| WX-12 | Performance | Heavy Wix JS reported, with fixes Wix allows (image sizes, app count, animations) | A | M | WX |
| SQ-01 | Trial / not published | Squarespace trial banner, "coming soon" or password lock page | A | C | SQ |
| SQ-02 | Built-in domain | Served from `*.squarespace.com` instead of a custom domain | A | H | SQ |
| SQ-03 | Template demo content | Template sample text, demo images, "Your Site Title" | A | H | SQ |
| SQ-04 | SEO settings | Site title / description set; "hide from search engines" off | A | C | SQ |
| SQ-05 | Commerce flow | Product → add to cart → cart → checkout by browser clicks | A | C | SQ |
| SQ-06 | Cookie banner | Squarespace cookie banner on for EU / UK / India visitors | A | H | SQ |
| SQ-07 | Mobile layout | Fluid Engine mobile view: overlap / hidden blocks at 375 px | A | H | SQ |
| WF-01 | Staging domain public | `*.webflow.io` staging copy indexed or reachable without a password | A | H | WF |
| WF-02 | Unpublished changes / badge | "Made in Webflow" badge on a paid plan; site not published to the custom domain | A | M | WF |
| WF-03 | Template / Lorem content | Lorem ipsum, template CMS items, default Open Graph image | A | H | WF |
| WF-04 | SEO settings | Per-page title / description set; "disable indexing" off on the live domain | A | C | WF |
| WF-05 | Forms | Webflow form success / error states configured (see FORM-xx) | A | M | WF |
| WF-06 | Interactions | Heavy IX2 animations: CLS / TBT impact reported | A | M | WF |
| WF-07 | Ecommerce flow | Product → add to cart → cart → checkout by browser clicks | A | C | WF |

**Joomla / PrestaShop / BigCommerce**: version / exposure checks where the
platform exposes them. Hosted platforms report server-level checks as
**Platform-managed (info)** (see section 2).

---

## 11. What a URL alone can't check (manual tick-boxes in every report)

- The site owner's own notification emails / CRM entries from forms (FORM-13), unless our QA inbox is added
- Real payments on live, and refunds of them (EC-13e)
- Logged-in areas, account pages, admin panel, B2B pricing
- Screen-reader experience and full keyboard journeys (A11Y-14)
- Content accuracy, tone, translations, legal wording
- Backups, server patching, admin passwords / 2FA, hosting access
- Pages not linked from anywhere (unless listed in the sitemap)

---

## 12. Report shape (for development)

- **Summary**: detected platform / theme / version, overall score, score per
  category (Security, SEO, Performance, Accessibility, Functional, Responsive,
  Tracking, E-commerce), counts of critical / high / medium / low.
- **Per check**: ID, status (pass / warn / fail / blocked / platform-managed /
  not applicable / manual),
  severity, the evidence (URL, element selector, header value, screenshot),
  why it matters, how to fix (platform-specific where possible).
- **Manual checklist**: section 11 plus every **P** / **M** item for QA to tick.
- **Exports**: PDF for the client, CSV / JSON for Jira tickets.
- **History**: re-run the same URL and show what changed (fixed / new).

---

## 13. Suggested stack (to confirm before building)

| Part | Tool |
|---|---|
| Browser automation, screenshots, console / network capture | Playwright (Chromium, Firefox, WebKit) |
| Performance | Lighthouse (Node), CrUX API for field data |
| Accessibility | axe-core via `@axe-core/playwright` |
| Platform detection | `webappanalyzer` (open Wappalyzer rules) + our own rules above |
| Crawler / link check | Own crawler on Playwright + plain HTTP (same host, page limit) |
| TLS / DNS / WHOIS | Node `tls` + `dns`, RDAP |
| Vulnerable versions | retire.js DB (JS), WPScan API (WordPress, needs a key), CVE feeds |
| Structured data | JSON-LD parse + schema.org required-field rules |
| App | Next.js UI + Node worker queue (scans take 1–5 minutes) + Postgres for history |

---

## 14. Decisions needed before development

1. **Crawl depth**: home page only, key templates (home, category, product,
   blog post, cart, contact — about 6–10 pages), or a full crawl with a page
   limit (e.g. 50 / 200)?
2. **Who can scan what**: internal tool for our QA only, or open to clients?
   Scanning sites we don't own should be limited to passive checks (this
   spec already is).
3. **Password-protected / staging sites**: accept a store password (Shopify)
   or HTTP basic auth with the URL?
4. **E-commerce add-to-cart**: allowed by default on live stores, or only
   when QA ticks a box?
5. **Paid API keys**: WPScan (vulnerability data), PageSpeed Insights / CrUX
   (free key), Google Safe Browsing (free key) — OK to use?
6. **Hosting**: run on our server / Render / Vercel? Playwright + Lighthouse
   need a container with browsers, not a serverless function.
7. **Phase 1 scope**: suggested first release = sections 0, 1, 2a, 2b, 3, 4,
   5 (axe only), 6 (FUN-01 to FUN-07, FUN-13), 7 (RES-01 to RES-04), and the
   PDF report, plus FORM-01 to FORM-10. E-commerce flow, form test
   submissions, tracking / consent, history, visual regression and the
   authorised deep scan in phase 2.
8. **EC-13b on live**: may the tool fill a dummy address in a live store's
   checkout, or only on staging?
9. **QA inbox**: one shared mailbox the tool can read (IMAP or Mailosaur) for
   order confirmations and form auto-replies?
10. **Form test submissions on live** (FORM-11): allowed when QA ticks the box,
    or staging only?
11. **Deep scan**: offer DEEP-xx to clients at all, and who in Arista can start
    one?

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
- **Plain headline**: what the check means in everyday words; it's the line
  everyone sees first in the report.
- **Fix by**: who usually fixes a failure — Content editor, Designer,
  Developer, Platform / app vendor, or Client.
- **Effort**: rough size of the fix — Quick (minutes to an hour), Medium (a few
  hours to a day), Big (more than a day or a project).
- **Who confirms**: for **P** / **M** checks, who can do the human part —
  **Anyone** (no technical knowledge needed; steps in section 11), **QA**,
  **QA (trained)** or **Developer**. **Tool** = fully automatic.
- **WCAG** (accessibility only): the WCAG 2.2 success criterion and level.

**Who uses this tool:** developers, QA and project managers — some technical,
some not. Every result is readable by a non-technical person first, with the
technical detail one click away (section 12).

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

| ID | Check | Plain headline | How | Auto | Fix by | Effort | Who confirms |
|---|---|---|---|---|---|---|---|
| DET-01 | Platform | Which platform the site is built on | Fingerprints in HTML, headers, cookies, asset URLs (table below) | A | — | — | Tool |
| DET-02 | Platform version | Which version of the platform it runs | `generator` meta, asset `?ver=`, `/wp-json/`, Drupal `CHANGELOG.txt`, Magento `/magento_version` | P | — | — | Developer |
| DET-03 | Theme | Which theme / design template is used | WP `/wp-content/themes/<name>/style.css`, Shopify `Shopify.theme`, Magento `/static/frontend/<Vendor>/<theme>/` | A | — | — | Tool |
| DET-04 | Plugins / apps / modules | Which plugins or apps are installed | Asset paths (`/wp-content/plugins/x/`), Shopify app script domains, Drupal `/modules/x/` | P | — | — | Developer |
| DET-05 | Front-end stack | Which front-end technology the site uses | React / Next.js / Vue / jQuery version, headless storefront | A | — | — | Tool |
| DET-06 | Hosting, CDN, server | Where the site is hosted | `server`, `cf-ray`, `x-served-by`, `x-vercel-id` headers; IP → provider | A | — | — | Tool |
| DET-07 | Site type | Online store or information site | E-commerce (cart, product schema, price markup) vs content / brochure site | A | — | — | Tool |
| DET-08 | Environment | Live site, staging copy or maintenance page | Staging / preview / password page / maintenance mode | A | — | — | Tool |
| DET-09 | Access needed | Asks for a password when the site is locked | Shopify / Squarespace / Webflow / Wix password page, HTTP basic auth (401), coming-soon page: SiteProof asks for the password (section 15) and continues | A | — | — | Tool |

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

| ID | Check | Plain headline | Pass rule | Auto | Sev | Applies | Fix by | Effort | Who confirms |
|---|---|---|---|---|---|---|---|---|---|
| HTTP-01 | Home page responds | The home page opens | 200 within 10 s | A | C | All | Developer | Medium | Tool |
| HTTP-02 | HTTP → HTTPS | Visitors are always sent to the secure (https) version | `http://` 301s to `https://` | A | H | All | Developer | Quick | Tool |
| HTTP-03 | www vs apex | The site has one main address (with or without www) | One is primary, the other 301s to it (not both 200) | A | M | All | Developer | Quick | Tool |
| HTTP-04 | Redirect chain | Pages don't bounce through several redirects | ≤ 2 hops, no loops, 301 not 302 for permanent moves | A | M | All | Developer | Quick | Tool |
| HTTP-05 | TTFB | The server answers quickly | < 800 ms (warn), < 1.8 s (fail above) | A | M | All | Developer | Medium | Tool |
| HTTP-06 | Real 404 | Missing pages show a proper "not found" error | `/<random-string>` returns 404 status, not 200 ("soft 404") or a redirect to home | A | M | All | Developer | Quick | Tool |
| HTTP-07 | 404 page is branded | The "page not found" screen helps visitors find their way | Has site header / navigation / search | P | L | All | Designer | Quick | Anyone |
| HTTP-08 | Compression | Files are compressed so pages load faster | gzip or brotli on HTML / CSS / JS | A | M | All | Developer | Quick | Tool |
| HTTP-09 | HTTP/2 or HTTP/3 | The server uses the faster modern connection type | Negotiated | A | L | All | Developer | Quick | Tool |
| HTTP-10 | Cache headers | Browsers can remember images and files between visits | Static assets have long `max-age` / immutable | A | L | All | Developer | Quick | Tool |
| HTTP-11 | Trailing slash consistency | Page addresses are consistent (with or without a trailing slash) | `/page` and `/page/` don't both return 200 | A | L | All | Developer | Quick | Tool |
| HTTP-12 | Server errors while crawling | No page shows a server error | No 5xx on any crawled URL | A | C | All | Developer | Medium | Tool |

---

## 2. Security (passive)

### 2a. Transport and headers

| ID | Check | Plain headline | Pass rule | Auto | Sev | Applies | Fix by | Effort | Who confirms |
|---|---|---|---|---|---|---|---|---|---|
| SEC-01 | SSL certificate valid | The padlock (SSL certificate) is valid | Trusted chain, matches host, not expired | A | C | All | Developer | Quick | Tool |
| SEC-02 | Certificate expiry | The SSL certificate isn't about to expire | > 30 days left (warn < 30, fail < 7) | A | H | All | Developer | Quick | Tool |
| SEC-03 | TLS versions | Old, insecure connection types are switched off | TLS 1.2+ only; TLS 1.0 / 1.1 off | A | H | All | Developer | Quick | Tool |
| SEC-04 | Mixed content | Secure pages don't load anything insecurely | No `http://` scripts, styles, images or iframes on HTTPS pages | A | H | All | Developer | Quick | Tool |
| SEC-05 | HSTS | Browsers are told to always use the secure version | `Strict-Transport-Security` with `max-age` ≥ 6 months | A | M | All | Developer | Quick | Tool |
| SEC-06 | Content-Security-Policy | The site limits which scripts may run on it | Present (at least `frame-ancestors`) | A | M | All | Developer | Medium | Tool |
| SEC-07 | Clickjacking | Other sites can't show this site in a hidden frame | `X-Frame-Options` or CSP `frame-ancestors` | A | M | All | Developer | Quick | Tool |
| SEC-08 | `X-Content-Type-Options: nosniff` | Browsers don't guess file types (blocks a class of attacks) | Present | A | L | All | Developer | Quick | Tool |
| SEC-09 | `Referrer-Policy` | Page addresses aren't leaked to other sites | Present | A | L | All | Developer | Quick | Tool |
| SEC-10 | `Permissions-Policy` | Camera, microphone and location access is restricted | Present | A | L | All | Developer | Quick | Tool |
| SEC-11 | Version disclosure | The server doesn't reveal its software version | No version in `Server` / `X-Powered-By` / `X-AspNet-Version` | A | L | All | Developer | Quick | Tool |
| SEC-12 | Cookies | Login cookies are protected | Session cookies `Secure`, `HttpOnly`, `SameSite` | A | M | All | Developer | Quick | Tool |
| SEC-13 | CORS | Other websites can't read this site's data | No `Access-Control-Allow-Origin: *` with credentials | A | M | All | Developer | Quick | Tool |
| SEC-14 | Third-party scripts | Outside scripts are listed and checked | Listed by domain; flag external scripts without SRI | P | L | All | Developer | Medium | Developer |
| SEC-15 | Outdated JS libraries | No outdated code libraries with known holes | Known-vulnerable versions (jQuery < 3.5, etc.) via retire.js database | A | M | All | Developer | Medium | Tool |
| SEC-16 | Blacklists | The site isn't flagged as dangerous by Google | Google Safe Browsing / malware listing | A | C | All | Developer | Big | Tool |
| SEC-17 | Spam / injected content | No hidden spam links or hacked content | Hidden links, casino / pharma keywords, unexpected redirects for Googlebot user agent | P | C | All | Developer | Big | Developer |

### 2b. Exposed files and endpoints (one GET each, no exploitation)

| ID | Check | Plain headline | Pass rule | Auto | Sev | Applies | Fix by | Effort | Who confirms |
|---|---|---|---|---|---|---|---|---|---|
| SEC-20 | `/.git/HEAD`, `/.svn/`, `/.env`, `/.DS_Store` | Developer files (.git, .env) aren't public | Not readable | A | C | All | Developer | Quick | Tool |
| SEC-21 | Backups / dumps | No backup or database files left public | `/backup.zip`, `/db.sql`, `/site.tar.gz`, `wp-config.php.bak` … not found | A | C | All | Developer | Quick | Tool |
| SEC-22 | Directory listing | Folders don't list their files to visitors | `/uploads/`, `/wp-content/uploads/`, `/media/` don't list files | A | H | All | Developer | Quick | Tool |
| SEC-23 | Debug output | No technical error messages shown to visitors | No stack traces / PHP warnings / `phpinfo()` in pages | A | H | All | Developer | Quick | Tool |
| SEC-24 | Admin login path | The admin login page is protected | Note whether it's the default path; check it's HTTPS and has rate limiting / captcha (observed, not tested) | P | M | All | Developer | Medium | Developer |
| SEC-25 | WP `xmlrpc.php` | WordPress's old remote-access door (xmlrpc) is closed | Disabled or blocked | A | M | WP | Developer | Quick | Tool |
| SEC-26 | WP user enumeration | WordPress doesn't reveal admin usernames | `/wp-json/wp/v2/users` and `/?author=1` don't reveal usernames | A | H | WP | Developer | Quick | Tool |
| SEC-27 | WP `readme.html`, `license.txt`, `/wp-content/debug.log` | WordPress info and log files aren't public | Not exposed | A | M / H | WP | Developer | Quick | Tool |
| SEC-28 | Known vulnerabilities | No plugins or versions with known security holes | Core / plugin / theme versions vs WPScan / CVE database | P | H | WP, DR, JM, MG | Developer | Medium | Developer |
| SEC-29 | Drupal `CHANGELOG.txt`, `/core/install.php`, `update.php` | Drupal install and change-log files aren't public | Not exposed | A | M | DR | Developer | Quick | Tool |
| SEC-30 | Drupal open registration | Strangers can't create accounts unless intended | `/user/register` closed unless intended | P | M | DR | Developer | Quick | Developer |
| SEC-31 | Magento admin at `/admin` | Magento admin isn't at the default address | Custom admin path | A | M | MG | Developer | Quick | Tool |
| SEC-32 | Magento developer mode | Magento runs in production mode | No developer-mode errors / unminified static paths on live | A | H | MG | Developer | Quick | Tool |
| SEC-33 | Magento `/downloader/`, `/app/etc/env.php`, `/var/log/` | Magento setup and config files aren't public | Not exposed | A | C | MG | Developer | Quick | Tool |
| SEC-34 | Joomla `/administrator/manifests/files/joomla.xml` | Joomla version file isn't public | Not exposed | A | M | JM | Developer | Quick | Tool |

### 2c. Domain and email DNS

| ID | Check | Plain headline | Pass rule | Auto | Sev | Applies | Fix by | Effort | Who confirms |
|---|---|---|---|---|---|---|---|---|---|
| DNS-01 | SPF | Email sender list (SPF) is set up | One valid SPF record, not `+all` | A | M | All | Developer | Quick | Tool |
| DNS-02 | DMARC | Email spoofing protection (DMARC) is set up | Record present (`p=none` = warn) | A | M | All | Developer | Quick | Tool |
| DNS-03 | DKIM | Emails are digitally signed (DKIM) | Found on common selectors (google, selector1, k1, …) | P | L | All | Developer | Quick | Developer |
| DNS-04 | MX | The domain can receive email | Present if the site lists an email address on its domain | A | L | All | Developer | Quick | Tool |
| DNS-05 | CAA | Only chosen companies may issue SSL certificates | Present | A | L | All | Developer | Quick | Tool |
| DNS-06 | Domain expiry | The domain name isn't about to expire | > 30 days (WHOIS / RDAP) | A | H | All | Client | Quick | Tool |
| DNS-07 | DNSSEC | Domain records are protected against tampering | Enabled | A | L | All | Developer | Quick | Tool |
| DNS-08 | Spam blacklists | The domain isn't on spam blacklists | Domain / mail server IP not on Spamhaus and other common blocklists (emails would land in spam) | A | M | All | Developer | Medium | Tool |

### 2d. More passive checks

| ID | Check | Plain headline | Pass rule | Auto | Sev | Applies | Fix by | Effort | Who confirms |
|---|---|---|---|---|---|---|---|---|---|
| SEC-40 | Card skimmer (Magecart) on checkout | No card-stealing code on checkout pages | Script inventory of cart / checkout pages: no unknown or newly added domains, no obfuscated inline JS, no known skimmer domains (PCI DSS 4.0 6.4.3 / 11.6.1) | P | C | EC | Developer | Big | Developer |
| SEC-41 | Secrets in page source / JS | No passwords or secret keys in the page code | No AWS keys (`AKIA…`), Stripe `sk_live_`, private tokens; Google / Firebase keys flagged for a restriction check | A | C | All | Developer | Quick | Tool |
| SEC-42 | Source maps exposed | The original source code isn't public | `.js.map` files not public on live | A | M | All | Developer | Quick | Tool |
| SEC-43 | Other admin tools exposed | Database and server admin tools aren't public | phpMyAdmin, Adminer, `/server-status`, cPanel, Jenkins not reachable | A | H | All | Developer | Quick | Tool |
| SEC-44 | API docs / GraphQL open | API documentation isn't open to everyone | `/swagger.json`, `/api-docs`, `/openapi.json` not public; GraphQL introspection off (except Shopify's public Storefront API) | A | M | All | Developer | Quick | Tool |
| SEC-45 | Subdomains in certificate logs | Forgotten staging / test sites aren't open | Subdomains from crt.sh listed; staging / dev / old ones not reachable without a password | A | H | All | Developer | Medium | Tool |
| SEC-46 | Subdomain takeover | No subdomain can be taken over by someone else | No CNAME pointing to an unclaimed Heroku / S3 / GitHub Pages / Netlify / Shopify / Azure resource | A | C | All | Developer | Quick | Tool |
| SEC-47 | Cloaked malware | No hidden malware shown only to Google or phones | Same page fetched as a browser, as Googlebot, as a phone and with a Google referrer: no hidden redirects, Japanese keyword spam or crypto-miner scripts in any version | A | C | All | Developer | Big | Tool |
| SEC-48 | Allowed HTTP methods | Risky server request types are switched off | One OPTIONS request: TRACE / PUT / DELETE not enabled | A | L | All | Developer | Quick | Tool |
| SEC-49 | Login / signup forms | Login and signup forms are protected from bots | HTTPS, captcha or rate-limit sign visible on public login / registration forms | P | M | All | Developer | Medium | Developer |
| SEC-50 | security.txt | Security researchers can find a contact | `/.well-known/security.txt` present with a contact | A | L | All | Developer | Quick | Tool |
| SEC-51 | WAF / CDN in front | A firewall / CDN protects the site | Cloudflare, Sucuri, Akamai, Fastly etc. detected (info; recommended when none) | A | L | All | Developer | Medium | Tool |
| SEC-52 | WooCommerce REST API | WooCommerce doesn't expose orders or customers | `/wp-json/wc/v3/orders` and `/customers` refuse requests without a login | A | C | WC | Developer | Quick | Tool |

### 2e. Authorised deep scan (phase 2, opt-in)

| ID | Check | Plain headline | Pass rule | Auto | Sev | Applies | Fix by | Effort | Who confirms |
|---|---|---|---|---|---|---|---|---|---|
| DEEP-01 | Ownership proof | Client has proved they own the site before a deep scan | Client adds a DNS TXT record or uploads a file (like Google Search Console) before any DEEP check runs; every deep scan logged with who ran it | A | — | All | — | — | Tool |
| DEEP-02 | Active web scan | No serious hacking weaknesses found by an active scan | OWASP ZAP active scan (SQL injection, XSS and similar): no high-risk findings | A | C | All | Developer | Big | Tool |
| DEEP-03 | Open ports | Database and server ports aren't open to the internet | Common ports (FTP 21, SSH 22, MySQL 3306, Postgres 5432, Redis 6379…) closed to the internet unless intended | A | H | All | Developer | Medium | Tool |
| DEEP-04 | Login rate limiting | Repeated wrong passwords are blocked | Repeated failed logins are throttled or locked (small, controlled number of attempts) | A | H | All | Developer | Medium | Tool |

**Never by default, on any site:** brute-forcing logins, SQL injection / XSS
scanning, port scans, load tests, exploit attempts. On a site the client
doesn't own these are attacks, and they get our server's IP blocked.

**Hosted platforms** (Shopify, BigCommerce, Wix, Squarespace, Webflow): the
client can't change TLS versions, security headers, server caching or HTTP
methods. On those platforms SEC-03, SEC-05 to SEC-11, SEC-13, SEC-48 and
HTTP-08 to HTTP-10 are reported as **Platform-managed (info)**, never Fail.

---

## 3. SEO

| ID | Check | Plain headline | Pass rule | Auto | Sev | Applies | Fix by | Effort | Who confirms |
|---|---|---|---|---|---|---|---|---|---|
| SEO-01 | `<title>` | Every page has a good, unique title for Google | Present, 30–60 characters, unique across crawled pages | A | H | All | Content editor | Quick | Tool |
| SEO-02 | Meta description | Every page has a description for Google results | Present, 70–160 characters, unique | A | M | All | Content editor | Quick | Tool |
| SEO-03 | H1 | Every page has one main heading | Exactly one per page | A | M | All | Content editor | Quick | Tool |
| SEO-04 | Heading order | Headings are in a logical order | No skipped levels (H2 → H4) | A | L | All | Content editor | Quick | Tool |
| SEO-05 | Canonical | Each page tells Google its preferred address | Present, absolute, self-referencing or intentional, returns 200 | A | H | All | Developer | Quick | Tool |
| SEO-06 | Indexing on live | Google is allowed to show the live site | No `noindex` meta / `X-Robots-Tag` on live pages | A | C | All | Developer | Quick | Tool |
| SEO-07 | Indexing on staging | The staging copy is hidden from Google | Staging / preview **is** `noindex` or password-protected | A | H | All | Developer | Quick | Tool |
| SEO-08 | robots.txt | The robots file doesn't block Google | Exists, doesn't `Disallow: /` on live, lists sitemap | A | C | All | Developer | Quick | Tool |
| SEO-09 | sitemap.xml | The sitemap lists all real pages | Exists, valid XML, URLs return 200 and aren't noindexed or redirected | A | H | All | Developer | Quick | Tool |
| SEO-10 | hreflang | Language versions point to each other correctly | Reciprocal, valid language codes, `x-default` (multi-language sites only) | A | M | All | Developer | Medium | Tool |
| SEO-11 | Open Graph / Twitter | Links shared on social media show a title and image | `og:title`, `og:description`, `og:image` (image loads, ≥ 1200×630) | A | L | All | Content editor | Quick | Tool |
| SEO-12 | Structured data | Google gets structured business information | JSON-LD parses; Organization / WebSite on home; Breadcrumb; Article on posts | A | M | All | Developer | Medium | Tool |
| SEO-13 | Product schema | Products show price and stock in Google results | Product with `price`, `priceCurrency`, `availability`; reviews only if real | A | H | EC | Developer | Medium | Tool |
| SEO-14 | Image alt text | Images have descriptions | Content images have alt | A | M | All | Content editor | Quick | Tool |
| SEO-15 | URL hygiene | Page addresses are clean and readable | Lowercase, hyphens, no session IDs, no duplicate parameter URLs indexed | P | L | All | Developer | Medium | Developer |
| SEO-16 | `lang` attribute | The page language is set | `<html lang>` set and matches the content | A | M | All | Developer | Quick | Tool |
| SEO-17 | Favicon / touch icon | The site has a browser tab icon | Present and loads | A | L | All | Designer | Quick | Tool |
| SEO-18 | Thin / duplicate pages | No near-identical pages competing in Google | Near-duplicate titles or bodies across pages | P | L | All | Content editor | Medium | Anyone |
| SEO-19 | Pagination / filters | Filtered shop pages don't flood Google | Filtered collection URLs canonicalised or noindexed | P | M | EC | Developer | Medium | Developer |
| SEO-20 | Shopify duplicates | Shopify product pages aren't duplicated | `/collections/x/products/y` canonicalises to `/products/y` | A | M | SH | Developer | Quick | Tool |
| SEO-21 | WP leftovers | No thin WordPress leftover pages in Google | Attachment pages, `?p=` ID URLs, tag archives not thin-indexed | P | L | WP | Developer | Quick | Developer |

---

## 4. Performance

Run Lighthouse (lab) for mobile and desktop, and read Chrome UX Report (field
data) for the origin when Google has it.

| ID | Check | Plain headline | Pass rule (mobile) | Auto | Sev | Applies | Fix by | Effort | Who confirms |
|---|---|---|---|---|---|---|---|---|---|
| PERF-01 | Lighthouse performance score | Overall speed score | ≥ 90 good, 50–89 warn, < 50 fail | A | H | All | Developer | Big | Tool |
| PERF-02 | LCP | The main content appears quickly | ≤ 2.5 s | A | H | All | Developer | Medium | Tool |
| PERF-03 | CLS | The page doesn't jump around while loading | ≤ 0.1 | A | H | All | Developer | Medium | Tool |
| PERF-04 | INP (field) / TBT (lab) | The page reacts quickly to taps and clicks | INP ≤ 200 ms / TBT ≤ 200 ms | A | H | All | Developer | Medium | Tool |
| PERF-05 | FCP | Something appears on screen quickly | ≤ 1.8 s | A | M | All | Developer | Medium | Tool |
| PERF-06 | Page weight | The page isn't too heavy to download | < 2 MB home page (warn), < 4 MB | A | M | All | Developer | Medium | Tool |
| PERF-07 | Requests | The page doesn't load too many files | < 80 (warn) | A | L | All | Developer | Medium | Tool |
| PERF-08 | Images | Images are compressed and sized right | Modern format (WebP / AVIF), sized to display, `loading="lazy"` below the fold, `width` / `height` set | A | M | All | Content editor | Quick | Tool |
| PERF-09 | LCP image | The main image loads first | Not lazy-loaded; preloaded or `fetchpriority="high"` | A | M | All | Developer | Quick | Tool |
| PERF-10 | Render-blocking resources | Nothing blocks the page from showing | Few blocking CSS / JS in `<head>` | A | M | All | Developer | Medium | Tool |
| PERF-11 | Unused JS / CSS | No unused code slowing the page | Lighthouse unused-bytes audit | A | L | All | Developer | Medium | Tool |
| PERF-12 | Third-party weight | Outside scripts (chat, pixels, apps) aren't slowing the site | Per-domain bytes and main-thread time (apps, chat, pixels) | A | M | All | Developer | Medium | Tool |
| PERF-13 | Fonts | Fonts load without hiding text | `font-display: swap`, ≤ 4 font files, preconnect to font host | A | L | All | Developer | Quick | Tool |
| PERF-14 | Field data | Real visitors get a fast site (Google data) | CrUX "good" on all three Core Web Vitals | A | H | All | Developer | Big | Tool |
| PERF-15 | Key templates | Product, category and cart pages are fast too | Same checks on product, collection / category, blog post, cart — not just home | A | H | EC | Developer | Big | Tool |
| PERF-16 | Shopify apps | Shopify apps aren't slowing every page | Count of app scripts; flag apps loading on every page | P | M | SH | Platform / app vendor | Medium | Developer |
| PERF-17 | WP plugin bloat | WordPress plugins aren't slowing every page | Count of plugin CSS / JS files on home | P | M | WP | Developer | Medium | Developer |
| PERF-18 | Magento bundling / minification | Magento combines and shrinks its code files | JS bundling / merge on, static content signed | A | M | MG | Developer | Quick | Tool |

Lab numbers vary run to run: take the median of 3 runs.

---

## 5. Accessibility (WCAG 2.2 AA)

Automatic tools (axe-core plus our own checks) find roughly 30–40% of WCAG
issues. The rest go in the report as manual tick-boxes, written so that anyone
can follow them (section 11).

**Compliance view in the report**: each accessibility check carries its WCAG
criterion, so the report can show how the site stands against WCAG 2.2 AA, the
European Accessibility Act (EU stores, in force since 28 June 2025; follows
EN 301 549 ≈ WCAG 2.1 AA), ADA / Section 508 (US) and GIGW / RPwD Act (India).
It is always labelled an **estimate**: no automatic report can certify
compliance.

| ID | Check | Plain headline | How | WCAG | Auto | Sev | Applies | Fix by | Effort | Who confirms |
|---|---|---|---|---|---|---|---|---|---|---|
| A11Y-01 | axe-core scan | Automatic accessibility scan | Violations grouped by rule, impact and element | Many (A / AA) | A | H | All | Developer | Medium | Tool |
| A11Y-02 | Colour contrast | Text is dark enough to read easily | 4.5:1 text, 3:1 large text / UI | 1.4.3 (AA) | A | H | All | Designer | Quick | Tool |
| A11Y-03 | Image alternatives | Images and icons are described for blind visitors | `alt` on `<img>`, labels on icon buttons / SVG links | 1.1.1 (A) | A | H | All | Content editor | Quick | Tool |
| A11Y-04 | Form labels | Every form field says what it's for | Every input has a label / `aria-label` | 1.3.1, 3.3.2, 4.1.2 (A) | A | H | All | Developer | Quick | Tool |
| A11Y-05 | Landmarks | Page areas (menu, main content, footer) are marked up | `header`, `nav`, `main`, `footer`; one `main` | 1.3.1 (A) | A | M | All | Developer | Quick | Tool |
| A11Y-06 | Skip link | Keyboard users can skip straight to the content | First focusable element skips to main content | 2.4.1 (A) | A | M | All | Developer | Quick | Tool |
| A11Y-07 | Keyboard reachability | Everything works with the keyboard alone | Tab through the page; every link / button reached, focus visible, no trap | 2.1.1, 2.1.2 (A), 2.4.7 (AA) | P | H | All | Developer | Medium | Anyone |
| A11Y-08 | Menus and modals | Menus and pop-ups work with the keyboard | Open with keyboard, Esc closes, focus returns (cart drawer, mega menu, popups) | 2.1.2, 2.4.3 (A) | P | H | All | Developer | Medium | Anyone |
| A11Y-09 | Zoom | Visitors can zoom in | `user-scalable=no` / `maximum-scale=1` not set; layout holds at 200% | 1.4.4 (AA) | A | M | All | Developer | Quick | Tool |
| A11Y-10 | Duplicate IDs / invalid ARIA | No code errors that confuse screen readers | None | 4.1.2 (A) | A | M | All | Developer | Quick | Tool |
| A11Y-11 | Link text | Links say where they go (no "click here") | No "click here" / empty links | 2.4.4 (A) | A | L | All | Content editor | Quick | Tool |
| A11Y-12 | Media | Videos have captions and controls | Autoplay video muted, has controls; captions | 1.2.2 (A), 1.4.2 (A) | P | M | All | Content editor | Medium | Anyone |
| A11Y-13 | Motion | Moving content can be paused | Carousels pausable; respects `prefers-reduced-motion` | 2.2.2 (A) | P | L | All | Developer | Quick | Anyone |
| A11Y-14 | Screen reader pass | The site works with a screen reader | NVDA / VoiceOver reading order, announcements | Many (A / AA) | M | H | All | Developer | Big | QA (trained) |
| A11Y-15 | Accessibility statement | The site has an accessibility statement | Page present (EAA / ADA exposure for EU / US stores) | — (EAA requirement) | P | L | All | Content editor | Quick | Anyone |
| A11Y-16 | Reflow at 320 px | Works on a very narrow screen without sideways scrolling | Page at 320 px wide: no sideways scrolling, nothing cut off | 1.4.10 (AA) | A | H | All | Developer | Medium | Tool |
| A11Y-17 | Text spacing | Text doesn't break when spacing is increased | Apply WCAG's larger line / letter / word spacing: text not clipped or overlapping | 1.4.12 (AA) | A | M | All | Developer | Medium | Tool |
| A11Y-18 | Focus not hidden | Sticky bars never hide the item you're on | Tab through the page: a sticky header, chat widget or cookie banner never covers the focused element | 2.4.11 (AA, new in 2.2) | A | H | All | Developer | Medium | Tool |
| A11Y-19 | Focus indicator visible | You can always see which item is selected | Each element compared before and after focus: a visible change with ≥ 3:1 contrast | 2.4.7, 1.4.11 (AA) | A | H | All | Designer | Quick | Tool |
| A11Y-20 | Tab order map | The keyboard moves through the page in a sensible order | Screenshot numbered 1, 2, 3… in keyboard order, for a person to judge whether it jumps around | 2.4.3 (A) | P | M | All | Developer | Medium | Anyone |
| A11Y-21 | Colour isn't the only signal | Colour isn't the only way information is shown | Links in text underlined or otherwise distinct; errors not shown by red alone | 1.4.1 (A) | A | M | All | Designer | Quick | Tool |
| A11Y-22 | Status messages | Messages like "Added to cart" are announced | "Added to cart", "Form sent" etc. announced (`aria-live` / `role="status"`) | 4.1.3 (AA) | P | M | All | Developer | Quick | Developer |
| A11Y-23 | Hover / pop-up content | Pop-up hints can be closed and don't vanish too fast | Tooltips and mega menus dismissible with Esc, stay open while hovered | 1.4.13 (AA) | P | M | All | Developer | Quick | Anyone |
| A11Y-24 | Orientation | Works with the phone turned sideways | Works in portrait and landscape on phones | 1.3.4 (AA) | A | L | All | Developer | Quick | Tool |
| A11Y-25 | Tables and iframes | Tables and embedded content are labelled | Data tables have header cells; every iframe (maps, video) has a `title` | 1.3.1, 4.1.2 (A) | A | M | All | Developer | Quick | Tool |
| A11Y-26 | Accessible login | Logging in doesn't need puzzles or memory tests | No puzzle-style captcha without an alternative; password fields allow paste / password managers | 3.3.8 (AA, new in 2.2) | P | M | All | Developer | Medium | Anyone |
| A11Y-27 | Consistent help | Help and contact links are in the same place everywhere | Contact / help link in the same place on every page | 3.2.6 (A, new in 2.2) | P | L | All | Designer | Quick | Anyone |
| A11Y-28 | Auto-playing audio, flashing | No sound starts by itself, nothing flashes | No sound starts by itself; nothing flashes more than 3 times a second | 1.4.2, 2.3.1 (A) | P | H | All | Content editor | Quick | Anyone |
| A11Y-29 | PDFs on the site | PDF documents are readable by screen readers | Linked PDFs tagged, with a title and language | 1.1.1, 1.3.1 (A) in PDFs | P | L | All | Content editor | Medium | Developer |
| A11Y-30 | Accessibility overlay detected | No accessibility overlay widget relied on | accessiBe, UserWay, EqualWeb and similar flagged: overlays don't make a site compliant, and US lawsuits have named sites using them | — | A | M | All | Client | Quick | Tool |
| A11Y-31 | Colour-blindness view | How the site looks to colour-blind visitors | Screenshots as seen with protanopia, deuteranopia, tritanopia, full colour blindness | 1.4.1, 1.4.3 (view) | A | — | All | — | — | Tool |
| A11Y-32 | Low-vision view | How the site looks to low-vision visitors | Blurred and 200% zoom screenshots | 1.4.4 (view) | A | — | All | — | — | Tool |
| A11Y-33 | What a screen reader hears | What a screen reader hears on this page | The page as plain text in reading order: headings, link names, button names | 1.3.2, 4.1.2 (view) | A | — | All | — | — | Tool |

---

## 6. Content and functional

| ID | Check | Plain headline | How | Auto | Sev | Applies | Fix by | Effort | Who confirms |
|---|---|---|---|---|---|---|---|---|---|
| FUN-01 | Broken internal links | No broken links inside the site | Crawl; any 4xx / 5xx | A | H | All | Content editor | Quick | Tool |
| FUN-02 | Broken external links | No broken links to other sites | HEAD / GET each; 4xx / 5xx (some sites block bots → warn, not fail) | A | M | All | Content editor | Quick | Tool |
| FUN-03 | Broken images / assets | No broken images or files | Failed image, CSS, JS, font requests | A | H | All | Content editor | Quick | Tool |
| FUN-04 | JavaScript console errors | No code errors in the browser | Errors and uncaught exceptions on each page | A | H | All | Developer | Medium | Tool |
| FUN-05 | Failed network calls | No failed background requests | XHR / fetch returning 4xx / 5xx | A | H | All | Developer | Medium | Tool |
| FUN-06 | Placeholder content | No dummy text or demo content left | "Lorem ipsum", "Sample product", "Hello world!", "Just another WordPress site", demo images | A | H | All | Content editor | Quick | Tool |
| FUN-07 | Copyright year | The footer year is current | Footer year = current year | A | L | All | Content editor | Quick | Tool |
| FUN-08 | Contact details | Phone, email and address are the same everywhere | Phone / email / address consistent across pages; `tel:` / `mailto:` links work | P | M | All | Content editor | Quick | Anyone |
| FUN-11 | Site search | Site search finds things | Search a word from the page; results page loads with results | A | M | All | Developer | Medium | Tool |
| FUN-12 | Navigation | Every menu link works | Every menu link resolves; no `#` dead links | A | M | All | Content editor | Quick | Tool |
| FUN-13 | Legal pages | Privacy, terms and store policy pages exist | Privacy, Terms; for stores also Refund / Returns, Shipping, Contact (Shopify / payment-gateway requirement) | A | H | All | Content editor | Medium | Tool |
| FUN-14 | Spelling | No spelling mistakes | Dictionary check per `lang` (warn only) | P | L | All | Content editor | Quick | Anyone |
| FUN-15 | Social links | Social media links work | Point to real profiles, open in new tab | A | L | All | Content editor | Quick | Tool |
| FUN-16 | Embedded maps / videos | Maps and videos load | Load without errors | A | L | All | Developer | Quick | Tool |
| FUN-17 | Print / PDF links | Downloadable files open | Downloadable files return 200 | A | L | All | Content editor | Quick | Tool |

### 6a. Forms (FUN-09 / FUN-10 moved here)

| ID | Check | Plain headline | How | Auto | Sev | Applies | Fix by | Effort | Who confirms |
|---|---|---|---|---|---|---|---|---|---|
| FORM-01 | Forms found | List of forms on the site | Every form listed with its type: contact / enquiry, newsletter, search, login, registration, checkout | A | — | All | — | — | Tool |
| FORM-02 | Form plugin / builder | Which form tool each form uses | Contact Form 7, WPForms, Gravity Forms, Elementor, Shopify contact, Magento contact, Drupal Webform, Wix Forms, HubSpot / Typeform embeds | A | — | All | — | — | Tool |
| FORM-03 | Secure destination | Forms send data securely | Posts over HTTPS; destination domain listed (own site or a third party) | A | H | All | Developer | Quick | Tool |
| FORM-04 | Labels | Every form field has a label | Every field has a label or `aria-label` | A | H | All | Developer | Quick | Tool |
| FORM-05 | Required fields | Required fields are clearly marked | Marked visibly and with `required` / `aria-required` | A | M | All | Designer | Quick | Tool |
| FORM-06 | Input types | Phones show the right keyboard and offer autofill | `type="email"` / `tel`, `autocomplete` attributes set | A | L | All | Developer | Quick | Tool |
| FORM-07 | Spam protection | Forms are protected from spam | Captcha (reCAPTCHA / hCaptcha / Turnstile) or honeypot on public forms | A | M | All | Developer | Quick | Tool |
| FORM-08 | Consent | Forms ask for consent where needed | Privacy / consent checkbox or notice where personal data is collected | P | M | All | Content editor | Quick | Anyone |
| FORM-09 | Validation | Forms catch mistakes before sending | Submit empty and wrong values (bad email, short phone): errors appear. **The outgoing request is blocked in the browser, so nothing reaches the site** | A | H | All | Developer | Medium | Tool |
| FORM-10 | Error messages accessible | Error messages are clear and reach screen readers | Errors linked to fields (`aria-invalid`, `aria-describedby`) or announced; focus moves to the first error | A | M | All | Developer | Medium | Tool |
| FORM-11 | Test submission (opt-in) | The form actually sends (test message) | One submission per contact / enquiry form with test data ("SiteProof QA test – please ignore", QA inbox email): success message or thank-you page, no error | A | H | All | Developer | Medium | Tool |
| FORM-12 | Auto-reply | The visitor gets an automatic reply | The form's auto-reply reaches the QA inbox (only for forms that send one) | A | M | All | Developer | Quick | Tool |
| FORM-13 | Owner notification | The business receives the message | Site owner's notification email / CRM / Sheet entry received: automatic only if the client adds the QA inbox as a recipient | M | H | All | Client | Quick | Anyone |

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

| ID | Check | Plain headline | How | Auto | Sev | Applies | Fix by | Effort | Who confirms |
|---|---|---|---|---|---|---|---|---|---|
| RES-01 | Screenshots | Screenshots on phone, tablet and desktop | 375 / 768 / 1280 / 1920 px, full page, per key template | A | — | All | — | — | Tool |
| RES-02 | Horizontal scroll | No sideways scrolling on any screen size | `scrollWidth` > viewport at any width | A | H | All | Developer | Medium | Tool |
| RES-03 | Clipped content | Nothing is cut off on small screens | Elements wider than their container with `overflow: hidden`; text overflow | A | M | All | Developer | Medium | Tool |
| RES-04 | Viewport meta | The page is set up for phones | `width=device-width, initial-scale=1` | A | H | All | Developer | Quick | Tool |
| RES-05 | Tap targets | Buttons are big enough to tap | ≥ 24×24 px (WCAG 2.2) / 48 px recommended, not overlapping | A | M | All | Designer | Quick | Tool |
| RES-06 | Font size on mobile | Text is big enough on phones | Body text ≥ 16 px; inputs ≥ 16 px (stops iOS zoom) | A | L | All | Designer | Quick | Tool |
| RES-07 | Browsers | Works in Chrome, Firefox and Safari | Chromium, Firefox, WebKit (Safari engine) — console errors and screenshot diff | A | M | All | Developer | Medium | Tool |
| RES-08 | Sticky / fixed elements | Sticky bars and chat buttons don't cover content | Header, chat widget, cookie banner don't cover content or buttons on mobile | P | M | All | Designer | Quick | Anyone |
| RES-09 | Visual regression | Nothing changed unexpectedly since the last check | Compare screenshots with a previous run of the same URL | A | M | All | Developer | Medium | Tool |

---

## 8. Analytics, tracking and privacy

| ID | Check | Plain headline | How | Auto | Sev | Applies | Fix by | Effort | Who confirms |
|---|---|---|---|---|---|---|---|---|---|
| TRK-01 | Tags detected | Which analytics and ad trackers are on the site | GA4, GTM, Meta Pixel, TikTok, Clarity, Hotjar, Google Ads, Klaviyo | A | — | All | — | — | Tool |
| TRK-02 | Duplicates | No tracker is loaded twice (doubles the numbers) | Same GA4 ID / pixel loaded twice | A | M | All | Developer | Quick | Tool |
| TRK-03 | Universal Analytics leftovers | No dead old Google Analytics code | `UA-` tags (dead since 2023) | A | L | All | Developer | Quick | Tool |
| TRK-04 | Cookie consent banner | A cookie consent banner is shown | Present (for EU / UK / India DPDP audiences) | A | H | All | Developer | Medium | Tool |
| TRK-05 | Tracking before consent | No tracking before the visitor agrees | Cookies / network calls to trackers before the banner is accepted | A | H | All | Developer | Medium | Tool |
| TRK-06 | Consent Mode v2 | Google is told what the visitor agreed to | Google consent signals present when the banner exists | P | M | All | Developer | Medium | Developer |
| TRK-07 | Cookie inventory | List of cookies the site sets | Every cookie set: name, domain, expiry, first / third party | A | — | All | — | — | Tool |
| TRK-08 | Staging tracking | The staging copy doesn't pollute live analytics | Staging doesn't send to the live GA4 property | P | M | All | Developer | Quick | Developer |

---

## 9. E-commerce flow (only when DET-07 = store)

Non-destructive: adds one item to a guest cart, never enters payment details,
never places an order.

| ID | Check | Plain headline | How | Auto | Sev | Applies | Fix by | Effort | Who confirms |
|---|---|---|---|---|---|---|---|---|---|
| EC-01 | Product page | Product pages show price, photo and a buy button | Find one product (sitemap / `products.json` / category link); price, title, image, add-to-cart button visible | A | C | EC | Developer | Medium | Tool |
| EC-02 | Variants | Choosing size / colour updates price and photo | Choosing a variant updates price / image / availability | P | H | EC | Developer | Medium | Anyone |
| EC-03 | Add to cart | Add to cart works | Click add-to-cart; cart count / drawer updates; cart API shows the item | A | C | EC | Developer | Medium | Tool |
| EC-04 | Cart page | The cart page works (change quantity, remove) | Loads, shows the item, quantity change and remove work | A | H | EC | Developer | Medium | Tool |
| EC-05 | Checkout reachable | The checkout opens | "Checkout" leads to the checkout page (stop there) | A | C | EC | Developer | Medium | Tool |
| EC-06 | Out of stock | Sold-out products can't be bought | An unavailable product shows "Sold out" and can't be added | P | M | EC | Developer | Quick | Anyone |
| EC-07 | Currency / price format | Prices and currency look the same everywhere | Symbol and format consistent across product, cart, checkout | P | M | EC | Developer | Quick | Anyone |
| EC-08 | Category / collection | Category pages, sorting and filters work | Loads, products listed, sort / filter work, pagination works | A | H | EC | Developer | Medium | Tool |
| EC-09 | Empty states | Empty cart and no-results pages are helpful | Empty cart and no-results search show a helpful message | A | L | EC | Designer | Quick | Tool |
| EC-10 | Trust and policies | Payment icons and return info are near the buy button | Payment icons, returns / shipping info near add-to-cart | P | L | EC | Designer | Quick | Anyone |
| EC-11 | Customer account | Login and register pages open | Login / register pages load (no submission) | A | M | EC | Developer | Quick | Tool |
| EC-12 | Price consistency | The price is the same on product page, cart and Google | Schema price = displayed price = cart price | A | H | EC | Developer | Medium | Tool |
| EC-13a | Checkout loads | The checkout page shows everything needed to pay | Checkout shows item, price, total, shipping and payment sections, express buttons (Shop Pay, PayPal, Apple Pay). Nothing typed in | A | C | EC | Developer | Medium | Tool |
| EC-13b | Checkout calculates | Shipping, tax and total calculate correctly | Dummy QA email + address: shipping rates appear, tax and total add up, payment methods listed. Stops before "Pay". Live only if QA ticks the box (Shopify keeps an abandoned checkout) | A | H | EC | Developer | Medium | Tool |
| EC-13c | Test order | A test order goes through | Only when the store is visibly in test mode (table below): test-card order, thank-you page, order number, confirmation email in the QA inbox | A | C | EC | Developer | Medium | Tool |
| EC-13d | Cancel / refund test order | The test order can be cancelled / refunded | Cancels or refunds the EC-13c order through the admin API, if QA gives an admin API key | A | M | EC | Developer | Quick | Tool |
| EC-13e | Real order on live | A real order and refund work on the live store | Real payment (low-value product or 100% discount code), then refund. Needs the client's permission | M | C | EC | Client | Medium | QA |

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

| ID | Check | Plain headline | How | Auto | Sev | Applies | Fix by | Effort | Who confirms |
|---|---|---|---|---|---|---|---|---|---|
| WP-01 | WordPress core up to date | WordPress is up to date | Detected version vs latest release | A | H | WP | Developer | Medium | Tool |
| WP-02 | Plugins / theme with known CVEs | No plugins or theme with known security holes | Same as SEC-28 | P | H | WP | Developer | Medium | Developer |
| WP-03 | "Search engine visibility" off on live | WordPress isn't hiding the site from Google | Same as SEO-06 | A | C | WP | Developer | Quick | Tool |
| WP-04 | Default content still public | Sample WordPress posts and pages are removed | "Uncategorized", "Sample Page", "Hello world!" | A | M | WP | Content editor | Quick | Tool |
| WP-05 | SEO plugin | An SEO plugin is set up | Yoast / Rank Math present, sitemap from it | A | L | WP | Developer | Quick | Tool |
| WP-06 | Page caching | Pages are cached for speed | Caching plugin / page cache headers present | A | M | WP | Developer | Quick | Tool |
| WP-07 | WooCommerce pages not cached | Cart and checkout are never cached | Cart, checkout, my-account send no-cache | A | H | WC | Developer | Quick | Tool |
| WP-08 | PHP version | The server's PHP version is still supported | If disclosed, not end-of-life | A | M | WP | Developer | Medium | Tool |
| SH-01 | Password page | The store isn't still behind the password page | Store not still behind the password page on launch | A | C | SH | Client | Quick | Tool |
| SH-02 | Preview links | No theme preview links shared publicly | No preview bar / theme preview links shared publicly | A | M | SH | Developer | Quick | Tool |
| SH-03 | Theme | Which Shopify theme is used | Name, Theme Store theme or custom, version | A | — | SH | — | — | Tool |
| SH-04 | Apps | Shopify apps installed and how heavy they are | Apps detected and their script weight | P | M | SH | Platform / app vendor | Medium | Developer |
| SH-05 | `/products.json` | Product list feed is public (for information) | Exposure noted (informational) | A | L | SH | — | — | Tool |
| SH-06 | "Powered by Shopify" | "Powered by Shopify" credit removed | Default footer credit still shown | A | L | SH | Content editor | Quick | Tool |
| SH-07 | Policies | Store policies are filled in | Settings → Policies pages exist | A | H | SH | Content editor | Quick | Tool |
| SH-08 | Markets | Country / currency versions are set up correctly | Currency / country selector and `hreflang` per market | P | M | SH | Developer | Medium | Developer |
| SH-09 | Payment buttons | Fast-pay buttons (Shop Pay, PayPal) appear | Shopify Payments / accelerated checkout buttons render | A | M | SH | Developer | Quick | Tool |
| MG-01 | Production mode | Magento runs in production mode | No developer-mode artefacts | A | H | MG | Developer | Quick | Tool |
| MG-02 | Version and patch level | Magento has the latest security patches | vs Adobe security bulletins | P | H | MG | Developer | Big | Developer |
| MG-03 | Full-page cache | Full-page caching is on | Varnish / FPC hit headers | A | M | MG | Developer | Medium | Tool |
| MG-04 | Static content versioning | Static files are versioned | `/static/version<n>/` in asset URLs | A | L | MG | Developer | Quick | Tool |
| MG-05 | Admin path | Magento admin isn't at the default address | Not the default `/admin` (same as SEC-31) | A | M | MG | Developer | Quick | Tool |
| MG-06 | Exposed setup files | Magento setup files aren't public | Setup / downloader / env files (same as SEC-33) | A | C | MG | Developer | Quick | Tool |
| DR-01 | Core version | Drupal has the latest security updates | vs Drupal security advisories | P | H | DR | Developer | Medium | Developer |
| DR-02 | Exposed install files | Drupal install files aren't public | `CHANGELOG.txt` / `install.php` | A | M | DR | Developer | Quick | Tool |
| DR-03 | Open registration | Strangers can't register accounts unless intended | `/user/register` closed unless intended | P | M | DR | Developer | Quick | Developer |
| DR-04 | Page cache | Drupal page caching is on | `X-Drupal-Cache`, `X-Drupal-Dynamic-Cache` headers | A | M | DR | Developer | Quick | Tool |
| DR-05 | Error messages | No Drupal error messages shown to visitors | No PHP / Drupal errors shown to visitors | A | H | DR | Developer | Quick | Tool |

| ID | Check | Plain headline | How | Auto | Sev | Applies | Fix by | Effort | Who confirms |
|---|---|---|---|---|---|---|---|---|---|
| WX-01 | Free plan in use | The site isn't on Wix's free plan with ads | Site at `*.wixsite.com/...` or the "made with Wix" ad banner shown | A | H | WX | Client | Quick | Tool |
| WX-02 | Custom domain connected | The site uses its own domain name | Not served from a `wixsite.com` address | A | H | WX | Client | Quick | Tool |
| WX-03 | Site published | The Wix site is published | Not Wix's "site not published / under construction" page | A | C | WX | Content editor | Quick | Tool |
| WX-04 | Template text left in | No Wix template text left | "I'm a paragraph. Click here to add your own text", "Add a Title", template stock images | A | H | WX | Content editor | Quick | Tool |
| WX-05 | Default SEO settings | Site name and page titles are filled in | Title like "Home \| My Site", site name "My Site", Wix default favicon | A | H | WX | Content editor | Quick | Tool |
| WX-06 | Search engines allowed | Wix lets Google show the site | "Let search engines index" setting on (no `noindex`); sitemap lists all pages | A | C | WX | Content editor | Quick | Tool |
| WX-07 | Mobile layout | The mobile version looks right | Separate mobile editor: overlapping / hidden elements, text cut off at 375 px | A | H | WX | Designer | Medium | Tool |
| WX-08 | Cookie banner | Wix cookie banner is on | Wix's consent banner on for EU / UK / India visitors | A | H | WX | Content editor | Quick | Tool |
| WX-09 | Apps detected | Wix apps used and their pages open | Wix Stores, Bookings, Forms, Members, Chat, Blog listed; each one's page loads | A | M | WX | Content editor | Quick | Tool |
| WX-10 | Wix Stores flow | Wix shop: add to cart and checkout work | Product → add to cart → cart → checkout by browser clicks | A | C | WX | Content editor | Medium | Tool |
| WX-11 | Wix Bookings flow | Wix bookings show free slots | Booking page loads with available slots; stops before booking | A | H | WX | Content editor | Quick | Tool |
| WX-12 | Performance | Wix site isn't slowed by heavy extras | Heavy Wix JS reported, with fixes Wix allows (image sizes, app count, animations) | A | M | WX | Designer | Medium | Tool |
| SQ-01 | Trial / not published | The Squarespace site is live, not a trial | Squarespace trial banner, "coming soon" or password lock page | A | C | SQ | Client | Quick | Tool |
| SQ-02 | Built-in domain | The site uses its own domain name | Served from `*.squarespace.com` instead of a custom domain | A | H | SQ | Client | Quick | Tool |
| SQ-03 | Template demo content | No Squarespace template content left | Template sample text, demo images, "Your Site Title" | A | H | SQ | Content editor | Quick | Tool |
| SQ-04 | SEO settings | Squarespace lets Google show the site | Site title / description set; "hide from search engines" off | A | C | SQ | Content editor | Quick | Tool |
| SQ-05 | Commerce flow | Squarespace shop: add to cart and checkout work | Product → add to cart → cart → checkout by browser clicks | A | C | SQ | Content editor | Medium | Tool |
| SQ-06 | Cookie banner | Squarespace cookie banner is on | Squarespace cookie banner on for EU / UK / India visitors | A | H | SQ | Content editor | Quick | Tool |
| SQ-07 | Mobile layout | The mobile version looks right | Fluid Engine mobile view: overlap / hidden blocks at 375 px | A | H | SQ | Designer | Medium | Tool |
| WF-01 | Staging domain public | The Webflow staging copy is hidden | `*.webflow.io` staging copy indexed or reachable without a password | A | H | WF | Developer | Quick | Tool |
| WF-02 | Unpublished changes / badge | Published, without the "Made in Webflow" badge | "Made in Webflow" badge on a paid plan; site not published to the custom domain | A | M | WF | Client | Quick | Tool |
| WF-03 | Template / Lorem content | No template or dummy text left | Lorem ipsum, template CMS items, default Open Graph image | A | H | WF | Content editor | Quick | Tool |
| WF-04 | SEO settings | Webflow lets Google show the live site | Per-page title / description set; "disable indexing" off on the live domain | A | C | WF | Content editor | Quick | Tool |
| WF-05 | Forms | Webflow forms show success and error messages | Webflow form success / error states configured (see FORM-xx) | A | M | WF | Designer | Quick | Tool |
| WF-06 | Interactions | Animations don't slow or shift the page | Heavy IX2 animations: CLS / TBT impact reported | A | M | WF | Designer | Medium | Tool |
| WF-07 | Ecommerce flow | Webflow shop: add to cart and checkout work | Product → add to cart → cart → checkout by browser clicks | A | C | WF | Developer | Medium | Tool |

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

### Manual check guide (steps anyone can follow)

Each P / M check in the report comes with steps like these. "Anyone" means no
technical knowledge is needed.

| Check | Who | Steps |
|---|---|---|
| A11Y-07 Keyboard | Anyone | Click the address bar, then press **Tab** again and again. Can you always see where you are? Can you reach the menu, search, every button and the buy / contact button? Press **Enter** to use them. Do you ever get stuck? |
| A11Y-08 Menus and pop-ups | Anyone | With **Tab**, open the menu, the cart drawer and any pop-up. Does **Esc** close them? After closing, are you back where you were? |
| A11Y-20 Tab order | Anyone | Look at the numbered tab-order screenshot. Do the numbers go top to bottom, left to right, without jumping around? |
| A11Y-12 / 28 Media | Anyone | Play each video: are there captions and a pause button? Does any sound start by itself, or anything flash? |
| A11Y-14 Screen reader | QA (trained) | Turn on VoiceOver (Mac: Cmd + F5) or NVDA (Windows, free). Listen to the home page, a product / service page and a form. Is everything announced with a sensible name? Can you complete the main task? |
| A11Y-23 / 26 / 27 | Anyone | Hover hints close with Esc and stay while you move onto them; login has no picture puzzle without another option; the help / contact link is in the same place on each page. |
| FORM-13 Owner notification | Anyone | Ask the client: did the "SiteProof QA test" message reach your inbox / CRM? |
| EC-02 / 06 / 07 / 10 Store | Anyone | Pick another size / colour: do price and photo change? Open a sold-out product: is the button disabled? Same currency everywhere? Payment icons and return info near the buy button? |
| EC-13e Real order | QA | With the client's OK: buy the cheapest item (or use a 100% discount code), check the confirmation email, then refund it in the store admin. |
| FUN-08 / 14 Content | Anyone | Are phone, email and address the same in header, footer and contact page? Read the flagged spelling list: real mistakes or brand names? |
| HTTP-07 / RES-08 Look and feel | Anyone | Does the "page not found" screen look like the site and offer a way back? On a phone, does a sticky bar or chat button cover any text or button? |
| SEC-xx / SEO-xx / PERF-xx marked Developer | Developer | Follow the "How to fix" and "Technical details" in the report; these need code or server access. |

---

## 12. Report shape (for development)

**One scan, readable by everyone.** Each result is layered; a project manager
stops at the first three lines, a developer opens the last one.

| Layer | Example (a contrast failure) | Who reads it |
|---|---|---|
| Plain headline | "Some text is too light to read easily" | Everyone |
| Who's affected and why | "People with low vision and anyone on a phone in sunlight. Legal risk under the EAA / ADA." | PM, client |
| Screenshot with the problem highlighted | Red box around the grey text | Everyone |
| Fix by + Effort | Designer · Quick | PM assigns and plans |
| How to fix | "Darken #999 to #767676 or darker" (platform-specific where possible) | Developer / designer |
| Technical details (collapsed) | CSS selector, HTML snippet, WCAG 1.4.3, axe rule `color-contrast`, measured 2.8:1 | Developer |

**Statuses**: pass · warn · fail · blocked (bot protection, captcha, login) ·
platform-managed (hosted platform controls it) · not applicable · manual.

**Three views of the same scan**

- **PM view**: overall score with a red / amber / green light, the top 10
  issues in plain words, counts by Fix by and Effort, and what changed since
  the last scan. One page, no jargon.
- **QA view**: the full checklist with pass / fail, screenshots as evidence,
  manual tick-boxes with their steps (section 11), Excel / Jira export.
- **Developer view**: selectors, code snippets, rule IDs, headers, raw JSON;
  later an API so a scan can run in CI before a deploy.

**Plain words everywhere**: jargon only inside "Technical details", and every
technical term has a hover explanation (CLS = "page jumps while loading",
HSTS = "browser always forced to use the secure version").

**Who can do what**: anyone can run a scan and read every view. Only named
people can switch on the opt-in actions (test orders, live form submissions,
deep scan).

**Also in the report**

- **Summary**: detected platform / theme / version, overall score and score per
  category, counts of critical / high / medium / low.
- **Manual checklist**: section 11 plus every **P** / **M** item.
- **Exports**: PDF for the client, Excel / CSV / JSON for Jira.
- **History**: re-run the same URL and show what's fixed and what's new.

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
3. ~~Password-protected / staging sites~~ — **decided 2026-12-24**: SiteProof
   asks for the store / site password or staging login when it meets one
   (DET-09) and keeps it in an encrypted server-set cookie (section 15).
4. **E-commerce add-to-cart**: allowed by default on live stores, or only
   when QA ticks a box?
5. **Paid API keys**: WPScan (vulnerability data), PageSpeed Insights / CrUX
   (free key), Google Safe Browsing (free key) — OK to use?
6. **Hosting**: run on our server / Render / Vercel? Playwright + Lighthouse
   need a container with browsers, not a serverless function.
7. **Phase 1 scope**: suggested first release = sections 0, 1, 2a, 2b, 3, 4,
   5, 6 (FUN-01 to FUN-07, FUN-13), 7 (RES-01 to RES-04), and the
   PDF report, plus FORM-01 to FORM-10, A11Y-16 to A11Y-33 and the PM / QA /
   developer views. E-commerce flow, form test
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

---

## 15. Platform guides — what to have ready, and how to run SiteProof

Every platform has its own tab on the SiteProof site with the steps below. A
basic scan needs **only the site address**. Passwords and keys are optional:
each one unlocks deeper checks, and SiteProof asks for a password by itself
when it meets a password page or login box.

**How SiteProof keeps passwords and keys**

| Rule | Detail |
|---|---|
| Where | In an encrypted cookie that the **SiteProof server** sets after you enter the key: `HttpOnly` (page scripts can't read it), `Secure`, `SameSite=Strict`, one cookie per scanned site |
| How long | "This session only" (default), or "Remember on this browser" — 7 days for site passwords, 24 hours for admin keys / tokens |
| Shown back | Never in full: the form shows "Saved ✓ ending …a1b2" with **Remove** |
| Used for | Only scans of that one site. Never written to logs, reports, screenshots or exports |
| Not shared | A cookie lives in one browser. A colleague scanning the same site enters it again (a team vault can come later) |
| Forget | "Forget all keys" button; clearing the browser's cookies also removes them |
| Least access | Ask for read-only access and a temporary account where the platform allows it; revoke it after the scan |
| Shared computers | A warning is shown next to "Remember on this browser" |

SiteProof's **own** keys (PageSpeed Insights / CrUX, Google Safe Browsing,
WPScan, the QA inbox) are set once by an Arista admin on the server. QA never
enters them.

**Every platform: staging behind a login box (HTTP basic auth).** If the site
answers "401 — authentication required", SiteProof asks for the username and
password. Get them from whoever set up the staging site (hosting panel,
`.htaccess`, Vercel / Netlify password protection).

### WordPress / WooCommerce (WC)

**What to have ready**

| Item | Needed? | Unlocks | Where to get it |
|---|---|---|---|
| Site address | Required | Every automatic check | — |
| Staging login (basic auth) | Only if the site asks | Scanning a protected staging site | Hosting panel / developer |
| "Coming soon" / maintenance bypass | Only if a coming-soon plugin hides the site | Scanning before launch | The plugin's settings: most offer a bypass link or let logged-in users through — send the bypass link |
| Application password (temporary admin) | Optional | Exact core / plugin / theme versions and pending updates (WP-01, WP-02, SEC-28), PHP version (WP-08), the "Search engine visibility" setting (WP-03) | Create a temporary administrator user "siteproof" → log in as it → **Users → Profile → Application Passwords** → name "SiteProof" → **Add New Application Password** → copy it (shown once). Needs HTTPS. Some security plugins switch application passwords off — allow them for this user. Delete the user after the scan |
| WooCommerce REST API key | Optional | Confirming / cancelling SiteProof's test order (EC-13c, EC-13d) | **WooCommerce → Settings → Advanced → REST API → Add key** → description "SiteProof", user = the temporary admin, permission **Read** (or **Read/Write** to cancel test orders) → **Generate** → copy Consumer key (`ck_…`) and secret (`cs_…`) |
| Test payments | For EC-13c only | Placing a test order | **WooCommerce → Settings → Payments**: Stripe / Razorpay **test mode**, or enable **Cash on delivery** on staging |

**Steps to run SiteProof**

1. Paste the site address. SiteProof detects WordPress (and WooCommerce).
2. If a login box or coming-soon page appears, SiteProof asks for the staging
   login or bypass link.
3. Optional: add the application password and WooCommerce key under
   "Deep QA".
4. Choose the scope (key pages or full crawl) and the opt-in actions (test
   order, form test submissions).
5. Run (1–5 minutes) and read the result in Plain view or Full detail.
6. Do the manual checks listed for this site.
7. Afterwards: delete the temporary admin user and the REST key, and switch
   payments back out of test mode.

### Shopify (SH)

**What to have ready**

| Item | Needed? | Unlocks | Where to get it |
|---|---|---|---|
| Store address | Required | Every automatic check | Use the live domain, or `store-name.myshopify.com` |
| Store password | **Asked automatically** when the store shows its password page | Scanning a store that isn't launched yet | **Online Store → Preferences → Password protection** → copy the password shown there |
| Theme preview link | Optional | Testing an unpublished theme before it goes live | **Online Store → Themes → (theme) → … → Preview → Share preview** → copy the link (it carries `preview_theme_id`) |
| Admin API access token | Optional | Installed apps and their weight (SH-04), policies (SH-07), confirming / cancelling the test order (EC-13c, EC-13d) | **Settings → Apps and sales channels → Develop apps → Create an app** (newer stores create it in the Shopify Dev Dashboard instead) → Admin API scopes: `read_themes`, `read_products`, `read_orders`, `read_legal_policies`, plus `write_orders` only to cancel test orders → **Install** → copy the Admin API access token (starts `shpat_`, shown once). Uninstall the app after the scan |
| Test payments | For EC-13c only | Placing a test order | **Settings → Payments → Shopify Payments → Test mode**, or the Bogus Gateway on development stores. SiteProof checks the checkout shows the test-mode banner before paying |

**Steps to run SiteProof**

1. Paste the store address. SiteProof detects Shopify.
2. If the password page appears, SiteProof asks for the store password, then
   scans as a visitor who entered it.
3. To test an unlaunched theme, paste its preview link instead of the address.
4. Optional: add the Admin API token under "Deep QA".
5. Choose the scope and opt-in actions. Add-to-cart uses Shopify's cart API;
   the test order runs only when test mode is on.
6. Run and read the result. Shopify's checkout sometimes shows a bot
   challenge — those checks come back **Blocked**, not Fail.
7. Afterwards: uninstall the SiteProof app, turn off test mode, and cancel any
   test order SiteProof couldn't cancel itself.

### Magento 2 / Adobe Commerce (MG)

**What to have ready**

| Item | Needed? | Unlocks | Where to get it |
|---|---|---|---|
| Store address | Required | Every automatic check | — |
| Staging login (basic auth) | Only if the site asks | Scanning a protected staging site | Hosting panel / developer |
| Integration access token | Optional | Confirming / cancelling the test order (EC-13c, EC-13d) | **System → Extensions → Integrations → Add New Integration** → name "SiteProof", your admin password → **API** tab: only **Sales → Operations → Orders → Actions → View / Cancel** → **Save** → **Activate → Allow** → copy the **Access Token**. On 2.4.4 and later also set **Stores → Configuration → Services → OAuth → Consumer Settings → Allow OAuth Access Tokens to be used as standalone Bearer tokens = Yes** (switch it back after the scan) |
| Custom admin address | Optional | Confirming the admin isn't at the default path (SEC-31, MG-05) and is protected | The developer, or `app/etc/env.php` (`backend → frontName`) |
| Test payments | For EC-13c only | Placing a test order | **Stores → Configuration → Sales → Payment Methods**: **Check / Money order** on staging, or the gateway's sandbox mode |

**Steps to run SiteProof**

1. Paste the store address. SiteProof detects Magento and its mode.
2. If a login box appears, SiteProof asks for the staging login.
3. Optional: add the integration token under "Deep QA".
4. Choose the scope and opt-in actions. Add-to-cart goes through the guest
   cart API or browser clicks.
5. Run and read the result. Pay special attention to the card-skimmer check
   (SEC-40) — Magento stores are the main target.
6. Afterwards: deactivate the integration and switch the bearer-token setting
   back.

### Drupal (DR)

**What to have ready**

| Item | Needed? | Unlocks | Where to get it |
|---|---|---|---|
| Site address | Required | Every automatic check | — |
| Staging login (basic auth) | Only if the site asks | Scanning a protected staging site | Hosting panel / developer |
| Temporary "site reports" account | Optional | Status report and available security updates (DR-01 exact), cron and error log | **People → Roles → Add role** "SiteProof" with only **View site reports** → **People → Add user** with that role → give SiteProof the username and password. Block the user after the scan |

**Steps to run SiteProof**

1. Paste the site address. SiteProof detects Drupal and its version.
2. If a login box appears, SiteProof asks for the staging login.
3. Optional: add the reports account under "Deep QA"; SiteProof logs in only
   to read the status and update reports.
4. Choose the scope, run, read the result, do the manual checks.
5. Afterwards: block or delete the SiteProof user.

### Wix (WX)

**What to have ready**

| Item | Needed? | Unlocks | Where to get it |
|---|---|---|---|
| Site address | Required | Every automatic check | The custom domain, or the `wixsite.com` address if not connected yet |
| Page / site password | **Asked automatically** on a password-protected page | Scanning protected pages | Editor → **Pages** → page settings → **Permissions → Password holders** → the password set there |
| Members login | Optional | Scanning members-only pages | A test member account created by the site owner |
| Test payments | For EC-13c only | Placing a test order | Usually not available on Wix: enable a **manual / offline payment** method temporarily, otherwise EC-13c stays manual |

**Steps to run SiteProof**

1. Paste the site address. SiteProof detects Wix and its apps (Stores,
   Bookings, Forms…).
2. If a password page appears, SiteProof asks for the page password.
3. Choose the scope and opt-in actions. Wix has no public cart API, so cart
   and booking checks click through the site in a browser.
4. Run and read the result. Server-level security results show as
   **Platform-managed** — Wix controls them.

### Squarespace (SQ)

**What to have ready**

| Item | Needed? | Unlocks | Where to get it |
|---|---|---|---|
| Site address | Required | Every automatic check | The custom domain, or the `squarespace.com` address |
| Site / page password | **Asked automatically** on a password page | Scanning a password-protected site or page | **Settings → Site availability → Password protected** (whole site), or the page's settings → **Page password** |
| Private site | — | — | A **Private** site can't be scanned by anyone outside the account: switch it to **Password protected** while scanning |
| Test payments | For EC-13c only | Placing a test order | Usually manual on Squarespace (EC-13e) |

**Steps to run SiteProof**

1. Paste the site address. SiteProof detects Squarespace.
2. If a password page appears, SiteProof asks for it.
3. Choose the scope, run, read the result. Cart checks click through in a
   browser; server-level security results show as **Platform-managed**.

### Webflow (WF)

**What to have ready**

| Item | Needed? | Unlocks | Where to get it |
|---|---|---|---|
| Site address | Required | Every automatic check | The live custom domain. Scan the `webflow.io` staging address separately if needed |
| Site / page password | **Asked automatically** on a password page | Scanning protected sites or pages | Webflow **Site settings → password protection** (whole site), or the page's settings |
| Test payments | For EC-13c only | Placing a test order | Only if the site's payment processor is in test mode; otherwise manual |

**Steps to run SiteProof**

1. Paste the site address. SiteProof detects Webflow.
2. If a password page appears, SiteProof asks for it.
3. Choose the scope, run, read the result. SiteProof also checks the
   `webflow.io` copy isn't public (WF-01).

### Other / custom sites (NONE)

Covers custom builds, headless storefronts (Next.js, Nuxt), BigCommerce,
Joomla, PrestaShop and anything SiteProof can't name.

**What to have ready**

| Item | Needed? | Unlocks | Where to get it |
|---|---|---|---|
| Site address | Required | Every automatic check | — |
| Staging login (basic auth) | Only if the site asks | Scanning a protected staging site | Hosting / developer |
| Test login for a members area | Optional | Scanning logged-in pages | The developer or site owner |
| BigCommerce store API account | Optional, BigCommerce only | Confirming / cancelling the test order (EC-13d) | **Settings → API → Store-level API accounts → Create API account** → Orders: **modify** only → copy the access token. Delete it after the scan |

**Steps to run SiteProof**

1. Paste the site address. SiteProof runs every general check (security,
   SEO, speed, accessibility, links, forms, responsive).
2. If a login box appears, SiteProof asks for it.
3. Choose the scope, run, read the result, do the manual checks.

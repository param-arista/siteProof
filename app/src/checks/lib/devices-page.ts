/**
 * Playwright side of the browsers & devices checks: opens one page in one
 * device × browser combination, takes the screenshots and runs the
 * functional tests (menu, link, overflow, images, tap targets, fonts,
 * sticky elements). Passive: every non-GET request is aborted, and the link
 * test never opens cart / checkout / login pages.
 *
 * Functions passed to page.evaluate run in the browser: self-contained only.
 */
import { guardBrowserContext } from '../../core/ssrf.js';
import { devices, firefox, webkit, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from 'playwright';
import { closeOnAbort, guardWebSockets, launchChromium, minimalEnv } from '../../core/browser.js';
import { config } from '../../core/config.js';
import type { AccessSecrets, Artifacts } from '../../core/types.js';
import { decodePng, encodePng, thumbSize, toGreyThumb, type RawImage } from './devices-png.js';
import {
  isNetworkNoise, isSafeLink, UNSAFE_PATH,
  type Combo, type ComboRun, type Engine, type FixedElement, type FontProbe, type Rect, type TapTarget,
} from './devices-rules.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type W = any;

const NAME_SHIM = 'globalThis.__name = globalThis.__name || function (f) { return f; };';

/** Starts an engine with a minimal environment (no server secrets / API keys in the browser). */
export async function launchEngine(engine: Engine): Promise<Browser> {
  if (engine === 'chromium') return launchChromium();
  if (engine === 'firefox') return firefox.launch({ headless: true, env: minimalEnv() });
  return webkit.launch({ headless: true, env: minimalEnv() });
}

function cookiesFor(origin: string, header?: string) {
  if (!header) return [];
  const u = new URL(origin);
  return header.split(';').map((p) => p.trim()).filter((p) => p.includes('=')).map((p) => {
    const i = p.indexOf('=');
    return { name: p.slice(0, i), value: p.slice(i + 1), domain: u.hostname, path: '/', secure: u.protocol === 'https:' };
  });
}

/** Context for one combination, with the scan's auth (same as createBrowserHandle) and non-GET requests blocked. */
export async function comboContext(browser: Browser, combo: Combo, origin: string, secrets: AccessSecrets): Promise<BrowserContext> {
  const desc = combo.device ? { ...devices[combo.device] } : {};
  delete (desc as Record<string, unknown>).defaultBrowserType;
  const opts: BrowserContextOptions = {
    ...desc,
    ...(combo.viewport ? { viewport: combo.viewport } : {}),
    userAgent: `${combo.userAgent ?? (desc as { userAgent?: string }).userAgent ?? config.userAgent} SiteProof/0.1`.replace(/(SiteProof\/0\.1)\s+SiteProof\/0\.1$/, '$1'),
    httpCredentials: secrets.basicUser !== undefined ? { username: secrets.basicUser, password: secrets.basicPass ?? '', origin } : undefined,
    serviceWorkers: 'block', // a service worker's fetches would skip the router (and the SSRF guard)
  };
  if (combo.engine === 'firefox') { delete opts.isMobile; opts.hasTouch = false; }
  const context = await browser.newContext(opts);
  await guardBrowserContext(context);
  await guardWebSockets(context);
  const cookies = cookiesFor(origin, secrets.cookieHeader);
  if (cookies.length) await context.addCookies(cookies);
  await context.addInitScript(NAME_SHIM);
  await context.route('**/*', (route) => {
    const req = route.request();
    if (req.method() !== 'GET' && req.method() !== 'HEAD') return route.abort('blockedbyclient').catch(() => {});
    if (req.isNavigationRequest() && req.frame().parentFrame() === null) {
      try { if (UNSAFE_PATH.test(new URL(req.url()).pathname)) return route.abort('blockedbyclient').catch(() => {}); } catch { /* ignore */ }
    }
    return route.fallback().catch(() => {});
  });
  return context;
}

interface ProbeArgs { phone: boolean; mobile: boolean; desktop: boolean; origin: string }

interface ProbeOut {
  overflowPx: number;
  brokenImages: { src: string; selector: string }[];
  targets: TapTarget[];
  fonts: FontProbe;
  fixed: FixedElement[];
  covered: { selector: string; by: string; what: string }[];
  cookieBanner: boolean;
  desktopNav: { found: boolean; visible: number; clickable: number; blocked: string[] };
  links: string[];
}

/** Runs in the page. */
function probe(args: ProbeArgs): ProbeOut {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const cssPath = (el: Element): string => {
    const parts: string[] = [];
    let cur: Element | null = el;
    while (cur && cur.nodeType === 1 && parts.length < 4) {
      if (cur.id && /^[A-Za-z][\w-]*$/.test(cur.id) && document.querySelectorAll('#' + cur.id).length === 1) { parts.unshift('#' + cur.id); break; }
      let part = cur.tagName.toLowerCase();
      const cls = Array.from(cur.classList).filter((c) => /^[A-Za-z][\w-]{1,30}$/.test(c)).slice(0, 2);
      if (cls.length) part += '.' + cls.join('.');
      const parent: Element | null = cur.parentElement;
      if (parent) {
        const same = Array.from(parent.children).filter((c) => c.tagName === cur!.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
      }
      parts.unshift(part);
      if (cur.tagName === 'BODY') break;
      cur = parent;
    }
    return parts.join(' > ');
  };
  const visible = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
  };
  const rectOf = (el: Element): Rect => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
  const text = (el: Element) => (el.getAttribute('aria-label') || (el as HTMLElement).innerText || (el as HTMLInputElement).value
    || el.getAttribute('placeholder') || el.getAttribute('title') || (el.getAttribute('name') ? `${el.tagName.toLowerCase()} "${el.getAttribute('name')}"` : '') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const cookieRe = /cookie|consent|gdpr|privacy|onetrust|cookiebot|cmp|truste|usercentrics|didomi|iubenda|termly/i;
  const isCookie = (el: Element): boolean => {
    for (let c: Element | null = el; c && c !== document.body; c = c.parentElement) {
      if (cookieRe.test(c.id + ' ' + (typeof c.className === 'string' ? c.className : '') + ' ' + (c.getAttribute('aria-label') ?? ''))) return true;
    }
    return /cookie/i.test(((el as HTMLElement).innerText ?? '').slice(0, 400));
  };

  // overflow
  const docW = Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth ?? 0);
  const overflowPx = Math.max(0, docW - document.documentElement.clientWidth);

  // broken images
  const brokenImages = Array.from(document.images)
    .filter((img) => img.complete && img.naturalWidth === 0 && (img.currentSrc || img.src) && !/^data:/.test(img.currentSrc || img.src) && img.loading !== 'lazy')
    .slice(0, 20)
    .map((img) => ({ src: (img.currentSrc || img.src).slice(0, 200), selector: cssPath(img) }));

  // fixed / sticky elements (in view)
  const all = Array.from(document.querySelectorAll('body *')).slice(0, 6000);
  const fixedEls: Element[] = [];
  for (const el of all) {
    const pos = getComputedStyle(el).position;
    if (pos !== 'fixed' && pos !== 'sticky') continue;
    if (fixedEls.some((f) => f.contains(el))) continue;
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) continue;
    if (r.width * r.height < 400) continue;
    fixedEls.push(el);
  }
  const fixed: FixedElement[] = fixedEls.slice(0, 15).map((el) => {
    const r = el.getBoundingClientRect();
    const sig = (el.id + ' ' + (typeof el.className === 'string' ? el.className : '') + ' ' + el.tagName).toLowerCase();
    let kind: FixedElement['kind'] = 'other';
    if (isCookie(el)) kind = 'cookie';
    else if (/chat|messenger|intercom|crisp|tawk|zendesk|drift|hubspot|whatsapp|livechat|tidio|freshchat/.test(sig) || el.querySelector('iframe[src*="chat" i], iframe[title*="chat" i]')) kind = 'chat';
    else if (el.tagName === 'HEADER' || /header|navbar|topbar|masthead/.test(sig) || (r.top <= 1 && el.querySelector('nav'))) kind = 'header';
    else if (r.width >= vw * 0.8) kind = 'bar';
    const clipped = { x: Math.max(0, r.x), y: Math.max(0, r.y), w: Math.min(vw, r.right) - Math.max(0, r.x), h: Math.min(vh, r.bottom) - Math.max(0, r.y) };
    return { selector: cssPath(el), position: getComputedStyle(el).position as 'fixed' | 'sticky', rect: clipped, kind, text: text(el).slice(0, 80) };
  });
  const cookieBanner = fixed.some((f) => f.kind === 'cookie') || !!document.querySelector('#onetrust-banner-sdk, #CybotCookiebotDialog, .cc-window, [id*="cookie" i][class*="banner" i], [class*="cookie-banner" i], [aria-label*="cookie" i]');

  // interactive targets
  const interactiveSel = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=menuitem], [role=tab], [role=checkbox], [role=switch]';
  const inter = Array.from(document.querySelectorAll(interactiveSel)).filter((el) => {
    if (!visible(el)) return false;
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.right > 0 && r.left < vw && r.top < Math.max(vh * 3, 2000);
  });
  const outer = inter.filter((el) => !inter.some((o) => o !== el && o.contains(el)));
  const targets: TapTarget[] = [];
  if (args.phone) {
    for (const el of outer.slice(0, 400)) {
      // inline links in a sentence are exempt (WCAG 2.5.8 inline exception)
      if (el.tagName === 'A') {
        const p = el.parentElement;
        const d = getComputedStyle(el).display;
        if (p && d.startsWith('inline') && !d.includes('block') && (p.textContent ?? '').trim().length > (el.textContent ?? '').trim().length + 15) continue;
      }
      if (fixedEls.some((f) => f.contains(el)) && isCookie(el)) continue;
      const inNav = !!el.closest('nav, header, [role=navigation]');
      const important = inNav || /^(BUTTON|INPUT|SELECT|TEXTAREA|SUMMARY)$/.test(el.tagName) || el.getAttribute('role') === 'button';
      targets.push({ selector: cssPath(el), text: text(el).slice(0, 50), rect: rectOf(el), important, inNav });
    }
  }

  // fonts
  const fonts: FontProbe = { bodyPx: parseFloat(getComputedStyle(document.body).fontSize) || 16, chars: 0, smallChars: 0, tinyChars: 0, samples: [], inputs: [] };
  if (args.phone) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const seen = new Set<Element>();
    let n: Node | null;
    let count = 0;
    while ((n = walker.nextNode()) && count < 4000) {
      count++;
      const t = (n.textContent ?? '').trim();
      if (t.length < 2) continue;
      const el = n.parentElement;
      if (!el || /^(SCRIPT|STYLE|NOSCRIPT|OPTION)$/.test(el.tagName)) continue;
      if (!visible(el)) continue;
      const size = parseFloat(getComputedStyle(el).fontSize);
      if (!size) continue;
      fonts.chars += t.length;
      if (size < 16) fonts.smallChars += t.length;
      if (size < 12) fonts.tinyChars += t.length;
      if (size < 12 && t.length >= 20 && !seen.has(el) && fonts.samples.length < 8) { seen.add(el); fonts.samples.push({ selector: cssPath(el), px: Math.round(size * 10) / 10, text: t.slice(0, 80) }); }
    }
    for (const el of Array.from(document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button]):not([type=image]):not([type=range]):not([type=color]):not([type=file]), select, textarea'))) {
      if (!visible(el)) continue;
      const size = parseFloat(getComputedStyle(el).fontSize);
      if (size && size < 16 && fonts.inputs.length < 15) fonts.inputs.push({ selector: cssPath(el), px: Math.round(size * 10) / 10 });
    }
  }

  // covered menu toggle / main CTA (phones)
  const covered: ProbeOut['covered'] = [];
  const hitCheck = (el: Element | null, what: string) => {
    if (!el || !visible(el)) return;
    const r = el.getBoundingClientRect();
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    if (cx < 0 || cy < 0 || cx > vw || cy > vh) return;
    const hit = document.elementFromPoint(cx, cy);
    if (!hit || el.contains(hit) || hit.contains(el)) return;
    const cover = fixedEls.find((f) => f.contains(hit));
    if (cover) covered.push({ selector: cssPath(el), by: cssPath(cover), what });
  };
  if (args.phone) {
    hitCheck(document.querySelector('header button[aria-expanded], header button[aria-controls], .menu-toggle, .navbar-toggler, .hamburger, [aria-label*="menu" i]'), 'menu button');
    const main = document.querySelector('main, [role=main], #main, #content') ?? document.body;
    const cta = Array.from(main.querySelectorAll('a.button, a.btn, a[class*="button" i], a[class*="btn" i], button[type=submit], .cta a, a.cta'))
      .find((el) => visible(el) && !fixedEls.some((f) => f.contains(el)));
    hitCheck(cta ?? null, 'main button');
  }

  // desktop nav visibility + clickability
  const desktopNav = { found: false, visible: 0, clickable: 0, blocked: [] as string[] };
  if (args.desktop) {
    const container = document.querySelector('header nav, nav, [role=navigation], header');
    if (container) {
      const links = Array.from(container.querySelectorAll('a[href]')).filter((a) => visible(a)).filter((a) => { const r = a.getBoundingClientRect(); return r.top < vh && r.bottom > 0 && r.left < vw && r.right > 0; });
      desktopNav.found = true;
      desktopNav.visible = links.length;
      for (const a of links.slice(0, 20)) {
        const r = a.getBoundingClientRect();
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        if (hit && (a === hit || a.contains(hit) || hit.contains(a))) desktopNav.clickable++;
        else if (desktopNav.blocked.length < 5) desktopNav.blocked.push(`${cssPath(a)} covered by ${hit ? cssPath(hit) : 'nothing (off-screen)'}`);
      }
      if (links.length > 20) desktopNav.clickable += links.length - 20;
    }
  }

  // candidate internal links (main content first, then anything visible)
  const anchors = Array.from(document.querySelectorAll('main a[href], [role=main] a[href], a[href]')) as HTMLAnchorElement[];
  const links: string[] = [];
  for (const a of anchors) {
    if (!visible(a)) continue;
    const r = a.getBoundingClientRect();
    if (r.top > vh * 2) continue;
    if (fixedEls.some((f) => f.contains(a) && isCookie(f))) continue;
    if (!links.includes(a.href)) links.push(a.href);
    if (links.length >= 25) break;
  }
  return { overflowPx, brokenImages, targets, fonts, fixed, covered, cookieBanner, desktopNav, links };
}

/** Runs in the page: finds the mobile menu toggle and marks it. */
function findToggle(): { found: boolean; selector?: string; expanded?: string | null; navLinksVisible: number; coveredBy?: string; coveredByCookie?: boolean } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const visible = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    if (r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
  };
  const navLinks = Array.from(document.querySelectorAll('header nav a[href], nav a[href], [role=navigation] a[href]')).filter(visible);
  const groups = [
    'header button[aria-controls], header button[aria-expanded], header [role=button][aria-expanded], header [aria-controls][aria-expanded]',
    'button[aria-controls][aria-expanded], [role=button][aria-controls][aria-expanded]',
    '.menu-toggle, .nav-toggle, .navbar-toggler, .navbar-toggle, .hamburger, .burger, .mobile-menu-toggle, .menu-button, .menu-btn, .mobile-nav-toggle, #menu-toggle, [class*="hamburger" i], [class*="menu-toggle" i], [class*="nav-toggle" i], [class*="burger" i], [class*="menu-trigger" i], [class*="menu-icon" i]',
    'button[aria-label*="menu" i], a[aria-label*="menu" i], [role=button][aria-label*="menu" i], button[aria-label*="navigation" i], button[title*="menu" i]',
    'header details > summary, nav details > summary',
    '[data-toggle=collapse], [data-bs-toggle=collapse], [data-drawer-trigger], [data-action*="menu" i], [aria-controls*="menu" i], [aria-controls*="nav" i]',
  ];
  let el: Element | undefined;
  for (const g of groups) {
    el = Array.from(document.querySelectorAll(g)).find((e) => visible(e) && e.getBoundingClientRect().top < Math.max(300, vh * 0.4)
      && !/cookie|consent|search|cart|close/i.test((e.getAttribute('aria-label') ?? '') + ' ' + (typeof e.className === 'string' ? e.className : '') + ' ' + (e.getAttribute('aria-controls') ?? '')));
    if (el) break;
  }
  document.querySelectorAll('[data-sp-dev-toggle]').forEach((e) => e.removeAttribute('data-sp-dev-toggle'));
  if (!el) return { found: false, navLinksVisible: navLinks.length };
  el.setAttribute('data-sp-dev-toggle', '1');
  const r = el.getBoundingClientRect();
  const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  let coveredBy: string | undefined;
  let coveredByCookie = false;
  if (hit && !el.contains(hit) && !hit.contains(el)) {
    coveredBy = hit.tagName.toLowerCase() + (hit.id ? '#' + hit.id : '') + (typeof hit.className === 'string' && hit.className ? '.' + hit.className.trim().split(/\s+/).slice(0, 2).join('.') : '');
    for (let c: Element | null = hit; c && c !== document.body; c = c.parentElement) {
      if (/cookie|consent|gdpr|onetrust|cookiebot|cmp|usercentrics|didomi/i.test(c.id + ' ' + (typeof c.className === 'string' ? c.className : ''))) { coveredByCookie = true; break; }
    }
  }
  const label = (el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.className.toString() || el.tagName).toString().replace(/\s+/g, ' ').trim().slice(0, 40);
  return { found: true, selector: `${el.tagName.toLowerCase()} "${label}"`, expanded: el.getAttribute('aria-expanded'), navLinksVisible: navLinks.length, coveredBy, coveredByCookie };
}

/** Runs in the page: what the menu looks like after the click. */
function afterToggle(): { expanded: string | null; open: boolean; visibleLinks: number; controlsVisible: boolean } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const visible = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    if (r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
  };
  const t = document.querySelector('[data-sp-dev-toggle]');
  const controls = t?.getAttribute('aria-controls');
  const target = controls ? document.getElementById(controls.split(/\s+/)[0]) : null;
  const det = t?.closest('details');
  return {
    expanded: t?.getAttribute('aria-expanded') ?? null,
    open: !!det?.open,
    visibleLinks: Array.from(document.querySelectorAll('a[href]')).filter(visible).length,
    controlsVisible: !!target && visible(target) && Array.from(target.querySelectorAll('a[href]')).some(visible),
  };
}

function countVisibleLinks(): number {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  return Array.from(document.querySelectorAll('a[href]')).filter((el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
  }).length;
}

/**
 * Closes pop-ups a visitor would close first (newsletter / Klaviyo / Privy / cookie banners), so the
 * menu test taps the menu and not the pop-up. Returns how many were closed. Never submits anything.
 */
const POPUP_CLOSE = [
  '.klaviyo-close-form', '[class*="kl-private"] button[aria-label*="close" i]', 'button.needsclick[aria-label*="close" i]',
  '[role=dialog] [aria-label*="close" i]', '[aria-modal=true] [aria-label*="close" i]', '[role=dialog] button[class*="close" i]',
  '[class*="popup" i] [aria-label*="close" i]', '[class*="modal" i] [aria-label*="close" i]', '[id*="popup" i] [class*="close" i]',
  '[class*="newsletter" i] [class*="close" i]', '#onetrust-accept-btn-handler', '#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll',
  '.cc-allow', '.cc-dismiss', '[aria-label="Accept cookies" i]',
];
const POPUP_TEXT = /^(accept( all)?( cookies)?|allow( all)?|got it|ok(ay)?|i agree|agree|close|no,? thanks|not now|maybe later|×|✕|x)$/i;

async function dismissPopups(page: Page): Promise<number> {
  let closed = 0;
  for (let round = 0; round < 3; round++) {
    await page.keyboard.press('Escape').catch(() => {});
    const hit = await page.evaluate(({ sels, text }) => {
      const re = new RegExp(text.source, text.flags);
      const isShown = (el: Element) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 4 && r.height > 4 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05; };
      const overlay = (el: Element) => { for (let n: Element | null = el; n; n = n.parentElement) { const cs = getComputedStyle(n); if ((cs.position === 'fixed' || cs.position === 'sticky') && Number(cs.zIndex || 0) >= 1) return true; if (n.matches('[role=dialog],[aria-modal=true]')) return true; } return false; };
      for (const sel of sels) for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
        if (isShown(el) && overlay(el) && !el.closest('form[action]:not([action="#"])')) { el.setAttribute('data-sp-close', '1'); return true; }
      }
      for (const el of Array.from(document.querySelectorAll<HTMLElement>('button, [role=button], a[href="#"], a:not([href])'))) {
        const t = (el.innerText || el.getAttribute('aria-label') || '').trim();
        if (t.length <= 20 && re.test(t) && isShown(el) && overlay(el) && el.getAttribute('type') !== 'submit') { el.setAttribute('data-sp-close', '1'); return true; }
      }
      return false;
    }, { sels: POPUP_CLOSE, text: { source: POPUP_TEXT.source, flags: POPUP_TEXT.flags } }).catch(() => false);
    if (!hit) break;
    await page.locator('[data-sp-close]').first().click({ timeout: 2000, noWaitAfter: true }).catch(() => {});
    await page.evaluate(() => document.querySelectorAll('[data-sp-close]').forEach((e) => e.removeAttribute('data-sp-close'))).catch(() => {});
    await page.waitForTimeout(500);
    closed++;
  }
  return closed;
}

async function menuTest(page: Page, combo: Combo, desktopNav: ProbeOut['desktopNav']): Promise<ComboRun['nav']> {
  if (combo.form === 'desktop') {
    if (!desktopNav.found) return { ok: null, detail: 'No header navigation found' };
    if (!desktopNav.visible) return { ok: false, detail: 'The header menu links are hidden on desktop' };
    if (desktopNav.clickable / desktopNav.visible < 0.8) return { ok: false, detail: `Menu links can't be clicked — ${desktopNav.blocked.join('; ')}` };
    return { ok: true, detail: `${desktopNav.visible} menu links visible and clickable` };
  }
  // tablets often show the full desktop menu: if its links are there and clickable, that's the menu
  if (combo.form === 'tablet' && desktopNav.visible >= 3 && desktopNav.clickable / desktopNav.visible >= 0.8) {
    return { ok: true, detail: `${desktopNav.visible} menu links visible and clickable` };
  }
  const t = await page.evaluate(findToggle);
  if (!t.found) {
    if (t.navLinksVisible >= 2) return { ok: true, detail: `Menu links shown directly (${t.navLinksVisible}), no menu button needed` };
    if (combo.form === 'tablet' && desktopNav.visible >= 2) return { ok: true, detail: `Menu links shown directly (${desktopNav.visible})` };
    return { ok: false, missing: true, detail: "Couldn't find a menu button or visible menu links" };
  }
  const before = await page.evaluate(countVisibleLinks);
  let clickNote = '';
  try {
    await page.locator('[data-sp-dev-toggle]').first().click({ timeout: 4000, noWaitAfter: true });
  } catch {
    clickNote = t.coveredBy ? ` (the button is covered by ${t.coveredBy})` : ' (the button could not be tapped)';
    await page.locator('[data-sp-dev-toggle]').first().click({ timeout: 3000, force: true, noWaitAfter: true }).catch(() => {});
  }
  await page.waitForTimeout(700);
  const after = await page.evaluate(afterToggle).catch(() => null);
  if (!after) return { ok: null, detail: `Tapping ${t.selector} left the page` };
  const flipped = t.expanded === 'false' && after.expanded === 'true';
  const opened = flipped || after.open || after.controlsVisible || after.visibleLinks >= before + 2;
  const covered = clickNote && t.coveredBy ? { coveredBy: t.coveredBy, coveredByCookie: !!t.coveredByCookie } : {};
  if (opened && clickNote) return { ok: false, detail: `The menu works but ${clickNote.slice(2, -1)}`, ...covered };
  if (opened) return { ok: true, detail: `Menu opens (${flipped ? 'aria-expanded true' : `${after.visibleLinks - before} more links visible`}) via ${t.selector}` };
  return { ok: false, detail: `Tapping ${t.selector} didn't open the menu${clickNote}`, ...covered };
}

async function linkTest(page: Page, links: string[], origin: string, current: string): Promise<ComboRun['link'] | undefined> {
  const href = links.find((l) => isSafeLink(l, origin, current));
  if (!href) return undefined;
  // mark the first visible anchor with this resolved href
  const marked = await page.evaluate((h: string) => {
    document.querySelectorAll('[data-sp-dev-link]').forEach((e) => e.removeAttribute('data-sp-dev-link'));
    const a = Array.from(document.querySelectorAll('a[href]')).find((x) => (x as HTMLAnchorElement).href === h && (x as HTMLElement).offsetParent !== null) as HTMLAnchorElement | undefined;
    if (!a) return false;
    a.setAttribute('data-sp-dev-link', '1');
    a.removeAttribute('target');
    return true;
  }, href);
  const navResp = page.waitForResponse((r) => r.request().isNavigationRequest() && r.frame() === page.mainFrame(), { timeout: 12000 }).catch(() => null);
  let how = 'click';
  if (marked) {
    try {
      await page.locator('[data-sp-dev-link]').first().click({ timeout: 4000, noWaitAfter: true });
    } catch {
      how = 'direct visit (the link could not be clicked)';
      await page.goto(href, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    }
  } else {
    how = 'direct visit';
    await page.goto(href, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
  }
  const resp = await navResp;
  await page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
  const moved = page.url() !== current;
  if (resp) {
    const status = resp.status();
    return { ok: status < 400, href, status, detail: `${status < 400 ? 'opened' : 'returned'} ${status} by ${how}` };
  }
  if (moved) return { ok: true, href, detail: `opened in-app by ${how}` };
  return { ok: false, href, detail: `nothing happened after the ${how}` };
}

/** Takes the screenshots; returns the PNG (decoded) when a thumbnail is wanted. */
async function shoot(page: Page, artifacts: Artifacts, base: string, full: boolean): Promise<{ shot?: string; full?: string; png?: RawImage }> {
  const out: { shot?: string; full?: string; png?: RawImage } = {};
  try {
    const jpg = await page.screenshot({ type: 'jpeg', quality: 70, scale: 'css', animations: 'disabled', timeout: 15000 });
    out.shot = await artifacts.save(`${base}.jpg`, jpg);
  } catch { /* keep going */ }
  if (full) {
    try {
      const vw = page.viewportSize()?.width ?? 1280;
      const h = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0));
      const jpg = await page.screenshot({ type: 'jpeg', quality: 70, scale: 'css', fullPage: true, clip: { x: 0, y: 0, width: vw, height: Math.min(Math.max(h, 1), 5000) }, animations: 'disabled', timeout: 20000 });
      out.full = await artifacts.save(`${base}-full.jpg`, jpg);
    } catch { /* keep going */ }
  }
  return out;
}

async function pngThumb(page: Page): Promise<RawImage | undefined> {
  try {
    const png = await page.screenshot({ type: 'png', scale: 'css', animations: 'disabled', timeout: 15000 });
    const img = decodePng(png);
    const size = thumbSize(img.width, img.height);
    return toGreyThumb(img, size.width, size.height);
  } catch {
    return undefined;
  }
}

export interface ComboJob {
  combo: Combo;
  url: string;
  pageIndex: number;
  isHome: boolean;
}

/** Opens one page in one combination and measures everything. Never throws. */
export async function runCombo(browser: Browser, job: ComboJob, ctx: { origin: string; secrets: AccessSecrets; artifacts: Artifacts; signal?: AbortSignal }): Promise<{ run: ComboRun; thumb?: RawImage }> {
  const { combo, url, pageIndex, isHome } = job;
  const run: ComboRun = {
    combo, page: url, pageIndex, loaded: false, status: 0, loadMs: 0, jsErrors: [], consoleErrors: [], overflowPx: 0,
    brokenImages: [], nav: { ok: null, detail: 'Not tested' }, cookieBanner: false, viewport: combo.viewport ?? devices[combo.device ?? '']?.viewport ?? { width: 1280, height: 720 },
  };
  let context: BrowserContext | undefined;
  let thumb: RawImage | undefined;
  try {
    if (ctx.signal?.aborted) throw new Error('Stopped: the check ran out of time');
    context = await comboContext(browser, combo, ctx.origin, ctx.secrets);
    closeOnAbort(context, ctx.signal); // the check timed out: stop this tab now, not after its own timeouts
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    let phase: 'load' | 'after' = 'load';
    page.on('pageerror', (e) => { if (phase === 'load') run.jsErrors.push(e.message.split('\n')[0].slice(0, 300)); });
    page.on('console', (m) => {
      if (phase !== 'load' || m.type() !== 'error') return;
      const t = m.text();
      if (!isNetworkNoise(t)) run.consoleErrors.push(t.slice(0, 300));
    });
    const started = Date.now();
    try {
      const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForLoadState('load', { timeout: 12_000 }).catch(() => {});
      run.status = res?.status() ?? 0;
      await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
    } catch (e) {
      run.loadError = (e as Error).message.split('\n')[0].slice(0, 200);
    }
    run.loadMs = Date.now() - started;
    run.loaded = !run.loadError && run.status > 0 && run.status < 400;
    const base = `dev-p${pageIndex}-${combo.key}`;
    const shots = await shoot(page, ctx.artifacts, base, isHome && !!combo.fullPage);
    run.screenshot = shots.shot;
    run.fullScreenshot = shots.full;
    if (!run.loaded) return { run };
    if (isHome) {
      thumb = await pngThumb(page);
      if (thumb) run.thumb = await ctx.artifacts.save(`${base}-thumb.png`, encodePng(thumb));
    }
    const p = await page.evaluate(probe, { phone: combo.form === 'phone', mobile: combo.mobile, desktop: combo.form !== 'phone', origin: ctx.origin } satisfies ProbeArgs);
    phase = 'after';
    run.overflowPx = p.overflowPx;
    run.brokenImages = p.brokenImages;
    run.cookieBanner = p.cookieBanner;
    if (combo.form === 'phone') {
      run.targets = p.targets;
      run.fonts = p.fonts;
      run.fixed = p.fixed;
      run.covered = p.covered;
    }
    // a visitor closes the newsletter / cookie pop-up first; RES-08 above already recorded it
    const closed = await dismissPopups(page);
    const nav = closed && combo.form !== 'phone'
      ? (await page.evaluate(probe, { phone: false, mobile: combo.mobile, desktop: true, origin: ctx.origin } satisfies ProbeArgs)).desktopNav
      : p.desktopNav;
    run.nav = await menuTest(page, combo, nav).catch((e) => ({ ok: null, detail: `Menu test failed: ${(e as Error).message.split('\n')[0]}` }));
    if (closed && run.nav.ok) run.nav = { ...run.nav, detail: `${run.nav.detail} (after closing ${closed === 1 ? 'a pop-up' : `${closed} pop-ups`})` };
    if (run.nav.ok === false && run.nav.coveredBy) {
      // still covered after closing pop-ups: we can't tell if the menu works, a person must check
      run.nav = { ok: null, detail: `A pop-up or banner (${run.nav.coveredBy}) covers the menu button and couldn't be closed automatically — check the menu by hand` };
    }
    if (combo.linkTest) {
      // a menu opened by the test would cover the page: start from a fresh load
      if (combo.form !== 'desktop' && /via |covered|tap/.test(run.nav.detail)) await page.goto(url, { waitUntil: 'load', timeout: 20000 }).catch(() => {});
      run.link = await linkTest(page, p.links, ctx.origin, page.url()).catch(() => undefined);
    }
  } catch (e) {
    run.loadError ??= (e as Error).message.split('\n')[0].slice(0, 200);
  } finally {
    await context?.close().catch(() => {});
  }
  return { run, thumb };
}

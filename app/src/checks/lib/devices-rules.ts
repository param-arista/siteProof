/**
 * Pure rules for the browsers & devices checks (RES-05..09): the device ×
 * browser matrix, and the judges that turn per-combination measurements into
 * results. No Playwright here — everything is unit-tested.
 */
import { clip, fail, info, manual, pass, plural, warn, blocked } from '../../core/result.js';
import type { CheckResult, Evidence } from '../../core/types.js';

export type Engine = 'chromium' | 'firefox' | 'webkit';
export type FormFactor = 'phone' | 'tablet' | 'desktop';

export const ENGINE_NAMES: Record<Engine, string> = { chromium: 'Chrome', firefox: 'Firefox', webkit: 'Safari' };

export interface Combo {
  key: string;
  label: string;
  engine: Engine;
  form: FormFactor;
  /** Playwright `devices` descriptor name. */
  device?: string;
  viewport?: { width: number; height: number };
  userAgent?: string;
  /** Real mobile emulation (meta viewport, touch). Firefox can't. */
  mobile: boolean;
  /** Also take a full-page screenshot on the home page. */
  fullPage?: boolean;
  /** Click the first internal link and check it opens. */
  linkTest?: boolean;
  /** Also run on the other key pages (the reduced matrix). */
  reduced?: boolean;
  note?: string;
}

const FIREFOX_ANDROID_UA = 'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0';

/** The full matrix (home page). Reduced matrix = the `reduced` ones. */
export const MATRIX: Combo[] = [
  { key: 'iphone15-safari', label: 'iPhone 15 · Safari', engine: 'webkit', form: 'phone', device: 'iPhone 15', mobile: true, fullPage: true, linkTest: true, reduced: true },
  { key: 'pixel7-chrome', label: 'Pixel 7 · Chrome', engine: 'chromium', form: 'phone', device: 'Pixel 7', mobile: true, linkTest: true },
  { key: 'galaxys9-chrome', label: 'Galaxy S9+ · Chrome', engine: 'chromium', form: 'phone', device: 'Galaxy S9+', mobile: true },
  {
    key: 'phone-firefox', label: 'Phone 390×844 · Firefox', engine: 'firefox', form: 'phone', viewport: { width: 390, height: 844 },
    userAgent: FIREFOX_ANDROID_UA, mobile: false, linkTest: true,
    note: "Firefox can't emulate a real phone (no mobile mode or touch), so this is a phone-sized window.",
  },
  { key: 'ipad7-safari', label: 'iPad (7th gen) · Safari', engine: 'webkit', form: 'tablet', device: 'iPad (gen 7)', mobile: true },
  { key: 'galaxytabs4-chrome', label: 'Galaxy Tab S4 · Chrome', engine: 'chromium', form: 'tablet', device: 'Galaxy Tab S4', mobile: true },
  { key: 'desktop1366-chrome', label: 'Desktop 1366×768 · Chrome', engine: 'chromium', form: 'desktop', viewport: { width: 1366, height: 768 }, mobile: false, fullPage: true, linkTest: true },
  { key: 'desktop1920-chrome', label: 'Desktop 1920×1080 · Chrome', engine: 'chromium', form: 'desktop', viewport: { width: 1920, height: 1080 }, mobile: false },
  { key: 'desktop1440-firefox', label: 'Desktop 1440×900 · Firefox', engine: 'firefox', form: 'desktop', viewport: { width: 1440, height: 900 }, mobile: false, linkTest: true, reduced: true },
  { key: 'desktop1440-safari', label: 'Desktop 1440×900 · Safari', engine: 'webkit', form: 'desktop', viewport: { width: 1440, height: 900 }, mobile: false, linkTest: true },
];

/** Pairs compared pixel by pixel (same or near-same viewport, different engines). */
export const COMPARE_PAIRS: [string, string][] = [
  ['desktop1440-firefox', 'desktop1440-safari'],
  ['iphone15-safari', 'phone-firefox'],
  ['iphone15-safari', 'pixel7-chrome'],
];

/** Changed share above which two engines' screenshots count as different. */
export const ENGINE_DIFF_WARN = 0.3;
/** Changed share above which this run's home screenshot counts as changed since last time. */
export const REGRESSION_WARN = 0.2;

/** Paths the functional test never opens (passive scan: no checkout, login, admin). */
export const UNSAFE_PATH = /\/(cart|basket|checkout|login|log-in|logout|log-out|signin|sign-in|signup|sign-up|register|account|my-account|wp-admin|wp-login|admin|user|wishlist|cdn-cgi)(\/|$|\?|\.)/i;

export function isSafeLink(href: string, origin: string, current: string): boolean {
  try {
    const u = new URL(href, current);
    if (u.origin !== origin) return false;
    if (!/^https?:$/.test(u.protocol)) return false;
    if (UNSAFE_PATH.test(u.pathname + (u.search ? '?' : ''))) return false;
    if (/\.(pdf|zip|jpe?g|png|gif|webp|svg|mp4|mp3|docx?|xlsx?|csv)$/i.test(u.pathname)) return false;
    const c = new URL(current);
    if (u.pathname === c.pathname && u.search === c.search) return false; // same page / anchor
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Measurements (what the page-side probe returns)                     */
/* ------------------------------------------------------------------ */

export interface Rect { x: number; y: number; w: number; h: number }

export interface TapTarget {
  selector: string;
  text: string;
  rect: Rect;
  /** In the header / nav, or a button / form control. */
  important: boolean;
  inNav: boolean;
}

export interface FixedElement {
  selector: string;
  position: 'fixed' | 'sticky';
  rect: Rect;
  kind: 'header' | 'cookie' | 'chat' | 'bar' | 'other';
  text: string;
}

export interface FontProbe {
  bodyPx: number;
  /** Characters of visible text by size bucket. */
  chars: number;
  smallChars: number; // < 16 px
  tinyChars: number; // < 12 px
  samples: { selector: string; px: number; text: string }[];
  inputs: { selector: string; px: number }[];
}

export interface ComboRun {
  combo: Combo;
  page: string;
  pageIndex: number;
  loaded: boolean;
  status: number;
  loadMs: number;
  loadError?: string;
  jsErrors: string[]; // uncaught (pageerror)
  consoleErrors: string[]; // console.error, network noise removed
  overflowPx: number;
  brokenImages: { src: string; selector: string }[];
  /** ok null = nothing to test; missing = no menu button and no visible menu links found. */
  nav: { ok: boolean | null; detail: string; missing?: boolean; coveredBy?: string; coveredByCookie?: boolean };
  link?: { ok: boolean; href: string; status?: number; detail: string };
  targets?: TapTarget[];
  fonts?: FontProbe;
  fixed?: FixedElement[];
  covered?: { selector: string; by: string; what: string }[];
  cookieBanner: boolean;
  viewport: { width: number; height: number };
  screenshot?: string;
  fullScreenshot?: string;
  thumb?: string; // file name of the 64-px grey PNG
}

/* ------------------------------------------------------------------ */
/* RES-05 tap targets                                                  */
/* ------------------------------------------------------------------ */

const contains = (a: Rect, b: Rect) => b.x >= a.x - 0.5 && b.y >= a.y - 0.5 && b.x + b.w <= a.x + a.w + 0.5 && b.y + b.h <= a.y + a.h + 0.5;

function intersectArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

function circleHitsRect(cx: number, cy: number, r: number, b: Rect): boolean {
  const nx = Math.max(b.x, Math.min(cx, b.x + b.w));
  const ny = Math.max(b.y, Math.min(cy, b.y + b.h));
  return (cx - nx) ** 2 + (cy - ny) ** 2 < r * r;
}

export interface TapJudgement {
  small: TapTarget[]; // < 24 px and too close to a neighbour (WCAG 2.5.8)
  under48: TapTarget[]; // important controls under 48 px
  overlaps: { a: TapTarget; b: TapTarget }[];
}

/**
 * WCAG 2.2 target size: a target under 24×24 passes only if a 24 px circle
 * centred on it doesn't touch another target (spacing exception).
 */
export function judgeTapTargets(targets: TapTarget[]): TapJudgement {
  const small: TapTarget[] = [];
  const under48: TapTarget[] = [];
  const overlaps: TapJudgement['overlaps'] = [];
  const centre = (t: TapTarget) => [t.rect.x + t.rect.w / 2, t.rect.y + t.rect.h / 2] as const;
  targets.forEach((t, i) => {
    const isSmall = t.rect.w < 24 || t.rect.h < 24;
    if (isSmall) {
      const [cx, cy] = centre(t);
      const crowded = targets.some((o, j) => {
        if (j === i) return false;
        if (circleHitsRect(cx, cy, 12, o.rect)) return true;
        const oSmall = o.rect.w < 24 || o.rect.h < 24;
        if (!oSmall) return false;
        const [ox, oy] = centre(o);
        return Math.hypot(cx - ox, cy - oy) < 24;
      });
      if (crowded) small.push(t);
    } else if (t.important && (t.rect.w < 48 || t.rect.h < 48) && Math.min(t.rect.w, t.rect.h) < 40) {
      under48.push(t);
    }
    for (let j = i + 1; j < targets.length; j++) {
      const o = targets[j];
      if (contains(t.rect, o.rect) || contains(o.rect, t.rect)) continue;
      const area = intersectArea(t.rect, o.rect);
      const smaller = Math.min(t.rect.w * t.rect.h, o.rect.w * o.rect.h);
      if (smaller > 0 && area / smaller > 0.25) overlaps.push({ a: t, b: o });
    }
  });
  return { small, under48, overlaps };
}

const px = (r: Rect) => `${Math.round(r.w)}×${Math.round(r.h)} px`;

export function tapTargetsResult(runs: ComboRun[]): CheckResult {
  const phones = runs.filter((r) => r.loaded && r.combo.form === 'phone' && r.combo.mobile && r.targets);
  if (!phones.length) return blocked('RES-05', "Couldn't load the site on a phone to measure the buttons.");
  const small = new Map<string, { t: TapTarget; run: ComboRun }>();
  const under48 = new Map<string, { t: TapTarget; run: ComboRun }>();
  const overlaps = new Map<string, { a: TapTarget; b: TapTarget; run: ComboRun }>();
  for (const run of phones) {
    const j = judgeTapTargets(run.targets!);
    for (const t of j.small) if (!small.has(t.selector)) small.set(t.selector, { t, run });
    for (const t of j.under48) if (!under48.has(t.selector)) under48.set(t.selector, { t, run });
    for (const o of j.overlaps) {
      const k = `${o.a.selector}|${o.b.selector}`;
      if (!overlaps.has(k)) overlaps.set(k, { ...o, run });
    }
  }
  const navSmall = [...small.values()].filter((s) => s.t.inNav);
  const ev: Evidence[] = [
    ...[...small.values()].map(({ t, run }) => ({ url: run.page, selector: t.selector, detail: `"${clip(t.text, 40) || 'unlabelled'}" is ${px(t.rect)} and close to another button (${run.combo.label})` })),
    ...[...overlaps.values()].slice(0, 10).map(({ a, b, run }) => ({ url: run.page, selector: a.selector, detail: `Overlaps ${b.selector} (${run.combo.label})` })),
    ...[...under48.values()].slice(0, 15).map(({ t, run }) => ({ url: run.page, selector: t.selector, detail: `"${clip(t.text, 40) || 'unlabelled'}" is ${px(t.rect)} — 48 px is easier to tap (${run.combo.label})` })),
  ];
  const data = { smallCount: small.size, under48Count: under48.size, overlapCount: overlaps.size, navSmall: navSmall.length, phonesMeasured: phones.map((r) => `${r.combo.label} — ${r.page}`) };
  if (small.size >= 5 || navSmall.length) {
    const what = navSmall.length ? 'Menu links or buttons are too small to tap reliably' : `${plural(small.size, 'button or link', 'buttons and links')} are too small to tap reliably`;
    return fail('RES-05', `${what} on phones (under 24×24 px and crowded).`, ev, data);
  }
  if (small.size || overlaps.size) {
    const parts = [small.size ? `${plural(small.size, 'tap target')} under 24 px` : '', overlaps.size ? `${plural(overlaps.size, 'pair')} of overlapping buttons` : ''].filter(Boolean);
    return warn('RES-05', `Some buttons are hard to tap on phones: ${parts.join(', ')}.`, ev, data);
  }
  if (under48.size >= 3) return warn('RES-05', `Buttons meet the minimum, but ${plural(under48.size, 'important control')} are smaller than the recommended 48 px.`, ev, data);
  return pass('RES-05', 'Buttons and links are big enough to tap on phones.', ev, data);
}

/* ------------------------------------------------------------------ */
/* RES-06 font size                                                    */
/* ------------------------------------------------------------------ */

export function fontResult(runs: ComboRun[]): CheckResult {
  const phones = runs.filter((r) => r.loaded && r.combo.form === 'phone' && r.combo.mobile && r.fonts);
  if (!phones.length) return blocked('RES-06', "Couldn't load the site on a phone to measure the text.");
  let chars = 0;
  let smallChars = 0;
  let tinyChars = 0;
  const samples = new Map<string, Evidence>();
  const inputs = new Map<string, Evidence>();
  for (const r of phones) {
    const f = r.fonts!;
    chars += f.chars;
    smallChars += f.smallChars;
    tinyChars += f.tinyChars;
    for (const s of f.samples) if (!samples.has(s.selector)) samples.set(s.selector, { url: r.page, selector: s.selector, detail: `${s.px} px text: "${clip(s.text, 60)}" (${r.combo.label})` });
    if (r.combo.engine === 'webkit') {
      for (const i of f.inputs) if (!inputs.has(i.selector)) inputs.set(i.selector, { url: r.page, selector: i.selector, detail: `Form field text is ${i.px} px — iPhone zooms in when it's tapped (${r.combo.label})` });
    }
  }
  const smallShare = chars ? smallChars / chars : 0;
  const tinyShare = chars ? tinyChars / chars : 0;
  const bodyPx = Math.min(...phones.map((r) => r.fonts!.bodyPx));
  const data = { smallShare: Math.round(smallShare * 100) / 100, tinyShare: Math.round(tinyShare * 100) / 100, bodyPx, inputsUnder16: inputs.size };
  const ev = [...inputs.values(), ...samples.values()];
  const problems: string[] = [];
  if (tinyShare >= 0.2) problems.push(`${Math.round(tinyShare * 100)}% of the text is smaller than 12 px`);
  else if (smallShare >= 0.5) problems.push(`most text is smaller than 16 px`);
  if (inputs.size) problems.push(`${plural(inputs.size, 'form field')} make iPhone zoom in (text under 16 px)`);
  if (problems.length) return warn('RES-06', `Text may be hard to read on phones: ${problems.join('; ')}.`, ev, data);
  return pass('RES-06', 'Text is a comfortable size on phones.', ev.slice(0, 5), data);
}

/* ------------------------------------------------------------------ */
/* RES-07 browsers                                                     */
/* ------------------------------------------------------------------ */

/** Strips numbers, URLs and quotes so the same message from two engines compares equal. */
export function normalizeError(msg: string): string {
  return msg
    .replace(/https?:\/\/\S+/g, '<url>')
    .replace(/\d+/g, '#')
    .replace(/["'`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .slice(0, 160);
}

/** Console messages caused by the network (or by our blocked POSTs), not by the site's code. */
export function isNetworkNoise(msg: string): boolean {
  return /failed to load resource|err_failed|err_blocked|ns_error|load failed|net::|networkerror when attempting|failed to fetch|cancelled|aborted|access control checks|cors|blocked by|preload/i.test(msg);
}

export interface EngineOnlyError { engine: Engine; page: string; kind: 'js' | 'console'; messages: string[] }

/**
 * Errors seen in one engine but not the others on the same page. Uncaught
 * errors are compared by count (each engine words them differently);
 * console.error messages come from the site, so they compare by text.
 */
export function engineOnlyErrors(runs: ComboRun[]): EngineOnlyError[] {
  const out: EngineOnlyError[] = [];
  const pages = [...new Set(runs.map((r) => r.page))];
  for (const page of pages) {
    const rs = runs.filter((r) => r.page === page && r.loaded);
    const engines = [...new Set(rs.map((r) => r.combo.engine))];
    if (engines.length < 2) continue;
    const by = (e: Engine) => rs.filter((r) => r.combo.engine === e);
    for (const e of engines) {
      const mine = by(e);
      const others = rs.filter((r) => r.combo.engine !== e);
      const myJs = mine.flatMap((r) => r.jsErrors);
      if (myJs.length && others.every((o) => o.jsErrors.length === 0)) out.push({ engine: e, page, kind: 'js', messages: [...new Set(myJs)].slice(0, 5) });
      const otherConsole = new Set(others.flatMap((r) => r.consoleErrors.map(normalizeError)));
      const onlyMine = [...new Set(mine.flatMap((r) => r.consoleErrors))].filter((m) => !otherConsole.has(normalizeError(m)));
      if (onlyMine.length) out.push({ engine: e, page, kind: 'console', messages: onlyMine.slice(0, 5) });
    }
  }
  return out;
}

export interface EngineDiff { a: string; b: string; page: string; changed: number; mean: number; shotA?: string; shotB?: string; labelA: string; labelB: string }

const pagePath = (u: string) => { try { return new URL(u).pathname || '/'; } catch { return u; } };

export function browsersResult(runs: ComboRun[], diffs: EngineDiff[], skipped: { engine: Engine; reason: string }[]): CheckResult {
  const skippedText = skipped.length ? ` ${skipped.map((s) => ENGINE_NAMES[s.engine]).join(' and ')} couldn't be started here, so ${skipped.length > 1 ? 'they were' : 'it was'} skipped.` : '';
  const table = runs.map((r) => ({
    page: r.page, combination: r.combo.label, engine: ENGINE_NAMES[r.combo.engine], device: r.combo.form,
    loaded: r.loaded, status: r.status, loadMs: r.loadMs, jsErrors: r.jsErrors.length, consoleErrors: r.consoleErrors.length,
    navOk: r.nav.ok, nav: r.nav.detail, link: r.link ? `${r.link.ok ? 'ok' : 'broken'} — ${r.link.detail}` : null,
    overflowPx: r.overflowPx, brokenImages: r.brokenImages.length, screenshot: r.screenshot ?? null, note: r.combo.note ?? null,
  }));
  const ev: Evidence[] = [];
  for (const r of runs) {
    if (r.screenshot) ev.push({ url: r.page, screenshot: r.screenshot, detail: `${r.combo.label}${r.pageIndex ? ` — ${pagePath(r.page)}` : ''}` });
  }
  for (const r of runs) if (r.fullScreenshot) ev.push({ url: r.page, screenshot: r.fullScreenshot, detail: `Full page · ${r.combo.label}` });
  const data: Record<string, unknown> = { matrix: table, skippedEngines: skipped, engineDiffs: diffs.map(({ shotA, shotB, ...d }) => ({ ...d, changed: Math.round(d.changed * 100) / 100, mean: Math.round(d.mean * 1000) / 1000 })) };

  if (!runs.length) return blocked('RES-07', `No browser could be started to test the site.${skippedText}`);
  const loadedAnywhere = runs.some((r) => r.loaded);
  if (!loadedAnywhere) {
    const st = runs[0].status;
    const why = [401, 403, 429, 503].includes(st) ? `the site turned the test browsers away (status ${st} — bot protection or a login)` : runs[0].loadError ?? `status ${st}`;
    return blocked('RES-07', `The site didn't load in any browser: ${why}.${skippedText}`, ev);
  }

  const problems: string[] = [];
  const minor: string[] = [];
  const failEv: Evidence[] = [];
  // page not loading in some combinations while it loads in others
  const notLoaded = runs.filter((r) => !r.loaded && runs.some((o) => o.page === r.page && o.loaded));
  for (const r of notLoaded) failEv.push({ url: r.page, screenshot: r.screenshot, detail: `Didn't load on ${r.combo.label}: ${r.loadError ?? `status ${r.status}`}` });
  if (notLoaded.length) problems.push(`The page doesn't load on ${[...new Set(notLoaded.map((r) => r.combo.label))].join(', ')}`);

  // "no menu found" only counts when the same page shows a working menu somewhere else (else the page has no menu)
  const navBroken = runs.filter((r) => r.loaded && r.nav.ok === false && !r.nav.coveredByCookie
    && (!r.nav.missing || runs.some((o) => o.page === r.page && o.nav.ok === true)));
  for (const r of navBroken) failEv.push({ url: r.page, screenshot: r.screenshot, detail: `${r.combo.label}: ${r.nav.detail}` });
  if (navBroken.length) {
    const labels = [...new Set(navBroken.map((r) => r.combo.label.replace(' · ', ' (') + ')'))];
    problems.push(`The menu doesn't work on ${labels.slice(0, 4).join(', ')}${labels.length > 4 ? ` and ${labels.length - 4} more` : ''}`);
  }
  const cookieNav = runs.filter((r) => r.loaded && r.nav.coveredByCookie);
  if (cookieNav.length) {
    minor.push(`the cookie banner covers the menu button on first visit (${cookieNav[0].combo.label})`);
    for (const r of cookieNav.slice(0, 3)) ev.unshift({ url: r.page, screenshot: r.screenshot, detail: `${r.combo.label}: ${r.nav.detail}` });
  }

  const linkBroken = runs.filter((r) => r.link && !r.link.ok);
  const linkEngineOnly = linkBroken.filter((r) => runs.some((o) => o.page === r.page && o.link?.ok && o.link.href === r.link!.href));
  for (const r of linkBroken) failEv.push({ url: r.page, detail: `${r.combo.label}: link ${r.link!.href} — ${r.link!.detail}` });
  if (linkEngineOnly.length) problems.push(`Links don't open on ${[...new Set(linkEngineOnly.map((r) => r.combo.label))].join(', ')}`);
  else if (linkBroken.length) minor.push(`a link didn't open (${linkBroken[0].link!.detail})`);

  const onlyErrs = engineOnlyErrors(runs);
  for (const e of onlyErrs) {
    ev.unshift({ url: e.page, detail: `Only in ${ENGINE_NAMES[e.engine]}: ${e.kind === 'js' ? 'JavaScript error' : 'console error'} — ${clip(e.messages[0], 160)}`, snippet: e.messages.join('\n').slice(0, 600) });
  }
  if (onlyErrs.length) minor.push(`JavaScript errors only in ${[...new Set(onlyErrs.map((e) => ENGINE_NAMES[e.engine]))].join(' and ')}`);
  data.engineOnlyErrors = onlyErrs;

  // layout differences: overflow / broken images in one engine only (same form factor)
  for (const kind of ['overflow', 'images'] as const) {
    const bad = runs.filter((r) => r.loaded && (kind === 'overflow' ? r.overflowPx > 4 : r.brokenImages.length > 0));
    const engineOnly = bad.filter((r) => runs.some((o) => o.loaded && o.page === r.page && o.combo.form === r.combo.form && o.combo.engine !== r.combo.engine
      && (kind === 'overflow' ? o.overflowPx <= 4 : o.brokenImages.length === 0)));
    if (engineOnly.length) {
      const r = engineOnly[0];
      minor.push(kind === 'overflow' ? `the page scrolls sideways only on ${r.combo.label}` : `some images don't show only on ${r.combo.label}`);
      ev.unshift({ url: r.page, screenshot: r.screenshot, detail: kind === 'overflow' ? `${r.combo.label}: page is ${r.overflowPx} px wider than the screen` : `${r.combo.label}: ${r.brokenImages.map((b) => b.src).slice(0, 3).join(', ')}` });
    }
  }

  const bigDiffs = diffs.filter((d) => d.changed > ENGINE_DIFF_WARN);
  for (const d of bigDiffs) {
    ev.unshift({ url: d.page, screenshot: d.shotB, detail: `${d.labelB} — looks ${Math.round(d.changed * 100)}% different from ${d.labelA}` });
    ev.unshift({ url: d.page, screenshot: d.shotA, detail: `${d.labelA} (compare with ${d.labelB})` });
  }
  if (bigDiffs.length) minor.push(`the page looks noticeably different in ${bigDiffs.map((d) => `${d.labelA.split(' · ')[1]} vs ${d.labelB.split(' · ')[1]}`).join(', ')}`);

  if (problems.length) return fail('RES-07', `${problems.join('. ')}.${skippedText}`, [...failEv, ...ev], data);
  const engines = [...new Set(runs.filter((r) => r.loaded).map((r) => ENGINE_NAMES[r.combo.engine]))];
  const where = `${engines.length === 3 ? 'Chrome, Firefox and Safari' : engines.join(' and ')} on phone, tablet and desktop`;
  if (minor.length) return warn('RES-07', `Works in ${where}, but ${minor.join('; ')}.${skippedText}`, ev, data);
  if (skipped.length >= 2) return { ...blocked('RES-07', `Only one browser engine could be tested here.${skippedText}`, ev), data };
  return pass('RES-07', `Works in ${where}.${skippedText}`, ev, data);
}

/* ------------------------------------------------------------------ */
/* RES-08 sticky / fixed                                               */
/* ------------------------------------------------------------------ */

/** Share of the viewport covered by the union of the rects (grid sampling, pure). */
export function coverageShare(rects: Rect[], vw: number, vh: number, step = 4): number {
  if (!rects.length || vw <= 0 || vh <= 0) return 0;
  let hit = 0;
  let total = 0;
  for (let y = step / 2; y < vh; y += step) {
    for (let x = step / 2; x < vw; x += step) {
      total++;
      if (rects.some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h)) hit++;
    }
  }
  return total ? hit / total : 0;
}

const KIND_WORD: Record<FixedElement['kind'], string> = { header: 'sticky header', cookie: 'cookie banner', chat: 'chat button', bar: 'sticky bar', other: 'floating element' };

export function stickyResult(runs: ComboRun[]): CheckResult {
  const phones = runs.filter((r) => r.loaded && r.combo.form === 'phone' && r.fixed);
  if (!phones.length) return blocked('RES-08', "Couldn't load the site on a phone to look for sticky bars.");
  const rows = phones.map((r) => {
    const share = coverageShare(r.fixed!.map((f) => f.rect), r.viewport.width, r.viewport.height);
    const noCookie = coverageShare(r.fixed!.filter((f) => f.kind !== 'cookie').map((f) => f.rect), r.viewport.width, r.viewport.height);
    return { r, share, noCookie };
  });
  const anyFixed = rows.some((x) => x.r.fixed!.length);
  const data = {
    phones: rows.map(({ r, share, noCookie }) => ({
      combination: r.combo.label, page: r.page, coveredPct: Math.round(share * 100), coveredWithoutCookiePct: Math.round(noCookie * 100),
      elements: r.fixed!.map((f) => ({ selector: f.selector, kind: f.kind, position: f.position, pct: Math.round(coverageShare([f.rect], r.viewport.width, r.viewport.height) * 100) })),
      covers: r.covered ?? [],
    })),
  };
  if (!anyFixed) return pass('RES-08', 'No sticky bars, chat buttons or banners cover the page on phones.', undefined, data);
  const ev: Evidence[] = [];
  const flags = new Map<string, Set<string>>();
  const addFlag = (f: string, where: string) => { if (!flags.has(f)) flags.set(f, new Set()); flags.get(f)!.add(where); };
  for (const { r, share, noCookie } of rows) {
    if (!r.fixed!.length) continue;
    const list = r.fixed!.map((f) => KIND_WORD[f.kind]);
    ev.push({ url: r.page, screenshot: r.screenshot, detail: `${r.combo.label}: ${[...new Set(list)].join(', ')} cover ${Math.round(share * 100)}% of the screen${noCookie < share - 0.01 ? ` (${Math.round(noCookie * 100)}% once the cookie banner is closed)` : ''}` });
    for (const f of r.fixed!) ev.push({ url: r.page, selector: f.selector, detail: `${KIND_WORD[f.kind]} (${f.position}), ${Math.round(coverageShare([f.rect], r.viewport.width, r.viewport.height) * 100)}% of the screen${f.text ? `: "${clip(f.text, 60)}"` : ''}` });
    for (const c of r.covered ?? []) ev.push({ url: r.page, selector: c.selector, detail: `The ${c.what} is covered by ${c.by} (${r.combo.label})` });
    if (noCookie > 0.3) addFlag(`sticky elements cover ${Math.round(noCookie * 100)}% of the screen`, r.combo.label);
    for (const c of r.covered ?? []) addFlag(`the ${c.what} is covered by a sticky element`, r.combo.label);
  }
  const msg = flags.size
    ? `Check on a phone: ${[...flags].slice(0, 3).map(([f, where]) => `${f} (${[...where].slice(0, 3).join(', ')}${where.size > 3 ? '…' : ''})`).join('; ')}.`
    : 'Sticky elements found on phones — check they don\'t cover text or buttons (screenshots attached).';
  return { ...manual('RES-08', msg, ev), data };
}

/* ------------------------------------------------------------------ */
/* RES-09 visual regression                                            */
/* ------------------------------------------------------------------ */

export interface RegressionRow { key: string; label: string; changed: number; before?: string; after?: string }

export function regressionResult(rows: RegressionRow[], baseline: { scanId: string; createdAt: string } | null, thumbs: Record<string, { thumb: string; shot?: string }>): CheckResult {
  const data: Record<string, unknown> = { thumbs, baseline, compared: rows.map((r) => ({ ...r, changed: Math.round(r.changed * 100) / 100 })) };
  if (!Object.keys(thumbs).length) return blocked('RES-09', "Couldn't take screenshots to compare with later runs.");
  if (!baseline) return { ...info('RES-09', 'First run — saved as the baseline for next time.'), data };
  if (!rows.length) return { ...info('RES-09', 'The last run had no comparable screenshots — this run is now the baseline.'), data };
  const big = rows.filter((r) => r.changed > REGRESSION_WARN).sort((a, b) => b.changed - a.changed);
  const when = baseline.createdAt.slice(0, 10);
  if (big.length) {
    const ev: Evidence[] = big.flatMap((r) => [
      { screenshot: r.before, detail: `Before (${when}) · ${r.label}` },
      { screenshot: r.after, detail: `Now · ${r.label} — ${Math.round(r.changed * 100)}% of the screen changed` },
    ]);
    return { ...warn('RES-09', `The home page looks different since the last check on ${when} (${big.map((r) => r.label).slice(0, 3).join(', ')}${big.length > 3 ? '…' : ''}). Check the change was intended.`, ev), data };
  }
  return { ...pass('RES-09', `No visible changes on the home page since the last check on ${when}.`), data };
}

/* ------------------------------------------------------------------ */
/* Page choice                                                         */
/* ------------------------------------------------------------------ */

const KIND_ORDER = ['product', 'category', 'contact', 'blog', 'other'];

/** Up to (maxPages − 1, max 2) loaded non-home pages for the reduced matrix — never cart / checkout. */
export function pickExtraPages(pages: { finalUrl: string; kind: string; status: number }[], maxPages: number): string[] {
  const limit = Math.max(0, Math.min(2, maxPages - 1));
  const home = pages[0]?.finalUrl;
  const seen = new Set<string>(home ? [home] : []);
  return pages.slice(1)
    .filter((p) => p.status > 0 && p.status < 400 && KIND_ORDER.includes(p.kind) && !UNSAFE_PATH.test(safePath(p.finalUrl)))
    .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind))
    .map((p) => p.finalUrl)
    .filter((u) => (seen.has(u) ? false : (seen.add(u), true)))
    .slice(0, limit);
}

function safePath(u: string): string {
  try { return new URL(u).pathname; } catch { return u; }
}

/** URL key for finding earlier scans of the same site page. */
export function baselineKey(u: string): string {
  try {
    const x = new URL(u);
    x.hash = '';
    return x.toString().replace(/\/$/, '');
  } catch {
    return u;
  }
}

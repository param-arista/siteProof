/**
 * Accessibility checks A11Y-01..33 (WCAG 2.2 AA).
 *
 * Runs after the crawl: each crawled page (home first, up to MAX_PAGES) is
 * opened again in a fresh context, axe-core runs on it, and the home page gets
 * the interactive checks (keyboard walk, focus visibility / obscuring, menus,
 * text spacing, simulations, screen-reader transcript). Narrow-screen reflow
 * runs on the first few pages. Static facts (links, PDFs, login fields, media)
 * come from the rendered HTML the crawl already captured.
 */
import { config } from '../core/config.js';
import type { BrowserContext, Page } from 'playwright';
import { blocked, clip, fail, info, manual, na, notRun, pass, plural, warn } from '../core/result.js';
import type { CheckModule, CheckResult, Evidence, PageSnapshot, ScanContext } from '../core/types.js';
import {
  applyPageFilter, CVD_FILTERS, drawTabMap, focusFacts, installHelpers, motionFacts, NAME_SHIM, openDialogs,
  reflowFacts, removeTabMap, runAxe, runningInfiniteAnimations, shootElement, snapshotFocusables, textSpacingClips,
  toggleCandidates, toggleState, type FocusStep, type MotionFacts,
} from './lib/a11y-page.js';
import {
  countByImpact, detectOverlays, findTrap, focusIndicator, groupViolations, incompleteCount, obscuredVerdict,
  PLAIN_RULE, reflowVerdict, ruleApplied, rulesForCheck, statusForGroups, summarizeAriaSnapshot, uniqueStops,
  type AxePageResult, type GroupedRule,
} from './lib/a11y-rules.js';
import { audibleAutoplay, consistentHelp, staticFacts, type StaticFacts } from './lib/a11y-static.js';

const IDS = Array.from({ length: 33 }, (_, i) => `A11Y-${String(i + 1).padStart(2, '0')}`);
const MAX_PAGES = 6;
const REFLOW_PAGES = 3;
const SPACING_PAGES = 3;
const WALK_PAGES = 3;
const BUDGET_MS = 225_000;

interface PageAudit {
  url: string;
  axe?: AxePageResult;
  error?: string;
  motion?: MotionFacts;
  spacing?: { checked: number; clipped: { selector: string; text: string }[] };
  walk?: Walk;
}

interface Walk {
  url: string;
  focusable: number;
  steps: FocusStep[];
  tabMap?: string;
}

interface HomeExtras {
  toggles: Evidence[];
  dialogsAtLoad: Evidence[];
  reducedMotion?: { before: number; after: number };
  aria?: { file: string; summary: ReturnType<typeof summarizeAriaSnapshot> };
  cvd: { name: string; file: string }[];
  blur?: string;
  zoom?: { file?: string; scrollWidth: number; innerWidth: number };
}

interface ReflowAudit { url: string; scrollWidth: number; innerWidth: number; cut: { selector: string; text: string; right: number }[]; screenshot?: string }

export const accessibilityModule: CheckModule = {
  name: 'Accessibility',
  covers: IDS,
  heavy: true,
  timeoutMs: 240_000,
  async run(ctx) {
    const started = Date.now();
    const timeLeft = () => BUDGET_MS - (Date.now() - started);
    const pages = pickPages(ctx.pages);
    if (!pages.length) {
      const codes = [...new Set(ctx.pages.map((p) => p.status).filter((c) => c >= 400))];
      const why = codes.length ? `the pages answered with an error (HTTP ${codes.join(', ')})` : 'no page loaded in the browser';
      return IDS.map((id) => blocked(id, `Accessibility couldn't be checked: ${why}.`));
    }

    const shots = new Map<string, string>(); // `${url}|${selector}` → file
    const audits: PageAudit[] = [];
    const home: HomeExtras = { toggles: [], dialogsAtLoad: [], cvd: [] };

    // reflow (320 px) and 200 % zoom open their own tabs: on bigger servers they run beside the page audits
    const sideChecks = async (): Promise<(ReflowAudit | null)[]> => {
      const out: (ReflowAudit | null)[] = [];
      for (let i = 0; i < Math.min(REFLOW_PAGES, pages.length); i++) {
        if (timeLeft() < 25_000 || ctx.signal?.aborted) break;
        out.push(await reflowAudit(ctx, pages[i].finalUrl, i).catch((e) => { ctx.log(`A11Y reflow: ${(e as Error).message}`); return null; }));
      }
      if (timeLeft() > 20_000 && !ctx.signal?.aborted) home.zoom = await zoomAudit(ctx, pages[0].finalUrl).catch(() => undefined);
      return out;
    };
    const reflowTask: Promise<(ReflowAudit | null)[]> = config.lowMemory ? Promise.resolve([]) : sideChecks();
    // a few pages at once (each in its own tab); results keep page order. Small servers: one at a time.
    const slots: (PageAudit | undefined)[] = new Array(pages.length);
    let next = 0, skipped = 0;
    const lane = async () => {
      for (let i = next++; i < pages.length; i = next++) {
        if (ctx.signal?.aborted) return; // the check ran out of time: open no more tabs
        if (i > 0 && timeLeft() < 90_000) { skipped++; continue; }
        slots[i] = await auditPage(ctx, pages[i], i, shots, home, timeLeft);
      }
    };
    await Promise.all(Array.from({ length: config.lowMemory ? 1 : Math.max(1, config.a11yParallel) }, lane));
    if (skipped) ctx.log(`A11Y: skipped ${skipped} pages (time)`);
    // keep the audited pages in order; stop at the first gap so pages[] and audits[] still line up
    for (const a of slots) { if (!a) break; audits.push(a); }

    // one slot per page, same order as pages[] / audits[] (null = that page didn't load at 320 px)
    const reflow = (await (config.lowMemory ? sideChecks() : reflowTask)).slice(0, audits.length);

    const statics = pages.map((p) => staticFacts(p.html, p.finalUrl));
    ctx.log(`A11Y: ${audits.length} pages audited in ${Math.round((Date.now() - started) / 1000)}s`);
    return buildResults(ctx, pages, audits, statics, reflow, home, shots);
  },
};

// ───────────────────────── page selection / opening ─────────────────────────

function pickPages(pages: PageSnapshot[]): PageSnapshot[] {
  const seen = new Set<string>();
  const out: PageSnapshot[] = [];
  for (const p of pages) {
    if (!p.html || (p.status && p.status >= 400)) continue;
    const key = p.finalUrl.replace(/#.*$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
    if (out.length >= MAX_PAGES) break;
  }
  return out;
}

async function openPage(ctx: ScanContext, url: string, viewport?: { width: number; height: number }): Promise<{ page: Page; context: BrowserContext }> {
  const { page, context } = await ctx.browser.newPage(viewport ? { viewport } : undefined);
  await context.addInitScript({ content: NAME_SHIM });
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  } catch (e) {
    ctx.log(`A11Y: ${url} load: ${(e as Error).message.split('\n')[0]}`);
  }
  // wait for the page to finish loading, but not for every slow tracker / ad script
  await page.waitForLoadState('load', { timeout: 10_000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {});
  await page.waitForTimeout(300);
  await installHelpers(page);
  return { page, context };
}

const jpeg = (page: Page, fullPage = false, clipRect?: { x: number; y: number; width: number; height: number }) =>
  page.screenshot({ type: 'jpeg', quality: 70, fullPage, clip: clipRect, timeout: 15_000 });

// ───────────────────────── per-page audit ─────────────────────────

async function auditPage(
  ctx: ScanContext, snap: PageSnapshot, index: number, shots: Map<string, string>, home: HomeExtras, timeLeft: () => number,
): Promise<PageAudit> {
  const url = snap.finalUrl;
  const audit: PageAudit = { url };
  let opened: { page: Page; context: BrowserContext } | null = null;
  try {
    opened = await openPage(ctx, url);
    const { page } = opened;
    const deep = index === 0;

    // 1. axe
    try {
      const r = await withTimeout(runAxe(page), 60_000, 'axe');
      audit.axe = { url, ...r };
    } catch (e) {
      audit.error = (e as Error).message;
      ctx.log(`A11Y axe ${url}: ${audit.error}`);
    }

    // 2. screenshots of the first offending elements
    if (audit.axe) {
      let taken = 0;
      for (const v of audit.axe.violations) {
        for (const n of v.nodes.slice(0, 2)) {
          if (taken >= 12 || timeLeft() < 60_000) break;
          const sel = n.target.length === 1 && !n.target[0].includes('>>>') ? n.target[0] : null;
          if (!sel || shots.has(`${url}|${sel}`)) continue;
          const buf = await shootElement(page, sel);
          if (buf) {
            shots.set(`${url}|${sel}`, await ctx.artifacts.save(`a11y-p${index}-${taken}.jpg`, buf));
            taken++;
          }
        }
      }
      await page.evaluate(() => window.scrollTo(0, 0));
    }

    // 3. media and motion facts
    audit.motion = await motionFacts(page).catch(() => undefined);

    if (deep) {
      // screen-reader transcript
      try {
        const text = (await page.locator('body').ariaSnapshot({ timeout: 15_000 })).slice(0, 300_000);
        home.aria = { file: await ctx.artifacts.save('a11y-screen-reader.txt', text), summary: summarizeAriaSnapshot(text) };
      } catch (e) { ctx.log(`A11Y aria snapshot: ${(e as Error).message}`); }

      // reduced-motion preference
      if (audit.motion && audit.motion.infiniteAnimations > 0) {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.waitForTimeout(300);
        home.reducedMotion = { before: audit.motion.infiniteAnimations, after: await runningInfiniteAnimations(page).catch(() => audit.motion!.infiniteAnimations) };
        await page.emulateMedia({ reducedMotion: 'no-preference' });
      }

      // pop-ups open on load
      for (const d of await openDialogs(page).catch(() => [])) {
        home.dialogsAtLoad.push({ url, selector: d.selector, detail: `A pop-up was open when the page loaded: "${d.text}"` });
      }
    }

    // 4. keyboard walk (first WALK_PAGES pages)
    if (index < WALK_PAGES && timeLeft() > 70_000) {
      audit.walk = await keyboardWalk(ctx, page, url, deep ? 40 : 25, deep, index);
    }

    if (deep) {
      // simulations (viewport screenshots at the top of the page)
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.mouse.move(0, 0);
      for (const [name, matrix] of Object.entries(CVD_FILTERS)) {
        if (timeLeft() < 50_000) break;
        try {
          await applyPageFilter(page, { matrix });
          home.cvd.push({ name, file: await ctx.artifacts.save(`a11y-cvd-${name}.jpg`, await jpeg(page)) });
        } catch (e) { ctx.log(`A11Y cvd ${name}: ${(e as Error).message}`); }
      }
      try {
        await applyPageFilter(page, { css: 'blur(2px)' });
        home.blur = await ctx.artifacts.save('a11y-low-vision-blur.jpg', await jpeg(page));
      } catch { /* ignore */ }
      await applyPageFilter(page, null).catch(() => {});

      // menus / toggles: Enter opens, Esc closes, focus returns
      if (timeLeft() > 50_000) home.toggles = await testToggles(page, url).catch(() => []);
    }

    // 5. text spacing (mutates the page, so last)
    if (index < SPACING_PAGES && timeLeft() > 45_000) {
      audit.spacing = await textSpacingClips(page).catch(() => undefined);
    }
  } catch (e) {
    audit.error = audit.error ?? (e as Error).message;
    ctx.log(`A11Y page ${url}: ${(e as Error).stack ?? e}`);
  } finally {
    await opened?.context.close().catch(() => {});
  }
  return audit;
}

async function keyboardWalk(ctx: ScanContext, page: Page, url: string, maxSteps: number, drawMap: boolean, index: number): Promise<Walk> {
  await page.evaluate(() => { window.scrollTo(0, 0); (document.activeElement as HTMLElement | null)?.blur?.(); });
  const focusable = await snapshotFocusables(page).catch(() => 0);
  const steps: FocusStep[] = [];
  const startUrl = page.url();
  let hiddenShots = 0;
  for (let i = 0; i < maxSteps; i++) {
    await page.keyboard.press('Tab');
    await page.waitForTimeout(60);
    if (page.url() !== startUrl) break;
    const f = await focusFacts(page).catch(() => null);
    if (!f) { if (i > 2) break; continue; }
    if (f.samples && f.covered >= f.samples && hiddenShots < 2) {
      hiddenShots++;
      f.screenshot = await jpeg(page).then((b) => ctx.artifacts.save(`a11y-focus-hidden-${index}-${hiddenShots}.jpg`, b)).catch(() => undefined);
    }
    steps.push(f);
    if (steps.length > 2 && f.selector === steps[0].selector) break; // wrapped round
  }
  const walk: Walk = { url, focusable, steps };
  if (drawMap) {
    const stops = uniqueStops(steps).filter((s) => s.visible && s.rect.w > 0);
    if (stops.length) {
      try {
        await page.evaluate(() => window.scrollTo(0, 0));
        await drawTabMap(page, stops);
        const dims = await page.evaluate(() => ({ w: window.innerWidth, h: document.documentElement.scrollHeight }));
        const maxY = Math.max(...stops.map((s) => s.pageY + s.rect.h));
        const height = Math.max(400, Math.min(dims.h, maxY + 200, 6000));
        walk.tabMap = await ctx.artifacts.save(`a11y-tab-order-${index}.jpg`, await jpeg(page, true, { x: 0, y: 0, width: dims.w, height }));
        await removeTabMap(page);
      } catch (e) { ctx.log(`A11Y tab map: ${(e as Error).message}`); }
    }
  }
  return walk;
}

async function testToggles(page: Page, url: string): Promise<Evidence[]> {
  const out: Evidence[] = [];
  const startUrl = page.url();
  for (const sel of await toggleCandidates(page)) {
    try {
      await page.locator(sel).first().focus({ timeout: 2000 });
      await page.keyboard.press('Enter');
      await page.waitForTimeout(400);
      if (page.url() !== startUrl) { out.push({ url, selector: sel, detail: 'Pressing Enter on this control opened another page.' }); break; }
      const opened = await toggleState(page, sel);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      const closed = await toggleState(page, sel);
      const opens = opened.expanded === 'true';
      const parts = [
        opens ? 'Enter opened it' : "Enter didn't report it as open (aria-expanded stayed false)",
        opens ? (closed.expanded === 'false' ? 'Esc closed it' : "Esc didn't close it") : '',
        opens && closed.expanded === 'false' ? (closed.focused ? 'focus came back to it' : "focus didn't come back to it") : '',
      ].filter(Boolean);
      out.push({ url, selector: sel, detail: `Menu / toggle: ${parts.join(', ')}.` });
      if (closed.expanded === 'true') { // leave the page as we found it
        await page.locator(sel).first().click({ timeout: 2000 }).catch(() => {});
      }
    } catch { /* control went away */ }
  }
  return out;
}

async function reflowAudit(ctx: ScanContext, url: string, index: number): Promise<ReflowAudit> {
  const { page, context } = await openPage(ctx, url, { width: 320, height: 640 });
  try {
    const f = await reflowFacts(page);
    const screenshot = await ctx.artifacts.save(`a11y-reflow-320-p${index}.jpg`, await jpeg(page));
    return { url, ...f, screenshot };
  } finally {
    await context.close().catch(() => {});
  }
}

async function zoomAudit(ctx: ScanContext, url: string): Promise<HomeExtras['zoom']> {
  // a 640 px wide window lays the page out exactly like 200% zoom on a 1280 px screen
  const { page, context } = await openPage(ctx, url, { width: 640, height: 450 });
  try {
    const f = await reflowFacts(page);
    const file = await ctx.artifacts.save('a11y-low-vision-zoom-200.jpg', await jpeg(page));
    return { file, scrollWidth: f.scrollWidth, innerWidth: f.innerWidth };
  } finally {
    await context.close().catch(() => {});
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${label} timed out`)), ms))]);
}

// ───────────────────────── results ─────────────────────────

function buildResults(
  ctx: ScanContext, pages: PageSnapshot[], audits: PageAudit[], statics: StaticFacts[], reflowSlots: (ReflowAudit | null)[],
  home: HomeExtras, shots: Map<string, string>,
): CheckResult[] {
  const reflow = reflowSlots.filter((r): r is ReflowAudit => !!r);
  const reflowFailed = reflowSlots.flatMap((r, i) => (r ? [] : [audits[i]?.url ?? pages[i]?.finalUrl]).filter((u): u is string => !!u));
  const axePages = audits.filter((a) => a.axe).map((a) => a.axe!) as AxePageResult[];
  const groups = groupViolations(axePages);
  const out: CheckResult[] = [];
  const homeUrl = audits[0]?.url ?? ctx.startUrl;
  const nPages = axePages.length;

  const ev = (gs: GroupedRule[], max = 20): Evidence[] => {
    const list: Evidence[] = [];
    for (const g of gs) {
      for (const n of g.examples.slice(0, 4)) {
        if (list.length >= max) break;
        const sel = n.target.join(' ');
        const detail = n.contrast
          ? `Contrast ${n.contrast.ratio}:1, needs ${String(n.contrast.expected).replace(/:1$/, '')}:1 (text ${n.contrast.fg} on ${n.contrast.bg})`
          : `${cap(PLAIN_RULE[g.id] ?? g.help)}${n.summary ? ` — ${n.summary}` : ''}`;
        list.push({ url: n.url, detail: clip(detail, 240), selector: sel, snippet: n.html, screenshot: shots.get(`${n.url}|${sel}`) });
      }
    }
    return list;
  };
  const ruleData = (gs: GroupedRule[]) => gs.map((g) => ({ rule: g.id, impact: g.impact, elements: g.nodeCount, pages: g.pages.length, help: g.help, helpUrl: g.helpUrl }));
  const forCheck = (id: string) => groups.filter((g) => g.check === id);
  const elements = (gs: GroupedRule[]) => gs.reduce((n, g) => n + g.nodeCount, 0);
  const pagesOf = (gs: GroupedRule[]) => new Set(gs.flatMap((g) => g.pages)).size;

  // ── A11Y-01 summary
  if (!nPages) {
    out.push(result01Error(audits));
  } else {
    const wcag = groups.filter((g) => g.wcag);
    const bp = groups.filter((g) => !g.wcag);
    const byImpact = countByImpact(wcag);
    const serious = byImpact.critical + byImpact.serious;
    const data = { pagesScanned: nPages, byImpact, rules: ruleData(wcag), bestPractice: ruleData(bp), failedPages: audits.filter((a) => !a.axe).map((a) => a.url) };
    if (!wcag.length) {
      out.push(bp.length
        ? warn('A11Y-01', `No WCAG problems found automatically on ${plural(nPages, 'page')}; ${plural(elements(bp), 'best-practice issue')} to tidy up.`, ev(bp, 10), data)
        : pass('A11Y-01', `The automatic scan found no accessibility problems on ${plural(nPages, 'page')}.`, undefined, data));
    } else {
      const msg = `The automatic scan found ${plural(elements(wcag), 'problem')} of ${plural(wcag.length, 'kind')} on ${plural(pagesOf(wcag), 'page')}${serious ? `; ${serious} ${serious === 1 ? 'is' : 'are'} serious` : ''}.`;
      out.push((serious ? fail : warn)('A11Y-01', msg, ev(wcag, 25), data));
    }
  }

  // helper for plain axe-mapped checks
  const axeCheck = (id: string, words: { bad: (n: number, p: number) => string; good: string; none?: string }) => {
    if (!nPages) return out.push(notRun(id, "The automatic scan couldn't run on any page."));
    const gs = forCheck(id);
    const rules = rulesForCheck(id);
    const review = incompleteCount(axePages, rules);
    const data = { rules: ruleData(gs), needsReview: review, pagesScanned: nPages };
    if (gs.length) {
      const st = statusForGroups(gs);
      return out.push((st === 'fail' ? fail : warn)(id, words.bad(elements(gs), pagesOf(gs)), ev(gs), data));
    }
    if (words.none && !ruleApplied(axePages, rules)) return out.push(na(id, words.none));
    return out.push(pass(id, words.good + (review ? ` (${plural(review, 'item')} the tool couldn't decide — worth a quick look)` : ''), undefined, data));
  };

  axeCheck('A11Y-02', {
    bad: (n, p) => `Some text is too light to read: ${plural(n, 'place')} on ${plural(p, 'page')}.`,
    good: 'Text is dark enough to read on the pages checked.',
  });
  axeCheck('A11Y-03', {
    bad: (n, p) => `${plural(n, 'image or icon button', 'images or icon buttons')} on ${plural(p, 'page')} ${n === 1 ? 'has' : 'have'} no description for blind visitors.`,
    good: 'Images and icon buttons are described.',
    none: 'No images or icon buttons on the pages checked.',
  });
  axeCheck('A11Y-04', {
    bad: (n, p) => `${plural(n, 'form field')} on ${plural(p, 'page')} ${n === 1 ? "doesn't" : "don't"} say what ${n === 1 ? 'it is' : 'they are'} for.`,
    good: 'Every form field has a label.',
    none: 'No form fields on the pages checked.',
  });

  // ── A11Y-05 landmarks
  {
    const gs = forCheck('A11Y-05');
    const noMain = statics.filter((s) => s.landmarks.main === 0);
    const manyMain = statics.filter((s) => s.landmarks.main > 1);
    const evd: Evidence[] = [
      ...noMain.map((s) => ({ url: s.url, detail: 'No main content area (<main>) on this page.' })),
      ...manyMain.map((s) => ({ url: s.url, detail: `${s.landmarks.main} main content areas on this page (there should be one).` })),
      ...ev(gs, 15),
    ];
    const data = { landmarks: statics.map((s) => ({ url: s.url, ...s.landmarks })), rules: ruleData(gs) };
    const badN = noMain.length + manyMain.length;
    if (badN) out.push(fail('A11Y-05', `${plural(badN, 'page')} ${badN === 1 ? "doesn't" : "don't"} mark up the main content area properly.`, evd, data));
    else if (gs.length) out.push(warn('A11Y-05', `Some content sits outside the marked-up page areas (menu, main content, footer) on ${plural(pagesOf(gs), 'page')}.`, evd, data));
    else out.push(pass('A11Y-05', 'Page areas (header, menu, main content, footer) are marked up.', undefined, data));
  }

  // ── A11Y-06 skip link
  {
    const gs = forCheck('A11Y-06');
    const first = audits[0]?.walk?.steps[0];
    const skipText = first ? /skip|jump|zum inhalt|springen|main content/i.test(first.text) : false;
    const evd: Evidence[] = [...ev(gs, 10)];
    if (first) evd.unshift({ url: homeUrl, selector: first.selector, detail: `First thing the Tab key reaches: ${first.tag} "${first.text || '(no text)'}"${first.href ? ` → ${first.href}` : ''}` });
    const data = { firstFocus: first ? { tag: first.tag, text: first.text, href: first.href, target: first.skipTarget } : null, rules: ruleData(gs) };
    if (gs.length) out.push(fail('A11Y-06', 'Keyboard users have no way to skip straight to the main content.', evd, data));
    else if (!first) out.push(manual('A11Y-06', "Couldn't test with the keyboard; check that the first Tab press shows a \"Skip to content\" link.", evd));
    else if (first.skipTarget?.exists && (first.skipTarget.isMain || skipText)) out.push(pass('A11Y-06', 'The first Tab press reaches a "skip to content" link that works.', evd, data));
    else if (first.skipTarget && !first.skipTarget.exists && skipText) out.push(fail('A11Y-06', "The skip link points to a part of the page that doesn't exist.", evd, data));
    else out.push(warn('A11Y-06', 'There is no "skip to content" link as the first thing the keyboard reaches.', evd, data));
  }

  // ── A11Y-07 keyboard reachability (manual, with evidence)
  {
    const walk = audits[0]?.walk;
    if (!walk || !walk.steps.length) out.push(manual('A11Y-07', 'Press Tab repeatedly on the home page: can you reach and use every link and button, always seeing where you are?'));
    else {
      const stops = uniqueStops(walk.steps);
      const trap = findTrap(walk.steps);
      const evd: Evidence[] = [
        { url: walk.url, detail: `Tab reached ${plural(stops.length, 'item')} in the first ${walk.steps.length} presses (the page has about ${walk.focusable} visible focusable items).`, screenshot: walk.tabMap },
        { url: walk.url, detail: `Menu items reached: ${stops.filter((s) => s.inNav).length}; buttons reached: ${stops.filter((s) => s.isButton).length}.` },
      ];
      const hidden = stops.filter((s) => !s.visible || !s.inViewport);
      if (hidden.length) evd.push({ url: walk.url, detail: `${plural(hidden.length, 'item')} took focus while invisible (e.g. a closed menu)`, selector: hidden[0].selector });
      if (trap) evd.push({ url: walk.url, selector: trap.selector, detail: `Focus seemed stuck on "${trap.text || trap.tag}" for several Tab presses — check for a keyboard trap.` });
      out.push(manual('A11Y-07', trap
        ? 'The keyboard may get stuck on the home page; a person should Tab through it to confirm.'
        : `Tab reached ${plural(stops.length, 'item')} on the home page; a person should confirm everything can be used with the keyboard.`, evd));
    }
  }

  // ── A11Y-08 menus and modals (manual, with evidence)
  {
    const evd = [...home.dialogsAtLoad, ...home.toggles];
    out.push(manual('A11Y-08', evd.length
      ? `Tried ${plural(home.toggles.length, 'menu / toggle', 'menus / toggles')} with the keyboard; a person should check the menu, cart drawer and pop-ups open with Enter and close with Esc.`
      : 'With Tab, open the menu, cart drawer and any pop-up: Esc should close them and put you back where you were.', evd));
  }

  // ── A11Y-09 zoom
  {
    const gs = forCheck('A11Y-09');
    const blocking = statics.filter((s) => s.viewportBlock);
    const evd: Evidence[] = blocking.map((s) => ({ url: s.url, detail: `Zoom is turned off (${s.viewportBlock}).`, snippet: `<meta name="viewport" content="${s.viewport}">` }));
    const z = home.zoom;
    const data = { viewport: statics[0]?.viewport ?? null, zoom200: z ? { scrollWidth: z.scrollWidth, width: z.innerWidth } : null };
    if (z?.file) evd.push({ url: homeUrl, detail: 'Home page at 200% zoom.', screenshot: z.file });
    if (blocking.length || gs.length) out.push(fail('A11Y-09', `Visitors can't zoom in on ${plural(Math.max(blocking.length, pagesOf(gs)), 'page')} (zoom is turned off).`, [...evd, ...ev(gs, 5)], data));
    else if (z && z.scrollWidth > z.innerWidth + 2) out.push(warn('A11Y-09', 'At 200% zoom the home page scrolls sideways.', evd, data));
    else out.push(pass('A11Y-09', 'Visitors can zoom in, and the layout holds at 200%.', evd, data));
  }

  {
    const dupes = statics.flatMap((s) => s.duplicateReferencedIds.map((id) => ({ id, url: s.url })));
    if (dupes.length && !forCheck('A11Y-10').length) {
      out.push(warn('A11Y-10', `${plural(dupes.length, 'ID')} used by labels or ARIA ${dupes.length === 1 ? 'appears' : 'appear'} more than once, which can confuse screen readers.`,
        dupes.slice(0, 15).map((d) => ({ url: d.url, detail: `id="${d.id}" is used more than once and is referenced by a label / ARIA attribute.`, selector: `#${d.id}` })), { duplicateReferencedIds: dupes.length }));
    } else {
      axeCheck('A11Y-10', {
        bad: (n, p) => `${plural(n, 'code error')} (duplicate IDs or wrong ARIA) on ${plural(p, 'page')} can confuse screen readers.`,
        good: 'No duplicate IDs or invalid ARIA found.',
      });
    }
  }

  // ── A11Y-11 link text
  {
    const gs = forCheck('A11Y-11');
    const vague = statics.flatMap((s) => s.vagueLinks.map((l) => ({ ...l, url: s.url })));
    const vagueEv: Evidence[] = vague.slice(0, 15).map((l) => ({ url: l.url, detail: `Link just says "${l.text}"`, snippet: l.href }));
    const data = { emptyLinks: elements(gs), vagueLinks: vague.length, examples: [...new Set(vague.map((v) => v.text.toLowerCase()))].slice(0, 10) };
    if (gs.length) out.push((statusForGroups(gs) === 'fail' ? fail : warn)('A11Y-11', `${plural(elements(gs), 'link')} ${elements(gs) === 1 ? 'has' : 'have'} no text a screen reader can read${vague.length ? `, and ${vague.length} just say things like "read more"` : ''}.`, [...ev(gs, 10), ...vagueEv], data));
    else if (vague.length) out.push(warn('A11Y-11', `${plural(vague.length, 'link')} just ${vague.length === 1 ? 'says' : 'say'} things like "click here" or "read more" instead of where ${vague.length === 1 ? 'it goes' : 'they go'}.`, vagueEv, data));
    else out.push(pass('A11Y-11', 'Links say where they go.', undefined, data));
  }

  // ── A11Y-12 media
  {
    const live = audits.flatMap((a) => (a.motion?.media ?? []).map((m) => ({ ...m, url: a.url })));
    const embeds = statics.flatMap((s) => s.mediaEmbeds.filter((m) => m.kind === 'iframe').map((m) => ({ ...m, url: s.url })));
    const gs = forCheck('A11Y-12');
    const evd: Evidence[] = [
      ...live.map((m) => ({ url: m.url, selector: m.selector, detail: `${cap(m.kind)}: ${m.controls ? 'has controls' : 'no controls'}, ${m.captions ? 'captions track' : 'no captions track'}${m.autoplay ? `, plays by itself${m.muted ? ' (muted)' : ' with sound'}` : ''}.` })),
      ...embeds.map((m) => ({ url: m.url, detail: `Embedded video player (${hostOf(m.src)}) — check captions in the player.`, snippet: m.src })),
      ...ev(gs, 5),
    ];
    if (!live.length && !embeds.length) out.push(na('A11Y-12', 'No video or audio on the pages checked.'));
    else out.push(manual('A11Y-12', `${plural(live.length + embeds.length, 'video / audio player', 'video / audio players')} found; play each one and check for captions and a pause button.`, evd));
  }

  // ── A11Y-13 motion
  {
    const carousels = audits.flatMap((a) => (a.motion?.carousels ?? []).map((c) => ({ ...c, url: a.url })));
    const anims = audits.reduce((n, a) => n + (a.motion?.infiniteAnimations ?? 0), 0);
    const reducedRules = audits.reduce((n, a) => n + (a.motion?.reducedMotionRules ?? 0), 0);
    const marquee = statics.reduce((n, s) => n + s.marquee, 0);
    const gifs = audits.reduce((n, a) => n + (a.motion?.gifs ?? 0), 0);
    const evd: Evidence[] = carousels.slice(0, 8).map((c) => ({ url: c.url, selector: c.selector, detail: `Carousel / slider${c.hasPause ? ' with a pause button' : ' — no pause button found'}.` }));
    if (anims) evd.push({ url: homeUrl, detail: `${plural(anims, 'endless animation')} running${home.reducedMotion ? `; with "reduce motion" switched on, ${home.reducedMotion.after} still run on the home page` : ''}.` });
    if (marquee) evd.push({ url: homeUrl, detail: `${plural(marquee, 'scrolling <marquee> element')}.` });
    if (gifs) evd.push({ url: homeUrl, detail: `${plural(gifs, 'animated image (GIF)', 'animated images (GIFs)')} — check none loop for more than 5 seconds.` });
    evd.push({ url: homeUrl, detail: reducedRules ? `The site's CSS has ${plural(reducedRules, '"reduce motion" rule')}.` : 'No "prefers-reduced-motion" rules found in the CSS we could read.' });
    const data = { carousels: carousels.length, endlessAnimations: anims, reducedMotionRules: reducedRules, reducedMotion: home.reducedMotion ?? null, marquee, gifs };
    if (!carousels.length && !anims && !marquee && !gifs) out.push(na('A11Y-13', 'No carousels or moving content found on the pages checked.'));
    else {
      const what = [carousels.length && plural(carousels.length, 'carousel'), anims && plural(anims, 'animation'), marquee && 'scrolling text', gifs && plural(gifs, 'GIF')].filter(Boolean).join(', ');
      out.push({ ...manual('A11Y-13', `Moving content found (${what}); check each can be paused or stopped.`, evd), data });
    }
  }

  // ── A11Y-14 screen reader pass
  out.push(manual('A11Y-14', 'A trained tester should listen to the home page, a product / service page and a form with VoiceOver or NVDA.',
    home.aria ? [{ url: homeUrl, detail: 'What a screen reader reads on the home page (text file) — a starting point for the listening test.', snippet: home.aria.file }] : undefined));

  // ── A11Y-15 accessibility statement
  {
    const links = statics.flatMap((s) => s.statementLinks.map((l) => ({ ...l, url: s.url })));
    const unique = [...new Map(links.map((l) => [l.href, l])).values()];
    if (unique.length) out.push(pass('A11Y-15', 'The site links to an accessibility statement.', unique.slice(0, 3).map((l) => ({ url: l.url, detail: `"${l.text}"`, snippet: l.href }))));
    else out.push(manual('A11Y-15', 'No link to an accessibility statement found; check whether the site has one (expected for EU stores under the EAA).'));
  }

  // ── A11Y-16 reflow at 320 px
  if (!reflow.length) out.push(notRun('A11Y-16', "Couldn't load the pages at 320 px wide in time."));
  else {
    const failing = reflow.filter((r) => reflowVerdict(r) === 'fail');
    const cutOnly = reflow.filter((r) => reflowVerdict(r) === 'warn');
    const evd: Evidence[] = reflow.flatMap((r) => [
      { url: r.url, detail: reflowVerdict(r) === 'fail' ? `Page is ${r.scrollWidth}px wide on a 320px screen — scrolls sideways.` : reflowVerdict(r) === 'warn' ? `${plural(r.cut.length, 'item')} cut off at the edge of a 320px screen.` : 'Fits a 320px screen.', screenshot: r.screenshot },
      ...r.cut.slice(0, 3).map((c) => ({ url: r.url, selector: c.selector, detail: `Cut off: "${c.text}" (reaches ${c.right}px)` })),
    ]);
    for (const url of reflowFailed) evd.push({ url, detail: "Couldn't load this page at 320 px wide, so it wasn't checked." });
    const data = { pages: reflow.map((r) => ({ url: r.url, scrollWidth: r.scrollWidth, width: r.innerWidth, cut: r.cut.length })) };
    if (failing.length) out.push(fail('A11Y-16', `${plural(failing.length, 'page')} ${failing.length === 1 ? 'scrolls' : 'scroll'} sideways on a very narrow screen (320 px).`, evd, data));
    else if (cutOnly.length) out.push(warn('A11Y-16', `Some content is cut off on a very narrow screen (320 px) on ${plural(cutOnly.length, 'page')}.`, evd, data));
    else out.push(pass('A11Y-16', `${plural(reflow.length, 'page')} ${reflow.length === 1 ? 'fits' : 'fit'} a very narrow screen (320 px) without sideways scrolling.`, evd, data));
  }

  // ── A11Y-17 text spacing
  {
    const done = audits.filter((a) => a.spacing);
    if (!done.length) out.push(notRun('A11Y-17', "Couldn't run the text-spacing test in time."));
    else {
      const clipped = done.flatMap((a) => a.spacing!.clipped.map((c) => ({ ...c, url: a.url })));
      const evd = clipped.slice(0, 15).map((c) => ({ url: c.url, selector: c.selector, detail: `Text gets cut off: "${c.text}"` }));
      const data = { pages: done.map((a) => ({ url: a.url, checked: a.spacing!.checked, clipped: a.spacing!.clipped.length })) };
      if (clipped.length) out.push(warn('A11Y-17', `With wider text spacing, ${plural(clipped.length, 'piece')} of text ${clipped.length === 1 ? 'gets' : 'get'} cut off on ${plural(new Set(clipped.map((c) => c.url)).size, 'page')}.`, evd, data));
      else out.push(pass('A11Y-17', `Text still fits when spacing is increased (${plural(done.length, 'page')} checked).`, undefined, data));
    }
  }

  // ── A11Y-18 focus not obscured / A11Y-19 focus visible
  {
    const walks = audits.filter((a) => a.walk?.steps.length).map((a) => a.walk!);
    if (!walks.length) {
      out.push(notRun('A11Y-18', "Couldn't move through the page with the keyboard."));
      out.push(notRun('A11Y-19', "Couldn't move through the page with the keyboard."));
    } else {
      const stops = walks.flatMap((w) => uniqueStops(w.steps).map((s) => ({ ...s, url: w.url })));
      const measured = stops.filter((s) => s.visible && s.inViewport && s.samples > 0);
      const hidden = measured.filter((s) => obscuredVerdict(s.covered, s.samples) === 'hidden');
      const partly = measured.filter((s) => obscuredVerdict(s.covered, s.samples) === 'partly');
      const invisible = stops.filter((s) => !s.visible || !s.inViewport);
      const by = (s: FocusStep) => (s.coveredByText ? `"${s.coveredByText}"` : 'a sticky bar');
      const ev18: Evidence[] = [
        ...hidden.slice(0, 8).map((s) => ({ url: s.url, selector: s.selector, detail: `"${s.text || s.tag}" is completely hidden behind ${by(s)} when it has focus.`, snippet: s.coveredBy, screenshot: s.screenshot })),
        ...partly.slice(0, 6).map((s) => ({ url: s.url, selector: s.selector, detail: `"${s.text || s.tag}" is partly covered by ${by(s)} when it has focus.`, snippet: s.coveredBy })),
        ...invisible.slice(0, 4).map((s) => ({ url: s.url, selector: s.selector, detail: `Focus moved to "${s.text || s.tag}", which can't be seen (hidden or off-screen).` })),
      ];
      const d18 = { stops: stops.length, hidden: hidden.length, partly: partly.length, invisible: invisible.length };
      if (hidden.length) out.push(fail('A11Y-18', `${plural(hidden.length, 'item')} ${hidden.length === 1 ? 'is' : 'are'} completely hidden by a sticky bar or pop-up while selected with the keyboard.`, ev18, d18));
      else if (partly.length || invisible.length) out.push(warn('A11Y-18', partly.length ? `${plural(partly.length, 'item')} ${partly.length === 1 ? 'is' : 'are'} partly covered by a sticky bar while selected with the keyboard.` : `The keyboard reaches ${plural(invisible.length, 'item')} you can't see.`, ev18, d18));
      else out.push(pass('A11Y-18', `Nothing covered the selected item in ${plural(measured.length, 'keyboard stop')}.`, undefined, d18));

      const judged = measured.filter((s) => s.before).map((s) => ({ s, v: focusIndicator(s.before!, s.after, s.bg) }));
      const none = judged.filter((j) => j.v.verdict === 'none');
      const weak = judged.filter((j) => j.v.verdict === 'weak');
      const ev19: Evidence[] = [
        ...none.slice(0, 10).map(({ s }) => ({ url: s.url, selector: s.selector, detail: `No visible change when "${s.text || s.tag}" gets keyboard focus.` })),
        ...weak.slice(0, 6).map(({ s, v }) => ({ url: s.url, selector: s.selector, detail: `Hard to see when "${s.text || s.tag}" has focus (${v.how}).` })),
      ];
      const d19 = { judged: judged.length, none: none.length, weak: weak.length, examples: judged.slice(0, 10).map(({ s, v }) => ({ selector: s.selector, how: v.how, verdict: v.verdict })) };
      if (!judged.length) out.push(manual('A11Y-19', 'Tab through the page and check you can always see which item is selected.'));
      else if (none.length) out.push(fail('A11Y-19', `${plural(none.length, 'item')} show${none.length === 1 ? 's' : ''} no sign of being selected when using the keyboard (of ${judged.length} checked).`, ev19, d19));
      else if (weak.length) out.push(warn('A11Y-19', `${plural(weak.length, 'item')} ${weak.length === 1 ? 'has' : 'have'} a focus highlight that is hard to see (of ${judged.length} checked).`, ev19, d19));
      else out.push(pass('A11Y-19', `Every item checked (${judged.length}) shows a clear highlight when selected with the keyboard.`, undefined, d19));
    }
  }

  // ── A11Y-20 tab order map
  {
    const walk = audits[0]?.walk;
    if (walk?.tabMap) {
      const stops = uniqueStops(walk.steps);
      out.push({
        ...manual('A11Y-20', 'Look at the numbered screenshot: do the numbers go top to bottom, left to right, without jumping around?', [{ url: walk.url, detail: `Keyboard order of the first ${stops.length} items on the home page.`, screenshot: walk.tabMap }]),
        data: { order: stops.map((s, i) => ({ n: i + 1, text: s.text, selector: s.selector, x: s.pageX, y: s.pageY })) },
      });
    } else out.push(manual('A11Y-20', 'Press Tab through the home page: does the selection move top to bottom, left to right, without jumping around?'));
  }

  axeCheck('A11Y-21', {
    bad: (n, p) => `${plural(n, 'link')} inside text ${n === 1 ? 'is' : 'are'} only shown by colour (no underline) on ${plural(p, 'page')}.`,
    good: 'Links inside text stand out by more than colour.',
  });

  // ── A11Y-22 status messages
  {
    const live = statics.reduce((n, s) => n + s.liveRegions, 0);
    out.push(manual('A11Y-22', live
      ? `${plural(live, 'announcement area')} found (aria-live / role="status"); check that "Added to cart" or "Form sent" is read out by a screen reader.`
      : 'No announcement areas (aria-live / role="status") found; check that "Added to cart" or "Form sent" messages are read out by a screen reader.',
    statics.filter((s) => s.liveRegions).map((s) => ({ url: s.url, detail: `${plural(s.liveRegions, 'announcement area')} on this page.` }))));
  }

  // ── A11Y-23 hover / pop-up content
  {
    const tips = statics.reduce((n, s) => n + s.tooltips, 0);
    const pops = statics.reduce((n, s) => n + s.popupTriggers, 0);
    out.push(manual('A11Y-23', 'Hover over menus and hints: they should stay open while you move onto them and close with Esc.',
      [{ url: homeUrl, detail: `${plural(pops, 'menu / pop-up control', 'menus / pop-up controls')} and ${plural(tips, 'hover hint')} found on the pages checked.` }]));
  }

  axeCheck('A11Y-24', {
    bad: () => 'The layout is locked to one orientation (portrait or landscape).',
    good: 'The layout works in both portrait and landscape (no orientation lock found).',
  });

  // ── A11Y-25 tables and iframes
  {
    const gs = forCheck('A11Y-25');
    const tables = statics.flatMap((s) => s.tablesWithoutHeaders.map((t) => ({ ...t, url: s.url })));
    const evd = [...ev(gs, 10), ...tables.slice(0, 6).map((t) => ({ url: t.url, detail: `Table of ${t.rows} rows × ${t.cols} columns has no header cells.`, snippet: t.snippet }))];
    const data = { rules: ruleData(gs), tablesWithoutHeaders: tables.length };
    const anyTableOrFrame = pages.some((p) => /<(table|iframe)\b/i.test(p.html));
    if (gs.length) out.push((statusForGroups(gs) === 'fail' ? fail : warn)('A11Y-25', `${plural(elements(gs), 'table or embedded frame', 'tables or embedded frames')} ${elements(gs) === 1 ? 'is' : 'are'} not labelled for screen readers.`, evd, data));
    else if (tables.length) out.push(warn('A11Y-25', `${plural(tables.length, 'data table')} ${tables.length === 1 ? 'has' : 'have'} no header cells.`, evd, data));
    else if (!anyTableOrFrame && !ruleApplied(axePages, rulesForCheck('A11Y-25'))) out.push(na('A11Y-25', 'No tables or embedded frames on the pages checked.'));
    else out.push(pass('A11Y-25', 'Tables and embedded frames are labelled.', undefined, data));
  }

  // ── A11Y-26 accessible login
  {
    const pw = statics.flatMap((s) => s.passwordFields.map((p) => ({ ...p, url: s.url })));
    const caps = [...new Set(statics.flatMap((s) => s.captchas))];
    const logins = [...new Map(statics.flatMap((s) => s.loginLinks).map((l) => [l.href, l])).values()];
    const evd: Evidence[] = [
      ...pw.map((p) => {
        const issues = [p.blocksPaste && 'blocks pasting', p.autocomplete === 'off' && 'turns off password managers (autocomplete="off")'].filter(Boolean);
        return { url: p.url, detail: `Password field "${p.name}" ${issues.length ? issues.join(' and ') : 'allows paste and password managers'}.` };
      }),
      ...caps.map((c) => ({ url: homeUrl, detail: `Captcha in use: ${c} — check there's an option that isn't a puzzle.` })),
      ...logins.slice(0, 2).map((l) => ({ url: homeUrl, detail: `Login page: "${l.text}"`, snippet: l.href })),
    ];
    const msg = pw.some((p) => p.blocksPaste || p.autocomplete === 'off')
      ? 'A password field blocks paste or password managers; a person should check logging in is easy.'
      : pw.length || caps.length
        ? 'Check that logging in needs no puzzle without an alternative, and that password managers work.'
        : 'No login form on the pages checked; if the site has one, check it needs no puzzle and allows password managers.';
    out.push(manual('A11Y-26', msg, evd));
  }

  // ── A11Y-27 consistent help
  {
    const h = consistentHelp(statics.map((s) => ({ url: s.url, helpLinks: s.helpLinks })));
    const evd: Evidence[] = statics.map((s) => {
      const l = s.helpLinks.find((x) => x.region !== 'main' && x.region !== 'body') ?? s.helpLinks[0];
      return { url: s.url, detail: l ? `Help / contact link "${l.text}" in the ${l.region}.` : 'No help or contact link on this page.' };
    });
    if (statics.length < 2) out.push(manual('A11Y-27', 'Only one page checked; check the contact / help link is in the same place on every page.', evd));
    else if (!h.pagesWithHelp) out.push(manual('A11Y-27', 'No help or contact link found on the pages checked; check the site offers one in the same place on every page.', evd));
    else out.push({ ...manual('A11Y-27', h.consistent
      ? `The help / contact link is in the same place on all ${h.pages} pages checked; a person should confirm.`
      : `The help / contact link isn't in the same place on ${plural(h.differing.length, 'page')}; a person should check.`, evd), data: h });
  }

  // ── A11Y-28 auto-playing audio, flashing
  {
    const liveAudible = audits.flatMap((a) => (a.motion?.media ?? []).filter((m) => m.autoplay && !m.muted).map((m) => ({ ...m, url: a.url })));
    const staticAudible = statics.flatMap((s) => audibleAutoplay(s).filter((m) => m.kind === 'iframe').map((m) => ({ ...m, url: s.url })));
    const blink = statics.reduce((n, s) => n + s.blink + s.marquee, 0);
    const gs = forCheck('A11Y-28');
    const evd: Evidence[] = [
      ...liveAudible.map((m) => ({ url: m.url, selector: m.selector, detail: `${cap(m.kind)} starts playing by itself with sound.` })),
      ...staticAudible.map((m) => ({ url: m.url, detail: `Embedded video set to autoplay with sound (${hostOf(m.src)}).`, snippet: m.src })),
      ...(blink ? [{ url: homeUrl, detail: `${plural(blink, 'blinking or scrolling element')} (<blink> / <marquee>).` }] : []),
      ...ev(gs, 5),
    ];
    if (liveAudible.length || staticAudible.length || gs.some((g) => g.id === 'no-autoplay-audio')) out.push(fail('A11Y-28', 'Sound starts playing by itself on the site.', evd));
    else if (blink) out.push(warn('A11Y-28', 'Something blinks or scrolls by itself; a person should check nothing flashes more than 3 times a second.', evd));
    else out.push(manual('A11Y-28', 'No sound starts by itself on the pages checked; a person should check nothing flashes more than 3 times a second.', evd));
  }

  // ── A11Y-29 PDFs
  {
    const pdfs = [...new Map(statics.flatMap((s) => s.pdfLinks.map((p) => ({ ...p, url: s.url }))).map((p) => [p.href, p])).values()];
    if (!pdfs.length) out.push(na('A11Y-29', 'No PDF documents linked from the pages checked.'));
    else out.push({ ...manual('A11Y-29', `${plural(pdfs.length, 'PDF')} linked; a developer should check each is tagged, with a title and language.`, pdfs.slice(0, 20).map((p) => ({ url: p.url, detail: `"${p.text || 'PDF'}"`, snippet: p.href }))), data: { pdfs: pdfs.map((p) => p.href) } });
  }

  // ── A11Y-30 overlays
  {
    const sources = [
      ...pages.flatMap((p) => p.requests.map((r) => r.url)),
      ...statics.flatMap((s) => s.scriptSources),
      ...pages.map((p) => p.html.slice(0, 400_000)),
    ];
    const vendors = detectOverlays(sources);
    if (vendors.length) out.push(warn('A11Y-30', `The site uses an accessibility overlay (${vendors.join(', ')}); overlays don't make a site accessible and have been named in US lawsuits.`, vendors.map((v) => ({ url: homeUrl, detail: `${v} widget script found.` })), { vendors }));
    else out.push(pass('A11Y-30', 'No accessibility overlay widget found.'));
  }

  // ── A11Y-31 colour blindness
  if (home.cvd.length) {
    const names: Record<string, string> = { protanopia: 'red-blind (protanopia)', deuteranopia: 'green-blind (deuteranopia)', tritanopia: 'blue-blind (tritanopia)', achromatopsia: 'no colour at all (achromatopsia)' };
    out.push(info('A11Y-31', `How the home page looks to colour-blind visitors (${home.cvd.length} views).`, home.cvd.map((c) => ({ url: homeUrl, detail: `Seen ${names[c.name] ?? c.name}`, screenshot: c.file }))));
  } else out.push(notRun('A11Y-31', "Couldn't take the colour-blindness screenshots."));

  // ── A11Y-32 low vision
  {
    const evd: Evidence[] = [];
    if (home.blur) evd.push({ url: homeUrl, detail: 'Blurred, as seen with low vision.', screenshot: home.blur });
    if (home.zoom?.file) evd.push({ url: homeUrl, detail: 'At 200% zoom.', screenshot: home.zoom.file });
    out.push(evd.length ? info('A11Y-32', 'How the home page looks to low-vision visitors (blurred and at 200% zoom).', evd) : notRun('A11Y-32', "Couldn't take the low-vision screenshots."));
  }

  // ── A11Y-33 what a screen reader hears
  if (home.aria) {
    const s = home.aria.summary;
    const bits = [plural(s.headings, 'heading'), plural(s.links, 'link'), plural(s.buttons, 'button')];
    const problems = [s.unnamedLinks && plural(s.unnamedLinks, 'link'), s.unnamedButtons && plural(s.unnamedButtons, 'button'), s.unnamedImages && plural(s.unnamedImages, 'image')].filter(Boolean);
    out.push(info('A11Y-33', `A screen reader hears ${bits.join(', ')} on the home page${problems.length ? `; ${problems.join(', ')} have no name` : ''}.`,
      [{ url: homeUrl, detail: 'Full text of what a screen reader reads, in order.', snippet: home.aria.file }], { ...s, file: home.aria.file }));
  } else out.push(notRun('A11Y-33', "Couldn't read the page the way a screen reader does."));

  return out;
}

function result01Error(audits: PageAudit[]): CheckResult {
  const why = audits.find((a) => a.error)?.error ?? 'unknown error';
  return { id: 'A11Y-01', status: 'blocked', message: `The automatic accessibility scan couldn't run (${clip(why, 120)}).` };
}

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
function hostOf(u: string): string { try { return new URL(u).hostname; } catch { return u; } }

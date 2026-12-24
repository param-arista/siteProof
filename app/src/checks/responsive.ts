/**
 * Responsive checks RES-01..04.
 *
 * Loads the home page and one more key page (product → category → any other)
 * at 375 (phone, touch), 768, 1280 and 1920 px; saves full-page screenshots
 * (RES-01), looks for sideways scrolling (RES-02) and cut-off content (RES-03).
 * RES-04 reads the viewport meta tag from every rendered page.
 */
import type { Page } from 'playwright';
import { blocked, fail, info, pass, plural, warn } from '../core/result.js';
import type { CheckModule, CheckResult, Evidence, PageSnapshot, ScanContext } from '../core/types.js';
import { measureLayout } from './lib/res-layout.js';
import {
  gradeViewport, horizontalScroll, mergeBySelector, screenshotHeight, viewportFromHtml,
  type LayoutItem, type LayoutReport,
} from './lib/res-rules.js';

const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1 SiteProof/0.1';

export const VIEWPORTS = [
  { name: 'phone', width: 375, height: 812, isMobile: true },
  { name: 'tablet', width: 768, height: 1024, isMobile: false },
  { name: 'laptop', width: 1280, height: 800, isMobile: false },
  { name: 'desktop', width: 1920, height: 1080, isMobile: false },
] as const;

interface Capture {
  url: string;
  label: string;
  width: number;
  vpName: string;
  screenshot?: string;
  layout?: LayoutReport;
  error?: string;
}

/** Why there is nothing to test: an error / bot-challenge page, or no page at all. */
function notLoaded(ctx: ScanContext): string {
  const st = ctx.pages[0]?.status;
  if (st && st >= 400) return `The home page answered with an error (HTTP ${st})${st === 403 || st === 429 ? ' — the site may be blocking automated visits' : ''}`;
  return 'No page loaded';
}

function keyPages(ctx: ScanContext): PageSnapshot[] {
  const ok = ctx.pages.filter((p) => p.status > 0 && p.status < 400);
  const home = ok[0];
  if (!home || home !== ctx.pages[0]) return [];
  const second = ['product', 'category', 'blog', 'other', 'contact'].map((k) => ok.find((p, i) => i > 0 && p.kind === k)).find(Boolean)
    ?? ok.find((p, i) => i > 0 && p.kind !== 'cart' && p.kind !== 'checkout');
  return second ? [home, second] : [home];
}

async function settle(page: Page) {
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  // nudge lazy content, then back to top
  await page.evaluate('window.scrollTo(0, document.body ? document.body.scrollHeight : 0)').catch(() => {});
  await page.waitForTimeout(300);
  await page.evaluate('window.scrollTo(0, 0)').catch(() => {});
  await page.waitForTimeout(200);
}

async function capture(ctx: ScanContext, p: PageSnapshot, pageIdx: number, vp: (typeof VIEWPORTS)[number]): Promise<Capture> {
  const label = pageIdx === 0 ? 'home page' : `${p.kind} page`;
  const out: Capture = { url: p.finalUrl, label, width: vp.width, vpName: vp.name };
  const { page, context } = await ctx.browser.newPage({
    viewport: { width: vp.width, height: vp.height },
    isMobile: vp.isMobile,
    userAgent: vp.isMobile ? MOBILE_UA : undefined,
  });
  try {
    await page.goto(p.finalUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForLoadState('load', { timeout: 12_000 }).catch(() => {});
    await settle(page);
    out.layout = await measureLayout(page, { checkClip: vp.width <= 768 });
    const docHeight = Number(await page.evaluate('Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)').catch(() => vp.height));
    const h = screenshotHeight(docHeight, vp.height);
    const shot = await page.screenshot({
      type: 'jpeg', quality: 65, timeout: 30000,
      ...(h > vp.height ? { fullPage: true, clip: { x: 0, y: 0, width: vp.width, height: h } } : {}),
    });
    out.screenshot = await ctx.artifacts.save(`res-${pageIdx}-${vp.width}.jpg`, shot);
  } catch (e) {
    out.error = (e as Error).message.split('\n')[0].slice(0, 200);
    ctx.log(`Responsive capture ${p.finalUrl} @${vp.width}: ${out.error}`);
  } finally {
    await context.close().catch(() => {});
  }
  return out;
}

const itemEv = (url: string, it: LayoutItem & { widths?: number[] }, what: string): Evidence => ({
  url,
  selector: it.selector,
  detail: `${what}${it.widths ? ` at ${it.widths.sort((a, b) => a - b).map((w) => `${w} px`).join(', ')}` : ''} (${it.overflowPx} px too wide${it.width ? `, element ${it.width} px` : ''})`,
  snippet: it.text || undefined,
});

function res01(caps: Capture[]): CheckResult {
  const shots = caps.filter((c) => c.screenshot);
  if (!shots.length) return blocked('RES-01', 'SiteProof couldn\'t take screenshots of the pages.', caps.filter((c) => c.error).slice(0, 4).map((c) => ({ url: c.url, detail: `${c.width} px: ${c.error}` })));
  const pages = new Set(shots.map((c) => c.url)).size;
  return info('RES-01', `Screenshots of ${plural(pages, 'page')} on phone, tablet, laptop and large desktop screens.`,
    shots.map((c) => ({ url: c.url, detail: `${c.label} at ${c.width} px (${c.vpName})`, screenshot: c.screenshot })),
    { screenshots: shots.map((c) => ({ url: c.url, width: c.width, file: c.screenshot })) });
}

function res02(caps: Capture[]): CheckResult {
  const measured = caps.filter((c) => c.layout);
  if (!measured.length) return blocked('RES-02', 'The pages couldn\'t be loaded at different screen sizes.');
  const bad = measured.map((c) => ({ c, h: horizontalScroll(c.layout!) })).filter((x) => x.h.page || x.h.main);
  const data = {
    widths: measured.map((c) => ({ url: c.url, width: c.width, scrollWidth: c.layout!.docScrollWidth, innerWidth: c.layout!.innerWidth, main: c.layout!.mainScroll })),
  };
  if (!bad.length) return pass('RES-02', 'No sideways scrolling at 375, 768, 1280 or 1920 px.', undefined, data);
  const widths = [...new Set(bad.map((b) => b.c.width))].sort((a, b) => a - b);
  const evidence: Evidence[] = bad.map(({ c, h }) => ({
    url: c.url,
    detail: `${c.label} at ${c.width} px: ${h.page ? `page is ${c.layout!.docScrollWidth} px wide in a ${c.layout!.innerWidth} px window` : `main content area scrolls sideways (${c.layout!.mainScroll!.scrollWidth} px in ${c.layout!.mainScroll!.clientWidth} px)`}`,
    screenshot: c.screenshot,
  }));
  const offenders = mergeBySelector(bad.map(({ c }) => ({ width: c.width, url: c.url, items: c.layout!.offenders }))).slice(0, 8);
  evidence.push(...offenders.map((o) => itemEv(o.url, o, 'Sticks out past the screen edge')));
  const phone = widths.includes(375);
  const msg = `The page scrolls sideways at ${widths.map((w) => `${w} px`).join(', ')}${phone ? ' — on phones visitors have to swipe to see everything' : ''}.`;
  return (phone || widths.includes(768) ? fail : warn)('RES-02', msg, evidence, data);
}

function res03(caps: Capture[]): CheckResult {
  const measured = caps.filter((c) => c.layout && c.width <= 768);
  if (!measured.length) return blocked('RES-03', 'The pages couldn\'t be loaded at phone and tablet sizes.');
  const rows = (pick: (l: LayoutReport) => LayoutItem[]) => mergeBySelector(measured.map((c) => ({ width: c.width, url: c.url, items: pick(c.layout!) })));
  const clipped = rows((l) => l.clipped);
  const tables = rows((l) => l.wideTables);
  const spill = rows((l) => l.textOverflow);
  // body / html with overflow-x hidden hiding wide content = content cut off at the right edge
  const masked = rows((l) => (l.bodyClipsX ? l.offenders : []));
  const evidence: Evidence[] = [
    ...masked.slice(0, 4).map((m) => itemEv(m.url, m, 'Cut off at the right edge (page hides sideways overflow)')),
    ...clipped.slice(0, 6).map((m) => itemEv(m.url, m, 'Text cut off inside its box')),
    ...tables.slice(0, 4).map((m) => itemEv(m.url, m, 'Table wider than the screen with no sideways scroll')),
    ...spill.slice(0, 4).map((m) => itemEv(m.url, m, 'Text runs outside its box')),
  ];
  const data = { clipped: clipped.length, wideTables: tables.length, textOverflow: spill.length, maskedByBody: masked.length };
  const serious = clipped.length + tables.length + masked.length;
  if (!serious && !spill.length) return pass('RES-03', 'Nothing is cut off at phone or tablet sizes.', undefined, data);
  const parts = [
    masked.length ? `${plural(masked.length, 'element')} cut off at the screen edge` : '',
    clipped.length ? `${plural(clipped.length, 'text box', 'text boxes')} cut off` : '',
    tables.length ? `${plural(tables.length, 'table')} too wide for the screen` : '',
    spill.length ? `${plural(spill.length, 'piece')} of text running out of ${spill.length === 1 ? 'its box' : 'their boxes'}` : '',
  ].filter(Boolean);
  const msg = `On small screens: ${parts.join(', ')}.`;
  return (serious ? (masked.length || tables.length ? fail : warn) : warn)('RES-03', msg, evidence, data);
}

function res04(ctx: ScanContext): CheckResult {
  const pages = ctx.pages.filter((p) => p.status > 0 && p.status < 400 && p.html);
  if (!pages.length) return blocked('RES-04', `${notLoaded(ctx)}, so the phone setup couldn't be checked.`);
  const graded = pages.map((p) => ({ p, v: viewportFromHtml(p.html), g: gradeViewport(viewportFromHtml(p.html)) }));
  const bad = graded.filter((x) => x.g.status !== 'pass');
  const data = { pages: graded.map((x) => ({ url: x.p.finalUrl, viewport: x.v.content ?? null, status: x.g.status })) };
  if (!bad.length) return pass('RES-04', `${pages.length === 1 ? 'The page is' : `All ${pages.length} pages are`} set up for phones (width=device-width, initial-scale=1).`, undefined, data);
  const evidence: Evidence[] = bad.map((x) => ({ url: x.p.finalUrl, detail: x.g.problems.join('; '), snippet: x.v.content ? `<meta name="viewport" content="${x.v.content}">` : undefined }));
  const failing = bad.filter((x) => x.g.status === 'fail');
  if (failing.length) {
    const missing = failing.some((x) => !x.v.present);
    return fail('RES-04', missing
      ? `${failing.length === pages.length ? 'The site isn\'t' : `${plural(failing.length, 'page')} ${failing.length === 1 ? 'isn\'t' : 'aren\'t'}`} set up for phones — no viewport tag, so phones show a tiny desktop page.`
      : `${plural(failing.length, 'page')} ${failing.length === 1 ? 'has' : 'have'} a wrong viewport setting, so ${failing.length === 1 ? 'it doesn\'t' : 'they don\'t'} fit phone screens.`, evidence, data);
  }
  const zoomOff = bad.some((x) => x.v.userScalable === false || (x.v.maximumScale !== undefined && x.v.maximumScale < 2));
  return warn('RES-04', zoomOff ? `${plural(bad.length, 'page')} stop${bad.length === 1 ? 's' : ''} visitors from zooming in on phones.` : `${plural(bad.length, 'page')} ${bad.length === 1 ? 'has' : 'have'} an incomplete viewport setting.`, evidence, data);
}

export const responsiveModule: CheckModule = {
  name: 'Responsive',
  covers: ['RES-01', 'RES-02', 'RES-03', 'RES-04'],
  heavy: true,
  timeoutMs: 240_000,
  async run(ctx) {
    const pages = keyPages(ctx);
    const caps: Capture[] = [];
    for (let i = 0; i < pages.length; i++) {
      // two viewports at a time keeps this quick without hammering the site
      for (let j = 0; j < VIEWPORTS.length; j += 2) {
        caps.push(...(await Promise.all(VIEWPORTS.slice(j, j + 2).map((vp) => capture(ctx, pages[i], i, vp)))));
      }
    }
    const out: CheckResult[] = [res04(ctx)];
    if (!pages.length) {
      const why = notLoaded(ctx);
      out.push(blocked('RES-01', `${why}, so no screenshots could be taken.`));
      out.push(blocked('RES-02', `${why}, so sideways scrolling couldn't be checked.`));
      out.push(blocked('RES-03', `${why}, so cut-off content couldn't be checked.`));
      return out;
    }
    out.unshift(res01(caps), res02(caps), res03(caps));
    return out;
  },
};

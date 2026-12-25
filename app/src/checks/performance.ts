/**
 * Performance checks PERF-01..18.
 *
 * Lighthouse (performance category only) runs in a child process on the home
 * page (mobile, plus desktop for the developer view) and on one key store
 * template (PERF-15). One run per page — Lighthouse scores move a few points
 * between runs, so a borderline result is worth re-running. When the scan has
 * Lighthouse switched off, the checks that can be measured from the browser
 * pass (page weight, requests, images, blocking files, third parties, fonts)
 * still run; the lab-metric checks say not_run.
 */
import { chromeBinaryPath } from '../core/browser.js';
import { blocked, fail, info, manual, na, notRun, pass, plural, result, warn } from '../core/result.js';
import type { CheckModule, CheckResult, Evidence, PageSnapshot, ScanContext } from '../core/types.js';
import { runLighthouse, summarizeLhr, type FormFactor, type LhSummary } from './lib/perf-lighthouse.js';
import {
  THRESHOLDS, fmtBytes, fmtMs, fmtSeconds, fontRequests, gradeField, gradeLower, gradeScore, heavyOldImages,
  htmlPerfFacts, magentoStatic, missingPreconnects, parsePsiField, requestTotals, shopifyAppScripts,
  thirdPartyByDomain, worst, wpPluginAssets, type FieldData, type Grade,
} from './lib/perf-rules.js';

const IDS = Array.from({ length: 18 }, (_, i) => `PERF-${String(i + 1).padStart(2, '0')}`);
const LH_OFF = 'The Lighthouse speed test was switched off for this scan, so this wasn\'t measured.';
const RUN_NOTE = 'single Lighthouse run (scores vary a few points between runs)';
const STORE_PLATFORMS = ['shopify', 'magento', 'woocommerce', 'bigcommerce', 'prestashop'];

const ev = (detail: string, extra: Partial<Evidence> = {}): Evidence => ({ detail, ...extra });
const short = (u: string) => (u.length > 120 ? u.slice(0, 119) + '…' : u);

interface LhOutcome { summary?: LhSummary; error?: string; report?: string }

async function lighthouseFor(ctx: ScanContext, url: string, formFactor: FormFactor, label: string, timeoutMs: number): Promise<LhOutcome> {
  try {
    const lhr = await runLighthouse({
      url,
      origin: ctx.origin,
      formFactor,
      chromePath: chromeBinaryPath(),
      basic: ctx.secrets.basicUser !== undefined ? { username: ctx.secrets.basicUser, password: ctx.secrets.basicPass ?? '' } : undefined,
      cookieHeader: ctx.secrets.cookieHeader,
      timeoutMs,
      signal: ctx.signal,
    });
    const summary = summarizeLhr(lhr, formFactor);
    let report: string | undefined;
    // Saved artifacts are public with the report: keep only the summary we use, never the raw
    // LHR (it lists every network request — with query strings — plus screenshots and traces).
    try { report = await ctx.artifacts.save(`lighthouse-${label}-${formFactor}-summary.json`, JSON.stringify(summary, null, 1)); } catch { /* optional */ }
    if (summary.runtimeError) return { summary, error: summary.runtimeError, report };
    return { summary, report };
  } catch (e) {
    ctx.log(`Lighthouse ${label}/${formFactor} failed: ${(e as Error).message}`);
    return { error: (e as Error).message };
  }
}

export function isPrivateHost(host: string): boolean {
  const h = host.replace(/:\d+$/, '').toLowerCase();
  return h === 'localhost' || h.endsWith('.local') || h === '[::1]' || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(h);
}

async function fetchFieldData(ctx: ScanContext): Promise<{ field?: FieldData | null; error?: string }> {
  const key = ctx.keys.pagespeed;
  if (!key || isPrivateHost(ctx.host)) return {};
  const api = new URL('https://www.googleapis.com/pagespeedonline/v5/runPagespeed');
  api.searchParams.set('url', ctx.startUrl);
  api.searchParams.set('strategy', 'mobile');
  api.searchParams.set('category', 'performance');
  api.searchParams.set('key', key);
  try {
    // plain fetch: the scan's basic-auth / unlock cookies must never go to Google
    const r = await fetch(api, { signal: AbortSignal.timeout(90_000) });
    const json = await r.json().catch(() => null) as any;
    if (!r.ok) return { error: String(json?.error?.message ?? `HTTP ${r.status}`).split(key).join('***').slice(0, 200) };
    return { field: parsePsiField(json) };
  } catch (e) {
    return { error: (e as Error).message.split(key).join('***') };
  }
}

/* ---------- lab-metric checks (need Lighthouse) ---------- */

function labChecks(s: LhSummary, desktop: LhSummary | undefined, field: FieldData | null | undefined, report?: string): CheckResult[] {
  const out: CheckResult[] = [];
  const where = ev(`Home page, phone (${RUN_NOTE})`, { url: s.url });

  // PERF-01
  if (s.score === null) out.push(blocked('PERF-01', 'Lighthouse finished but gave no performance score.', [where]));
  else {
    const g = gradeScore(s.score);
    const words = g === 'pass' ? 'good' : g === 'warn' ? 'needs work' : 'poor';
    const evidence = [where];
    if (desktop?.score != null) evidence.push(ev(`Desktop score: ${desktop.score} / 100`, { url: desktop.url }));
    if (report) evidence.push(ev(`Lighthouse summary: ${report}`));
    out.push(result('PERF-01', g, `The speed score on a phone is ${s.score} out of 100 (${words}).`, evidence,
      { mobileScore: s.score, desktopScore: desktop?.score ?? null, lighthouseReport: report, runs: 1 }));
  }

  // PERF-02 LCP
  if (s.lcpMs === undefined) out.push(blocked('PERF-02', 'Lighthouse couldn\'t measure when the main content appears.', [where]));
  else {
    const g = gradeLower(s.lcpMs, THRESHOLDS.lcpMs.good, THRESHOLDS.lcpMs.poor);
    const evidence = [ev(`LCP ${fmtSeconds(s.lcpMs)} on a simulated phone (good ≤ 2.5 s, poor > 4 s)`, { url: s.url, selector: s.lcpElement?.selector, snippet: s.lcpElement?.snippet })];
    if (desktop?.lcpMs !== undefined) evidence.push(ev(`Desktop LCP ${fmtSeconds(desktop.lcpMs)}`));
    out.push(result('PERF-02', g, `The main content takes ${fmtSeconds(s.lcpMs)} to appear on a phone.`, evidence,
      { lcpMs: Math.round(s.lcpMs), desktopLcpMs: desktop?.lcpMs !== undefined ? Math.round(desktop.lcpMs) : undefined }));
  }

  // PERF-03 CLS
  if (s.cls === undefined) out.push(blocked('PERF-03', 'Lighthouse couldn\'t measure layout movement.', [where]));
  else {
    const g = gradeLower(s.cls, THRESHOLDS.cls.good, THRESHOLDS.cls.poor);
    const msg = g === 'pass' ? `The page stays still while it loads (layout shift ${s.cls.toFixed(2)}).` : `The page jumps around while it loads (layout shift ${s.cls.toFixed(2)}, should be 0.1 or less).`;
    out.push(result('PERF-03', g, msg, [ev(`CLS ${s.cls.toFixed(3)} (good ≤ 0.1, poor > 0.25)`, { url: s.url })], { cls: s.cls, desktopCls: desktop?.cls }));
  }

  // PERF-04 INP (field) / TBT (lab)
  if (field?.inp) {
    const g = gradeLower(field.inp.p75, THRESHOLDS.inpMs.good, THRESHOLDS.inpMs.poor);
    const evidence = [ev(`Real visitors: INP ${fmtMs(field.inp.p75)} at the 75th percentile (${field.source === 'page' ? 'this page' : 'whole site'}; good ≤ 200 ms)`)];
    if (s.tbtMs !== undefined) evidence.push(ev(`Lab: Total Blocking Time ${fmtMs(s.tbtMs)} on a simulated phone`));
    out.push(result('PERF-04', g, `Real visitors wait about ${fmtMs(field.inp.p75)} for the page to react to a tap.`, evidence, { inpMs: field.inp.p75, tbtMs: s.tbtMs }));
  } else if (s.tbtMs === undefined) out.push(blocked('PERF-04', 'Lighthouse couldn\'t measure how busy the page is.', [where]));
  else {
    const g = gradeLower(s.tbtMs, THRESHOLDS.tbtMs.good, THRESHOLDS.tbtMs.poor);
    const msg = g === 'pass' ? `The page is ready for taps quickly (blocked for ${fmtMs(s.tbtMs)} while loading).` : `The page is too busy to react to taps for ${fmtMs(s.tbtMs)} while loading on a phone.`;
    out.push(result('PERF-04', g, msg, [ev(`Total Blocking Time ${fmtMs(s.tbtMs)} (lab; good ≤ 200 ms). Real-visitor INP needs field data (PERF-14).`, { url: s.url })], { tbtMs: Math.round(s.tbtMs) }));
  }

  // PERF-05 FCP
  if (s.fcpMs === undefined) out.push(blocked('PERF-05', 'Lighthouse couldn\'t measure when the first content appears.', [where]));
  else {
    const g = gradeLower(s.fcpMs, THRESHOLDS.fcpMs.good, THRESHOLDS.fcpMs.poor);
    out.push(result('PERF-05', g, `Something first appears on screen after ${fmtSeconds(s.fcpMs)} on a phone.`, [ev(`FCP ${fmtSeconds(s.fcpMs)} (good ≤ 1.8 s, poor > 3 s)`, { url: s.url })], { fcpMs: Math.round(s.fcpMs), speedIndexMs: s.speedIndexMs }));
  }

  // PERF-09 LCP image
  const le = s.lcpElement;
  if (!le) out.push(pass('PERF-09', 'Lighthouse didn\'t find a main image to check.', [where]));
  else if (!le.isImage) out.push(pass('PERF-09', 'The main content is text, not an image, so there is no image to speed up.', [ev('Largest element on screen', { url: s.url, selector: le.selector, snippet: le.snippet })], { lcpIsImage: false }));
  else {
    const evd = [ev(`Main image: ${le.lazy ? 'lazy-loaded' : 'loads straight away'}; fetchpriority="high" ${le.priorityHinted ? 'set' : 'not set'}; ${le.discoverable === false ? 'not in the first HTML (added by script)' : 'in the first HTML'}`, { url: s.url, selector: le.selector, snippet: le.snippet })];
    const data = { lcpIsImage: true, lazy: le.lazy ?? null, priorityHinted: le.priorityHinted ?? null, discoverable: le.discoverable ?? null };
    if (le.lazy) out.push(fail('PERF-09', 'The main image is set to load late (loading="lazy"), which delays the page.', evd, data));
    else if (le.discoverable === false) out.push(warn('PERF-09', 'The main image is added by a script, so the browser finds it late.', evd, data));
    else if (le.priorityHinted === false) out.push(warn('PERF-09', 'The main image isn\'t marked as high priority (fetchpriority="high" or a preload).', evd, data));
    else out.push(pass('PERF-09', 'The main image is loaded first, as it should be.', evd, data));
  }

  // PERF-11 unused JS / CSS
  const unused = s.unusedJs.bytes + s.unusedCss.bytes;
  const unusedEv = [...s.unusedJs.items, ...s.unusedCss.items].sort((a, b) => b.wastedBytes - a.wastedBytes).slice(0, 8)
    .map((i) => ev(`${fmtBytes(i.wastedBytes)} unused`, { url: i.url, snippet: short(i.url) }));
  const unusedData = { unusedJsBytes: s.unusedJs.bytes, unusedCssBytes: s.unusedCss.bytes };
  if (unused >= 150 * 1024) out.push(warn('PERF-11', `The home page downloads about ${fmtBytes(unused)} of code it never uses.`, unusedEv, unusedData));
  else out.push(pass('PERF-11', unused > 0 ? `Only ${fmtBytes(unused)} of unused code — fine.` : 'No noticeable unused code.', unusedEv, unusedData));

  return out;
}

/* ---------- checks that work with or without Lighthouse ---------- */

function weightAndRequests(s: LhSummary | undefined, home: PageSnapshot | undefined): CheckResult[] {
  const out: CheckResult[] = [];
  const totals = home ? requestTotals(home.requests) : undefined;
  const bytes = s?.totalBytes ?? (totals?.count ? totals.bytes : undefined);
  const biggest = s?.biggest.length ? s.biggest : totals?.biggest ?? [];
  const source = s?.totalBytes !== undefined ? 'Lighthouse, simulated phone' : 'browser pass, desktop';
  if (bytes === undefined) out.push(blocked('PERF-06', 'The home page didn\'t load, so its size couldn\'t be measured.'));
  else {
    const g = gradeLower(bytes, THRESHOLDS.bytes.good, THRESHOLDS.bytes.poor);
    const msg = g === 'pass' ? `The home page is a light download (${fmtBytes(bytes)}).` : `The home page is a ${fmtBytes(bytes)} download${g === 'fail' ? ' — far too heavy for phones on mobile data' : ''} (aim for under 2 MB).`;
    out.push(result('PERF-06', g, msg, biggest.map((b) => ev(`${fmtBytes(b.bytes)}`, { url: b.url, snippet: short(b.url) })), { totalBytes: bytes, source }));
  }
  const count = s?.requestCount ?? (totals?.count || undefined);
  if (count === undefined) out.push(blocked('PERF-07', 'The home page didn\'t load, so its files couldn\'t be counted.'));
  else if (count >= THRESHOLDS.requests) out.push(warn('PERF-07', `The home page loads ${count} files (aim for under ${THRESHOLDS.requests}).`, [ev(`${count} requests (${s?.requestCount ? 'Lighthouse' : 'browser pass'})`, { url: home?.finalUrl })], { requests: count }));
  else out.push(pass('PERF-07', `The home page loads ${count} files — a reasonable number.`, undefined, { requests: count }));
  return out;
}

function imagesCheck(s: LhSummary | undefined, home: PageSnapshot | undefined): CheckResult {
  if (s) {
    const wasted = s.images.wastedBytes;
    const evidence: Evidence[] = s.images.items.slice(0, 8).map((i) => ev(`Could save ${fmtBytes(i.wastedBytes)}: ${i.reasons.join(' ') || 'compress / resize'}`, { url: i.url, selector: i.selector, snippet: short(i.url) }));
    for (const u of s.unsizedImages.slice(0, 5)) evidence.push(ev('Image has no width / height set (can make the page jump)', { url: u.url, selector: u.selector, snippet: short(u.url) }));
    const data = { imageSavingsBytes: wasted, imagesToImprove: s.images.items.length, unsizedImages: s.unsizedImages.length };
    if (wasted >= 1024 * 1024) return fail('PERF-08', `Images could be about ${fmtBytes(wasted)} smaller with modern formats and the right sizes.`, evidence, data);
    if (wasted >= 100 * 1024 || s.unsizedImages.length) {
      const parts = [];
      if (wasted >= 100 * 1024) parts.push(`could be about ${fmtBytes(wasted)} smaller`);
      if (s.unsizedImages.length) parts.push(`${plural(s.unsizedImages.length, 'image')} ${s.unsizedImages.length === 1 ? 'has' : 'have'} no width / height`);
      return warn('PERF-08', `Images need attention: ${parts.join('; ')}.`, evidence, data);
    }
    return pass('PERF-08', 'Images are compressed, sized right and have their dimensions set.', evidence, data);
  }
  if (!home) return blocked('PERF-08', 'The home page didn\'t load, so images couldn\'t be checked.');
  const heavy = heavyOldImages(home.requests);
  const facts = htmlPerfFacts(home.html);
  const evidence = heavy.slice(0, 8).map((i) => ev(`${fmtBytes(i.bytes)} in an older format (not WebP / AVIF)`, { url: i.url, snippet: short(i.url) }));
  for (const src of facts.imgsWithoutSize.slice(0, 5)) evidence.push(ev('Image has no width / height attributes', { snippet: short(src) }));
  const data = { heavyOldImages: heavy.length, imgsWithoutSize: facts.imgsWithoutSize.length, source: 'browser pass (Lighthouse off)' };
  if (heavy.some((h) => h.bytes >= 1024 * 1024)) return fail('PERF-08', `${plural(heavy.length, 'large image')} could be much smaller in a modern format.`, evidence, data);
  if (heavy.length || facts.imgsWithoutSize.length) {
    const parts = [heavy.length ? `${plural(heavy.length, 'heavy image')} in older formats` : '', facts.imgsWithoutSize.length ? `${plural(facts.imgsWithoutSize.length, 'image')} without width / height` : ''];
    return warn('PERF-08', `Images need attention: ${parts.filter(Boolean).join('; ')}.`, evidence, data);
  }
  return pass('PERF-08', 'No heavy old-format images found and images have their dimensions set.', undefined, data);
}

function renderBlockingCheck(s: LhSummary | undefined, home: PageSnapshot | undefined): CheckResult {
  if (s) {
    const { savingsMs, items } = s.renderBlocking;
    const evidence = items.map((i) => ev(`Holds up the page by about ${fmtMs(i.wastedMs)} (${fmtBytes(i.bytes)})`, { url: i.url, snippet: short(i.url) }));
    const data = { renderBlockingSavingsMs: savingsMs, renderBlockingFiles: items.length };
    const n = plural(items.length, 'file');
    if (savingsMs >= 1500) return fail('PERF-10', `${n} in the page header ${items.length === 1 ? 'holds' : 'hold'} up the first view by about ${fmtSeconds(savingsMs)} on a phone.`, evidence, data);
    if (savingsMs >= 300) return warn('PERF-10', `${n} in the page header delay${items.length === 1 ? 's' : ''} the first view by about ${fmtMs(savingsMs)}.`, evidence, data);
    return pass('PERF-10', items.length ? `Header files barely delay the page (about ${fmtMs(savingsMs)}).` : 'Nothing in the page header blocks it from showing.', evidence, data);
  }
  if (!home) return blocked('PERF-10', 'The home page didn\'t load, so blocking files couldn\'t be checked.');
  const f = htmlPerfFacts(home.html);
  const all = [...f.blockingCss.map((u) => ['stylesheet', u]), ...f.blockingJs.map((u) => ['script (no async / defer)', u])];
  const evidence = all.slice(0, 10).map(([k, u]) => ev(`Blocking ${k} in <head>`, { snippet: short(u) }));
  const data = { blockingCss: f.blockingCss.length, blockingJs: f.blockingJs.length, source: 'HTML (Lighthouse off)' };
  if (f.blockingJs.length >= 5 || all.length >= 10) return fail('PERF-10', `${plural(all.length, 'file')} in the page header must load before anything shows.`, evidence, data);
  if (f.blockingJs.length >= 1 || f.blockingCss.length >= 4) return warn('PERF-10', `${plural(all.length, 'file')} in the page header must load before anything shows.`, evidence, data);
  return pass('PERF-10', all.length ? 'Only a few stylesheets in the page header, no blocking scripts.' : 'Nothing in the page header blocks it from showing.', evidence, data);
}

function thirdPartyCheck(ctx: ScanContext, s: LhSummary | undefined, home: PageSnapshot | undefined): CheckResult {
  const tpLh = s ? s.thirdParties.filter((t) => t.bytes > 0 || t.mainThreadMs > 0) : [];
  if (tpLh.length) {
    const bytes = tpLh.reduce((a, t) => a + t.bytes, 0);
    const mt = tpLh.reduce((a, t) => a + t.mainThreadMs, 0);
    const evidence = tpLh.slice(0, 10).map((t) => ev(`${t.entity}: ${fmtBytes(t.bytes)}, ${fmtMs(t.mainThreadMs)} of processing`));
    const data = { thirdPartyBytes: bytes, thirdPartyMainThreadMs: Math.round(mt), providers: tpLh.length, source: 'Lighthouse' };
    const g: Grade = bytes > 1.5 * 1024 * 1024 || mt > 2000 ? 'fail' : bytes > 500 * 1024 || mt > 500 ? 'warn' : 'pass';
    const msg = g === 'pass'
      ? `Outside services (${plural(tpLh.length, 'provider')}) add little weight (${fmtBytes(bytes)}).`
      : `Outside services add ${fmtBytes(bytes)} and ${fmtMs(mt)} of processing on a phone — biggest: ${tpLh[0].entity}.`;
    return result('PERF-12', g, msg, evidence, data);
  }
  if (!home) return blocked('PERF-12', 'The home page didn\'t load, so outside services couldn\'t be measured.');
  const tp = thirdPartyByDomain(home.requests, ctx.host);
  const bytes = tp.reduce((a, t) => a + t.bytes, 0);
  const evidence = tp.slice(0, 10).map((t) => ev(`${t.domain}: ${plural(t.requests, 'file')}, ${fmtBytes(t.bytes)}`));
  const data = { thirdPartyBytes: bytes, providers: tp.length, source: 'browser pass' };
  if (!tp.length) return pass('PERF-12', 'The home page loads nothing from outside services.', undefined, data);
  const g: Grade = bytes > 1.5 * 1024 * 1024 ? 'fail' : bytes > 500 * 1024 || tp.length > 15 ? 'warn' : 'pass';
  return result('PERF-12', g, `${plural(tp.length, 'outside service')} add${tp.length === 1 ? 's' : ''} ${fmtBytes(bytes)} to the home page.`, evidence, data);
}

function fontsCheck(ctx: ScanContext, s: LhSummary | undefined, home: PageSnapshot | undefined): CheckResult {
  if (!home) return blocked('PERF-13', 'The home page didn\'t load, so fonts couldn\'t be checked.');
  const fonts = fontRequests(home.requests);
  const facts = htmlPerfFacts(home.html);
  const noPreconnect = missingPreconnects(fonts.hosts, facts.preconnects, ctx.host);
  const hidden = s ? s.fontDisplay.filter((f) => f.wastedMs > 0) : [];
  const problems: string[] = [];
  const evidence: Evidence[] = [];
  if (fonts.urls.length > 4) problems.push(`${fonts.urls.length} font files (aim for 4 or fewer)`);
  if (hidden.length) {
    problems.push(`${plural(hidden.length, 'font')} hide${hidden.length === 1 ? 's' : ''} text while loading`);
    for (const f of hidden) evidence.push(ev(`Text hidden for up to ${fmtMs(f.wastedMs)} — add font-display: swap`, { url: f.url, snippet: short(f.url) }));
  } else if (!s && facts.fontFaceSwapMissing) {
    problems.push(`${plural(facts.fontFaceSwapMissing, '@font-face rule')} without font-display: swap`);
  }
  if (noPreconnect.length) {
    problems.push(`no preconnect to ${noPreconnect.join(', ')}`);
    evidence.push(ev(`Fonts come from ${noPreconnect.join(', ')} with no <link rel="preconnect">`));
  }
  for (const u of fonts.urls.slice(0, 8)) evidence.push(ev('Font file', { snippet: short(u) }));
  const data = { fontFiles: fonts.urls.length, fontHosts: fonts.hosts, fontsHidingText: hidden.length, missingPreconnect: noPreconnect };
  if (!fonts.urls.length && !problems.length) return pass('PERF-13', 'The home page uses system fonts — nothing extra to download.', undefined, data);
  if (problems.length) return warn('PERF-13', `Fonts could load better: ${problems.join('; ')}.`, evidence, data);
  return pass('PERF-13', `${plural(fonts.urls.length, 'font file')}, shown without hiding text.`, evidence, data);
}

function fieldCheck(ctx: ScanContext, f: { field?: FieldData | null; error?: string }): CheckResult {
  if (!ctx.keys.pagespeed) return notRun('PERF-14', 'Real-visitor speed data needs a PageSpeed API key on the SiteProof server.');
  if (isPrivateHost(ctx.host)) return notRun('PERF-14', 'Google only has real-visitor data for public websites.');
  if (f.error) return blocked('PERF-14', 'Google\'s real-visitor data couldn\'t be fetched this time.', [ev(f.error)]);
  if (!f.field) return info('PERF-14', 'Google doesn\'t have enough real-visitor data for this site yet (it needs regular traffic).');
  const fd = f.field;
  const g = gradeField(fd);
  const label = (c?: string) => (c === 'FAST' ? 'good' : c === 'AVERAGE' ? 'needs work' : c === 'SLOW' ? 'poor' : 'no data');
  const evidence = [
    fd.lcp && ev(`LCP ${fmtSeconds(fd.lcp.p75)} — ${label(fd.lcp.category)}`),
    fd.cls && ev(`CLS ${fd.cls.p75.toFixed(2)} — ${label(fd.cls.category)}`),
    fd.inp && ev(`INP ${fmtMs(fd.inp.p75)} — ${label(fd.inp.category)}`),
    ev(`75th percentile of real Chrome visitors over 28 days (${fd.source === 'page' ? 'this page' : 'whole site'})`),
  ].filter(Boolean) as Evidence[];
  const msg = g === 'pass' ? 'Real visitors get a fast site on all three Google speed measures.'
    : g === 'fail' ? 'Real visitors find this site slow on at least one Google speed measure.'
      : 'Real visitors get an average experience — not all Google speed measures are "good".';
  return result('PERF-14', g, msg, evidence, { ...fd });
}

/** PERF-15: one key store template besides home. */
function templatePage(ctx: ScanContext): PageSnapshot | undefined {
  for (const kind of ['product', 'category', 'cart', 'blog'] as const) {
    const p = ctx.pages.find((x) => x.kind === kind && x.status > 0 && x.status < 400);
    if (p) return p;
  }
  return undefined;
}

function isStore(ctx: ScanContext): boolean {
  return ctx.detection.isStore || STORE_PLATFORMS.includes(ctx.detection.platform);
}

function templateCheck(ctx: ScanContext, page: PageSnapshot | undefined, lh: LhOutcome | undefined): CheckResult {
  if (!isStore(ctx)) return na('PERF-15', 'Only checked on online stores.');
  if (!page) return manual('PERF-15', 'SiteProof couldn\'t find a product or category page to speed-test; check one by hand.');
  const name = page.kind === 'product' ? 'product page' : page.kind === 'category' ? 'category page' : `${page.kind} page`;
  const s = lh?.summary && !lh.error ? lh.summary : undefined;
  if (s && s.score !== null && s.lcpMs !== undefined) {
    const g = worst(gradeScore(s.score), gradeLower(s.lcpMs, THRESHOLDS.lcpMs.good, THRESHOLDS.lcpMs.poor),
      s.cls !== undefined ? gradeLower(s.cls, THRESHOLDS.cls.good, THRESHOLDS.cls.poor) : undefined);
    return result('PERF-15', g, `The ${name} scores ${s.score} out of 100 on a phone; its main content appears after ${fmtSeconds(s.lcpMs)}.`,
      [ev(`Score ${s.score}, LCP ${fmtSeconds(s.lcpMs)}, CLS ${s.cls?.toFixed(2) ?? '—'}, TBT ${s.tbtMs !== undefined ? fmtMs(s.tbtMs) : '—'}, ${s.totalBytes !== undefined ? fmtBytes(s.totalBytes) : '—'} (${RUN_NOTE})`, { url: page.finalUrl })],
      { template: page.kind, url: page.finalUrl, score: s.score, lcpMs: s.lcpMs, cls: s.cls, tbtMs: s.tbtMs, totalBytes: s.totalBytes, lighthouseReport: lh?.report });
  }
  // Lighthouse off or failed: judge on download size from the browser pass
  const t = requestTotals(page.requests);
  const g = gradeLower(t.bytes, THRESHOLDS.bytes.good, THRESHOLDS.bytes.poor);
  const why = lh?.error ? `The speed test didn't finish (${lh.error}); this is based on download size only.` : 'Lighthouse was off or out of time; this is based on download size only.';
  return result('PERF-15', g, `The ${name} is a ${fmtBytes(t.bytes)} download with ${t.count} files.`,
    [ev(why, { url: page.finalUrl }), ev(`Loaded in ${fmtSeconds(page.loadMs)} in the browser pass`)], { template: page.kind, url: page.finalUrl, totalBytes: t.bytes, requests: t.count });
}

function platformChecks(ctx: ScanContext, home: PageSnapshot | undefined): CheckResult[] {
  const p = ctx.detection.platform;
  const out: CheckResult[] = [];

  // PERF-16 Shopify apps (P: a person decides which apps are needed)
  if (p !== 'shopify') out.push(na('PERF-16', 'Only applies to Shopify stores.'));
  else {
    const a = shopifyAppScripts(ctx.pages, ctx.host);
    const evidence = a.apps.slice(0, 15).map((x) => ev(`${x.app}: ${plural(x.scripts.length, 'script')}, on ${x.pages} of ${ctx.pages.length} pages`, { snippet: short(x.scripts[0] ?? '') }));
    if (a.onEveryPage.length) evidence.unshift(ev(`Loading on every page checked: ${a.onEveryPage.join(', ')}`));
    out.push(manual('PERF-16',
      a.apps.length ? `${plural(a.apps.length, 'app or outside service', 'apps or outside services')} add ${plural(a.totalScripts, 'script')}; a developer should confirm each is still needed.` : 'No app scripts were seen; a developer can confirm in the Shopify admin.',
      evidence));
    out[out.length - 1].data = { apps: a.apps.length, scripts: a.totalScripts, onEveryPage: a.onEveryPage };
  }

  // PERF-17 WordPress plugins (P)
  if (p !== 'wordpress' && p !== 'woocommerce') out.push(na('PERF-17', 'Only applies to WordPress sites.'));
  else if (!home) out.push(blocked('PERF-17', 'The home page didn\'t load, so plugin files couldn\'t be counted.'));
  else {
    const w = wpPluginAssets(home.requests);
    out.push(manual('PERF-17',
      w.plugins.length ? `${plural(w.plugins.length, 'plugin')} load ${plural(w.css + w.js, 'file')} on the home page; a developer should check which are really needed there.` : 'No plugin files load on the home page.',
      w.plugins.slice(0, 20).map((x) => ev(`${x.slug}: ${x.css} CSS, ${x.js} JS`))));
    out[out.length - 1].data = { plugins: w.plugins.length, css: w.css, js: w.js };
  }

  // PERF-18 Magento
  if (p !== 'magento') out.push(na('PERF-18', 'Only applies to Magento stores.'));
  else if (!home) out.push(blocked('PERF-18', 'The home page didn\'t load, so Magento files couldn\'t be checked.'));
  else {
    const m = magentoStatic(home.requests);
    const evidence = [
      ev(`Static content signed (/static/versionNNN/): ${m.signed ? 'yes' : 'no'}`),
      ev(`JavaScript: ${m.staticJs} files from /static/; bundled: ${m.bundled ? 'yes' : 'no'}; merged: ${m.merged ? 'yes' : 'no'}; ${Math.round(m.minifiedShare * 100)}% minified (.min.js)`),
      ...m.samples.map((s) => ev('Static JS', { snippet: short(s) })),
    ];
    const { samples: _s, ...data } = m;
    const combined = m.bundled || m.merged || m.staticJs <= 30;
    if (!m.staticJs && !m.signed) out.push(warn('PERF-18', 'No Magento static files were seen, so bundling couldn\'t be confirmed.', evidence, data));
    else if (!combined && m.staticJs > 60) out.push(fail('PERF-18', `Magento loads ${m.staticJs} separate JavaScript files — bundling or merging is off.`, evidence, data));
    else if (!combined || !m.signed) {
      const parts = [!combined ? `Magento loads ${m.staticJs} separate JavaScript files` : '', !m.signed ? 'static files aren\'t versioned (signing is off)' : ''];
      const msg = parts.filter(Boolean).join('; ');
      out.push(warn('PERF-18', msg.charAt(0).toUpperCase() + msg.slice(1) + '.', evidence, data));
    } else out.push(pass('PERF-18', 'Magento combines its code files and versions static content.', evidence, data));
  }
  return out;
}

export const performanceModule: CheckModule = {
  name: 'Performance',
  covers: IDS,
  heavy: true,
  timeoutMs: 300_000,
  async run(ctx) {
    const first = ctx.pages[0];
    if (first && first.status >= 400) {
      // an error / bot-challenge page would give meaningless speed numbers
      const why = `The home page answered with an error (HTTP ${first.status})${first.status === 403 || first.status === 429 ? ' — the site may be blocking automated visits' : ''}, so its speed couldn't be measured.`;
      return [
        ...IDS.slice(0, 15).map((id) => (id === 'PERF-15' && !isStore(ctx) ? na(id, 'Only checked on online stores.') : blocked(id, why, [ev(`HTTP ${first.status}`, { url: first.finalUrl })]))),
        ...platformChecks(ctx, undefined),
      ];
    }
    const home = first && first.status > 0 ? first : undefined;
    const homeUrl = home?.finalUrl ?? ctx.startUrl;
    const fieldP = fetchFieldData(ctx);
    const tpl = templatePage(ctx);

    let mobile: LhOutcome | undefined;
    let desktop: LhOutcome | undefined;
    let tplLh: LhOutcome | undefined;
    if (ctx.options.lighthouse) {
      const started = Date.now();
      const left = () => 270_000 - (Date.now() - started);
      ctx.log('Lighthouse: home page (mobile)');
      mobile = await lighthouseFor(ctx, homeUrl, 'mobile', 'home', 110_000);
      if (isStore(ctx) && tpl && left() > 60_000) {
        ctx.log(`Lighthouse: ${tpl.kind} page (mobile)`);
        tplLh = await lighthouseFor(ctx, tpl.finalUrl, 'mobile', tpl.kind, Math.min(100_000, left() - 10_000));
      }
      if (mobile.summary && !mobile.error && left() > 50_000) {
        ctx.log('Lighthouse: home page (desktop)');
        desktop = await lighthouseFor(ctx, homeUrl, 'desktop', 'home', Math.min(90_000, left() - 10_000));
      }
    }
    const field = await fieldP;
    const s = mobile?.summary && !mobile.error ? mobile.summary : undefined;

    const out: CheckResult[] = [];
    const labIds = ['PERF-01', 'PERF-02', 'PERF-03', 'PERF-04', 'PERF-05', 'PERF-09', 'PERF-11'];
    if (!ctx.options.lighthouse) {
      for (const id of labIds) out.push(notRun(id, LH_OFF));
    } else if (!s) {
      const why = mobile?.error ?? 'unknown error';
      for (const id of labIds) out.push(blocked(id, 'The Lighthouse speed test couldn\'t finish on the home page.', [ev(why, { url: homeUrl })]));
    } else {
      out.push(...labChecks(s, desktop?.summary && !desktop.error ? desktop.summary : undefined, field.field, mobile?.report));
    }
    out.push(...weightAndRequests(s, home));
    out.push(imagesCheck(s, home));
    out.push(renderBlockingCheck(s, home));
    out.push(thirdPartyCheck(ctx, s, home));
    out.push(fontsCheck(ctx, s, home));
    out.push(fieldCheck(ctx, field));
    out.push(templateCheck(ctx, tpl, tplLh));
    out.push(...platformChecks(ctx, home));
    return out;
  },
};

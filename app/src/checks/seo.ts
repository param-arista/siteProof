/**
 * SEO checks: SEO-01..21 (QA-CHECKLIST.md section 3).
 * Page facts come from the rendered DOM (ctx.pages[].html); robots.txt,
 * sitemaps, canonical targets, hreflang partners, og:image and favicons are
 * fetched with ctx.http. Pure rules live in ./lib/seo-*.ts.
 */
import { blocked, clip, fail, manual, na, pass, plural, sameOrigin, warn } from '../core/result.js';
import type { CheckModule, CheckResult, Evidence, HttpResponse, PageSnapshot, ScanContext } from '../core/types.js';
import {
  ARTICLE_TYPES, ORG_TYPES, allTypes, checkProductSchema, duplicateGroups, extractSeo, headingSkips, isAbsoluteUrl,
  langMatchesText, lengthIssue, linkHeaderCanonical, resolveUrl, sameUrl, saysNoindex, textSimilarity, titleSimilarity,
  urlHygiene, validLangCode, type PageSeo,
} from './lib/seo-parse.js';
import { blocksWholeSite, googlebotGroups, looksLikeHtml, parseRobots, parseSitemap, spreadSample, type RobotsInfo } from './lib/seo-robots.js';

const IDS = Array.from({ length: 21 }, (_, i) => `SEO-${String(i + 1).padStart(2, '0')}`);

interface Page { snap: PageSnapshot; seo: PageSeo; url: string }

interface RobotsState { res: HttpResponse; info: RobotsInfo | null; exists: boolean }
interface SitemapState { found: string | null; sitemapUrls: string[]; locs: string[] }

/** Facts from the <head> of raw HTML (cheap: parses only the head). */
function headFacts(html: string, url: string): PageSeo {
  const end = html.search(/<\/head>/i);
  return extractSeo(end > 0 ? html.slice(0, end + 7) + '</html>' : html.slice(0, 300_000), url);
}

function pageNoindex(p: Page): string | null {
  const meta = p.seo.metaRobots.find((c) => saysNoindex(c));
  if (meta !== undefined) return `<meta name="robots" content="${meta}">`;
  const h = p.snap.headers['x-robots-tag'];
  if (saysNoindex(h)) return `X-Robots-Tag: ${h}`;
  return null;
}

const listUrls = (urls: string[], n = 3) => urls.slice(0, n).join(', ') + (urls.length > n ? ` and ${urls.length - n} more` : '');
const isRedirect = (s: number) => s >= 300 && s < 400;

// ---------- SEO-01 / 02 ----------

function checkTitles(pages: Page[]): CheckResult {
  const ev: Evidence[] = [];
  let missing = 0, length = 0;
  for (const p of pages) {
    const t = p.seo.title;
    const issue = lengthIssue(t, 30, 60);
    if (issue === 'missing' || issue === 'empty') { missing++; ev.push({ url: p.url, detail: 'No page title' }); }
    else if (issue !== 'ok') { length++; ev.push({ url: p.url, detail: `Title is ${[...t!].length} characters (aim for 30–60)`, snippet: t! }); }
    if (p.seo.titleCount > 1) ev.push({ url: p.url, detail: `${p.seo.titleCount} <title> tags on the page`, snippet: t ?? '' });
  }
  const dups = duplicateGroups(pages.map((p) => ({ url: p.url, text: p.seo.title })));
  for (const g of dups) ev.push({ url: g.urls[0], detail: `Same title on ${g.urls.length} pages: ${listUrls(g.urls)}`, snippet: g.text });
  const dupPages = dups.reduce((n, g) => n + g.urls.length, 0);
  const data = { pages: pages.length, missing, wrongLength: length, duplicatePages: dupPages, titles: pages.map((p) => ({ url: p.url, title: p.seo.title, length: p.seo.title ? [...p.seo.title].length : 0 })) };
  if (missing || dupPages) {
    const parts = [missing && `${plural(missing, 'page')} with no title`, dupPages && `${dupPages} pages sharing a title`, length && `${length} with a title of the wrong length`].filter(Boolean);
    return fail('SEO-01', `Page titles need work: ${parts.join(', ')}.`, ev, data);
  }
  if (length) return warn('SEO-01', `${length} of ${plural(pages.length, 'page')} have a title that is too short or too long for Google.`, ev, data);
  if (ev.length) return warn('SEO-01', 'A page has more than one title tag.', ev, data);
  return pass('SEO-01', `All ${plural(pages.length, 'page')} have a unique title of a good length.`, undefined, data);
}

function checkDescriptions(pages: Page[]): CheckResult {
  const ev: Evidence[] = [];
  let missing = 0, length = 0;
  for (const p of pages) {
    const d = p.seo.description;
    const issue = lengthIssue(d, 70, 160);
    if (issue === 'missing' || issue === 'empty') { missing++; ev.push({ url: p.url, detail: 'No meta description' }); }
    else if (issue !== 'ok') { length++; ev.push({ url: p.url, detail: `Description is ${[...d!].length} characters (aim for 70–160)`, snippet: clip(d!) }); }
  }
  const dups = duplicateGroups(pages.map((p) => ({ url: p.url, text: p.seo.description })));
  for (const g of dups) ev.push({ url: g.urls[0], detail: `Same description on ${g.urls.length} pages: ${listUrls(g.urls)}`, snippet: clip(g.text) });
  const dupPages = dups.reduce((n, g) => n + g.urls.length, 0);
  const data = { pages: pages.length, missing, wrongLength: length, duplicatePages: dupPages };
  if (missing) return fail('SEO-02', `${missing} of ${plural(pages.length, 'page')} have no description for Google.`, ev, data);
  if (length || dupPages) {
    const parts = [length && `${length} too short or too long`, dupPages && `${dupPages} pages sharing one description`].filter(Boolean);
    return warn('SEO-02', `Descriptions for Google need a look: ${parts.join(', ')}.`, ev, data);
  }
  return pass('SEO-02', `All ${plural(pages.length, 'page')} have a unique description of a good length.`, undefined, data);
}

// ---------- SEO-03 / 04 ----------

function checkH1(pages: Page[]): CheckResult {
  const ev: Evidence[] = [];
  let none = 0, other = 0;
  for (const p of pages) {
    const n = p.seo.h1.length;
    if (n === 0) { none++; ev.push({ url: p.url, detail: 'No H1 heading' }); }
    else if (n > 1) { other++; ev.push({ url: p.url, detail: `${n} H1 headings`, snippet: p.seo.h1.map((t) => clip(t, 60)).join(' | ') }); }
    else if (!p.seo.h1[0]) { other++; ev.push({ url: p.url, detail: 'The H1 heading is empty', selector: 'h1' }); }
  }
  const data = { perPage: pages.map((p) => ({ url: p.url, h1: p.seo.h1 })) };
  if (none) return fail('SEO-03', `${none} of ${plural(pages.length, 'page')} have no main heading (H1).`, ev, data);
  if (other) return warn('SEO-03', `${other} of ${plural(pages.length, 'page')} have more than one main heading (H1) or an empty one.`, ev, data);
  return pass('SEO-03', 'Every page has exactly one main heading.', undefined, data);
}

function checkHeadingOrder(pages: Page[]): CheckResult {
  const ev: Evidence[] = [];
  let bad = 0;
  for (const p of pages) {
    const skips = headingSkips(p.seo.headings.map((h) => h.level));
    if (!skips.length) continue;
    bad++;
    for (const s of skips.slice(0, 3)) {
      const h = p.seo.headings[s.index];
      ev.push({ url: p.url, detail: `H${s.from} is followed by H${s.to} (skips a level)`, selector: `h${s.to}`, snippet: clip(h.text, 80) });
    }
  }
  if (bad) return warn('SEO-04', `${bad} of ${plural(pages.length, 'page')} skip a heading level (for example H2 straight to H4).`, ev);
  return pass('SEO-04', 'Headings are in a logical order on every page.');
}

// ---------- SEO-05 ----------

async function checkCanonical(ctx: ScanContext, pages: Page[]): Promise<CheckResult> {
  const ev: Evidence[] = [];
  let missing = 0, relative = 0, multiple = 0, elsewhere = 0, broken = 0;
  const targets = new Map<string, string[]>();
  for (const p of pages) {
    const tags = p.seo.canonicals.filter(Boolean);
    const header = linkHeaderCanonical(p.snap.headers['link']);
    if (!tags.length && !header) { missing++; ev.push({ url: p.url, detail: 'No canonical tag' }); continue; }
    if (new Set(tags).size > 1) { multiple++; ev.push({ url: p.url, detail: `${tags.length} different canonical tags`, snippet: tags.join(' | ') }); }
    const href = tags[0] ?? header!;
    if (!isAbsoluteUrl(href)) { relative++; ev.push({ url: p.url, detail: 'Canonical is a relative address; use the full https:// address', snippet: `<link rel="canonical" href="${href}">` }); }
    const abs = resolveUrl(href, p.url);
    if (!abs) { broken++; ev.push({ url: p.url, detail: 'Canonical is not a valid address', snippet: href }); continue; }
    if (!sameUrl(abs, p.url)) { elsewhere++; ev.push({ url: p.url, detail: 'Canonical points to a different page — check this is intentional', snippet: abs }); }
    const list = targets.get(abs) ?? [];
    list.push(p.url);
    targets.set(abs, list);
  }
  const toFetch = [...targets.keys()].slice(0, 15);
  const responses = await Promise.all(toFetch.map((t) => ctx.http.get(t, { follow: false, maxBytes: 20_000 })));
  responses.forEach((r, i) => {
    if (r.status === 200) return;
    broken++;
    const what = r.status === 0 ? `doesn't load (${r.error})` : isRedirect(r.status) ? `redirects (${r.status}) to ${r.headers.location ?? '?'}` : `returns ${r.status}`;
    ev.push({ url: targets.get(toFetch[i])![0], detail: `Canonical address ${what}`, snippet: toFetch[i] });
  });
  const data = { missing, relative, multiple, pointsElsewhere: elsewhere, brokenTargets: broken };
  if (missing || broken || multiple) {
    const parts = [missing && `${plural(missing, 'page')} with no canonical`, broken && `${plural(broken, 'canonical address', 'canonical addresses')} not returning 200`, multiple && `${multiple} with conflicting canonicals`].filter(Boolean);
    return fail('SEO-05', `Preferred-address (canonical) problems: ${parts.join(', ')}.`, ev, data);
  }
  if (relative || elsewhere) {
    const parts = [relative && `${relative} use a relative address`, elsewhere && `${elsewhere} point to a different page`].filter(Boolean);
    return warn('SEO-05', `Canonical tags are present but ${parts.join(' and ')}.`, ev, data);
  }
  return pass('SEO-05', 'Every page names itself as its preferred address, and those addresses load.', undefined, data);
}

// ---------- SEO-06 / 07 ----------

function checkLiveIndexing(ctx: ScanContext, pages: Page[]): CheckResult {
  const env = ctx.detection.environment;
  if (env === 'staging' || env === 'password') return na('SEO-06', 'This is a staging or password-protected copy, not the live site (see SEO-07).');
  if (env === 'maintenance') return blocked('SEO-06', 'The site is showing a maintenance page, so live indexing could not be checked.');
  const ev: Evidence[] = [];
  for (const p of pages) {
    const why = pageNoindex(p);
    if (why) ev.push({ url: p.url, detail: 'Page tells Google not to show it', snippet: why });
  }
  const homeHeader = ctx.home.headers['x-robots-tag'];
  if (saysNoindex(homeHeader) && !ev.some((e) => e.url && sameUrl(e.url, ctx.home.finalUrl))) {
    ev.push({ url: ctx.home.finalUrl, detail: 'Server tells Google not to show the home page', snippet: `X-Robots-Tag: ${homeHeader}` });
  }
  if (ev.length) {
    const homeBlocked = ev.some((e) => e.url && (sameUrl(e.url, pages[0].url) || sameUrl(e.url, ctx.home.finalUrl)));
    const extra = env === 'unknown' ? ' If this is a staging copy, that is expected.' : '';
    return fail('SEO-06', `Google is told not to show ${homeBlocked ? 'the home page' : plural(ev.length, 'page')} of the live site.${extra}`, ev, { environment: env });
  }
  return pass('SEO-06', `Google is allowed to show all ${plural(pages.length, 'checked page')}.`, undefined, { environment: env });
}

function checkStagingIndexing(ctx: ScanContext, pages: Page[], robots: RobotsState): CheckResult {
  const env = ctx.detection.environment;
  if (env === 'password') return pass('SEO-07', 'The site is password-protected, so Google cannot see it.');
  if (env !== 'staging') {
    return na('SEO-07', env === 'live'
      ? 'This is the live site. Scan the staging address to check it is hidden from Google.'
      : "SiteProof couldn't tell whether this is a staging copy; scan the staging address to check it.");
  }
  if (ctx.secrets.basicUser !== undefined || ctx.secrets.sitePassword) return pass('SEO-07', 'The staging copy needs a password, so Google cannot see it.');
  const why = pages[0] ? pageNoindex(pages[0]) : null;
  const header = ctx.home.headers['x-robots-tag'];
  if (why || saysNoindex(header)) return pass('SEO-07', 'The staging copy tells Google not to show it.', [{ url: ctx.home.finalUrl, detail: 'noindex found', snippet: why ?? `X-Robots-Tag: ${header}` }]);
  if (robots.info && blocksWholeSite(robots.info)) {
    return warn('SEO-07', 'The staging copy is only blocked in robots.txt — Google can still list its addresses. Add noindex or a password.', [{ url: robots.res.finalUrl, detail: 'Disallow: / in robots.txt, but no noindex on the pages' }]);
  }
  return fail('SEO-07', 'The staging copy is open to Google: no password and no noindex.', [{ url: ctx.home.finalUrl, detail: 'No noindex meta tag or X-Robots-Tag header on the home page' }]);
}

// ---------- SEO-08 / 09 ----------

async function loadRobots(ctx: ScanContext): Promise<RobotsState> {
  const res = await ctx.http.get(`${ctx.origin}/robots.txt`, { maxBytes: 500_000 });
  const exists = res.status === 200 && !looksLikeHtml(res.body, res.headers['content-type']);
  return { res, exists, info: exists ? parseRobots(res.body) : null };
}

function checkRobots(ctx: ScanContext, robots: RobotsState): CheckResult {
  const { res } = robots;
  const url = `${ctx.origin}/robots.txt`;
  const staging = ['staging', 'password'].includes(ctx.detection.environment);
  if (res.status === 0) return blocked('SEO-08', `robots.txt couldn't be loaded (${res.error}).`, [{ url, detail: res.error ?? 'network error' }]);
  if (res.status >= 500) return fail('SEO-08', `robots.txt returns a server error (${res.status}), so Google stops crawling the site.`, [{ url, detail: `HTTP ${res.status}` }]);
  if (!robots.exists) {
    const detail = res.status === 200 ? 'The address returns a web page, not a robots file' : `HTTP ${res.status}`;
    return warn('SEO-08', 'The site has no robots.txt file.', [{ url, detail }]);
  }
  const info = robots.info!;
  const data = { sitemaps: info.sitemaps, groups: info.groups.length };
  if (blocksWholeSite(info)) {
    const lines = googlebotGroups(info).map((g) => `User-agent: ${g.agents.join(', ')} ${g.rules.map((r) => `${r.type === 'allow' ? 'Allow' : 'Disallow'}: ${r.path}`).join(' ')}`).join(' / ');
    if (staging) return pass('SEO-08', 'robots.txt blocks the whole site, as expected on a staging copy.', [{ url, detail: 'Disallow: /', snippet: clip(lines, 300) }], data);
    return fail('SEO-08', 'robots.txt blocks Google from the whole site.', [{ url, detail: 'Disallow: / for all bots or Googlebot', snippet: clip(lines, 300) }], data);
  }
  if (!info.sitemaps.length) {
    return warn('SEO-08', "robots.txt doesn't block Google, but it doesn't say where the sitemap is.", [{ url, detail: 'No "Sitemap:" line', snippet: clip(res.body, 300) }], data);
  }
  return pass('SEO-08', "robots.txt doesn't block Google and lists the sitemap.", [{ url, detail: `Sitemap: ${info.sitemaps.join(', ')}` }], data);
}

async function checkSitemap(ctx: ScanContext, robots: RobotsState): Promise<{ result: CheckResult; state: SitemapState }> {
  const state: SitemapState = { found: null, sitemapUrls: [], locs: [] };
  const wp = ['wordpress', 'woocommerce'].includes(ctx.detection.platform);
  const candidates = [...new Set([
    ...(robots.info?.sitemaps ?? []),
    `${ctx.origin}/sitemap.xml`, `${ctx.origin}/sitemap_index.xml`, ...(wp ? [`${ctx.origin}/wp-sitemap.xml`] : []),
  ])].slice(0, 6);
  const ev: Evidence[] = [];
  let root: { url: string; parsed: ReturnType<typeof parseSitemap> } | null = null;
  let invalid: { url: string; error: string } | null = null;
  for (const url of candidates) {
    const res = await ctx.http.get(url, { maxBytes: 5_000_000 });
    if (res.status !== 200) continue;
    if (/\.gz($|\?)/i.test(url) || /gzip/i.test(res.headers['content-type'] ?? '')) {
      invalid ??= { url, error: 'compressed (.gz) sitemap — SiteProof only reads plain XML' };
      continue;
    }
    const parsed = parseSitemap(res.body);
    if (parsed.kind === 'invalid') {
      if (!looksLikeHtml(res.body, res.headers['content-type'])) invalid ??= { url, error: parsed.error ?? 'invalid' };
      continue;
    }
    root = { url: res.finalUrl, parsed };
    break;
  }
  if (!root) {
    if (invalid) return { state, result: fail('SEO-09', 'The sitemap file is broken, so Google may not read it.', [{ url: invalid.url, detail: invalid.error }]) };
    return { state, result: fail('SEO-09', 'No sitemap was found.', candidates.map((u) => ({ url: u, detail: 'Not found or not a sitemap' }))) };
  }
  state.found = root.url;
  state.sitemapUrls.push(root.url);
  let locs = root.parsed.locs;
  if (root.parsed.kind === 'index') {
    const children = spreadSample(root.parsed.locs, 6);
    state.sitemapUrls.push(...root.parsed.locs);
    locs = [];
    const childRes = await Promise.all(children.map((c) => ctx.http.get(c, { maxBytes: 5_000_000 })));
    childRes.forEach((r, i) => {
      if (r.status !== 200) { ev.push({ url: children[i], detail: `Child sitemap returns ${r.status || r.error}` }); return; }
      const p = parseSitemap(r.body);
      if (p.kind === 'invalid') ev.push({ url: children[i], detail: `Child sitemap is broken: ${p.error}` });
      else locs.push(...p.locs);
    });
  }
  state.locs = locs;
  if (!locs.length) {
    return { state, result: fail('SEO-09', 'The sitemap lists no pages.', [{ url: root.url, detail: `${root.parsed.kind === 'index' ? 'Sitemap index' : 'Sitemap'} with no page addresses` }, ...ev]) };
  }
  const foreign = locs.filter((l) => { try { return new URL(l).host !== ctx.host; } catch { return true; } });
  if (foreign.length) ev.push({ url: root.url, detail: `${plural(foreign.length, 'address', 'addresses')} on another domain`, snippet: foreign.slice(0, 3).join(' ') });
  const foreignSet = new Set(foreign);
  const sample = spreadSample(locs.filter((l) => !foreignSet.has(l)), 30);
  let redirected = 0, errors = 0, noindex = 0;
  const checks = await Promise.all(sample.map((u) => ctx.http.get(u, { follow: false, maxBytes: 300_000, timeoutMs: 10_000 })));
  checks.forEach((r, i) => {
    const u = sample[i];
    if (isRedirect(r.status)) { redirected++; ev.push({ url: u, detail: `Redirects (${r.status}) to ${r.headers.location ?? '?'}` }); return; }
    if (r.status !== 200) { errors++; ev.push({ url: u, detail: r.status ? `Returns ${r.status}` : `Doesn't load (${r.error})` }); return; }
    const head = headFacts(r.body, u);
    const meta = head.metaRobots.find((c) => saysNoindex(c));
    if (meta !== undefined || saysNoindex(r.headers['x-robots-tag'])) {
      noindex++;
      ev.push({ url: u, detail: 'Listed in the sitemap but tells Google not to show it', snippet: meta !== undefined ? `<meta name="robots" content="${meta}">` : `X-Robots-Tag: ${r.headers['x-robots-tag']}` });
    }
  });
  const bad = redirected + errors + noindex;
  const data = { sitemap: root.url, kind: root.parsed.kind, totalUrls: locs.length, sampled: sample.length, redirected, errors, noindex, childSitemaps: root.parsed.kind === 'index' ? root.parsed.locs.length : 0 };
  const summary = `${bad} of ${sample.length} sampled sitemap addresses`;
  if (errors || noindex || bad / Math.max(sample.length, 1) > 0.1) {
    return { state, result: fail('SEO-09', `${summary} are broken, redirected or hidden from Google.`, ev, data) };
  }
  if (bad) return { state, result: warn('SEO-09', `${summary} redirect; the sitemap should list final addresses.`, ev, data) };
  if (ev.length) return { state, result: warn('SEO-09', 'The sitemap works, with minor issues.', ev, data) };
  return { state, result: pass('SEO-09', `The sitemap lists ${plural(locs.length, 'page')}; all ${sample.length} checked load directly.`, [{ url: root.url, detail: `${root.parsed.kind === 'index' ? 'Sitemap index' : 'Sitemap'} found` }], data) };
}

// ---------- SEO-10 ----------

async function checkHreflang(ctx: ScanContext, pages: Page[]): Promise<CheckResult> {
  const withAlt = pages.filter((p) => p.seo.hreflang.length);
  if (!withAlt.length) return na('SEO-10', 'No language versions found (one-language site).');
  const ev: Evidence[] = [];
  let hard = 0, soft = 0;
  for (const p of withAlt) {
    const tags = p.seo.hreflang;
    for (const t of tags) {
      if (!validLangCode(t.lang, true)) { hard++; ev.push({ url: p.url, detail: `"${t.lang}" is not a valid language code`, snippet: `hreflang="${t.lang}" href="${t.href}"` }); }
      if (!isAbsoluteUrl(t.href)) { soft++; ev.push({ url: p.url, detail: 'hreflang address is relative; Google needs the full address', snippet: t.href }); }
    }
    const byLang = new Map<string, Set<string>>();
    for (const t of tags) {
      const abs = resolveUrl(t.href, p.url) ?? t.href;
      const set = byLang.get(t.lang.toLowerCase()) ?? new Set<string>();
      set.add(abs);
      byLang.set(t.lang.toLowerCase(), set);
    }
    for (const [lang, set] of byLang) if (set.size > 1) { hard++; ev.push({ url: p.url, detail: `"${lang}" points to ${set.size} different pages`, snippet: [...set].join(' | ') }); }
    if (!byLang.has('x-default')) { soft++; ev.push({ url: p.url, detail: 'No x-default (fallback for other languages)' }); }
    if (!tags.some((t) => sameUrl(resolveUrl(t.href, p.url) ?? '', p.url))) { soft++; ev.push({ url: p.url, detail: "The page's own language version isn't listed (self-reference missing)" }); }
  }
  const pairs: { from: string; to: string; lang: string }[] = [];
  for (const p of withAlt.slice(0, 3)) {
    for (const t of p.seo.hreflang) {
      const abs = resolveUrl(t.href, p.url);
      if (abs && !sameUrl(abs, p.url) && t.lang.toLowerCase() !== 'x-default' && !pairs.some((x) => x.from === p.url && sameUrl(x.to, abs))) pairs.push({ from: p.url, to: abs, lang: t.lang });
    }
  }
  const sample = pairs.slice(0, 10);
  const responses = await Promise.all(sample.map((x) => ctx.http.get(x.to, { maxBytes: 1_000_000, timeoutMs: 10_000 })));
  responses.forEach((r, i) => {
    const x = sample[i];
    if (r.status !== 200) { hard++; ev.push({ url: x.from, detail: `${x.lang} version doesn't load (${r.status || r.error})`, snippet: x.to }); return; }
    const back = headFacts(r.body, r.finalUrl).hreflang.some((t) => sameUrl(resolveUrl(t.href, r.finalUrl) ?? '', x.from));
    if (!back) { hard++; ev.push({ url: x.from, detail: `The ${x.lang} version doesn't link back to this page`, snippet: x.to }); }
  });
  const languages = [...new Set(withAlt.flatMap((p) => p.seo.hreflang.map((t) => t.lang)))];
  const data = { pagesWithHreflang: withAlt.length, languages, reciprocalChecked: sample.length };
  if (hard) return fail('SEO-10', `Language versions don't point to each other correctly (${plural(hard, 'problem')}).`, ev, data);
  if (soft) return warn('SEO-10', 'Language versions link to each other, with small gaps (x-default, self-reference or relative addresses).', ev, data);
  return pass('SEO-10', `Language versions (${languages.join(', ')}) point to each other correctly.`, undefined, data);
}

// ---------- SEO-11 ----------

async function checkOpenGraph(ctx: ScanContext, pages: Page[]): Promise<CheckResult> {
  const ev: Evidence[] = [];
  const need = ['og:title', 'og:description', 'og:image'];
  let homeMissing: string[] = [];
  let otherMissing = 0;
  pages.forEach((p, i) => {
    const miss = need.filter((k) => !p.seo.og[k]);
    if (!miss.length) return;
    if (i === 0) homeMissing = miss; else otherMissing++;
    ev.push({ url: p.url, detail: `Missing ${miss.join(', ')}` });
  });
  const images = [...new Map(pages.filter((p) => p.seo.og['og:image']).map((p) => [resolveUrl(p.seo.og['og:image'], p.url) ?? p.seo.og['og:image'], p] as const)).entries()].slice(0, 3);
  let broken = 0, small = 0;
  const resps = await Promise.all(images.map(([u]) => ctx.http.get(u, { maxBytes: 64_000, timeoutMs: 10_000 })));
  resps.forEach((r, i) => {
    const [u, p] = images[i];
    const type = r.headers['content-type'] ?? '';
    if (r.status !== 200 || (type && !/^image\//i.test(type) && !/octet-stream/i.test(type))) {
      broken++;
      ev.push({ url: p.url, detail: `Share image doesn't load${r.status !== 200 ? ` (${r.status || r.error})` : ` (served as ${type})`}`, snippet: u });
      return;
    }
    const w = Number(p.seo.og['og:image:width']);
    const h = Number(p.seo.og['og:image:height']);
    if (w && h && (w < 1200 || h < 630)) { small++; ev.push({ url: p.url, detail: `Share image is ${w}×${h}; 1200×630 or larger looks best`, snippet: u }); }
  });
  const home = pages[0];
  const declaredW = home.seo.og['og:image:width'];
  const data = {
    home: Object.fromEntries(need.map((k) => [k, home.seo.og[k] ?? null])),
    imageSize: declaredW ? `${declaredW}×${home.seo.og['og:image:height'] ?? '?'}` : 'not declared',
    twitterCard: home.seo.twitter['twitter:card'] ?? null,
  };
  if (homeMissing.includes('og:title') || homeMissing.includes('og:image') || broken) {
    return fail('SEO-11', broken ? 'The image shown when the site is shared on social media does not load.'
      : `Links to the home page shared on social media will have no ${homeMissing.includes('og:image') ? 'picture' : 'title'}.`, ev, data);
  }
  if (homeMissing.length || otherMissing) return warn('SEO-11', `Social sharing details are missing on ${plural(otherMissing + (homeMissing.length ? 1 : 0), 'page')}.`, ev, data);
  if (small) return warn('SEO-11', 'The social sharing image is smaller than recommended.', ev, data);
  return pass('SEO-11', `Shared links show a title, description and picture${declaredW ? '' : ' (image size not declared, so it was not checked)'}.`, undefined, data);
}

// ---------- SEO-12 / 13 ----------

function checkStructuredData(pages: Page[]): CheckResult {
  const ev: Evidence[] = [];
  let broken = 0, gaps = 0;
  const perPage: { url: string; types: string[] }[] = [];
  for (const p of pages) {
    for (const b of p.seo.jsonLd) if (!b.ok) { broken++; ev.push({ url: p.url, detail: `Structured data has a syntax error: ${b.error}`, snippet: clip(b.raw, 150) }); }
    perPage.push({ url: p.url, types: [...new Set([...allTypes(p.seo.jsonLd), ...p.seo.microdataTypes])] });
  }
  if (!broken && !perPage.some((x) => x.types.length)) return warn('SEO-12', 'No structured data found, so Google gets no extra business details.', undefined, { perPage });
  const typesOf = (url: string) => perPage.find((x) => x.url === url)?.types ?? [];
  const home = perPage[0];
  if (!home.types.some((t) => ORG_TYPES.has(t))) { gaps++; ev.push({ url: home.url, detail: 'Home page has no Organization (business details) data' }); }
  if (!home.types.includes('WebSite')) { gaps++; ev.push({ url: home.url, detail: 'Home page has no WebSite data' }); }
  const inner = pages.slice(1).filter((p) => !['cart', 'checkout'].includes(p.snap.kind));
  if (inner.length && !inner.some((p) => typesOf(p.url).includes('BreadcrumbList'))) {
    gaps++; ev.push({ url: inner[0].url, detail: `None of the ${plural(inner.length, 'inner page')} has Breadcrumb data` });
  }
  for (const p of pages.filter((x) => x.snap.kind === 'blog')) {
    if (!typesOf(p.url).some((t) => ARTICLE_TYPES.has(t) || t === 'Blog' || t === 'CollectionPage')) { gaps++; ev.push({ url: p.url, detail: 'Blog page has no Article / BlogPosting data' }); }
  }
  if (broken) return fail('SEO-12', `${plural(broken, 'block')} of structured data can't be read by Google (syntax error).`, ev, { perPage });
  if (gaps) return warn('SEO-12', `Structured data is present but incomplete (${plural(gaps, 'gap')}).`, ev, { perPage });
  return pass('SEO-12', 'Structured data reads correctly, with business, website and breadcrumb details.', undefined, { perPage });
}

async function checkProductSchemaAll(ctx: ScanContext, pages: Page[]): Promise<CheckResult> {
  if (!ctx.detection.isStore) return na('SEO-13', "Not an online store, so product schema doesn't apply.");
  const targets: { url: string; html: string; seo: Pick<PageSeo, 'jsonLd' | 'microdataTypes'> }[] =
    pages.filter((p) => p.snap.kind === 'product').map((p) => ({ url: p.url, html: p.snap.html, seo: p.seo }));
  if (!targets.length) {
    const link = pages.flatMap((p) => p.seo.links.map((l) => resolveUrl(l, p.url)))
      .find((u): u is string => !!u && sameOrigin(u, ctx.origin) && /\/(products?|p)\/[^/?#]+/i.test(new URL(u).pathname));
    if (link) {
      const r = await ctx.http.get(link, { maxBytes: 2_000_000 });
      if (r.status === 200) targets.push({ url: r.finalUrl, html: r.body, seo: extractSeo(r.body, r.finalUrl) });
    }
  }
  if (!targets.length) return manual('SEO-13', "No product page was found in this scan; open one product page and check its price and stock data with Google's Rich Results Test.");
  const ev: Evidence[] = [];
  let bad = 0;
  const perPage = targets.map((t) => {
    const r = checkProductSchema(t.seo, t.html);
    if (!r.found) { bad++; ev.push({ url: t.url, detail: 'No Product structured data' }); }
    else if (r.missing.length) { bad++; ev.push({ url: t.url, detail: `Product data is missing ${r.missing.join(', ')}`, snippet: r.name }); }
    else ev.push({ url: t.url, detail: `Product data complete (${r.source})${r.hasRating ? '; includes review stars — make sure they come from real reviews' : ''}`, snippet: r.name });
    return { url: t.url, ...r };
  });
  if (bad) return fail('SEO-13', `${bad} of ${plural(targets.length, 'product page')} don't give Google price, currency and stock details.`, ev, { perPage });
  return pass('SEO-13', `Product pages give Google price, currency and stock details (${plural(targets.length, 'page')} checked).`, ev, { perPage });
}

// ---------- SEO-14 ----------

const WEAK_ALT = /^(?:(?:img|image|photo|picture|dsc|untitled)?[\s_-]*\d*\.(?:jpe?g|png|gif|webp|svg|avif)|image|photo|picture|img|logo|banner|icon)$/i;

function checkAlt(pages: Page[]): CheckResult {
  const ev: Evidence[] = [];
  let total = 0, missing = 0, weak = 0;
  for (const p of pages) {
    for (const img of p.seo.images) {
      if (img.decorative || img.tiny) continue;
      total++;
      if (img.alt === null) { missing++; ev.push({ url: p.url, detail: 'Image has no alt text', snippet: img.snippet }); }
      else if (WEAK_ALT.test(img.alt.trim())) { weak++; ev.push({ url: p.url, detail: `Alt text "${img.alt}" doesn't describe the image`, snippet: img.snippet }); }
    }
  }
  const data = { images: total, missing, unhelpful: weak };
  if (!total) return na('SEO-14', 'No content images on the checked pages.');
  if (missing >= 3 || (missing && missing / total > 0.2)) return fail('SEO-14', `${missing} of ${plural(total, 'image')} have no description (alt text).`, ev, data);
  if (missing || weak) return warn('SEO-14', `${missing + weak} of ${plural(total, 'image')} have missing or unhelpful descriptions.`, ev, data);
  return pass('SEO-14', `All ${plural(total, 'content image')} have descriptions.`, undefined, data);
}

// ---------- SEO-15 ----------

function checkUrlHygiene(ctx: ScanContext, pages: Page[], sitemap: SitemapState): CheckResult {
  const urls = new Set<string>();
  for (const p of pages) {
    urls.add(p.url);
    for (const l of p.seo.links) { const u = resolveUrl(l, p.url); if (u && /^https?:/.test(u) && sameOrigin(u, ctx.origin)) urls.add(u.replace(/#.*$/, '')); }
  }
  for (const l of sitemap.locs.slice(0, 500)) urls.add(l);
  const ev: Evidence[] = [];
  const byPath = new Map<string, Set<string>>();
  for (const u of [...urls].slice(0, 800)) {
    const notes = urlHygiene(u);
    if (notes.length) ev.push({ url: u, detail: notes.join(', ') });
    try { const x = new URL(u); if (x.search) { const s = byPath.get(x.pathname) ?? new Set<string>(); s.add(x.search); byPath.set(x.pathname, s); } } catch { /* ignore */ }
  }
  for (const [path, set] of byPath) if (set.size >= 3) ev.push({ url: ctx.origin + path, detail: `${set.size} parameter versions of the same page are linked — check they are canonicalised`, snippet: [...set].slice(0, 3).join(' ') });
  return manual('SEO-15', ev.length
    ? `${plural(ev.length, 'address', 'addresses')} may need cleaning up (capitals, underscores, session IDs or parameters); a developer should review.`
    : `No address problems spotted in ${plural(urls.size, 'address', 'addresses')}; a developer should confirm the URL structure.`, ev);
}

// ---------- SEO-16 / 17 ----------

function checkLang(pages: Page[]): CheckResult {
  const ev: Evidence[] = [];
  let missing = 0, invalid = 0, mismatch = 0;
  for (const p of pages) {
    const l = p.seo.lang;
    if (!l) { missing++; ev.push({ url: p.url, detail: 'No lang attribute on <html>' }); continue; }
    if (!validLangCode(l)) { invalid++; ev.push({ url: p.url, detail: `"${l}" is not a valid language code`, snippet: `<html lang="${l}">` }); continue; }
    if (langMatchesText(l, p.seo.mainText) === false) { mismatch++; ev.push({ url: p.url, detail: `Page says lang="${l}" but the text looks like a different language`, snippet: clip(p.seo.mainText, 100) }); }
  }
  const langs = [...new Set(pages.map((p) => p.seo.lang).filter(Boolean))];
  if (missing || invalid) return fail('SEO-16', `${missing + invalid} of ${plural(pages.length, 'page')} don't set a valid page language.`, ev, { langs });
  if (mismatch) return warn('SEO-16', `${mismatch} of ${plural(pages.length, 'page')} set a language that doesn't seem to match the text.`, ev, { langs });
  return pass('SEO-16', `The page language is set (${langs.join(', ')}).`, undefined, { langs });
}

async function checkFavicon(ctx: ScanContext, pages: Page[]): Promise<CheckResult> {
  const home = pages[0];
  const declared = home.seo.icons.map((i) => ({ rel: i.rel, url: resolveUrl(i.href, home.url) }))
    .filter((i): i is { rel: string; url: string } => !!i.url && !i.url.startsWith('data:'));
  const dataIcon = home.seo.icons.some((i) => i.href.startsWith('data:') && !/apple-touch/.test(i.rel));
  const tabIcons = declared.filter((i) => !/apple-touch|mask-icon/.test(i.rel));
  const touch = declared.filter((i) => /apple-touch/.test(i.rel));
  const toTry = [...tabIcons.slice(0, 2), ...touch.slice(0, 1)];
  if (!tabIcons.length && !dataIcon) toTry.push({ rel: 'fallback', url: `${ctx.origin}/favicon.ico` });
  const loads = (r: HttpResponse) => r.status === 200 && !looksLikeHtml(r.body, r.headers['content-type']) && (r.body.length > 0 || Number(r.headers['content-length']) > 0);
  const rs = await Promise.all(toTry.map((i) => ctx.http.get(i.url, { maxBytes: 100_000, timeoutMs: 10_000 })));
  const ev: Evidence[] = [];
  let tabOk = dataIcon, touchOk = false, brokenDeclared = 0;
  rs.forEach((r, i) => {
    const icon = toTry[i];
    const ok = loads(r);
    if (ok && /apple-touch/.test(icon.rel)) touchOk = true;
    else if (ok) tabOk = true;
    if (!ok && icon.rel !== 'fallback') { brokenDeclared++; ev.push({ url: home.url, detail: `Icon doesn't load (${r.status || r.error})`, snippet: `<link rel="${icon.rel}" href="${icon.url}">` }); }
    if (!ok && icon.rel === 'fallback') ev.push({ url: icon.url, detail: `No icon <link> tag, and /favicon.ico returns ${r.status || r.error}` });
    if (ok) ev.push({ url: icon.url, detail: `${icon.rel === 'fallback' ? '/favicon.ico (no <link> tag)' : icon.rel} loads` });
  });
  const data = { declared: declared.map((d) => d.url), touchIcon: touchOk };
  if (!tabOk) return fail('SEO-17', 'The site has no browser tab icon (favicon), or it does not load.', ev, data);
  if (brokenDeclared) return warn('SEO-17', 'The browser tab icon works, but one of the declared icons is broken.', ev, data);
  return pass('SEO-17', touchOk ? 'The browser tab icon and phone home-screen icon load.' : 'The browser tab icon loads (no Apple touch icon for phone home screens).', ev, data);
}

// ---------- SEO-18 ----------

function checkDuplicates(pages: Page[]): CheckResult {
  const ev: Evidence[] = [];
  for (let i = 0; i < pages.length; i++) {
    for (let j = i + 1; j < pages.length; j++) {
      const a = pages[i], b = pages[j];
      const ts = a.seo.title && b.seo.title ? titleSimilarity(a.seo.title, b.seo.title) : 0;
      const bs = a.seo.wordCount > 30 && b.seo.wordCount > 30 ? textSimilarity(a.seo.mainText, b.seo.mainText) : 0;
      if (bs >= 0.8 || (ts >= 0.8 && bs >= 0.5)) {
        ev.push({ url: a.url, detail: `Very similar to ${b.url} (text ${Math.round(bs * 100)}% alike, title ${Math.round(ts * 100)}% alike)`, snippet: `${a.seo.title ?? ''} | ${b.seo.title ?? ''}` });
      } else if (ts >= 0.8 && a.seo.title !== b.seo.title) {
        ev.push({ url: a.url, detail: `Title is nearly the same as ${b.url}`, snippet: `${a.seo.title} | ${b.seo.title}` });
      }
    }
  }
  for (const p of pages) {
    if (['home', 'contact', 'cart', 'checkout'].includes(p.snap.kind)) continue;
    if (p.seo.wordCount < 150) ev.push({ url: p.url, detail: `Thin page: about ${plural(p.seo.wordCount, "word")} of main text` });
  }
  return manual('SEO-18', ev.length
    ? `${plural(ev.length, 'possible thin or duplicate page')} found automatically — someone should check these pages.`
    : `No near-duplicate or thin pages spotted among ${plural(pages.length, 'checked page')}; someone should still glance over similar pages.`, ev);
}

// ---------- SEO-19 / 20 / 21 ----------

async function checkFilters(ctx: ScanContext, pages: Page[]): Promise<CheckResult> {
  if (!ctx.detection.isStore) return na('SEO-19', "Not an online store, so filtered shop pages don't apply.");
  let cats = pages.filter((p) => p.snap.kind === 'category').map((p) => p.url);
  if (!cats.length) {
    cats = [...new Set(pages.flatMap((p) => p.seo.links.map((l) => resolveUrl(l, p.url)))
      .filter((u): u is string => !!u && sameOrigin(u, ctx.origin) && /\/(collections|category|product-category|shop|c)\/[^/?#]+\/?$/i.test(new URL(u).pathname)))];
  }
  if (!cats.length) return manual('SEO-19', 'No category page was found; a developer should check that filtered and sorted shop pages are canonicalised or noindexed.');
  const platform = ctx.detection.platform;
  const sortParam = platform === 'shopify' ? 'sort_by=price-ascending' : platform === 'woocommerce' ? 'orderby=price' : platform === 'magento' ? 'product_list_order=price' : 'sort=price';
  const variants: { url: string; base: string; kind: 'page' | 'sort' }[] = [];
  for (const c of cats.slice(0, 2)) {
    const base = c.replace(/[?#].*$/, '');
    variants.push({ url: `${base}?${sortParam}`, base, kind: 'sort' }, { url: `${base}?page=2`, base, kind: 'page' });
  }
  const rs = await Promise.all(variants.map((v) => ctx.http.get(v.url, { maxBytes: 1_000_000, timeoutMs: 10_000 })));
  const ev: Evidence[] = [];
  rs.forEach((r, i) => {
    const v = variants[i];
    if (r.status !== 200) { ev.push({ url: v.url, detail: `Returns ${r.status || r.error}` }); return; }
    const head = headFacts(r.body, r.finalUrl);
    const canon = head.canonicals[0] ? resolveUrl(head.canonicals[0], r.finalUrl) : null;
    const noindex = head.metaRobots.some(saysNoindex) || saysNoindex(r.headers['x-robots-tag']);
    let detail: string;
    if (v.kind === 'sort') {
      detail = noindex ? 'Sorted version is noindexed (good)'
        : canon && sameUrl(canon, v.base) ? 'Sorted version canonicalises to the plain category (good)'
        : canon ? `Sorted version canonicalises to ${canon} — check` : 'Sorted version has no canonical and is indexable — check';
    } else {
      detail = canon && sameUrl(canon, r.finalUrl) ? "Page 2 canonicalises to itself (Google's recommendation)"
        : canon && sameUrl(canon, v.base) ? 'Page 2 canonicalises to page 1 — Google recommends each page names itself'
        : canon ? `Page 2 canonicalises to ${canon}` : 'Page 2 has no canonical';
    }
    ev.push({ url: v.url, detail, snippet: canon ?? undefined });
  });
  return manual('SEO-19', 'SiteProof loaded sorted and paginated versions of category pages; a developer should confirm the canonical / noindex setup below.', ev);
}

async function checkShopifyDuplicates(ctx: ScanContext, pages: Page[]): Promise<CheckResult> {
  if (ctx.detection.platform !== 'shopify') return na('SEO-20', 'Not a Shopify store.');
  const handleOf = (u: string) => { try { return /\/products\/([^/?#]+)/.exec(new URL(u).pathname)?.[1] ?? null; } catch { return null; } };
  let handle: string | null = null;
  for (const p of pages) { if (p.snap.kind === 'product') handle = handleOf(p.url); if (handle) break; }
  if (!handle) {
    outer: for (const p of pages) for (const l of p.seo.links) {
      const u = resolveUrl(l, p.url);
      if (u && sameOrigin(u, ctx.origin)) handle = handleOf(u);
      if (handle) break outer;
    }
  }
  if (!handle) return manual('SEO-20', 'No product was found to test; open /collections/all/products/<product> and check its canonical points to /products/<product>.');
  const url = `${ctx.origin}/collections/all/products/${handle}`;
  const r = await ctx.http.get(url, { maxBytes: 2_000_000 });
  if (r.status !== 200) return blocked('SEO-20', `The collection version of a product didn't load (${r.status || r.error}).`, [{ url, detail: `HTTP ${r.status || r.error}` }]);
  if (!/\/collections\//.test(new URL(r.finalUrl).pathname)) return pass('SEO-20', 'Collection product addresses redirect to the main product address.', [{ url, detail: `Redirects to ${r.finalUrl}` }]);
  const head = headFacts(r.body, r.finalUrl);
  const canon = head.canonicals[0] ? resolveUrl(head.canonicals[0], r.finalUrl) : null;
  const esc = handle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ok = !!canon && !/\/collections\//.test(new URL(canon).pathname) && new RegExp(`/products/${esc}/?$`).test(new URL(canon).pathname);
  const ev: Evidence[] = [{ url, detail: canon ? `Canonical: ${canon}` : 'No canonical tag', snippet: canon ?? undefined }];
  if (ok) return pass('SEO-20', 'Product pages reached through a collection point Google to the main product address.', ev);
  return fail('SEO-20', 'Product pages reached through a collection are duplicates in Google: their canonical does not point to /products/….', ev);
}

async function checkWpLeftovers(ctx: ScanContext, pages: Page[], sitemap: SitemapState): Promise<CheckResult> {
  if (!['wordpress', 'woocommerce'].includes(ctx.detection.platform)) return na('SEO-21', 'Not a WordPress site.');
  const ev: Evidence[] = [];
  const [p1, att] = await Promise.all([
    ctx.http.get(`${ctx.origin}/?p=1`, { follow: false, maxBytes: 300_000 }),
    ctx.http.get(`${ctx.origin}/?attachment_id=1`, { follow: false, maxBytes: 300_000 }),
  ]);
  const describe = (r: HttpResponse, label: string) => {
    if (isRedirect(r.status)) return `${label} redirects to ${r.headers.location ?? '?'} (good)`;
    if (r.status === 200) {
      const h = headFacts(r.body, r.url);
      const ni = h.metaRobots.some(saysNoindex) || saysNoindex(r.headers['x-robots-tag']);
      const canon = h.canonicals[0];
      return `${label} shows a page (200)${ni ? ', noindexed' : ''}${canon ? `, canonical ${canon}` : ', no canonical'} — check`;
    }
    return `${label} returns ${r.status || r.error}`;
  };
  ev.push({ url: `${ctx.origin}/?p=1`, detail: describe(p1, 'ID address ?p=1') });
  ev.push({ url: `${ctx.origin}/?attachment_id=1`, detail: describe(att, 'Attachment page ?attachment_id=1') });
  const attachSitemaps = sitemap.sitemapUrls.filter((u) => /attachment/i.test(u));
  const tagSitemaps = sitemap.sitemapUrls.filter((u) => /(post_tag|tag-sitemap)/i.test(u));
  const attachLocs = sitemap.locs.filter((u) => /\/attachment\/|attachment_id=/i.test(u));
  if (attachSitemaps.length || attachLocs.length) ev.push({ url: attachSitemaps[0] ?? attachLocs[0], detail: `Attachment pages are listed in the sitemap (${attachSitemaps.length + attachLocs.length})` });
  if (tagSitemaps.length) ev.push({ url: tagSitemaps[0], detail: 'Tag archives are listed in the sitemap — check they are not thin' });
  const tagLink = pages.flatMap((p) => p.seo.links.map((l) => resolveUrl(l, p.url))).find((u): u is string => !!u && sameOrigin(u, ctx.origin) && /\/tag\/[^/]+/.test(u));
  if (tagLink) {
    const r = await ctx.http.get(tagLink, { maxBytes: 1_000_000 });
    if (r.status === 200) {
      const h = extractSeo(r.body, r.finalUrl);
      const ni = h.metaRobots.some(saysNoindex) || saysNoindex(r.headers['x-robots-tag']);
      ev.push({ url: tagLink, detail: `Tag archive ${ni ? 'is noindexed (good)' : `is indexable with about ${h.wordCount} words`}` });
    }
  }
  return manual('SEO-21', 'SiteProof probed common WordPress leftover pages; a developer should confirm none are thin pages in Google.', ev);
}

// ---------- module ----------

export const seoModule: CheckModule = {
  name: 'SEO',
  covers: IDS,
  timeoutMs: 90_000,
  async run(ctx) {
    const seen = new Set<string>();
    const pages: Page[] = [];
    for (const snap of ctx.pages) {
      const url = snap.finalUrl || snap.url;
      if (seen.has(url) || !snap.html || snap.status === 0 || snap.status >= 400) continue;
      seen.add(url);
      pages.push({ snap, url, seo: extractSeo(snap.html, url) });
    }
    if (!pages.length && ctx.home.status === 200) {
      // no browser pages: fall back to the raw home page
      const snap: PageSnapshot = { url: ctx.home.url, finalUrl: ctx.home.finalUrl, kind: 'home', status: 200, headers: ctx.home.headers, html: ctx.home.body, title: '', consoleErrors: [], requests: [], loadMs: 0 };
      pages.push({ snap, url: snap.finalUrl, seo: extractSeo(snap.html, snap.finalUrl) });
    }
    if (!pages.length) {
      const st = ctx.pages[0]?.status || ctx.home.status;
      const why = st ? `the site answered with error ${st}` : 'no page could be loaded';
      return IDS.map((id) => blocked(id, `SEO could not be checked: ${why}.`, [{ url: ctx.home.finalUrl, detail: `Home page status ${st || ctx.home.error}` }]));
    }

    const robotsP = loadRobots(ctx);
    const sitemapP = robotsP.then((r) => checkSitemap(ctx, r));
    const [robots, sitemap, canonical, hreflang, og, product, favicon, filters, shopify] = await Promise.all([
      robotsP,
      sitemapP,
      checkCanonical(ctx, pages),
      checkHreflang(ctx, pages),
      checkOpenGraph(ctx, pages),
      checkProductSchemaAll(ctx, pages),
      checkFavicon(ctx, pages),
      checkFilters(ctx, pages),
      checkShopifyDuplicates(ctx, pages),
    ]);
    const wp = await checkWpLeftovers(ctx, pages, sitemap.state);

    return [
      checkTitles(pages),
      checkDescriptions(pages),
      checkH1(pages),
      checkHeadingOrder(pages),
      canonical,
      checkLiveIndexing(ctx, pages),
      checkStagingIndexing(ctx, pages, robots),
      checkRobots(ctx, robots),
      sitemap.result,
      hreflang,
      og,
      checkStructuredData(pages),
      product,
      checkAlt(pages),
      checkUrlHygiene(ctx, pages, sitemap.state),
      checkLang(pages),
      favicon,
      checkDuplicates(pages),
      filters,
      shopify,
      wp,
    ];
  },
};

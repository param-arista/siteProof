/**
 * Content checks: FUN-01..07 and FUN-13. Reads the crawled pages (ctx.pages)
 * and checks links with plain HTTP (ctx.http). Pure rules live in
 * lib/content-rules.ts.
 */
import { clip, fail, pass, plural, warn } from '../core/result.js';
import type { CheckModule, CheckResult, Evidence, HttpResponse, ScanContext } from '../core/types.js';
import {
  LEGAL_LABELS, copyrightYear, currentYears, dedupeLinks, externalVerdict, extractLinks, failedAssets,
  failedXhr, findLegalLinks, findPlaceholders, footerText, groupConsoleErrors, internalVerdict, pool,
  type FoundLink, type LegalKind, type LinkVerdict,
} from './lib/content-rules.js';

const INTERNAL_CAP = 200;
const EXTERNAL_CAP = 80;
const EXTERNAL_PER_HOST = 10;
/** Stop starting new link checks after this, so the module never hits its time limit. */
const LINK_BUDGET_MS = 100_000;

function allLinks(ctx: ScanContext): { internal: FoundLink[]; external: FoundLink[] } {
  const internal: FoundLink[] = [];
  const external: FoundLink[] = [];
  for (const p of ctx.pages) {
    if (!p.html) continue;
    const l = extractLinks(p.html, p.finalUrl || p.url, ctx.origin);
    internal.push(...l.internal);
    external.push(...l.external);
  }
  return { internal, external };
}

/** HEAD first; GET when the server doesn't like HEAD (or answers it wrongly). */
async function checkUrl(ctx: ScanContext, url: string, timeoutMs: number): Promise<HttpResponse> {
  const head = await ctx.http.request(url, { method: 'HEAD', timeoutMs, maxBytes: 1024 });
  if (head.status === 0 || [403, 404, 405, 406, 501].includes(head.status)) {
    return ctx.http.get(url, { timeoutMs, maxBytes: 16 * 1024 });
  }
  return head;
}

const statusText = (r: HttpResponse) => (r.status ? `HTTP ${r.status}` : `no response${r.error ? ` (${clip(r.error, 80)})` : ''}`);

async function fun01(ctx: ScanContext, internal: FoundLink[], deadline: number): Promise<CheckResult> {
  const links = dedupeLinks(internal, INTERNAL_CAP);
  if (!links.length) return pass('FUN-01', 'No links inside the site were found to check.', undefined, { checked: 0 });
  // Pages the browser already loaded don't need another request.
  const known = new Map<string, number>();
  for (const p of ctx.pages) { if (p.status) { known.set(p.url, p.status); known.set(p.finalUrl, p.status); } }
  let skipped = 0;
  const results = await pool(links, 4, async (l) => {
    const k = known.get(l.url);
    if (k !== undefined) return { l, status: k, verdict: internalVerdict(k), r: undefined as HttpResponse | undefined };
    if (Date.now() > deadline) { skipped++; return { l, status: -1, verdict: 'unknown' as LinkVerdict, r: undefined }; }
    const r = await checkUrl(ctx, l.url, 10_000);
    return { l, status: r.status, verdict: internalVerdict(r.status), r };
  });
  const broken = results.filter((x) => x.verdict === 'broken');
  const needLogin = results.filter((x) => x.verdict === 'blocked');
  const evidence: Evidence[] = broken.map((x) => ({
    url: x.l.foundOn,
    detail: `"${x.l.text || x.l.url}" → ${x.r ? statusText(x.r) : `HTTP ${x.status}`}${x.l.pages.length > 1 ? ` (on ${plural(x.l.pages.length, 'page')})` : ''}`,
    snippet: x.l.url,
  }));
  const checked = results.length - skipped;
  const data = {
    checked, skipped, broken: broken.map((x) => ({ url: x.l.url, status: x.status, pages: x.l.pages })),
    needLogin: needLogin.map((x) => x.l.url), capped: links.length >= INTERNAL_CAP,
  };
  if (broken.length) return fail('FUN-01', `${plural(broken.length, 'link')} inside the site ${broken.length === 1 ? 'is' : 'are'} broken.`, evidence, data);
  const note = skipped ? ` (${skipped} not checked — time limit)` : '';
  return pass('FUN-01', `All ${plural(checked, 'link')} inside the site work${note}.`, undefined, data);
}

async function fun02(ctx: ScanContext, external: FoundLink[], deadline: number): Promise<CheckResult> {
  const perHost = new Map<string, number>();
  const all = dedupeLinks(external, 10_000);
  const capped = all.filter((l) => {
    const h = new URL(l.url).host;
    const n = perHost.get(h) ?? 0;
    perHost.set(h, n + 1);
    return n < EXTERNAL_PER_HOST;
  }).slice(0, EXTERNAL_CAP);
  if (!capped.length) return pass('FUN-02', 'The site has no links to other websites to check.', undefined, { checked: 0 });
  let skipped = 0;
  const results = await pool(capped, 8, async (l) => {
    if (Date.now() > deadline) { skipped++; return null; }
    const r = await ctx.http.get(l.url, { timeoutMs: 8000, maxBytes: 8 * 1024 });
    // The SSRF guard refuses private addresses: not a public link we can judge.
    if (r.status === 0 && r.error && /internal address|private network|Only http/i.test(r.error)) return null;
    return { l, r, verdict: externalVerdict(r.status, r.error) };
  });
  const done = results.filter((x): x is NonNullable<typeof x> => !!x);
  const broken = done.filter((x) => x.verdict === 'broken');
  const unconfirmed = done.filter((x) => x.verdict === 'blocked');
  const ev = (x: (typeof done)[number]): Evidence => ({ url: x.l.foundOn, detail: `"${x.l.text || x.l.url}" → ${statusText(x.r)}`, snippet: x.l.url });
  const data = {
    checked: done.length, skipped, totalExternal: all.length,
    broken: broken.map((x) => ({ url: x.l.url, status: x.r.status, error: x.r.error, pages: x.l.pages })),
    couldNotCheck: unconfirmed.map((x) => ({ url: x.l.url, status: x.r.status, error: x.r.error })),
  };
  if (broken.length) {
    return fail('FUN-02', `${plural(broken.length, 'link')} to other websites ${broken.length === 1 ? 'is' : 'are'} broken.`, [...broken.map(ev), ...unconfirmed.map(ev)], data);
  }
  if (unconfirmed.length) {
    return warn('FUN-02', `${plural(unconfirmed.length, 'link')} to other websites couldn't be confirmed (the site blocks automatic checks or didn't answer); click ${unconfirmed.length === 1 ? 'it' : 'them'} by hand.`, unconfirmed.map(ev), data);
  }
  return pass('FUN-02', `All ${plural(done.length, 'link')} to other websites work.`, undefined, data);
}

function fun03(ctx: ScanContext): CheckResult {
  const bad = failedAssets(ctx.pages);
  if (!bad.length) return pass('FUN-03', 'All images, styles, scripts and fonts loaded.');
  const kinds = [...new Set(bad.map((b) => b.resourceType))].join(', ');
  return fail('FUN-03', `${plural(bad.length, 'file')} (${kinds}) failed to load.`, bad.map((b) => ({
    url: b.pages[0],
    detail: `${b.resourceType} ${b.status ? `HTTP ${b.status}` : b.failure ?? 'failed'}`,
    snippet: b.url,
  })), { failed: bad });
}

function fun04(ctx: ScanContext): CheckResult {
  const { groups, resourceErrors } = groupConsoleErrors(ctx.pages, ctx.origin);
  if (!groups.length) return pass('FUN-04', 'No code errors appeared in the browser.', undefined, { resourceErrors });
  const total = groups.reduce((s, g) => s + g.count, 0);
  const serious = groups.some((g) => g.uncaught || g.firstParty);
  const evidence = groups.map((g) => ({
    url: g.pages[0],
    detail: `${g.count > 1 ? `${g.count}× ` : ''}${g.uncaught ? 'Uncaught error' : 'Console error'}${g.pages.length > 1 ? ` on ${plural(g.pages.length, 'page')}` : ''}`,
    snippet: clip(g.text, 300),
  }));
  const diff = groups.length < total ? ` (${groups.length} different)` : '';
  const data = { groups, resourceErrors };
  return serious
    ? fail('FUN-04', `${plural(total, 'code error')} appeared in the browser${diff}.`, evidence, data)
    : warn('FUN-04', `${plural(total, 'code error')} appeared in the browser${diff}, all from third-party scripts.`, evidence, data);
}

function fun05(ctx: ScanContext): CheckResult {
  const bad = failedXhr(ctx.pages);
  if (!bad.length) return pass('FUN-05', 'No background requests failed.');
  const own = bad.filter((b) => b.url.startsWith(ctx.origin));
  const evidence = bad.map((b) => ({ url: b.pages[0], detail: `${b.resourceType.toUpperCase()} ${b.status ? `HTTP ${b.status}` : b.failure ?? 'failed'}`, snippet: clip(b.url, 200) }));
  if (own.length) return fail('FUN-05', `${plural(bad.length, 'background request')} failed${own.length < bad.length ? ` (${own.length} to the site itself)` : ''}.`, evidence, { failed: bad });
  return warn('FUN-05', `${plural(bad.length, 'background request')} to other services failed.`, evidence, { failed: bad });
}

function fun06(ctx: ScanContext): CheckResult {
  const evidence: Evidence[] = [];
  const labels = new Set<string>();
  for (const p of ctx.pages) {
    if (!p.html) continue;
    for (const h of findPlaceholders(p.html)) {
      labels.add(h.label);
      evidence.push({ url: p.finalUrl || p.url, detail: h.label, snippet: clip(h.snippet, 200) });
    }
  }
  if (!evidence.length) return pass('FUN-06', 'No dummy text or demo content found.');
  const pages = new Set(evidence.map((e) => e.url)).size;
  return fail('FUN-06', `Dummy or demo content is still on ${plural(pages, 'page')} (${[...labels].join(', ')}).`, evidence, { labels: [...labels] });
}

function fun07(ctx: ScanContext): CheckResult {
  const years = currentYears();
  const current = Math.max(...years);
  const found: { url: string; year: number; snippet: string }[] = [];
  for (const p of ctx.pages) {
    if (!p.html) continue;
    const c = copyrightYear(footerText(p.html));
    if (c) found.push({ url: p.finalUrl || p.url, ...c });
  }
  if (!found.length) return pass('FUN-07', 'The footer shows no copyright year, so nothing is out of date.', undefined, { currentYear: current });
  const old = found.filter((f) => !years.includes(f.year) && f.year < current);
  const future = found.filter((f) => f.year > current);
  const ev = (f: (typeof found)[number]): Evidence => ({ url: f.url, detail: `Footer year ${f.year}`, snippet: clip(f.snippet, 160) });
  const data = { currentYear: current, found };
  if (old.length) return fail('FUN-07', `The footer copyright year is ${old[0].year}; it should be ${current}.`, old.map(ev), data);
  if (future.length) return warn('FUN-07', `The footer copyright year is ${future[0].year}, which is in the future.`, future.map(ev), data);
  return pass('FUN-07', `The footer copyright year is current (${current}).`, [ev(found[0])], data);
}

async function fun13(ctx: ScanContext, links: FoundLink[]): Promise<CheckResult> {
  const store = ctx.detection.isStore;
  const needed: LegalKind[] = store ? ['privacy', 'terms', 'refund', 'shipping', 'contact'] : ['privacy', 'terms'];
  const found = findLegalLinks(links);
  const checks = await Promise.all(needed.map(async (k) => {
    const link = found[k];
    if (!link) return { k, link, r: undefined };
    const r = await ctx.http.get(link.url, { timeoutMs: 10_000, maxBytes: 32 * 1024 });
    return { k, link, r };
  }));
  const ok = (r?: HttpResponse) => !!r && r.status >= 200 && r.status < 400;
  const missing = checks.filter((c) => !c.link).map((c) => c.k);
  const broken = checks.filter((c) => c.r && !ok(c.r));
  const evidence: Evidence[] = [
    ...missing.map((k) => ({ detail: `${LEGAL_LABELS[k]}: no link found on the pages checked` })),
    ...broken.map((c) => ({ url: c.link!.foundOn, detail: `${LEGAL_LABELS[c.k]} link is broken (${statusText(c.r!)})`, snippet: c.link!.url })),
    ...checks.filter((c) => ok(c.r)).map((c) => ({ url: c.link!.url, detail: `${LEGAL_LABELS[c.k]} found` })),
  ];
  const data = { store, needed, links: Object.fromEntries(checks.map((c) => [c.k, c.link ? { url: c.link.url, status: c.r?.status } : null])) };
  const problems = [...missing.map((k) => `${LEGAL_LABELS[k]} missing`), ...broken.map((c) => `${LEGAL_LABELS[c.k]} broken`)];
  if (!problems.length) {
    return pass('FUN-13', store ? 'Privacy, terms, refund, shipping and contact pages are all linked and open.' : 'Privacy and terms pages are linked and open.', evidence, data);
  }
  // A brochure site without terms is weaker than a missing privacy policy.
  if (!store && !broken.length && missing.length === 1 && missing[0] === 'terms') {
    return warn('FUN-13', 'There is a privacy policy but no terms and conditions page linked.', evidence, data);
  }
  return fail('FUN-13', `Legal pages need attention: ${problems.join(', ')}.`, evidence, data);
}

export const contentModule: CheckModule = {
  name: 'Content',
  covers: ['FUN-01', 'FUN-02', 'FUN-03', 'FUN-04', 'FUN-05', 'FUN-06', 'FUN-07', 'FUN-13'],
  timeoutMs: 150_000,
  async run(ctx) {
    const { internal, external } = allLinks(ctx);
    const deadline = Date.now() + LINK_BUDGET_MS;
    const [r1, r2, r13] = await Promise.all([fun01(ctx, internal, deadline), fun02(ctx, external, deadline), fun13(ctx, [...internal, ...external])]);
    return [r1, r2, fun03(ctx), fun04(ctx), fun05(ctx), fun06(ctx), fun07(ctx), r13];
  },
};

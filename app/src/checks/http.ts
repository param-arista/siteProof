/**
 * HTTP checks: HTTP-01..12 (checklist section 1).
 * Pure rules live in lib/http-rules.ts; this file only gathers responses.
 */
import { config } from '../core/config.js';
import { blocked, fail, info, manual, na, pass, plural, warn } from '../core/result.js';
import { guardedFetch } from '../core/http.js';
import { assertPublicTarget } from '../core/ssrf.js';
import type { CheckModule, CheckResult, Evidence, ScanContext } from '../core/types.js';
import {
  botChallenge, cacheLifetime, htmlTitle, isFirstParty, isHttpsUpgrade, isLongCache, median, toggleTrailingSlash, ttfbVerdict, wwwTwin,
} from './lib/http-rules.js';
import { mapLimit, shortUrl } from './lib/http-util.js';
import { looksLikeInterception, readCertificate } from './lib/security-tls.js';

const ID = (n: number) => `HTTP-${String(n).padStart(2, '0')}`;

function checkHome(ctx: ScanContext): CheckResult {
  const h = ctx.home;
  const ev: Evidence[] = [{ url: h.finalUrl, detail: `Status ${h.status}, answered in ${h.totalMs} ms` }];
  if (h.error) return fail(ID(1), `The home page didn't open (${h.error}).`, ev);
  const shield = botChallenge(h);
  if (shield) return blocked(ID(1), `A bot-protection page (${shield}) answered instead of the site, so SiteProof couldn't load it.`, ev);
  if (h.status !== 200) return fail(ID(1), `The home page answers with an error (status ${h.status}).`, ev, { status: h.status });
  if (h.totalMs > 10_000) return fail(ID(1), `The home page took ${(h.totalMs / 1000).toFixed(1)} seconds to open (limit 10).`, ev, { totalMs: h.totalMs });
  return pass(ID(1), 'The home page opens normally.', ev, { status: h.status, totalMs: h.totalMs });
}

async function checkHttpsRedirect(ctx: ScanContext): Promise<CheckResult> {
  const start = new URL(ctx.home.finalUrl || ctx.startUrl);
  const httpUrl = `http://${start.host}${start.pathname}`;
  const r = await ctx.http.request(httpUrl, { follow: false, maxBytes: 4096 });
  const loc = r.headers.location ?? '';
  const ev: Evidence[] = [{ url: httpUrl, detail: r.error ? `No answer (${r.error})` : `Status ${r.status}${loc ? ` → ${loc}` : ''}` }];
  if (r.error) {
    if (start.protocol === 'https:') return warn(ID(2), "The plain http:// address doesn't answer, so visitors who type it get an error.", ev);
    return fail(ID(2), "The site doesn't answer on a secure https:// address.", ev);
  }
  if (r.status >= 300 && r.status < 400 && isHttpsUpgrade(loc, httpUrl)) {
    if (r.status === 301 || r.status === 308) return pass(ID(2), 'Visitors on http:// are sent to the secure https:// version.', ev, { status: r.status });
    return warn(ID(2), `http:// is sent to https://, but with a temporary redirect (${r.status}) instead of a permanent one (301).`, ev, { status: r.status });
  }
  if (r.status >= 300 && r.status < 400) return fail(ID(2), 'http:// redirects somewhere, but not to the secure https:// version.', ev, { status: r.status });
  return fail(ID(2), 'The site also works on insecure http:// without moving visitors to https://.', ev, { status: r.status });
}

async function checkWww(ctx: ScanContext): Promise<CheckResult> {
  const final = new URL(ctx.home.finalUrl || ctx.startUrl);
  const twin = wwwTwin(final.host);
  if (!twin) return na(ID(3), 'This address has no www / non-www twin to compare.');
  const url = `${final.protocol}//${twin}/`;
  const r = await ctx.http.request(url, { follow: false, maxBytes: 4096 });
  const loc = r.headers.location ?? '';
  const ev: Evidence[] = [{ url, detail: r.error ? `No answer (${r.error})` : `Status ${r.status}${loc ? ` → ${loc}` : ''}` }];
  let locHost = '';
  try { locHost = loc ? new URL(loc, url).host : ''; } catch { /* bad location */ }
  if (r.error) return warn(ID(3), `${twin} doesn't open, so visitors who type that version get an error.`, ev);
  if (r.status >= 300 && r.status < 400 && locHost === final.host) {
    if (r.status === 301 || r.status === 308) return pass(ID(3), `${final.host} is the main address; ${twin} sends visitors there.`, ev);
    return warn(ID(3), `${twin} sends visitors to ${final.host}, but with a temporary redirect (${r.status}) instead of 301.`, ev);
  }
  if (r.status === 200) return fail(ID(3), `Both ${final.host} and ${twin} show the site — pick one and redirect the other.`, ev);
  if (r.status >= 300 && r.status < 400) return warn(ID(3), `${twin} redirects somewhere other than the main address.`, ev);
  return warn(ID(3), `${twin} answers with an error (status ${r.status}) instead of redirecting to ${final.host}.`, ev);
}

async function checkRedirectChain(ctx: ScanContext): Promise<CheckResult> {
  const start = new URL(ctx.startUrl);
  const variants = new Set([ctx.startUrl, `http://${start.host}${start.pathname}`]);
  const twin = wwwTwin(start.host);
  if (twin) variants.add(`http://${twin}${start.pathname}`);
  const chains = await mapLimit([...variants], 3, (u) => (u === ctx.startUrl ? Promise.resolve(ctx.home) : ctx.http.request(u, { maxBytes: 2048 })));
  const ev: Evidence[] = [];
  let worst: 'pass' | 'warn' | 'fail' = 'pass';
  const notes: string[] = [];
  let maxHops = 0;
  for (const r of chains) {
    if (r.error === 'too many redirects') {
      worst = 'fail';
      notes.unshift('a redirect loop');
      ev.push({ url: r.url, detail: 'Redirect loop (more than 10 hops)', snippet: r.redirects.slice(0, 5).map((x) => `${x.status} ${x.location}`).join(' → ') });
      continue;
    }
    if (r.error && !r.redirects.length) continue; // that variant doesn't exist; HTTP-02/03 report it
    const hops = r.redirects.length;
    maxHops = Math.max(maxHops, hops);
    const temp = r.redirects.filter((x) => x.status === 302 || x.status === 307);
    if (hops) ev.push({ url: r.url, detail: `${plural(hops, 'redirect')} before the page`, snippet: r.redirects.map((x) => `${x.status} → ${x.location}`).join('  ') });
    if (hops > 2) { if (worst === 'pass') worst = 'warn'; notes.push(`${hops} redirects in a row`); }
    if (temp.length) { if (worst === 'pass') worst = 'warn'; notes.push('temporary (302/307) redirects for a permanent move'); }
  }
  const data = { maxHops };
  if (worst === 'fail') return fail(ID(4), `The site has ${notes[0]}.`, ev, data);
  if (worst === 'warn') return warn(ID(4), `Visitors are bounced through extra redirects (${[...new Set(notes)].join('; ')}).`, ev, data);
  return pass(ID(4), maxHops ? `At most ${plural(maxHops, 'redirect')} before the page — fine.` : 'No redirects before the home page.', ev, data);
}

/** Measures time-to-first-byte directly (outside the shared pacing queue). */
async function measureTtfb(ctx: ScanContext): Promise<number[]> {
  const url = ctx.home.finalUrl || ctx.startUrl;
  try { await assertPublicTarget(url); } catch { return []; }
  const headers: Record<string, string> = { 'user-agent': config.userAgent, accept: 'text/html,*/*' };
  // The home page may have redirected to another origin: send the access secrets
  // only when this URL is still the exact scan origin (scheme + host + port).
  if (new URL(url).origin === new URL(ctx.origin).origin) {
    if (ctx.secrets.basicUser !== undefined) headers.authorization = 'Basic ' + Buffer.from(`${ctx.secrets.basicUser}:${ctx.secrets.basicPass ?? ''}`).toString('base64');
    if (ctx.secrets.cookieHeader) headers.cookie = ctx.secrets.cookieHeader;
  }
  const times: number[] = [];
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    try {
      const res = await guardedFetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(15_000) });
      times.push(Math.round(performance.now() - t0));
      await res.body?.cancel().catch(() => {});
    } catch { /* skip this sample */ }
  }
  return times;
}

async function checkTtfb(ctx: ScanContext): Promise<CheckResult> {
  const samples = await measureTtfb(ctx);
  if (!samples.length) return blocked(ID(5), "Couldn't measure how fast the server answers.");
  const ms = median(samples);
  const v = ttfbVerdict(ms);
  const ev: Evidence[] = [{ url: ctx.home.finalUrl, detail: `Time to first byte ${ms} ms (median of ${samples.length}: ${samples.join(', ')} ms; the first includes connection setup)` }];
  const data = { ttfbMs: ms, samples };
  if (v === 'pass') return pass(ID(5), `The server answers quickly (${ms} ms).`, ev, data);
  if (v === 'warn') return warn(ID(5), `The server is a little slow to answer (${ms} ms; aim for under 800 ms).`, ev, data);
  return fail(ID(5), `The server is slow to answer (${ms} ms; it should be under 1.8 seconds).`, ev, data);
}

function checkReal404(ctx: ScanContext): CheckResult {
  const r = ctx.notFound;
  const ev: Evidence[] = [{ url: r.url, detail: `Status ${r.status}${r.redirects.length ? `, redirected to ${r.finalUrl}` : ''}` }];
  if (r.error) return blocked(ID(6), `Couldn't load a made-up address to test (${r.error}).`, ev);
  const shield = botChallenge(r);
  if (shield) return blocked(ID(6), `A bot-protection page (${shield}) answered instead of the site.`, ev);
  const home = new URL(ctx.home.finalUrl || ctx.startUrl);
  const final = new URL(r.finalUrl);
  const toHome = r.redirects.length > 0 && final.host === home.host && (final.pathname === '/' || final.pathname === home.pathname);
  if (toHome) return fail(ID(6), 'Missing pages send visitors to the home page instead of showing "not found".', ev, { status: r.status });
  if (r.status === 404 || r.status === 410) {
    if (r.redirects.length) return warn(ID(6), 'Missing pages redirect first and then show "not found" — it should answer 404 directly.', ev, { status: r.status });
    return pass(ID(6), 'Missing pages correctly show a "not found" error.', ev, { status: r.status });
  }
  if (r.status === 200) return fail(ID(6), 'Missing pages answer "OK" (a soft 404), so search engines may index error pages.', ev, { status: r.status });
  if (r.status >= 500) return fail(ID(6), `Missing pages cause a server error (status ${r.status}).`, ev, { status: r.status });
  return warn(ID(6), `Missing pages answer with status ${r.status} instead of 404.`, ev, { status: r.status });
}

function check404Branded(ctx: ScanContext): CheckResult {
  const r = ctx.notFound;
  if (r.error || !r.body) return blocked(ID(7), "Couldn't load the \"page not found\" screen to look at it.");
  const shield = botChallenge(r);
  if (shield) return blocked(ID(7), `A bot-protection page (${shield}) answered instead of the "not found" page.`, [{ url: r.finalUrl, detail: `Title "${htmlTitle(r.body)}"` }]);
  const b = r.body;
  const header = /<header[\s>]/i.test(b);
  const navigation = /<nav[\s>]|role=["']navigation["']/i.test(b);
  const search = /type=["']search["']|role=["']search["']|name=["'](s|q|search)["']/i.test(b);
  const links = (b.match(/<a\s[^>]*href=/gi) ?? []).length;
  const found = [header && 'a header', navigation && 'a menu', search && 'search'].filter(Boolean);
  return manual(ID(7), `Open a made-up address and check the "not found" page looks like the rest of the site (found ${found.length ? found.join(', ') : 'no header, menu or search'}).`, [
    { url: r.finalUrl, detail: `Title "${htmlTitle(b) || '(none)'}", ${links} links; header ${header ? 'yes' : 'no'}, menu ${navigation ? 'yes' : 'no'}, search ${search ? 'yes' : 'no'}` },
  ]);
}

async function checkCompression(ctx: ScanContext): Promise<CheckResult> {
  const htmlUrl = ctx.home.finalUrl || ctx.startUrl;
  const assets = new Map<string, string>();
  for (const p of ctx.pages) {
    for (const q of p.requests) {
      if (!['script', 'stylesheet'].includes(q.resourceType) || !isFirstParty(q.url, ctx.host) || (q.status ?? 0) !== 200) continue;
      const kind = q.resourceType === 'script' ? 'JS' : 'CSS';
      if ([...assets.values()].filter((k) => k === kind).length < 3 && !assets.has(q.url)) assets.set(q.url, kind);
    }
  }
  const targets: [string, string][] = [[htmlUrl, 'HTML'], ...assets];
  const res = await mapLimit(targets, 3, ([u]) => ctx.http.request(u, { headers: { 'accept-encoding': 'br, gzip, deflate, zstd' }, maxBytes: 4096 }));
  const rows = targets.map(([u, kind], i) => {
    const r = res[i];
    const enc = (r.headers['content-encoding'] ?? '').toLowerCase();
    const len = Number(r.headers['content-length'] ?? NaN);
    return {
      url: u, kind, enc, ok: !!enc && enc !== 'identity',
      small: !enc && Number.isFinite(len) && len < 1400,
      error: r.error ?? (r.status !== 200 ? `status ${r.status}` : botChallenge(r) ?? undefined),
    };
  }).filter((x) => !x.error);
  if (!rows.length) return blocked(ID(8), "Couldn't download the page to check compression.");
  const bad = rows.filter((x) => !x.ok && !x.small);
  const ev: Evidence[] = rows.map((x) => ({ url: x.url, detail: `${x.kind}: ${x.ok ? x.enc : x.small ? 'not compressed (small file, fine)' : 'not compressed'}` }));
  const data = { files: rows.map((x) => ({ url: x.url, kind: x.kind, encoding: x.enc || null })) };
  if (!bad.length) return pass(ID(8), 'Pages and files are sent compressed.', ev, data);
  if (bad.some((x) => x.kind === 'HTML')) return fail(ID(8), `Pages are sent uncompressed${bad.length > 1 ? `, and ${plural(bad.length - 1, 'other file')} too` : ''}.`, ev, data);
  return warn(ID(8), `${plural(bad.length, 'CSS / JS file')} ${bad.length === 1 ? 'is' : 'are'} sent uncompressed.`, ev, data);
}

async function checkHttp2(ctx: ScanContext): Promise<CheckResult> {
  const final = new URL(ctx.home.finalUrl || ctx.startUrl);
  const altSvc = ctx.home.headers['alt-svc'] ?? '';
  const h3 = /\bh3(-\d+)?=/.test(altSvc);
  if (final.protocol !== 'https:') {
    return fail(ID(9), "The site isn't on https, so browsers can't use the faster HTTP/2 connection.", [{ url: final.href, detail: 'Plain http:// — browsers only use HTTP/2 over https' }]);
  }
  const probe = await readCertificate(final.hostname, Number(final.port || 443));
  const alpn = probe.cert?.alpn || null;
  const ev: Evidence[] = [{
    url: final.href,
    detail: `Connection protocol agreed: ${alpn ?? 'unknown'}${h3 ? '; HTTP/3 advertised (alt-svc)' : ''}`,
    snippet: altSvc ? `alt-svc: ${altSvc.slice(0, 120)}` : undefined,
  }];
  const data = { alpn, http3: h3 };
  if (h3) return pass(ID(9), 'The server offers HTTP/3, the newest fast connection type.', ev, data);
  if (alpn === 'h2') return pass(ID(9), 'The server uses HTTP/2.', ev, data);
  if (!probe.ok) return blocked(ID(9), `Couldn't open a secure connection to check (${probe.error}).`, ev);
  if (looksLikeInterception(probe.cert!.issuer, probe.cert!.rootIssuer)) {
    ev.push({ detail: `The certificate seen was issued by "${probe.cert!.issuer}" — this network's HTTPS inspection answered, not the site.` });
    return blocked(ID(9), "Couldn't test: this network's HTTPS inspection answers instead of the site, and the site doesn't advertise HTTP/3.", ev);
  }
  return fail(ID(9), 'The server only uses the older HTTP/1.1 connection type.', ev, data);
}

async function checkCache(ctx: ScanContext): Promise<CheckResult> {
  const picks = new Map<string, string>();
  const perType: Record<string, number> = {};
  for (const p of ctx.pages) {
    for (const q of p.requests) {
      if (!['script', 'stylesheet', 'image', 'font'].includes(q.resourceType) || (q.status ?? 0) !== 200) continue;
      if (!isFirstParty(q.url, ctx.host) || !/^https?:/.test(q.url) || picks.has(q.url)) continue;
      if ((perType[q.resourceType] ?? 0) >= 3) continue;
      perType[q.resourceType] = (perType[q.resourceType] ?? 0) + 1;
      picks.set(q.url, q.resourceType);
    }
  }
  const shield = botChallenge(ctx.home);
  if (shield) return blocked(ID(10), `A bot-protection page (${shield}) answered instead of the site, so its files couldn't be checked.`);
  if (!picks.size) return na(ID(10), 'No images, styles or scripts from the site itself were found to check.');
  const urls = [...picks.keys()];
  const res = await mapLimit(urls, 3, (u) => ctx.http.get(u, { maxBytes: 1024 }));
  const rows = urls.map((u, i) => ({ url: u, type: picks.get(u)!, r: res[i] })).filter((x) => !x.r.error && x.r.status === 200);
  if (!rows.length) return blocked(ID(10), "Couldn't download the site's files to check caching.");
  const short = rows.filter((x) => !isLongCache(x.r.headers));
  const ev: Evidence[] = rows.map((x) => {
    const c = cacheLifetime(x.r.headers);
    const life = c.immutable ? 'immutable' : c.seconds === null ? 'no cache lifetime' : c.seconds === 0 ? 'not cached' : `${Math.round((c.seconds / 86400) * 10) / 10} days`;
    return { url: x.url, detail: `${x.type}: ${life}`, snippet: x.r.headers['cache-control'] ? `cache-control: ${x.r.headers['cache-control']}` : undefined };
  });
  const data = { checked: rows.length, short: short.length };
  if (!short.length) return pass(ID(10), "The site's files are cached for a long time in visitors' browsers.", ev, data);
  if (short.length <= rows.length / 2) {
    return warn(ID(10), `${plural(short.length, 'file')} of ${rows.length} ${short.length === 1 ? "isn't" : "aren't"} cached for long (aim for 30+ days).`, ev, data);
  }
  return fail(ID(10), `Most of the site's files (${short.length} of ${rows.length}) aren't cached for long, so repeat visits download them again.`, ev, data);
}

function canonicalOf(html: string, base: string): string {
  const raw = /<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i.exec(html)?.[1]
    ?? /<link[^>]+href=["']([^"']+)["'][^>]*rel=["']canonical["']/i.exec(html)?.[1];
  try { return raw ? new URL(raw, base).href : ''; } catch { return ''; }
}

async function checkTrailingSlash(ctx: ScanContext): Promise<CheckResult> {
  const homeHost = new URL(ctx.home.finalUrl || ctx.startUrl).host;
  const candidates = [...new Set(ctx.pages
    .filter((p) => p.status === 200 && p.kind !== 'home')
    .map((p) => p.finalUrl)
    .filter((u) => new URL(u).host === homeHost && toggleTrailingSlash(u)))]
    .slice(0, 2);
  if (!candidates.length) return na(ID(11), 'No inner pages with a plain address were found to compare.');
  const ev: Evidence[] = [];
  let both = 0;
  let canonicalOnly = 0;
  for (const u of candidates) {
    const other = toggleTrailingSlash(u)!;
    const r = await ctx.http.request(other, { follow: false, maxBytes: 200_000 });
    const loc = r.headers.location ?? '';
    ev.push({ url: other, detail: r.error ? `No answer (${r.error})` : `Status ${r.status}${loc ? ` → ${loc}` : ''} (the crawled address was ${shortUrl(u)})` });
    if (r.status === 200) {
      const canon = canonicalOf(r.body, other);
      if (canon && canon.replace(/\/$/, '') === u.replace(/\/$/, '') && canon !== other) canonicalOnly++;
      else both++;
    }
  }
  if (both) return fail(ID(11), 'The same page opens both with and without a slash at the end of the address.', ev);
  if (canonicalOnly) return warn(ID(11), 'Pages open with and without a trailing slash; a canonical tag points to one, but a redirect would be better.', ev);
  return pass(ID(11), 'Page addresses are consistent (the other form redirects or is not found).', ev);
}

function checkServerErrors(ctx: ScanContext): CheckResult {
  const ev: Evidence[] = [];
  let firstParty = 0;
  let thirdParty = 0;
  const seen = new Set<string>();
  if (ctx.home.status >= 500 && ctx.home.status < 600) { firstParty++; ev.push({ url: ctx.home.finalUrl, detail: `Home page: status ${ctx.home.status}` }); seen.add(ctx.home.finalUrl); }
  for (const p of ctx.pages) {
    if (p.status >= 500 && p.status < 600 && !seen.has(p.finalUrl)) { firstParty++; seen.add(p.finalUrl); ev.push({ url: p.finalUrl, detail: `Page: status ${p.status}` }); }
    for (const q of p.requests) {
      if ((q.status ?? 0) < 500 || (q.status ?? 0) > 599 || seen.has(q.url)) continue;
      seen.add(q.url);
      const own = isFirstParty(q.url, ctx.host);
      if (own) firstParty++; else thirdParty++;
      ev.push({ url: p.finalUrl, detail: `${own ? '' : 'Outside service: '}${q.resourceType} ${shortUrl(q.url)} answered ${q.status}`, snippet: q.url });
    }
  }
  const data = { firstParty, thirdParty, pagesChecked: ctx.pages.length };
  if (firstParty) return fail(ID(12), `${plural(firstParty, 'server error')} on the pages checked.`, ev, data);
  if (thirdParty) return warn(ID(12), `An outside service used by the page returned a server error (${plural(thirdParty, 'request')}).`, ev, data);
  if (!ctx.pages.length) return info(ID(12), 'No pages were loaded in the browser; the home page had no server error.', ev, data);
  return pass(ID(12), `No server errors on the ${plural(ctx.pages.length, 'page')} checked.`, ev, data);
}

export const httpModule: CheckModule = {
  name: 'HTTP',
  covers: Array.from({ length: 12 }, (_, i) => ID(i + 1)),
  timeoutMs: 90_000,
  async run(ctx) {
    const safe = async (id: string, fn: () => Promise<CheckResult> | CheckResult): Promise<CheckResult> => {
      try { return await fn(); } catch (e) {
        ctx.log(`${id} failed: ${(e as Error).stack ?? e}`);
        return { id, status: 'error', message: `SiteProof couldn't run this check (${(e as Error).message}).` };
      }
    };
    // TTFB first, so its timing isn't mixed with this module's other requests
    const ttfb = await safe(ID(5), () => checkTtfb(ctx));
    const rest = await Promise.all([
      safe(ID(1), () => checkHome(ctx)),
      safe(ID(2), () => checkHttpsRedirect(ctx)),
      safe(ID(3), () => checkWww(ctx)),
      safe(ID(4), () => checkRedirectChain(ctx)),
      safe(ID(6), () => checkReal404(ctx)),
      safe(ID(7), () => check404Branded(ctx)),
      safe(ID(8), () => checkCompression(ctx)),
      safe(ID(9), () => checkHttp2(ctx)),
      safe(ID(10), () => checkCache(ctx)),
      safe(ID(11), () => checkTrailingSlash(ctx)),
      safe(ID(12), () => checkServerErrors(ctx)),
    ]);
    return [ttfb, ...rest].sort((a, b) => a.id.localeCompare(b.id));
  },
};

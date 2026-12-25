/**
 * Passive security checks: SEC-01..17 (transport, headers, scripts, spam) and
 * SEC-20..34 (exposed files and endpoints). One GET per probe, small bodies,
 * nothing submitted, no attack payloads. Secret values are never reported.
 */
import { blocked, fail, manual, na, notRun, pass, plural, warn } from '../core/result.js';
import type { CheckModule, CheckResult, Evidence, HttpResponse, ScanContext } from '../core/types.js';
import { matchByGroup, tagsStartingWith } from '../core/html-scan.js';
import {
  HSTS_MIN_SECONDS, botChallenge, clickjackingVerdict, cookieProblems, corsVerdict, cspDirectives, hstsMaxAge, htmlTitle, isFirstParty,
  looksLikeBaseline, parseSetCookie, versionDisclosures, type Baseline,
} from './lib/http-rules.js';
import { mapLimit } from './lib/http-util.js';
import { envKeyNames, findDebugOutput, drupalChangelogVersion, joomlaVersion, markers, type Marker } from './lib/security-exposed.js';
import {
  assessLibrary, dedupeLibraries, libraryFromUrl, librariesFromText, unversionedLibraryHint, LIBRARIES, type DetectedLibrary,
} from './lib/security-libs.js';
import { isStrongSpam, scanSpam } from './lib/security-spam.js';
import { looksLikeInterception, readCertificate, supportsTlsVersion, type CertInfo } from './lib/security-tls.js';

const ID = (n: number) => `SEC-${String(n).padStart(2, '0')}`;

// ---------------------------------------------------------------- page scanning
// Pages are hostile: every pattern below used to be a plain regex that restarted
// at each unclosed "<script" / "<meta" and scanned to the end of the page
// (quadratic — a 2 MB page froze the server). Same results, linear scans.

/** = matchAll(/<(script|iframe|…)\b[^>]*?\s(?:src|data)=["'](http:\/\/[^"']+)["']/gi) → [tag, url]. */
export function insecureEmbeds(html: string): [string, string][] {
  return matchByGroup(html, /<(script|iframe|img|source|video|audio|embed|object)\b/gi, /<(script|iframe|img|source|video|audio|embed|object)\b[^>]*?\s(?:src|data)=["'](http:\/\/[^"']+)["']/i)
    .map((m) => [m[1].toLowerCase(), m[2]]);
}

/** = matchAll(/<link\b[^>]*>/gi), the tag texts. */
export function linkTags(html: string): string[] {
  return matchByGroup(html, /<link\b/gi, /<link\b[^>]*>/i, { needsStop: true }).map((m) => m[0]);
}

/** = matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi) → [tag, src]. */
export function scriptTagsWithSrc(html: string): [string, string][] {
  return matchByGroup(html, /<script\b/gi, /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/i, { needsStop: true }).map((m) => [m[0], m[1]]);
}

/** = matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi) → src values. */
export function scriptSrcs(html: string): string[] {
  return matchByGroup(html, /<script\b/gi, /<script\b[^>]*\bsrc=["']([^"']+)["']/i).map((m) => m[1]);
}

/**
 * = matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi) → bodies.
 * Inside one tag the lookahead sees less for each later "<script", so the first
 * opener with no src= after it is the one that matches.
 */
export function inlineScriptBodies(html: string): string[] {
  const out: string[] = [];
  const starts = /<script\b/gi;
  const src = /\bsrc=/gi;
  const close = /<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = starts.exec(html))) {
    const gt = html.indexOf('>', m.index + 7);
    if (gt === -1) break;
    // the char before the tag text is a non-word char (<script\b), so \b reads the same on the slice
    const tagText = html.slice(m.index + 7, gt);
    let lastSrc = -1;
    src.lastIndex = 0;
    for (let x = src.exec(tagText); x; x = src.exec(tagText)) lastSrc = m.index + 7 + x.index;
    let k = m.index;
    if (lastSrc !== -1) {
      starts.lastIndex = Math.max(m.index + 1, lastSrc - 6);
      const n = starts.exec(html);
      if (!n || n.index >= gt) { starts.lastIndex = gt + 1; continue; }
      k = n.index;
    }
    close.lastIndex = gt + 1;
    const c = close.exec(html);
    if (!c) break; // no later opener can be closed either
    out.push(html.slice(gt + 1, c.index));
    starts.lastIndex = Math.max(c.index + c[0].length, k + 1);
  }
  return out;
}

/**
 * = /<meta[^>]+ATTR=["']VALUE["'][^>]*content=["']([^"']+)["']/i.exec(html)?.[1]
 * (ATTR is http-equiv or name), read per tag: two [^>] runs are quadratic inside one long tag.
 */
export function metaContent(html: string, attr: string, value: string): string | undefined {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
  const sticky = /content=["']([^"']+)["']/iy;
  for (const t of tagsStartingWith(html, /<meta/gi)) {
    const a = new RegExp(`${esc(attr)}=["']${esc(value)}["']`, 'gi');
    a.lastIndex = 6; // [^>]+ after "<meta": at least one character
    const am = a.exec(t.text);
    if (!am) continue;
    // greedy [^>]*: the last content= in the tag whose value is quoted
    const contents = /content=/gi;
    contents.lastIndex = am.index + am[0].length;
    let found: string | undefined;
    for (let c = contents.exec(t.text); c; c = contents.exec(t.text)) {
      sticky.lastIndex = t.index + c.index;
      const v = sticky.exec(html);
      if (v) found = v[1];
    }
    if (found !== undefined) return found;
  }
  return undefined;
}
const GOOGLEBOT_UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';
const PROBE_ORIGIN = 'https://example.org';

// ---------------------------------------------------------------- transport

interface TlsFacts { https: boolean; host: string; port: number; probe?: { ok: boolean; cert?: CertInfo; error?: string }; tls10?: boolean | null; tls11?: boolean | null; tls12?: boolean | null; tls13?: boolean | null; intercepted: boolean }

async function gatherTls(ctx: ScanContext): Promise<TlsFacts> {
  const final = new URL(ctx.home.finalUrl || ctx.startUrl);
  const https = final.protocol === 'https:';
  const host = final.hostname;
  const port = https ? Number(final.port || 443) : 443;
  const probe = await readCertificate(host, port);
  const facts: TlsFacts = { https, host, port, probe, intercepted: false };
  if (!probe.ok) return facts;
  facts.intercepted = looksLikeInterception(probe.cert!.issuer, probe.cert!.rootIssuer);
  [facts.tls10, facts.tls11, facts.tls12, facts.tls13] = await Promise.all(
    (['TLSv1', 'TLSv1.1', 'TLSv1.2', 'TLSv1.3'] as const).map((v) => supportsTlsVersion(host, port, v)),
  );
  return facts;
}

const interceptNote = (t: TlsFacts): Evidence[] => t.intercepted
  ? [{ detail: `Note: the certificate was issued by "${t.probe?.cert?.issuer}", which looks like this network's HTTPS inspection, not a public certificate authority — the result may describe that proxy rather than the site.` }]
  : [];

function sec01(t: TlsFacts): CheckResult {
  if (!t.probe?.ok) {
    return fail(ID(1), t.https ? `The secure connection couldn't be opened (${t.probe?.error}).` : "The site doesn't have a working https:// version with a certificate.",
      [{ url: `https://${t.host}:${t.port}/`, detail: `TLS connection failed: ${t.probe?.error ?? 'unknown'}` }]);
  }
  const c = t.probe.cert!;
  const ev: Evidence[] = [
    { url: `https://${t.host}/`, detail: `Issued to ${c.subject} by ${c.issuer}; valid ${c.validFrom.slice(0, 10)} to ${c.validTo.slice(0, 10)}`, snippet: c.altNames.length ? `Names: ${c.altNames.join(', ')}` : undefined },
    ...interceptNote(t),
  ];
  const data = { issuer: c.issuer, rootIssuer: c.rootIssuer, validTo: c.validTo, altNames: c.altNames, intercepted: t.intercepted };
  if (c.daysLeft < 0) return fail(ID(1), 'The SSL certificate has expired, so browsers show a security warning.', ev, data);
  if (c.hostnameError) return fail(ID(1), `The SSL certificate is for a different address than ${t.host}.`, [...ev, { detail: c.hostnameError }], data);
  if (!c.authorized) return fail(ID(1), "The SSL certificate isn't trusted by browsers (the chain is incomplete or self-signed).", [...ev, { detail: c.authorizationError ?? 'not trusted' }], data);
  if (!t.https) return fail(ID(1), 'A certificate exists, but the site was opened over plain http://.', ev, data);
  return pass(ID(1), 'The SSL certificate is valid and trusted.', ev, data);
}

function sec02(t: TlsFacts): CheckResult {
  if (!t.probe?.ok) return na(ID(2), 'No certificate to check.');
  const c = t.probe.cert!;
  const ev: Evidence[] = [{ url: `https://${t.host}/`, detail: `Expires ${c.validTo.slice(0, 10)} (${c.daysLeft} days left)` }, ...interceptNote(t)];
  const data = { daysLeft: c.daysLeft, validTo: c.validTo, intercepted: t.intercepted };
  if (c.daysLeft < 7) return fail(ID(2), c.daysLeft < 0 ? 'The SSL certificate has expired.' : `The SSL certificate expires in ${plural(c.daysLeft, 'day')}.`, ev, data);
  if (c.daysLeft < 30) return warn(ID(2), `The SSL certificate expires in ${plural(c.daysLeft, 'day')} — check it renews automatically.`, ev, data);
  return pass(ID(2), `The SSL certificate has ${c.daysLeft} days left.`, ev, data);
}

function sec03(t: TlsFacts): CheckResult {
  if (!t.probe?.ok) return na(ID(3), 'No secure connection to check.');
  const yes = (v: boolean | null | undefined) => (v === true ? 'yes' : v === false ? 'no' : 'unknown');
  const ev: Evidence[] = [{ url: `https://${t.host}/`, detail: `TLS 1.0: ${yes(t.tls10)}, TLS 1.1: ${yes(t.tls11)}, TLS 1.2: ${yes(t.tls12)}, TLS 1.3: ${yes(t.tls13)}` }, ...interceptNote(t)];
  const data = { tls10: t.tls10, tls11: t.tls11, tls12: t.tls12, tls13: t.tls13, negotiated: t.probe.cert!.protocol, intercepted: t.intercepted };
  const old = [t.tls10 && 'TLS 1.0', t.tls11 && 'TLS 1.1'].filter(Boolean);
  if (old.length && t.intercepted) {
    return blocked(ID(3), `Couldn't test: this network's HTTPS inspection answered instead of the site (it accepts ${old.join(' and ')}). Re-run from a network without inspection.`, ev);
  }
  if (old.length) return fail(ID(3), `The server still accepts old, insecure connections (${old.join(' and ')}).`, ev, data);
  if (t.tls12 === false && t.tls13 === false) return fail(ID(3), "The server doesn't support TLS 1.2 or 1.3.", ev, data);
  if (t.tls10 === null && t.tls11 === null) return pass(ID(3), `Modern connections only (${t.probe.cert!.protocol}); old versions couldn't be offered from here, so they were treated as off.`, ev, data);
  return pass(ID(3), 'Only modern secure connections (TLS 1.2+) are accepted.', ev, data);
}

/** Browser pages that show the site itself (not a bot-protection page). */
const realPages = (ctx: ScanContext) => ctx.pages.filter((p) => !botChallenge(p));

// ---------------------------------------------------------------- mixed content

function sec04(ctx: ScanContext): CheckResult {
  const httpsPages = realPages(ctx).filter((p) => p.finalUrl.startsWith('https://'));
  if (!(ctx.home.finalUrl || ctx.startUrl).startsWith('https://')) return na(ID(4), 'The site is on plain http://, so there is no secure page to mix with.');
  if (!httpsPages.length) return blocked(ID(4), 'No pages were loaded in the browser to check.');
  const active: Evidence[] = [];
  const passive: Evidence[] = [];
  const seen = new Set<string>();
  const add = (page: string, url: string, type: string) => {
    if (seen.has(url)) return;
    seen.add(url);
    const e = { url: page, detail: `${type} loaded over http://`, snippet: url };
    (['image', 'media', 'img', 'video', 'audio', 'source'].includes(type) ? passive : active).push(e);
  };
  for (const p of httpsPages) {
    for (const q of p.requests) if (q.url.startsWith('http://')) add(p.finalUrl, q.url, q.resourceType);
    for (const [type, url] of insecureEmbeds(p.html)) add(p.finalUrl, url, type);
    for (const tag of linkTags(p.html)) {
      if (!/rel=["']?stylesheet/i.test(tag)) continue;
      const href = /href=["'](http:\/\/[^"']+)["']/i.exec(tag)?.[1];
      if (href) add(p.finalUrl, href, 'stylesheet');
    }
  }
  const data = { active: active.length, passive: passive.length };
  if (active.length) return fail(ID(4), `${plural(active.length, 'script, style or frame')} ${active.length === 1 ? 'is' : 'are'} loaded insecurely (http://) on secure pages.`, [...active, ...passive], data);
  if (passive.length) return warn(ID(4), `${plural(passive.length, 'image or media file')} ${passive.length === 1 ? 'is' : 'are'} loaded insecurely (http://) on secure pages.`, passive, data);
  return pass(ID(4), `Nothing is loaded insecurely on the ${plural(httpsPages.length, 'secure page')} checked.`, undefined, data);
}

// ---------------------------------------------------------------- headers

function headerEv(ctx: ScanContext, name: string): Evidence[] {
  const v = ctx.home.headers[name];
  return [{ url: ctx.home.finalUrl, detail: v ? `${name} header found` : `No ${name} header`, snippet: v ? `${name}: ${v.slice(0, 300)}` : undefined }];
}

function sec05(ctx: ScanContext): CheckResult {
  if (!(ctx.home.finalUrl || ctx.startUrl).startsWith('https://')) return na(ID(5), "HSTS only works on https sites, and this one isn't on https.");
  const v = ctx.home.headers['strict-transport-security'];
  const age = hstsMaxAge(v);
  const ev = headerEv(ctx, 'strict-transport-security');
  if (age === null) return fail(ID(5), "Browsers aren't told to always use the secure version (no HSTS header).", ev);
  const days = Math.round(age / 86400);
  if (age < HSTS_MIN_SECONDS) return warn(ID(5), `HSTS is set but only for ${plural(days, 'day')} (should be at least 180).`, ev, { maxAge: age });
  return pass(ID(5), `Browsers are told to always use https (for ${days} days).`, ev, { maxAge: age, includeSubDomains: /includesubdomains/i.test(v ?? ''), preload: /preload/i.test(v ?? '') });
}

function sec06(ctx: ScanContext): CheckResult {
  const h = ctx.home.headers;
  const csp = h['content-security-policy'];
  const ro = h['content-security-policy-report-only'];
  const meta = metaContent(ctx.home.body, 'http-equiv', 'content-security-policy');
  if (csp) {
    const d = cspDirectives(csp);
    const ev = headerEv(ctx, 'content-security-policy');
    if (d.has('frame-ancestors') || d.has('script-src') || d.has('default-src')) return pass(ID(6), 'The site has a Content-Security-Policy.', ev, { directives: [...d.keys()] });
    return warn(ID(6), "A Content-Security-Policy is set, but it doesn't limit scripts or framing.", ev, { directives: [...d.keys()] });
  }
  if (ro) return warn(ID(6), 'A Content-Security-Policy is only in report mode, so nothing is blocked yet.', headerEv(ctx, 'content-security-policy-report-only'));
  if (meta) return warn(ID(6), 'A Content-Security-Policy is set in the page, not as a header (framing protection needs the header).', [{ url: ctx.home.finalUrl, detail: 'CSP in a <meta> tag', snippet: meta.slice(0, 300) }]);
  return fail(ID(6), "The site doesn't limit which scripts may run on it (no Content-Security-Policy).", headerEv(ctx, 'content-security-policy'));
}

function sec07(ctx: ScanContext): CheckResult {
  const v = clickjackingVerdict(ctx.home.headers);
  const ev: Evidence[] = [{ url: ctx.home.finalUrl, detail: v.detail }];
  if (v.verdict === 'pass') return pass(ID(7), 'Other sites are prevented from showing this site in a hidden frame.', ev);
  if (v.verdict === 'warn') return warn(ID(7), 'Framing protection uses an old setting that modern browsers ignore.', ev);
  return fail(ID(7), 'Other sites could show this site inside a hidden frame (clickjacking).', ev);
}

function simpleHeader(ctx: ScanContext, id: string, name: string, ok: (v: string) => boolean, passMsg: string, failMsg: string, badMsg?: string): CheckResult {
  const v = ctx.home.headers[name];
  const ev = headerEv(ctx, name);
  if (!v) return fail(id, failMsg, ev);
  if (!ok(v)) return warn(id, badMsg ?? failMsg, ev);
  return pass(id, passMsg, ev);
}

function sec09(ctx: ScanContext): CheckResult {
  const meta = metaContent(ctx.home.body, 'name', 'referrer');
  const v = ctx.home.headers['referrer-policy'] ?? meta;
  const ev: Evidence[] = [{ url: ctx.home.finalUrl, detail: v ? `Referrer policy: ${v}${meta && !ctx.home.headers['referrer-policy'] ? ' (meta tag)' : ''}` : 'No Referrer-Policy header or meta tag' }];
  if (!v) return fail(ID(9), 'Full page addresses may leak to other sites (no Referrer-Policy).', ev);
  if (/unsafe-url/i.test(v)) return warn(ID(9), 'The Referrer-Policy sends full page addresses to every site (unsafe-url).', ev);
  return pass(ID(9), 'Page addresses are not leaked in full to other sites.', ev, { policy: v });
}

function sec10(ctx: ScanContext): CheckResult {
  const h = ctx.home.headers;
  if (h['permissions-policy']) return pass(ID(10), 'Camera, microphone and location access is restricted (Permissions-Policy).', headerEv(ctx, 'permissions-policy'));
  if (h['feature-policy']) return warn(ID(10), 'Only the old Feature-Policy header is set; use Permissions-Policy.', headerEv(ctx, 'feature-policy'));
  return fail(ID(10), 'Browser features like camera and location aren\'t restricted (no Permissions-Policy).', headerEv(ctx, 'permissions-policy'));
}

function sec11(ctx: ScanContext): CheckResult {
  const found = [...versionDisclosures(ctx.home.headers), ...versionDisclosures(ctx.notFound.headers)];
  const uniq = [...new Map(found.map((f) => [`${f.header}:${f.value}`, f])).values()];
  if (!uniq.length) {
    const shown = ['server', 'x-powered-by'].filter((n) => ctx.home.headers[n]).map((n) => `${n}: ${ctx.home.headers[n]}`);
    return pass(ID(11), "The server doesn't reveal its software version.", shown.length ? [{ url: ctx.home.finalUrl, detail: 'Headers without a version', snippet: shown.join('; ') }] : undefined);
  }
  return fail(ID(11), `The server reveals its software version (${uniq.map((f) => f.value).join(', ')}).`,
    uniq.map((f) => ({ url: ctx.home.finalUrl, detail: `${f.header} header shows a version`, snippet: `${f.header}: ${f.value}` })));
}

function sec12(ctx: ScanContext, extra: HttpResponse[]): CheckResult {
  const https = (ctx.home.finalUrl || ctx.startUrl).startsWith('https://');
  const sources = [ctx.homeRaw, ctx.home, ctx.notFound, ...extra];
  const cookies = new Map<string, { c: ReturnType<typeof parseSetCookie>; url: string }>();
  for (const r of sources) for (const line of r.setCookies ?? []) {
    const c = parseSetCookie(line);
    if (c.name && !cookies.has(c.name)) cookies.set(c.name, { c, url: r.finalUrl || r.url });
  }
  if (!cookies.size) return pass(ID(12), 'No cookies are set by the pages checked.');
  const sessions = [...cookies.values()].filter((x) => x.c.session);
  const bad = sessions.map((x) => ({ ...x, problems: cookieProblems(x.c, https) })).filter((x) => x.problems.length);
  const ev: Evidence[] = [...cookies.values()].map((x) => ({
    url: x.url,
    detail: `Cookie "${x.c.name}"${x.c.session ? ' (login / session)' : ''}: Secure ${x.c.secure ? 'yes' : 'no'}, HttpOnly ${x.c.httpOnly ? 'yes' : 'no'}, SameSite ${x.c.sameSite ?? 'not set'}`,
  }));
  const data = { cookies: cookies.size, sessionCookies: sessions.length };
  if (bad.length) return fail(ID(12), `${plural(bad.length, 'login cookie')} ${bad.length === 1 ? 'is' : 'are'} missing protection (${[...new Set(bad.flatMap((b) => b.problems))].join(', ')}).`, ev, data);
  if (!sessions.length) return pass(ID(12), `No login cookies are set by the pages checked (${plural(cookies.size, 'other cookie')}).`, ev, data);
  return pass(ID(12), 'Login cookies are protected (Secure, HttpOnly, SameSite).', ev, data);
}

function sec13(ctx: ScanContext, r: HttpResponse): CheckResult {
  if (r.error) return blocked(ID(13), `Couldn't test cross-site access (${r.error}).`);
  const v = corsVerdict(r.headers, PROBE_ORIGIN);
  const ev: Evidence[] = [{ url: r.url, detail: `Request with Origin: ${PROBE_ORIGIN} → ${v.detail}` }];
  if (v.verdict === 'fail') return fail(ID(13), 'Other websites could read data from this site with a visitor\'s login.', ev);
  if (v.verdict === 'warn') return warn(ID(13), 'The site allows any other website to read its pages (no login data).', ev);
  return pass(ID(13), "Other websites can't read this site's data with a visitor's login.", ev);
}

// ---------------------------------------------------------------- scripts

function sec14(ctx: ScanContext): CheckResult {
  const byDomain = new Map<string, Set<string>>();
  const noSri: Evidence[] = [];
  const seenSri = new Set<string>();
  for (const p of realPages(ctx)) {
    for (const q of p.requests) {
      if (q.resourceType !== 'script' || !/^https?:/.test(q.url) || isFirstParty(q.url, ctx.host)) continue;
      const d = new URL(q.url).host;
      if (!byDomain.has(d)) byDomain.set(d, new Set());
      byDomain.get(d)!.add(q.url);
    }
    for (const [tag, src] of scriptTagsWithSrc(p.html)) {
      let abs: string;
      try { abs = new URL(src, p.finalUrl).href; } catch { continue; }
      if (isFirstParty(abs, ctx.host) || seenSri.has(abs)) continue;
      seenSri.add(abs);
      if (!/\bintegrity=/i.test(tag)) noSri.push({ url: p.finalUrl, detail: `External script without integrity (SRI) check: ${new URL(abs).host}`, snippet: abs });
    }
  }
  if (!byDomain.size && !noSri.length) return pass(ID(14), 'No scripts from other websites are loaded.');
  const domains = [...byDomain.entries()].sort((a, b) => b[1].size - a[1].size);
  const ev: Evidence[] = [
    ...domains.map(([d, s]) => ({ detail: `${d}: ${plural(s.size, 'script')}`, snippet: [...s].slice(0, 3).join('  ') })),
    ...noSri.slice(0, 20),
  ];
  const r = manual(ID(14), `${plural(byDomain.size, 'outside website')} load${byDomain.size === 1 ? 's' : ''} scripts here; a developer should confirm each is expected${noSri.length ? ` (${noSri.length} without an integrity check)` : ''}.`, ev);
  r.data = { domains: Object.fromEntries(domains.map(([d, s]) => [d, s.size])), withoutSri: noSri.length };
  return r;
}

async function sec15(ctx: ScanContext): Promise<CheckResult> {
  const found: DetectedLibrary[] = [];
  const scriptUrls = new Set<string>();
  for (const p of realPages(ctx)) {
    for (const q of p.requests) if (q.resourceType === 'script' && /^https?:/.test(q.url)) scriptUrls.add(q.url);
    for (const src of scriptSrcs(p.html)) { try { scriptUrls.add(new URL(src, p.finalUrl).href); } catch { /* skip */ } }
    for (const body of inlineScriptBodies(p.html)) found.push(...librariesFromText(body.slice(0, 200_000), `inline script on ${p.finalUrl}`));
  }
  if (!ctx.pages.length) for (const src of scriptSrcs(ctx.home.body)) { try { scriptUrls.add(new URL(src, ctx.home.finalUrl).href); } catch { /* skip */ } }
  const toRead: string[] = [];
  for (const u of scriptUrls) {
    const d = libraryFromUrl(u);
    if (d) found.push(d);
    else if (unversionedLibraryHint(u) && toRead.length < 8) toRead.push(u);
  }
  // read the banner of files named like a library but without a version in the address
  const bodies = await mapLimit(toRead, 3, (u) => ctx.http.get(u, { maxBytes: 4096 }));
  bodies.forEach((r, i) => { if (r.status === 200) found.push(...librariesFromText(r.body, toRead[i])); });
  for (const fe of ctx.detection.frontEnd ?? []) {
    const m = /^(.+?)\s+v?(\d+\.\d+(?:\.\d+)?)$/.exec(fe.trim());
    const lib = m && LIBRARIES.find((l) => l.name.toLowerCase().startsWith(m[1].toLowerCase()));
    if (m && lib) found.push({ id: lib.id, name: lib.name, version: m[2], source: 'platform detection' });
  }
  const libs = dedupeLibraries(found).map(assessLibrary);
  if (!libs.length) return pass(ID(15), 'No commonly vulnerable code libraries (jQuery, Bootstrap, Lodash…) were found with a known version.');
  const vulnerable = libs.filter((l) => l.cves.length);
  const eolOnly = libs.filter((l) => !l.cves.length && l.eol);
  const ev: Evidence[] = libs.map((l) => ({
    url: l.source.startsWith('http') ? l.source : undefined,
    detail: `${l.name} ${l.version}${l.cves.length ? ` — known issues: ${l.summaries.join('; ')}` : l.eol ? ` — ${l.eol}` : ' — no known issues in our list'}`,
    snippet: l.cves.length ? l.cves.join(', ') : undefined,
  }));
  const data = { libraries: libs.map((l) => ({ name: l.name, version: l.version, cves: l.cves, eol: l.eol ?? null })) };
  if (vulnerable.length) return fail(ID(15), `${plural(vulnerable.length, 'code library', 'code libraries')} with known security holes: ${vulnerable.map((l) => `${l.name} ${l.version}`).join(', ')}.`, ev, data);
  if (eolOnly.length) return warn(ID(15), `${eolOnly.map((l) => `${l.name} ${l.version}`).join(', ')} no longer get security fixes.`, ev, data);
  return pass(ID(15), `The code libraries found are up to date (${libs.map((l) => `${l.name} ${l.version}`).join(', ')}).`, ev, data);
}

async function sec16(ctx: ScanContext): Promise<CheckResult> {
  const key = ctx.keys.safeBrowsing;
  if (!key) return notRun(ID(16), 'Needs a Google Safe Browsing API key on the server.');
  const urls = [...new Set([`${ctx.origin}/`, ctx.startUrl, ctx.home.finalUrl].filter(Boolean))];
  const body = JSON.stringify({
    client: { clientId: 'siteproof', clientVersion: '0.1' },
    threatInfo: {
      threatTypes: ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE', 'POTENTIALLY_HARMFUL_APPLICATION'],
      platformTypes: ['ANY_PLATFORM'], threatEntryTypes: ['URL'], threatEntries: urls.map((url) => ({ url })),
    },
  });
  const r = await ctx.http.request(`https://safebrowsing.googleapis.com/v4/threatMatches:find?key=${encodeURIComponent(key)}`, {
    method: 'POST', body, headers: { 'content-type': 'application/json', accept: 'application/json' }, follow: false,
  });
  if (r.error || r.status !== 200) return blocked(ID(16), `Google Safe Browsing didn't answer (${r.error ?? `status ${r.status}`}).`);
  let matches: { threatType?: string; threat?: { url?: string } }[] = [];
  try { matches = (JSON.parse(r.body || '{}').matches ?? []) as typeof matches; } catch { return blocked(ID(16), "Google Safe Browsing's answer couldn't be read."); }
  if (matches.length) {
    return fail(ID(16), `Google lists this site as dangerous (${[...new Set(matches.map((m) => m.threatType))].join(', ')}).`,
      matches.map((m) => ({ url: m.threat?.url, detail: `Safe Browsing: ${m.threatType}` })));
  }
  return pass(ID(16), "Google Safe Browsing doesn't list the site as dangerous.", [{ detail: `Checked ${urls.join(', ')}` }]);
}

async function sec17(ctx: ScanContext): Promise<CheckResult> {
  const ev: Evidence[] = [];
  let strong = false;
  const allKeywords = new Set<string>();
  const sources = realPages(ctx).length ? realPages(ctx).map((p) => ({ url: p.finalUrl, html: p.html })) : [{ url: ctx.home.finalUrl, html: ctx.home.body }];
  for (const s of sources) {
    const f = scanSpam(s.html, ctx.host);
    f.keywords.forEach((k) => allKeywords.add(k));
    if (isStrongSpam(f)) strong = true;
    if (f.japaneseHack) ev.push({ url: s.url, detail: 'Japanese fake-brand spam words on a non-Japanese page (a common hack)' });
    if (f.hiddenSpam.length) ev.push({ url: s.url, detail: `Spam words inside hidden content: ${f.hiddenSpam.join(', ')}` });
    if (f.keywords.length) ev.push({ url: s.url, detail: `Spam-like words on the page: ${f.keywords.join(', ')}` });
    for (const l of f.hiddenLinks.slice(0, 5)) ev.push({ url: s.url, detail: `Hidden link to another site (${l.why})${l.text ? `: "${l.text}"` : ''}`, snippet: l.href });
  }
  // cloaking: does Googlebot get sent somewhere else, or get different spam?
  const bot = await ctx.http.request(ctx.startUrl, { follow: false, headers: { 'user-agent': GOOGLEBOT_UA }, maxBytes: 1_000_000 });
  if (!bot.error) {
    const botLoc = bot.headers.location ? new URL(bot.headers.location, ctx.startUrl) : null;
    const humanLoc = ctx.homeRaw.headers.location ? new URL(ctx.homeRaw.headers.location, ctx.startUrl) : null;
    const offsite = (u: URL | null) => !!u && u.hostname.replace(/^www\./, '') !== new URL(ctx.startUrl).hostname.replace(/^www\./, '');
    if (offsite(botLoc) && botLoc!.hostname !== humanLoc?.hostname) {
      strong = true;
      ev.unshift({ url: ctx.startUrl, detail: `Google's crawler is redirected to another site (${botLoc!.hostname}) but visitors are not` });
    }
    if (bot.status === 200 && bot.body) {
      const f = scanSpam(bot.body, ctx.host);
      const newWords = f.keywords.filter((k) => !allKeywords.has(k));
      if (newWords.length && newWords.some((w) => w !== 'casino' && w !== 'betting')) {
        if (isStrongSpam(f)) strong = true;
        ev.unshift({ url: ctx.startUrl, detail: `Google's crawler is shown spam words visitors don't see: ${newWords.join(', ')}` });
      }
    }
  }
  if (strong) return fail(ID(17), 'The site shows signs of hacked or injected spam content.', ev);
  if (ev.length) return manual(ID(17), 'Some spam-like words or hidden links were found; a person should check they belong on the site.', ev);
  return manual(ID(17), 'No spam words, hidden links or crawler-only redirects found; a person should still glance over the pages and search results.', [
    { detail: `Checked ${plural(sources.length, 'page')} and the home page as Google's crawler sees it` },
  ]);
}

// ---------------------------------------------------------------- exposed files

interface Probe { path: string; marker: Marker; label: string }
interface ProbeResult extends Probe { url: string; res: HttpResponse; exposed: boolean }

function baselineOf(ctx: ScanContext): Baseline {
  return { status: ctx.notFound.status, length: ctx.notFound.body.length, title: htmlTitle(ctx.notFound.body), finalUrl: ctx.notFound.finalUrl };
}

async function runProbes(ctx: ScanContext, probes: Probe[], follow = false): Promise<ProbeResult[]> {
  const base = baselineOf(ctx);
  const out = await mapLimit(probes, 4, async (p) => {
    const url = new URL(p.path, ctx.origin).href;
    const res = await ctx.http.get(url, { follow, maxBytes: 4096 });
    const exposed = !res.error && !botChallenge(res) && res.status === 200 && !looksLikeBaseline(res, base) && p.marker(res.body, res.headers);
    return { ...p, url, res, exposed };
  });
  return out;
}

const probeEv = (r: ProbeResult, detail?: string): Evidence => ({ url: r.url, detail: detail ?? `${r.label}: status ${r.res.error ? r.res.error : r.res.status}${r.exposed ? ' — readable' : ''}` });

function exposedResult(id: string, results: ProbeResult[], okMsg: string, badMsg: (n: number, labels: string) => string, detailFor?: (r: ProbeResult) => string): CheckResult {
  const exposed = results.filter((r) => r.exposed);
  const ev = exposed.map((r) => probeEv(r, detailFor?.(r)));
  if (exposed.length) return fail(id, badMsg(exposed.length, exposed.map((r) => r.label).join(', ')), ev, { exposed: exposed.map((r) => r.path) });
  const tested = results.map((r) => `${r.path} → ${r.res.error ?? r.res.status}`).join(', ');
  if (results.every((r) => r.res.error)) return blocked(id, "Couldn't reach the site to test these addresses.", [{ detail: tested }]);
  const shield = results.map((r) => botChallenge(r.res)).find(Boolean);
  if (shield && results.every((r) => r.res.error || botChallenge(r.res))) return blocked(id, `A bot-protection page (${shield}) answered every test address, so SiteProof couldn't check them.`, [{ detail: tested }]);
  return pass(id, okMsg, [{ detail: `Tested: ${tested}` }], { tested: results.map((r) => r.path) });
}

const notPlatform = (id: string, name: string) => na(id, `Only for ${name} sites.`);

export const securityModule: CheckModule = {
  name: 'Security',
  covers: [...Array.from({ length: 17 }, (_, i) => ID(i + 1)), ...Array.from({ length: 15 }, (_, i) => ID(i + 20))],
  timeoutMs: 110_000,
  async run(ctx) {
    const platform = ctx.detection.platform;
    const isWp = platform === 'wordpress' || platform === 'woocommerce';
    const isDrupal = platform === 'drupal';
    const isMagento = platform === 'magento';
    const isJoomla = platform === 'joomla';
    const out: CheckResult[] = [];
    const safe = async (ids: string[], fn: () => Promise<CheckResult[]> | CheckResult[]): Promise<CheckResult[]> => {
      try { return await fn(); } catch (e) {
        ctx.log(`${ids.join(',')} failed: ${(e as Error).stack ?? e}`);
        return ids.map((id) => ({ id, status: 'error' as const, message: `SiteProof couldn't run this check (${(e as Error).message}).` }));
      }
    };

    const homeUrl = ctx.home.finalUrl || ctx.startUrl;
    const adminPaths = isWp ? ['/wp-login.php'] : isMagento ? ['/admin'] : isDrupal ? ['/user/login'] : isJoomla ? ['/administrator/']
      : ctx.hosted ? [] : ['/admin', '/login'];

    const [tlsRes, corsRes, adminRes] = await Promise.all([
      gatherTls(ctx).catch((e) => { ctx.log(`TLS probe failed: ${e}`); return null; }),
      ctx.http.request(homeUrl, { headers: { origin: PROBE_ORIGIN }, maxBytes: 4096 }),
      mapLimit(adminPaths, 2, (p) => ctx.http.get(new URL(p, ctx.origin).href, { maxBytes: 200_000 })),
    ]);

    // SEC-01..03
    out.push(...await safe([ID(1), ID(2), ID(3)], () => {
      if (!tlsRes) return [ID(1), ID(2), ID(3)].map((id) => blocked(id, "Couldn't open a secure connection to check."));
      if (!tlsRes.https && !tlsRes.probe?.ok) return [sec01(tlsRes), na(ID(2), 'The site has no https version to check.'), na(ID(3), 'The site has no https version to check.')];
      return [sec01(tlsRes), sec02(tlsRes), sec03(tlsRes)];
    }));
    out.push(...await safe([ID(4)], () => [sec04(ctx)]));
    const shield = botChallenge(ctx.home);
    const headerIds = [ID(5), ID(6), ID(7), ID(8), ID(9), ID(10), ID(11), ID(13)];
    if (shield) out.push(...headerIds.map((id) => blocked(id, `A bot-protection page (${shield}) answered instead of the site, so its security headers couldn't be read.`, [{ url: ctx.home.finalUrl, detail: `Status ${ctx.home.status}, title "${htmlTitle(ctx.home.body)}"` }])));
    else out.push(...await safe([ID(5), ID(6), ID(7), ID(8), ID(9), ID(10), ID(11)], () => [
      sec05(ctx), sec06(ctx), sec07(ctx),
      simpleHeader(ctx, ID(8), 'x-content-type-options', (v) => /nosniff/i.test(v), 'Browsers are told not to guess file types (nosniff).', "Browsers may guess file types (no X-Content-Type-Options: nosniff).", 'X-Content-Type-Options is set but not to "nosniff".'),
      sec09(ctx), sec10(ctx), sec11(ctx),
    ]));
    out.push(...await safe([ID(12)], () => [sec12(ctx, adminRes)]));
    if (!shield) out.push(...await safe([ID(13)], () => [sec13(ctx, corsRes)]));
    const allShielded = !!shield && realPages(ctx).length === 0;
    const shieldedResult = (id: string) => [blocked(id, `A bot-protection page (${shield}) answered instead of the site, so its pages couldn't be checked.`)];
    out.push(...(allShielded ? shieldedResult(ID(14)) : await safe([ID(14)], () => [sec14(ctx)])));

    const [libs, sb, spam] = await Promise.all([
      allShielded ? shieldedResult(ID(15)) : safe([ID(15)], async () => [await sec15(ctx)]),
      safe([ID(16)], async () => [await sec16(ctx)]),
      allShielded ? shieldedResult(ID(17)) : safe([ID(17)], async () => [await sec17(ctx)]),
    ]);
    out.push(...libs, ...sb, ...spam);

    // ---- exposed files (SEC-20..34)
    const assetDirs = new Set<string>();
    for (const p of ctx.pages) for (const q of p.requests) {
      if (!['image', 'stylesheet', 'script'].includes(q.resourceType)) continue;
      try {
        const u = new URL(q.url);
        if (u.origin !== ctx.origin) continue;
        const dir = u.pathname.replace(/[^/]*$/, '');
        if (dir.length > 1 && !dir.startsWith('//') && !dir.startsWith('/.well-known/') && assetDirs.size < 2) assetDirs.add(dir);
      } catch { /* skip */ }
    }
    const dirPaths = [...new Set(['/uploads/', '/media/', ...(isWp ? ['/wp-content/uploads/', '/wp-content/plugins/'] : []), ...assetDirs])];

    const groups = await Promise.all([
      runProbes(ctx, [
        { path: '/.git/HEAD', marker: markers.gitHead, label: 'Git repository (.git)' },
        { path: '/.git/config', marker: markers.gitConfig, label: 'Git config (.git/config)' },
        { path: '/.svn/entries', marker: markers.svnEntries, label: 'Subversion folder (.svn)' },
        { path: '/.svn/wc.db', marker: markers.svnWcDb, label: 'Subversion database (.svn/wc.db)' },
        { path: '/.env', marker: markers.env, label: 'Settings file (.env)' },
        { path: '/.DS_Store', marker: markers.dsStore, label: 'Mac folder index (.DS_Store)' },
      ]),
      runProbes(ctx, [
        { path: '/backup.zip', marker: markers.zip, label: 'backup.zip' },
        { path: '/site.zip', marker: markers.zip, label: 'site.zip' },
        { path: '/www.zip', marker: markers.zip, label: 'www.zip' },
        { path: '/backup.tar.gz', marker: markers.gzip, label: 'backup.tar.gz' },
        { path: '/site.tar.gz', marker: markers.gzip, label: 'site.tar.gz' },
        { path: '/db.sql', marker: markers.sql, label: 'db.sql' },
        { path: '/database.sql', marker: markers.sql, label: 'database.sql' },
        { path: '/dump.sql', marker: markers.sql, label: 'dump.sql' },
        { path: '/backup.sql', marker: markers.sql, label: 'backup.sql' },
        ...(isWp ? [
          { path: '/wp-config.php.bak', marker: markers.phpSource, label: 'wp-config.php.bak' },
          { path: '/wp-config.php~', marker: markers.phpSource, label: 'wp-config.php~' },
          { path: '/wp-config.php.save', marker: markers.phpSource, label: 'wp-config.php.save' },
          { path: '/wp-config.old', marker: markers.phpSource, label: 'wp-config.old' },
        ] : []),
      ]),
      runProbes(ctx, dirPaths.map((p) => ({ path: p, marker: markers.dirListing, label: p }))),
      ctx.hosted ? Promise.resolve([] as ProbeResult[]) : runProbes(ctx, [
        { path: '/phpinfo.php', marker: markers.phpinfo, label: 'phpinfo.php' },
        { path: '/info.php', marker: markers.phpinfo, label: 'info.php' },
      ]),
    ]);
    const [vcs, backups, dirs, phpinfo] = groups;

    out.push(...await safe([ID(20)], () => [exposedResult(ID(20), vcs, 'Hidden developer files (.git, .svn, .env, .DS_Store) are not readable.',
      (n, l) => `${plural(n, 'hidden developer file')} ${n === 1 ? 'is' : 'are'} public: ${l}.`,
      (r) => {
        if (r.path === '/.env') { const k = envKeyNames(r.res.body); return `The .env settings file is public (${plural(k.length, 'setting')}, first is ${k[0]}) — values not shown`; }
        return `${r.label} is readable`;
      })]));
    out.push(...await safe([ID(21)], () => [exposedResult(ID(21), backups, 'No backup or database dump files were found at common addresses.',
      (n, l) => `${plural(n, 'backup / database file')} can be downloaded: ${l}.`, (r) => `${r.label} can be downloaded (not opened by SiteProof)`)]));
    out.push(...await safe([ID(22)], () => [exposedResult(ID(22), dirs, 'Folders don\'t list their files to visitors.',
      (n, l) => `${plural(n, 'folder')} ${n === 1 ? 'lists' : 'list'} all ${n === 1 ? 'its' : 'their'} files to anyone: ${l}.`, (r) => `${r.path} shows a file listing ("Index of")`)]));

    // SEC-23 debug output
    out.push(...await safe([ID(23)], () => {
      if (allShielded) return shieldedResult(ID(23));
      const ev: Evidence[] = [];
      const pages = [...realPages(ctx).map((p) => ({ url: p.finalUrl, html: p.html })), { url: ctx.home.finalUrl, html: ctx.home.body }, { url: ctx.notFound.finalUrl, html: ctx.notFound.body }];
      const seen = new Set<string>();
      for (const p of pages) {
        if (seen.has(p.url)) continue;
        seen.add(p.url);
        const d = findDebugOutput(p.html);
        if (d) ev.push({ url: p.url, detail: `${d.name} shown on the page`, snippet: d.snippet });
      }
      for (const r of phpinfo.filter((x) => x.exposed)) ev.push({ url: r.url, detail: 'A phpinfo() page showing the server set-up is public' });
      if (ev.length) return [fail(ID(23), `Error details or server information are shown to visitors (${plural(ev.length, 'place')}).`, ev)];
      return [pass(ID(23), `No error messages, stack traces or phpinfo pages are shown (${plural(seen.size, 'page')} checked).`)];
    }));

    // SEC-24 admin path (observed only)
    out.push(...await safe([ID(24)], () => {
      if (!adminPaths.length) return [manual(ID(24), `The admin login is run by ${platform}; check the owner account uses two-step login.`, [{ detail: `Hosted platform (${platform}) — admin login is the platform's` }])];
      const ev: Evidence[] = adminRes.map((r, i) => {
        if (r.error) return { url: new URL(adminPaths[i], ctx.origin).href, detail: `No answer (${r.error})` };
        const b = r.body;
        const login = /type=["']password["']/i.test(b);
        const captcha = /g-recaptcha|recaptcha\/api|hcaptcha|cf-turnstile|challenges\.cloudflare\.com\/turnstile/i.test(b);
        const limiter = /wordfence|limit-login|loginizer|login lockdown|two[- ]factor|2fa|wp-2fa|itsec|sucuri/i.test(b);
        return {
          url: r.finalUrl,
          detail: `${adminPaths[i]}: status ${r.status}${r.redirects.length ? ` (after ${plural(r.redirects.length, 'redirect')})` : ''}; ${login ? 'login form at the default address' : 'no login form'}; ${r.finalUrl.startsWith('https://') ? 'https' : 'NOT https'}; captcha ${captcha ? 'seen' : 'not seen'}; lockout / 2FA sign ${limiter ? 'seen' : 'not seen'}`,
        };
      });
      const anyLogin = adminRes.some((r) => r.status === 200 && /type=["']password["']/i.test(r.body));
      return [manual(ID(24), anyLogin
        ? 'The admin login is at the usual address; check it uses https, a captcha or lockout after failed tries, and two-step login.'
        : 'No admin login was found at the usual addresses; check where it is and that it is protected.', ev)];
    }));

    // platform-specific (SEC-25..34)
    if (isWp) {
      const [xmlrpc, usersApi, author, wpFiles] = await Promise.all([
        ctx.http.get(new URL('/xmlrpc.php', ctx.origin).href, { follow: false, maxBytes: 4096 }),
        ctx.http.get(new URL('/wp-json/wp/v2/users', ctx.origin).href, { maxBytes: 20_000 }),
        ctx.http.get(new URL('/?author=1', ctx.origin).href, { follow: false, maxBytes: 4096 }),
        runProbes(ctx, [
          { path: '/readme.html', marker: markers.wpReadme, label: 'readme.html' },
          { path: '/license.txt', marker: markers.wpLicense, label: 'license.txt' },
          { path: '/wp-content/debug.log', marker: markers.phpLog, label: 'wp-content/debug.log' },
        ]),
      ]);
      const [readme, license, debugLog] = wpFiles;
      out.push(...await safe([ID(25)], () => {
        const enabled = xmlrpc.status === 405 || /XML-RPC server accepts POST requests only/i.test(xmlrpc.body);
        const ev: Evidence[] = [{ url: xmlrpc.url, detail: `/xmlrpc.php: status ${xmlrpc.error ?? xmlrpc.status}` }];
        if (ctx.home.headers['x-pingback']) ev.push({ url: ctx.home.finalUrl, detail: 'X-Pingback header points to xmlrpc.php', snippet: `x-pingback: ${ctx.home.headers['x-pingback']}` });
        if (enabled) return [fail(ID(25), 'WordPress XML-RPC is switched on (often used for password-guessing attacks).', ev)];
        if (xmlrpc.error) return [blocked(ID(25), `Couldn't test xmlrpc.php (${xmlrpc.error}).`, ev)];
        return [pass(ID(25), 'WordPress XML-RPC is blocked.', ev)];
      }));
      out.push(...await safe([ID(26)], () => {
        const ev: Evidence[] = [];
        let leaked = false;
        try {
          const arr = JSON.parse(usersApi.body);
          if (usersApi.status === 200 && Array.isArray(arr) && arr.some((u) => u && typeof u.slug === 'string')) {
            leaked = true;
            ev.push({ url: usersApi.url, detail: `The users API lists ${plural(arr.length, 'account')} with their login-style names (not shown here)` });
          }
        } catch { /* not JSON */ }
        if (!leaked) ev.push({ url: usersApi.url, detail: `/wp-json/wp/v2/users: status ${usersApi.error ?? usersApi.status}, no user list` });
        const loc = author.headers.location ?? '';
        if (author.status >= 300 && author.status < 400 && /\/author\/[^/]+/.test(loc)) {
          leaked = true;
          ev.push({ url: author.url, detail: '/?author=1 redirects to an author page that reveals a user name (not shown here)' });
        } else ev.push({ url: author.url, detail: `/?author=1: status ${author.error ?? author.status}` });
        return [leaked ? fail(ID(26), 'WordPress reveals user names that attackers can use to guess logins.', ev) : pass(ID(26), "WordPress doesn't reveal user names.", ev)];
      }));
      out.push(...await safe([ID(27)], () => {
        const ev = [readme, license, debugLog].map((r) => probeEv(r));
        if (debugLog.exposed) return [fail(ID(27), 'The WordPress error log (debug.log) is public.', ev)];
        const vis = [readme, license].filter((r) => r.exposed);
        if (vis.length) return [warn(ID(27), `WordPress's default ${vis.map((r) => r.label).join(' and ')} ${vis.length === 1 ? 'is' : 'are'} public (reveals it's WordPress).`, ev)];
        return [pass(ID(27), 'WordPress readme, license and debug log are not exposed.', ev)];
      }));
    } else {
      out.push(notPlatform(ID(25), 'WordPress'), notPlatform(ID(26), 'WordPress'), notPlatform(ID(27), 'WordPress'));
    }

    // SEC-28 known vulnerabilities
    out.push(...await safe([ID(28)], async () => {
      if (!(isWp || isDrupal || isJoomla || isMagento)) return [na(ID(28), 'Only for WordPress, Drupal, Joomla and Magento sites.')];
      const d = ctx.detection;
      if (isWp && !ctx.keys.wpscan) return [notRun(ID(28), 'Needs a WPScan API token on the server to look up known WordPress vulnerabilities.')];
      if (isWp) return [await wpscanLookup(ctx)];
      const ev: Evidence[] = [{ detail: `${platform} ${d.version ?? '(version not found)'}${d.plugins.length ? `; modules / extensions seen: ${d.plugins.slice(0, 15).join(', ')}` : ''}` }];
      return [manual(ID(28), `Check ${platform} ${d.version ?? ''} and its extensions against the vendor's security advisories.`.replace('  ', ' '), ev)];
    }));

    if (isDrupal) {
      const r = await runProbes(ctx, [
        { path: '/CHANGELOG.txt', marker: markers.drupalChangelog, label: 'CHANGELOG.txt' },
        { path: '/core/CHANGELOG.txt', marker: markers.drupalChangelog, label: 'core/CHANGELOG.txt' },
        { path: '/core/install.php', marker: markers.drupalInstall, label: 'core/install.php' },
        { path: '/update.php', marker: markers.drupalUpdate, label: 'update.php' },
      ]);
      out.push(...await safe([ID(29)], () => [exposedResult(ID(29), r, "Drupal's changelog, installer and update script are not exposed.",
        (n, l) => `Drupal files that should be hidden are public: ${l}.`,
        (x) => x.label.includes('CHANGELOG') ? `${x.label} reveals the version (${drupalChangelogVersion(x.res.body) ?? 'unknown'})` : `${x.label} can be opened`)]));
      const reg = await ctx.http.get(new URL('/user/register', ctx.origin).href, { maxBytes: 200_000 });
      out.push(...await safe([ID(30)], () => {
        const open = reg.status === 200 && /user-register-form|id=["']edit-mail["']/i.test(reg.body);
        const ev: Evidence[] = [{ url: reg.finalUrl, detail: `/user/register: status ${reg.error ?? reg.status}${open ? ', sign-up form shown' : ''}` }];
        return [open ? manual(ID(30), 'Anyone can create an account on this Drupal site; confirm that is intended.', ev) : pass(ID(30), 'Drupal account sign-up is closed to the public.', ev)];
      }));
    } else out.push(notPlatform(ID(29), 'Drupal'), notPlatform(ID(30), 'Drupal'));

    if (isMagento) {
      const admin = adminRes[0];
      out.push(...await safe([ID(31)], () => {
        const ev: Evidence[] = [{ url: admin?.finalUrl, detail: `/admin: status ${admin?.error ?? admin?.status}` }];
        if (admin && admin.status === 200 && markers.magentoAdmin(admin.body)) return [fail(ID(31), 'The Magento admin login is at the default /admin address.', ev)];
        return [pass(ID(31), 'The Magento admin is not at the default /admin address.', ev)];
      }));
      out.push(...await safe([ID(32)], () => {
        const html = ctx.pages.map((p) => p.html).join('\n') || ctx.home.body;
        const ev: Evidence[] = [];
        const ex = findDebugOutput(html);
        if (ex && /Magento|exception/i.test(ex.name)) ev.push({ detail: `${ex.name} on a page`, snippet: ex.snippet });
        const statics = [...html.matchAll(/\/static\/(version\d+\/)?(frontend|adminhtml)\//g)];
        const unversioned = statics.length > 0 && statics.every((m) => !m[1]);
        if (unversioned) ev.push({ detail: 'Static file addresses have no deploy version (/static/frontend/… instead of /static/version123/frontend/…), a sign of developer mode' });
        if (ex) return [fail(ID(32), 'Magento shows developer-mode error details to visitors.', ev)];
        if (unversioned) return [warn(ID(32), 'Magento may be running in developer mode on the live site.', ev)];
        return [pass(ID(32), 'No signs of Magento developer mode.', statics.length ? [{ detail: 'Static files use a deploy version' }] : undefined)];
      }));
      const r = await runProbes(ctx, [
        { path: '/downloader/', marker: markers.magentoDownloader, label: 'downloader/' },
        { path: '/app/etc/env.php', marker: markers.magentoEnv, label: 'app/etc/env.php' },
        { path: '/app/etc/local.xml', marker: markers.magentoLocalXml, label: 'app/etc/local.xml' },
        { path: '/var/log/system.log', marker: markers.magentoLog, label: 'var/log/system.log' },
        { path: '/var/log/exception.log', marker: markers.magentoLog, label: 'var/log/exception.log' },
        { path: '/var/log/', marker: markers.dirListing, label: 'var/log/ folder' },
      ]);
      out.push(...await safe([ID(33)], () => [exposedResult(ID(33), r, "Magento's private settings, logs and old installer are not exposed.",
        (n, l) => `Private Magento files are public: ${l}.`, (x) => `${x.label} is readable (contents not shown)`)]));
    } else out.push(notPlatform(ID(31), 'Magento'), notPlatform(ID(32), 'Magento'), notPlatform(ID(33), 'Magento'));

    if (isJoomla) {
      const r = await runProbes(ctx, [{ path: '/administrator/manifests/files/joomla.xml', marker: markers.joomlaManifest, label: 'joomla.xml' }]);
      out.push(...await safe([ID(34)], () => [exposedResult(ID(34), r, "Joomla's version file is not exposed.",
        () => 'Joomla\'s version file is public, showing exactly which version runs.', (x) => `joomla.xml reveals version ${joomlaVersion(x.res.body) ?? 'unknown'}`)]));
    } else out.push(notPlatform(ID(34), 'Joomla'));

    return out;
  },
};

async function wpscanLookup(ctx: ScanContext): Promise<CheckResult> {
  const token = ctx.keys.wpscan!;
  const headers = { authorization: `Token token=${token}`, accept: 'application/json' };
  const d = ctx.detection;
  const ev: Evidence[] = [];
  let coreVulns = 0;
  if (d.version) {
    const r = await ctx.http.request(`https://wpscan.com/api/v3/wordpresses/${d.version.replace(/\./g, '')}`, { headers, follow: false });
    if (r.status === 200) {
      try {
        const data = JSON.parse(r.body)[d.version] as { vulnerabilities?: { title: string; fixed_in?: string; references?: { cve?: string[] } }[] } | undefined;
        for (const v of data?.vulnerabilities ?? []) {
          coreVulns++;
          if (ev.length < 15) ev.push({ detail: `WordPress ${d.version}: ${v.title}${v.fixed_in ? ` (fixed in ${v.fixed_in})` : ''}`, snippet: v.references?.cve?.map((c) => `CVE-${c}`).join(', ') });
        }
      } catch { /* unreadable */ }
    } else if (r.status === 401 || r.status === 403 || r.status === 429) {
      return blocked(ID(28), `WPScan refused the lookup (status ${r.status} — token invalid or daily limit reached).`);
    }
  }
  const pluginNotes: string[] = [];
  for (const slug of d.plugins.slice(0, 5)) {
    const r = await ctx.http.request(`https://wpscan.com/api/v3/plugins/${encodeURIComponent(slug)}`, { headers, follow: false });
    if (r.status !== 200) continue;
    try {
      const p = JSON.parse(r.body)[slug] as { vulnerabilities?: { title: string; fixed_in?: string }[] } | undefined;
      const n = p?.vulnerabilities?.length ?? 0;
      if (n) pluginNotes.push(`${slug}: ${plural(n, 'known issue')} in some versions (latest fix ${p!.vulnerabilities!.map((v) => v.fixed_in).filter(Boolean).pop() ?? 'unknown'})`);
    } catch { /* skip */ }
  }
  pluginNotes.forEach((n) => ev.push({ detail: `Plugin ${n} — check the installed version is newer` }));
  if (!d.version) ev.unshift({ detail: "WordPress version wasn't found, so core vulnerabilities couldn't be looked up" });
  if (coreVulns) return fail(ID(28), `WordPress ${d.version} has ${plural(coreVulns, 'known vulnerability', 'known vulnerabilities')} — update it.`, ev, { coreVulns });
  return manual(ID(28), d.version
    ? `No known vulnerabilities in WordPress ${d.version}; check plugin versions${pluginNotes.length ? ` (${plural(pluginNotes.length, 'plugin')} with past issues)` : ''}.`
    : 'Plugin versions need checking by a person (versions aren\'t visible from outside).', ev);
}


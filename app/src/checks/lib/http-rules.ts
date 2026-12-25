/**
 * Pure rules for the HTTP and header checks (HTTP-xx, SEC-05..13).
 * No network here — everything takes plain values so it can be unit-tested.
 */

/** Common two-label public suffixes, so "shop.co.uk" counts as an apex. */
const SECOND_LEVEL = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'ltd.uk', 'plc.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'co.nz', 'org.nz', 'co.in', 'net.in', 'org.in', 'firm.in', 'gen.in', 'ind.in',
  'co.jp', 'ne.jp', 'or.jp', 'com.br', 'com.mx', 'com.ar', 'com.sg', 'com.my', 'com.hk', 'com.tr', 'co.za', 'com.cn',
  'co.kr', 'co.id', 'com.ph', 'com.pk', 'com.ng', 'co.il', 'com.sa', 'com.eg', 'com.co', 'com.pe', 'com.vn', 'com.tw',
]);

/** Shared hosting suffixes where www.<sub> never exists (vercel.app, netlify.app…). */
const PLATFORM_SUFFIXES = [
  'vercel.app', 'netlify.app', 'herokuapp.com', 'github.io', 'pages.dev', 'workers.dev', 'myshopify.com',
  'wixsite.com', 'squarespace.com', 'webflow.io', 'onrender.com', 'fly.dev', 'azurewebsites.net', 'web.app', 'firebaseapp.com',
];

/** "www.x.com" ↔ "x.com". Returns null when there's no sensible www twin (IPs, sub-subdomains, platform hosts). */
export function wwwTwin(host: string): string | null {
  const h = host.toLowerCase();
  const [name, port] = h.split(':');
  if (/^[\d.]+$/.test(name) || name.includes('[') || name === 'localhost' || !name.includes('.')) return null;
  const withPort = (n: string) => (port ? `${n}:${port}` : n);
  if (name.startsWith('www.')) return withPort(name.slice(4));
  if (PLATFORM_SUFFIXES.some((s) => name === s || name.endsWith('.' + s))) return null;
  const labels = name.split('.');
  const lastTwo = labels.slice(-2).join('.');
  const apexLabels = SECOND_LEVEL.has(lastTwo) ? 3 : 2;
  if (labels.length !== apexLabels) return null; // shop.example.com: no www twin expected
  return withPort('www.' + name);
}

export type Verdict = 'pass' | 'warn' | 'fail';

/** HTTP-05 thresholds. */
export function ttfbVerdict(ms: number): Verdict {
  if (ms < 800) return 'pass';
  if (ms <= 1800) return 'warn';
  return 'fail';
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

/**
 * Same as /<title[^>]*>([\s\S]*?)<\/title>/i, linear: only the first "<title"
 * can match (a later one finds no ">" or closing tag the first didn't). The
 * regex rescanned the rest of the page from every unclosed "<title".
 */
export function htmlTitle(html: string): string {
  const open = /<title/i.exec(html);
  if (!open) return '';
  const gt = html.indexOf('>', open.index + 6);
  if (gt === -1) return '';
  const close = /<\/title>/gi;
  close.lastIndex = gt + 1;
  const c = close.exec(html);
  return c ? html.slice(gt + 1, c.index).replace(/\s+/g, ' ').trim() : '';
}

export interface Baseline { status: number; length: number; title: string; finalUrl?: string }

/**
 * Does a response look like the site's generic "not found" (or catch-all) page?
 * Used so sites that answer 200 for every address don't produce false alarms.
 */
export function looksLikeBaseline(r: { status: number; body: string; finalUrl?: string }, b: Baseline): boolean {
  if (r.status !== 200) return true; // anything but 200 = not served
  if (b.status !== 200) return false; // site gives real 404s, so a 200 is a real file
  const title = htmlTitle(r.body);
  const len = r.body.length;
  const close = b.length === 0 ? len === 0 : Math.abs(len - b.length) / Math.max(b.length, 1) < 0.15;
  if (title && title === b.title && close) return true;
  if (b.finalUrl && r.finalUrl && r.finalUrl === b.finalUrl) return true;
  return false;
}

/** Cache lifetime in seconds from Cache-Control / Expires, null when not cacheable. */
export function cacheLifetime(headers: Record<string, string>, now = Date.now()): { seconds: number | null; immutable: boolean } {
  const cc = (headers['cache-control'] ?? '').toLowerCase();
  const immutable = /\bimmutable\b/.test(cc);
  if (/\b(no-store|no-cache)\b/.test(cc)) return { seconds: 0, immutable: false };
  const m = /(?:^|[,\s])max-age\s*=\s*"?(\d+)/.exec(cc);
  if (m) return { seconds: Number(m[1]), immutable };
  if (headers.expires) {
    const t = Date.parse(headers.expires);
    if (!Number.isNaN(t)) return { seconds: Math.max(0, Math.round((t - now) / 1000)), immutable };
  }
  return { seconds: null, immutable };
}

export const LONG_CACHE_SECONDS = 30 * 24 * 3600;

export function isLongCache(h: Record<string, string>, now = Date.now()): boolean {
  const c = cacheLifetime(h, now);
  return c.immutable || (c.seconds !== null && c.seconds >= LONG_CACHE_SECONDS);
}

/** HSTS max-age in seconds, or null when the header is missing / unparsable. */
export function hstsMaxAge(value: string | undefined): number | null {
  if (!value) return null;
  const m = /max-age\s*=\s*"?(\d+)/i.exec(value);
  return m ? Number(m[1]) : null;
}

export const HSTS_MIN_SECONDS = 15_552_000; // 180 days

export function cspDirectives(csp: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of csp.split(';')) {
    const t = part.trim();
    if (!t) continue;
    const [name, ...rest] = t.split(/\s+/);
    if (!map.has(name.toLowerCase())) map.set(name.toLowerCase(), rest.join(' '));
  }
  return map;
}

/** X-Frame-Options / frame-ancestors verdict for SEC-07. */
export function clickjackingVerdict(headers: Record<string, string>): { verdict: Verdict; detail: string } {
  const csp = headers['content-security-policy'];
  const fa = csp ? cspDirectives(csp).get('frame-ancestors') : undefined;
  if (fa !== undefined) {
    if (/(^|\s)\*(\s|$)/.test(fa)) return { verdict: 'fail', detail: `frame-ancestors allows every site (${fa})` };
    return { verdict: 'pass', detail: `CSP frame-ancestors ${fa}` };
  }
  const xfo = (headers['x-frame-options'] ?? '').trim().toUpperCase();
  if (xfo === 'DENY' || xfo === 'SAMEORIGIN') return { verdict: 'pass', detail: `X-Frame-Options: ${xfo}` };
  if (xfo.startsWith('ALLOW-FROM')) return { verdict: 'warn', detail: `X-Frame-Options ${xfo} is ignored by modern browsers` };
  if (xfo) return { verdict: 'fail', detail: `X-Frame-Options has an invalid value (${xfo})` };
  return { verdict: 'fail', detail: 'No X-Frame-Options header and no CSP frame-ancestors' };
}

/** SEC-11: header values that carry a version number. */
export function versionDisclosures(headers: Record<string, string>): { header: string; value: string }[] {
  const out: { header: string; value: string }[] = [];
  for (const h of ['server', 'x-powered-by', 'x-aspnet-version', 'x-aspnetmvc-version', 'x-generator', 'x-drupal-cache-version']) {
    const v = headers[h];
    if (!v) continue;
    if (h === 'x-aspnet-version' || h === 'x-aspnetmvc-version' || /\d+\.\d+|\/\s*\d/.test(v)) out.push({ header: h, value: v });
  }
  return out;
}

export interface CookieInfo { name: string; secure: boolean; httpOnly: boolean; sameSite: string | null; session: boolean }

const SESSION_NAME = /(sess|sid\b|^sid|auth|token|login|logged|jwt|^connect\.sid$|phpsessid|jsessionid|asp\.net_sessionid|aspxauth|laravel_session|wordpress_|wp-settings|^frontend$|^adminhtml$|^_secure_session_id$|remember|csrf|xsrf|identity|user)/i;

/** Parses one Set-Cookie header (name + flags only — values are never kept). */
export function parseSetCookie(line: string): CookieInfo {
  const [first, ...attrs] = line.split(';');
  const name = first.split('=')[0].trim();
  const flags = attrs.map((a) => a.trim().toLowerCase());
  const ss = flags.find((f) => f.startsWith('samesite'));
  return {
    name,
    secure: flags.includes('secure'),
    httpOnly: flags.includes('httponly'),
    sameSite: ss ? (ss.split('=')[1] ?? '').trim() || null : null,
    session: SESSION_NAME.test(name),
  };
}

/** What a session cookie is missing (empty = fine). CSRF tokens are read by JS, so HttpOnly isn't required for them. */
export function cookieProblems(c: CookieInfo, https: boolean): string[] {
  const p: string[] = [];
  if (https && !c.secure) p.push('Secure');
  if (!c.httpOnly && !/csrf|xsrf/i.test(c.name)) p.push('HttpOnly');
  if (!c.sameSite) p.push('SameSite');
  else if (c.sameSite === 'none' && !c.secure) p.push('Secure (needed with SameSite=None)');
  return p;
}

/** SEC-13 CORS verdict from a response to a request with Origin: probe. */
export function corsVerdict(headers: Record<string, string>, probeOrigin: string): { verdict: Verdict; detail: string } {
  const acao = (headers['access-control-allow-origin'] ?? '').trim();
  const creds = (headers['access-control-allow-credentials'] ?? '').trim().toLowerCase() === 'true';
  if (!acao) return { verdict: 'pass', detail: 'No Access-Control-Allow-Origin header for a foreign origin' };
  if (acao === '*' && creds) return { verdict: 'fail', detail: 'Access-Control-Allow-Origin: * together with Access-Control-Allow-Credentials: true' };
  if (acao === probeOrigin && creds) return { verdict: 'fail', detail: `Any origin is echoed back (${probeOrigin}) with credentials allowed` };
  if (acao === probeOrigin) return { verdict: 'warn', detail: `Any origin is echoed back (${probeOrigin}), without credentials` };
  if (acao === 'null' && creds) return { verdict: 'fail', detail: 'Access-Control-Allow-Origin: null with credentials' };
  return { verdict: 'pass', detail: `Access-Control-Allow-Origin: ${acao}${creds ? ' (credentials allowed, fixed origin)' : ''}` };
}

/** Same-site (same registrable-ish domain): www.x.com and cdn.x.com are first-party for x.com. */
export function siteKey(host: string): string {
  const h = host.toLowerCase().split(':')[0];
  if (/^[\d.]+$/.test(h)) return h;
  const labels = h.split('.');
  const lastTwo = labels.slice(-2).join('.');
  const platform = PLATFORM_SUFFIXES.find((s) => h.endsWith('.' + s));
  if (platform) return labels.slice(-(platform.split('.').length + 1)).join('.');
  return labels.slice(-(SECOND_LEVEL.has(lastTwo) ? 3 : 2)).join('.');
}

export function isFirstParty(url: string, host: string): boolean {
  try { return siteKey(new URL(url).host) === siteKey(host); } catch { return false; }
}

/** HTTP-11: /page ↔ /page/ (null for "/" and file-like paths). */
export function toggleTrailingSlash(url: string): string | null {
  const u = new URL(url);
  if (u.pathname === '/' || /\.[a-z0-9]{1,5}$/i.test(u.pathname)) return null;
  u.pathname = u.pathname.endsWith('/') ? u.pathname.replace(/\/+$/, '') : u.pathname + '/';
  return u.toString();
}

/** Is a Location header an https version of the given http URL (same or www-twin host)? */
export function isHttpsUpgrade(location: string, from: string): boolean {
  try {
    const l = new URL(location, from);
    const f = new URL(from);
    if (l.protocol !== 'https:') return false;
    const lh = l.hostname.replace(/^www\./, '');
    const fh = f.hostname.replace(/^www\./, '');
    return lh === fh;
  } catch { return false; }
}

/**
 * Is this a bot-protection / challenge page (Vercel checkpoint, Cloudflare
 * "Just a moment", Sucuri…)? Returns the protection's name, else null.
 * Results measured on such a page describe the shield, not the site.
 */
export function botChallenge(r: { status: number; headers: Record<string, string>; body?: string; html?: string }): string | null {
  const h = r.headers ?? {};
  const body = r.body ?? r.html ?? '';
  if ((h['x-vercel-mitigated'] ?? '').toLowerCase() === 'challenge') return 'Vercel Security Checkpoint';
  if ((h['cf-mitigated'] ?? '').toLowerCase() === 'challenge') return 'Cloudflare';
  const title = htmlTitle(body);
  if (/Vercel Security Checkpoint/i.test(title)) return 'Vercel Security Checkpoint';
  if (/^Just a moment\.\.\.$|Attention Required! \| Cloudflare|used Cloudflare to restrict access/i.test(title)) return 'Cloudflare';
  if (/Sucuri WebSite Firewall/i.test(title)) return 'Sucuri';
  if (/DDoS-Guard/i.test(title)) return 'DDoS-Guard';
  if (/Pardon Our Interruption/i.test(title)) return 'Imperva / Distil';
  if ([403, 429, 503].includes(r.status) && /challenge-platform|cf-chl-|_cf_chl_opt|\/\.well-known\/vercel\/security\//i.test(body)) return h.server?.toLowerCase().includes('vercel') ? 'Vercel Security Checkpoint' : 'Cloudflare';
  return null;
}

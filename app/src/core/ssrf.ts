import { lookup } from 'node:dns/promises';
import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from 'node:dns';
import { isIP } from 'node:net';
import { config } from './config.js';

function isPrivateV4(b: ArrayLike<number>): boolean {
  const [a, c] = [b[0], b[1]];
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && c >= 64 && c <= 127) ||
    (a === 169 && c === 254) ||
    (a === 172 && c >= 16 && c <= 31) ||
    (a === 192 && c === 168) ||
    (a === 198 && (c === 18 || c === 19)) ||
    a >= 224
  );
}

function parseV4(s: string): number[] | null {
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  const out = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return out.every((n) => n >= 0 && n <= 255) ? out : null;
}

/** Parses any textual IPv6 form (::, embedded IPv4 tail, zone id) into 16 bytes; null if invalid. */
export function parseIPv6(input: string): Uint8Array | null {
  let s = input.trim().replace(/^\[|\]$/g, '');
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  if (!s.includes(':')) return null;
  const lastColon = s.lastIndexOf(':');
  const last = s.slice(lastColon + 1);
  if (last.includes('.')) {
    const v4 = parseV4(last);
    if (!v4) return null;
    s = s.slice(0, lastColon + 1) + ((v4[0] << 8) | v4[1]).toString(16) + ':' + ((v4[2] << 8) | v4[3]).toString(16);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const toGroups = (h: string) => (h === '' ? [] : h.split(':'));
  const head = toGroups(halves[0]);
  let groups = head;
  if (halves.length === 2) {
    const rest = toGroups(halves[1]);
    const fill = 8 - head.length - rest.length;
    if (fill < 1) return null;
    groups = [...head, ...Array<string>(fill).fill('0'), ...rest];
  }
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null;
  const bytes = new Uint8Array(16);
  groups.forEach((g, i) => { const n = parseInt(g, 16); bytes[i * 2] = n >> 8; bytes[i * 2 + 1] = n & 0xff; });
  return bytes;
}

const zero = (b: Uint8Array, from: number, to: number) => b.subarray(from, to).every((x) => x === 0);

function isPrivateV6(b: Uint8Array): boolean {
  // ::/96 — unspecified, loopback and IPv4-compatible ::a.b.c.d (deprecated). Block outright.
  if (zero(b, 0, 12)) return true;
  // ::ffff:0:0/96 IPv4-mapped, and ::ffff:0:0:0/96 IPv4-translated → check the embedded IPv4
  if (zero(b, 0, 10) && b[10] === 0xff && b[11] === 0xff) return isPrivateV4(b.subarray(12));
  if (zero(b, 0, 8) && b[8] === 0xff && b[9] === 0xff && zero(b, 10, 12)) return isPrivateV4(b.subarray(12));
  // 64:ff9b::/96 NAT64 well-known prefix → embedded IPv4; 64:ff9b:1::/48 local-use NAT64 → block
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) {
    if (zero(b, 4, 12)) return isPrivateV4(b.subarray(12));
    if (b[4] === 0x00 && b[5] === 0x01) return true;
  }
  // 100::/64 discard-only
  if (b[0] === 0x01 && b[1] === 0x00 && zero(b, 2, 8)) return true;
  if (b[0] === 0x20 && b[1] === 0x01) {
    // 2001:0::/32 Teredo — client IPv4 is the last 32 bits inverted
    if (b[2] === 0x00 && b[3] === 0x00) return isPrivateV4(b.subarray(12).map((x) => x ^ 0xff));
    // 2001:db8::/32 documentation
    if (b[2] === 0x0d && b[3] === 0xb8) return true;
  }
  // 2002::/16 6to4 → IPv4 in bytes 2..5
  if (b[0] === 0x20 && b[1] === 0x02) return isPrivateV4(b.subarray(2, 6));
  if ((b[0] & 0xfe) === 0xfc) return true; // fc00::/7 unique local
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return true; // fe80::/10 link-local
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) return true; // fec0::/10 site-local (deprecated)
  if (b[0] === 0xff) return true; // ff00::/8 multicast
  return false;
}

/**
 * True for loopback, private, link-local, CGNAT, multicast and reserved ranges,
 * in any IPv4 / IPv6 notation (IPv4-mapped, -compatible, NAT64, 6to4, Teredo).
 * Anything that isn't an IP literal counts as private (fail closed).
 */
export function isPrivateAddress(ip: string): boolean {
  const raw = ip.trim().replace(/^\[|\]$/g, '');
  const v4 = parseV4(raw);
  if (v4) return isPrivateV4(v4);
  const v6 = parseIPv6(raw);
  if (v6) return isPrivateV6(v6);
  return true;
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/**
 * Drop-in for dns.lookup (net / tls / undici `lookup` option): resolves the host
 * and refuses the connection when any address is private, so the socket only ever
 * connects to an address that was just checked (no DNS-rebinding gap).
 */
export function safeLookup(hostname: string, options: LookupOptions | number | LookupCallback, callback?: LookupCallback): void {
  const cb = (typeof options === 'function' ? options : callback) as LookupCallback;
  const opts: LookupOptions = typeof options === 'object' && options ? options : typeof options === 'number' ? { family: options } : {};
  dnsLookup(hostname, { ...opts, all: true }, (err, addresses) => {
    if (err) return cb(err, opts.all ? [] : '', undefined);
    const list = addresses as LookupAddress[];
    if (!config.allowPrivate) {
      if (!list.length || list.some((a) => isPrivateAddress(a.address))) {
        const e = new BlockedTargetError(`${hostname} points to a private network address and can't be scanned`) as BlockedTargetError & { code: string };
        e.code = 'EBLOCKED';
        return cb(e, opts.all ? [] : '', undefined);
      }
    }
    if (opts.all) return cb(null, list);
    if (!list.length) return cb(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }), '', undefined);
    cb(null, list[0].address, list[0].family);
  });
}

export class BlockedTargetError extends Error {}

/** Throws BlockedTargetError when the URL points at a private / internal address. */
export async function assertPublicTarget(url: string): Promise<void> {
  if (config.allowPrivate) return;
  const u = new URL(url);
  if (!['http:', 'https:'].includes(u.protocol)) throw new BlockedTargetError(`Only http and https addresses can be scanned`);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) {
    throw new BlockedTargetError(`${host} is an internal address and can't be scanned`);
  }
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new BlockedTargetError(`Couldn't find ${host} — check the address`);
  if (addrs.some((a) => isPrivateAddress(a.address))) {
    throw new BlockedTargetError(`${host} points to a private network address and can't be scanned`);
  }
}

/** True when a browser request must not leave the scanner: an http(s) URL whose host is internal or resolves to a private address. */
export async function isBlockedBrowserUrl(url: string, cache: Map<string, Promise<boolean>>): Promise<boolean> {
  if (config.allowPrivate) return false;
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(u.protocol)) return false; // data:, blob: … stay in the page
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  let hit = cache.get(host);
  if (!hit) {
    hit = (async () => {
      if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) return true;
      const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
      return addrs.some((a) => isPrivateAddress(a.address));
    })();
    cache.set(host, hit);
  }
  return hit;
}

/**
 * Stops a scanned page from making the scanner's browser reach private / internal
 * addresses (cloud metadata, the scanner's own network) through images, scripts,
 * frames, fetch or redirects. Register it first on every context; later route
 * handlers must end with route.fallback() so this still runs.
 */
export async function guardBrowserContext(context: import('playwright').BrowserContext): Promise<void> {
  if (config.allowPrivate) return;
  const cache = new Map<string, Promise<boolean>>();
  await context.route('**/*', async (route) => {
    if (await isBlockedBrowserUrl(route.request().url(), cache)) return route.abort('blockedbyclient').catch(() => {});
    return route.continue().catch(() => {});
  });
}

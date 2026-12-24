import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { config } from './config.js';

/** True for loopback, private, link-local, CGNAT, multicast and reserved ranges. */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    if (v === '::1' || v === '::') return true;
    if (v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80')) return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
    return mapped ? isPrivateAddress(mapped[1]) : false;
  }
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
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

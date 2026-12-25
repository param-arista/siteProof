import { Agent, fetch as undiciFetch } from 'undici';
import { config } from './config.js';
import { assertPublicTarget, safeLookup } from './ssrf.js';
import type { AccessSecrets, HttpClient, HttpRequestOptions, HttpResponse } from './types.js';

/**
 * Every outbound request from the scanner goes through this dispatcher: its
 * lookup re-checks each resolved address at connect time, so a host can't pass
 * assertPublicTarget with a public IP and then rebind to a private one.
 * (IP-literal hosts skip lookup; assertPublicTarget covers those.)
 */
export const guardedDispatcher = new Agent({ connect: { lookup: safeLookup } });

/** fetch() pinned to the SSRF-guarded dispatcher. */
export function guardedFetch(url: string, init: Omit<NonNullable<Parameters<typeof undiciFetch>[1]>, 'dispatcher'> = {}) {
  return undiciFetch(url, { ...init, dispatcher: guardedDispatcher });
}
type FetchResponse = Awaited<ReturnType<typeof undiciFetch>>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function failed(url: string, error: string, started: number): HttpResponse {
  return {
    url, finalUrl: url, status: 0, headers: {}, setCookies: [], body: '', redirects: [],
    ttfbMs: 0, totalMs: Date.now() - started, error,
  };
}

async function readCapped(res: FetchResponse, maxBytes: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
    if (size >= maxBytes) { await reader.cancel().catch(() => {}); break; }
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(chunks).subarray(0, maxBytes));
}

/**
 * HTTP client for one scan: adds basic auth / unlock cookies for the scanned
 * site only, paces requests to that host, checks every hop against the SSRF
 * guard, caches GETs, and never throws (errors come back with status 0).
 */
export function createHttpClient(origin: string, secrets: AccessSecrets): HttpClient {
  const scanHost = new URL(origin).host;
  const scanOrigin = new URL(origin).origin;
  const cache = new Map<string, Promise<HttpResponse>>();
  let last = 0;

  async function pace(host: string) {
    if (host !== scanHost) return;
    const wait = last + config.requestGapMs - Date.now();
    last = Math.max(Date.now(), last + config.requestGapMs);
    if (wait > 0) await sleep(wait);
  }

  async function once(url: string, opts: HttpRequestOptions, started: number): Promise<{ res?: FetchResponse; error?: string; ttfb: number }> {
    const u = new URL(url);
    await assertPublicTarget(url);
    await pace(u.host);
    const headers: Record<string, string> = {
      'user-agent': config.userAgent,
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'accept-language': 'en',
      ...opts.headers,
    };
    // Credentials only to the exact scan origin (scheme + host + port): never to
    // another host, and never in cleartext after an https → http redirect.
    if (u.origin === scanOrigin) {
      if (secrets.basicUser !== undefined && !headers.authorization) {
        headers.authorization = 'Basic ' + Buffer.from(`${secrets.basicUser}:${secrets.basicPass ?? ''}`).toString('base64');
      }
      if (secrets.cookieHeader && !headers.cookie) headers.cookie = secrets.cookieHeader;
    }
    try {
      const res = await guardedFetch(url, {
        method: opts.method ?? 'GET',
        headers,
        body: opts.body,
        redirect: 'manual',
        signal: AbortSignal.timeout(opts.timeoutMs ?? config.httpTimeoutMs),
      });
      return { res, ttfb: Date.now() - started };
    } catch (e) {
      const err = e as Error & { cause?: { code?: string; message?: string } };
      if (err.cause?.code === 'EBLOCKED') return { error: err.cause.message ?? 'blocked', ttfb: 0 };
      return { error: err.cause?.code ?? err.cause?.message ?? err.name ?? String(e), ttfb: 0 };
    }
  }

  async function request(url: string, opts: HttpRequestOptions = {}): Promise<HttpResponse> {
    const started = Date.now();
    const follow = opts.follow ?? true;
    const redirects: HttpResponse['redirects'] = [];
    let current = url;
    let ttfbMs = 0;
    for (let hop = 0; hop <= 10; hop++) {
      let r;
      try {
        r = await once(current, opts, started);
      } catch (e) {
        return { ...failed(url, (e as Error).message, started), redirects };
      }
      if (!r.res) return { ...failed(url, r.error ?? 'request failed', started), finalUrl: current, redirects };
      if (hop === 0) ttfbMs = r.ttfb;
      const res = r.res;
      const location = res.headers.get('location');
      if (follow && location && res.status >= 300 && res.status < 400) {
        const next = new URL(location, current).toString();
        redirects.push({ url: current, status: res.status, location: next });
        await res.body?.cancel().catch(() => {});
        current = next;
        continue;
      }
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => { headers[k] = v; });
      const setCookies = res.headers.getSetCookie?.() ?? [];
      if (setCookies.length) headers['set-cookie'] = setCookies.join('\n');
      const body = opts.method === 'HEAD' ? '' : await readCapped(res, opts.maxBytes ?? 2_000_000).catch(() => '');
      return {
        url, finalUrl: current, status: res.status, headers, setCookies, body, redirects,
        ttfbMs, totalMs: Date.now() - started,
      };
    }
    return { ...failed(url, 'too many redirects', started), redirects };
  }

  return {
    request,
    get(url, opts = {}) {
      const key = JSON.stringify([url, opts]);
      if (!opts.headers && (opts.method ?? 'GET') === 'GET') {
        if (!cache.has(key)) cache.set(key, request(url, opts));
        return cache.get(key)!;
      }
      return request(url, opts);
    },
  };
}

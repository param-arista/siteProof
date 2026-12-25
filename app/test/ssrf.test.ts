import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/core/config.js';
import { guardedFetch, createHttpClient } from '../src/core/http.js';
import { BlockedTargetError, assertPublicTarget, isBlockedBrowserUrl, isPrivateAddress, parseIPv6, safeLookup } from '../src/core/ssrf.js';

/** Host exactly as the WHATWG URL parser normalises it (brackets stripped). */
const hostOf = (url: string) => new URL(url).hostname.replace(/^\[|\]$/g, '');

describe('isPrivateAddress — IPv4', () => {
  it.each([
    '0.0.0.0', '10.0.0.5', '127.0.0.1', '100.64.0.1', '100.127.255.255', '169.254.169.254', '172.16.0.1', '172.31.255.255',
    '192.168.1.1', '198.18.0.1', '198.19.255.255', '224.0.0.1', '255.255.255.255',
  ])('blocks %s', (ip) => expect(isPrivateAddress(ip)).toBe(true));
  it.each(['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.128.0.1', '93.184.216.34'])('allows %s', (ip) => expect(isPrivateAddress(ip)).toBe(false));
  it('fails closed on non-IP text', () => {
    expect(isPrivateAddress('example.com')).toBe(true);
    expect(isPrivateAddress('')).toBe(true);
  });
  it.each([
    ['http://2130706433/', '127.0.0.1'],
    ['http://0x7f000001/', '127.0.0.1'],
    ['http://0x7f.1/', '127.0.0.1'],
    ['http://0251.0376.0251.0376/', '169.254.169.254'],
    ['http://10.1/', '10.0.0.1'],
  ])('decimal / hex / octal IPv4 via new URL(%s)', (url, want) => {
    expect(hostOf(url)).toBe(want);
    expect(isPrivateAddress(hostOf(url))).toBe(true);
  });
});

describe('isPrivateAddress — IPv6 in every notation', () => {
  it.each([
    'http://[::1]/',
    'http://[::]/',
    'http://[::ffff:169.254.169.254]/', // URL turns this into ::ffff:a9fe:a9fe
    'http://[::ffff:a9fe:a9fe]/',
    'http://[::ffff:7f00:1]/',
    'http://[0:0:0:0:0:ffff:127.0.0.1]/',
    'http://[::ffff:a00:5]/',
    'http://[::ffff:0:a00:5]/', // IPv4-translated
    'http://[::127.0.0.1]/', // IPv4-compatible
    'http://[::a9fe:a9fe]/',
    'http://[64:ff9b::a9fe:a9fe]/', // NAT64 → 169.254.169.254
    'http://[64:ff9b::127.0.0.1]/',
    'http://[64:ff9b:1::1]/', // local-use NAT64
    'http://[2002:a9fe:a9fe::1]/', // 6to4 → 169.254.169.254
    'http://[2002:7f00:1::]/',
    'http://[2001:0:4136:e378:8000:63bf:80ff:fffe]/', // Teredo, client 127.0.0.1
    'http://[fc00::1]/',
    'http://[fd12:3456::1]/',
    'http://[fe80::1]/',
    'http://[fe90::1]/',
    'http://[febf:ffff::1]/',
    'http://[fec0::1]/',
    'http://[ff02::1]/',
    'http://[2001:db8::1]/',
    'http://[100::1]/',
  ])('blocks %s', (url) => expect(isPrivateAddress(hostOf(url))).toBe(true));

  it.each([
    'http://[2606:4700:4700::1111]/',
    'http://[2001:4860:4860::8888]/',
    'http://[::ffff:808:808]/', // mapped 8.8.8.8
    'http://[64:ff9b::808:808]/', // NAT64 8.8.8.8
    'http://[2002:808:808::1]/', // 6to4 8.8.8.8
    'http://[fec0::1]/'.replace('fec0', 'fbff'), // just below fc00::/7
  ])('allows %s', (url) => expect(isPrivateAddress(hostOf(url))).toBe(false));

  it('accepts raw strings with brackets or a zone id', () => {
    expect(isPrivateAddress('[::1]')).toBe(true);
    expect(isPrivateAddress('fe80::1%eth0')).toBe(true);
    expect(isPrivateAddress('::FFFF:127.0.0.1')).toBe(true);
  });

  it('parses IPv6 forms to the same 16 bytes', () => {
    const a = parseIPv6('::ffff:169.254.169.254');
    expect(a).toEqual(parseIPv6('0:0:0:0:0:ffff:a9fe:a9fe'));
    expect(parseIPv6('1:2:3:4:5:6:7:8:9')).toBeNull();
    expect(parseIPv6('1::2::3')).toBeNull();
    expect(parseIPv6('::ffff:999.1.1.1')).toBeNull();
    expect(parseIPv6('12345::')).toBeNull();
  });
});

describe('assertPublicTarget / isBlockedBrowserUrl', () => {
  it.each([
    'http://[::ffff:169.254.169.254]/latest/meta-data/',
    'http://[::ffff:7f00:1]:4310/',
    'http://[0:0:0:0:0:ffff:127.0.0.1]/',
    'http://[64:ff9b::a9fe:a9fe]/',
    'http://[fe90::1]/',
    'http://2130706433/',
    'http://localhost/',
  ])('refuses %s', async (url) => {
    await expect(assertPublicTarget(url)).rejects.toBeInstanceOf(BlockedTargetError);
    expect(await isBlockedBrowserUrl(url, new Map())).toBe(true);
  });
});

describe('safeLookup (connect-time check against DNS rebinding)', () => {
  it('refuses a name that resolves to loopback', async () => {
    const err = await new Promise<NodeJS.ErrnoException | null>((resolve) => safeLookup('localhost', { all: true }, (e) => resolve(e)));
    expect(err).toBeInstanceOf(BlockedTargetError);
    expect(err?.code).toBe('EBLOCKED');
  });
  it('supports the single-address callback form', async () => {
    const err = await new Promise<NodeJS.ErrnoException | null>((resolve) => safeLookup('localhost', 4, (e) => resolve(e)));
    expect(err?.code).toBe('EBLOCKED');
  });
  it('guardedFetch never connects to a private address, even without assertPublicTarget', async () => {
    let hits = 0;
    const server = createServer((_req, res) => { hits++; res.end('ok'); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    try {
      const err = await guardedFetch(`http://localhost:${port}/`).then(() => null, (e: Error & { cause?: NodeJS.ErrnoException }) => e);
      expect(err?.cause?.code).toBe('EBLOCKED');
      expect(hits).toBe(0);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe('access secrets only go to the exact scan origin', () => {
  let server: Server;
  let port = 0;
  const seen: IncomingHttpHeaders[] = [];
  const wasAllowed = config.allowPrivate;

  beforeAll(async () => {
    (config as { allowPrivate: boolean }).allowPrivate = true; // local test server
    server = createServer((req, res) => {
      seen.push(req.headers);
      res.end('ok');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    (config as { allowPrivate: boolean }).allowPrivate = wasAllowed;
    await new Promise((r) => server.close(r));
  });

  const secrets = { basicUser: 'u', basicPass: 'p', cookieHeader: 'unlock=1' };

  it('sends them to the scan origin', async () => {
    seen.length = 0;
    const http = createHttpClient(`http://127.0.0.1:${port}`, secrets);
    await http.request(`http://127.0.0.1:${port}/a`);
    expect(seen[0].authorization).toMatch(/^Basic /);
    expect(seen[0].cookie).toBe('unlock=1');
  });

  it('withholds them when only the scheme differs (https scan → http request on the same host)', async () => {
    seen.length = 0;
    const http = createHttpClient(`https://127.0.0.1:${port}`, secrets);
    await http.request(`http://127.0.0.1:${port}/b`);
    expect(seen[0].authorization).toBeUndefined();
    expect(seen[0].cookie).toBeUndefined();
  });

  it('withholds them from another host', async () => {
    seen.length = 0;
    const http = createHttpClient('http://example.test', secrets);
    await http.request(`http://127.0.0.1:${port}/c`);
    expect(seen[0].authorization).toBeUndefined();
    expect(seen[0].cookie).toBeUndefined();
  });
});

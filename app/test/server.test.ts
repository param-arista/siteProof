import { mkdtempSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { ScanRecord } from '../src/core/types.js';

// config is read at import time: set the environment first, then import the server.
const dataDir = mkdtempSync(join(tmpdir(), 'siteproof-test-'));
process.env.SITEPROOF_DATA_DIR = dataDir;
process.env.SITEPROOF_MAX_SCANS = '0'; // nothing actually runs: jobs stay queued
process.env.SITEPROOF_MAX_QUEUE = '8';
process.env.SITEPROOF_SCANS_PER_HOUR = '3';
process.env.SITEPROOF_ACCESS_PER_HOUR = '2';
process.env.SITEPROOF_SECRET = 'a'.repeat(64);
delete process.env.RENDER;
delete process.env.SITEPROOF_TRUST_PROXY;

type Srv = typeof import('../src/server/index.js');
type Store = typeof import('../src/core/store.js');
let srv: Srv;
let store: Store;
let app: FastifyInstance;

const A = '198.51.100.1';
const B = '198.51.100.2';

function ownerCookie(res: { cookies: { name: string; value: string }[] }): string {
  const c = res.cookies.find((x) => x.name === 'sp_owner');
  if (!c) throw new Error('no owner cookie');
  return `sp_owner=${c.value}`;
}

async function startAs(ip: string, url: string, cookie?: string) {
  return app.inject({ method: 'POST', url: '/api/scans', remoteAddress: ip, payload: { url }, headers: cookie ? { cookie } : {} });
}

beforeAll(async () => {
  srv = await import('../src/server/index.js');
  store = await import('../src/core/store.js');
  app = srv.buildApp({ logger: false });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('pure helpers', () => {
  it('stripQuery hides query strings', () => {
    expect(srv.stripQuery('https://x.com/a?token=abc')).toBe('https://x.com/a?…');
    expect(srv.stripQuery('https://x.com/')).toBe('https://x.com/');
  });
  it('splitUserinfo moves user:pass out of the address', () => {
    const r = srv.splitUserinfo('bob:s%40cret@staging.example.com/path');
    expect(r.url).toBe('https://staging.example.com/path');
    expect(r.basic).toEqual({ user: 'bob', pass: 's@cret' });
    expect(srv.splitUserinfo('example.com').basic).toBeUndefined();
  });
  it('Limiter counts per key and prunes idle keys', () => {
    const l = new srv.Limiter(2, 1000);
    expect(l.hit('a', 0)).toBe(false);
    expect(l.hit('a', 10)).toBe(false);
    expect(l.hit('a', 20)).toBe(true);
    expect(l.hit('b', 20)).toBe(false);
    expect(l.hit('a', 1500)).toBe(false); // window moved on
    l.prune(5000);
    expect(l.size).toBe(0);
  });
});

describe('secrets', () => {
  it('rejects truncated or short-tag tokens', async () => {
    const { seal, unseal } = await import('../src/core/secrets.js');
    const good = seal({ sitePassword: 'pw' }, 'x.com');
    expect(unseal(good, 'x.com')).toEqual({ sitePassword: 'pw' });
    const raw = Buffer.from(good, 'base64url');
    expect(unseal(raw.subarray(0, 28).toString('base64url'), 'x.com')).toBeNull();
    expect(unseal(raw.subarray(0, 20).toString('base64url'), 'x.com')).toBeNull();
  });
});

describe('ownership', () => {
  let cookieA = '';
  let idA = '';

  it('POST sets an HttpOnly owner cookie and strips user:pass from the address', async () => {
    const res = await startAs(A, 'https://bob:hunter2@shop.example.com/?preview=SECRET1');
    expect(res.statusCode).toBe(202);
    const set = ([] as string[]).concat(res.headers['set-cookie'] as string | string[]);
    const owner = set.find((c) => c.startsWith('sp_owner='))!;
    expect(owner).toMatch(/HttpOnly/);
    expect(owner).toMatch(/SameSite=Strict/);
    expect(owner).toMatch(/Path=\//);
    expect(set.some((c) => c.startsWith('sp_access_'))).toBe(true); // login kept encrypted, not in the record
    cookieA = ownerCookie(res);
    idA = res.json().id;
    const rec = await store.getScan(idA);
    expect(rec!.url).toBe('https://shop.example.com/?preview=SECRET1');
    expect(rec!.ownerHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rec)).not.toContain('hunter2');
  });

  it('lists only the caller\'s scans, with query strings redacted', async () => {
    const mine = await app.inject({ url: '/api/scans', remoteAddress: A, headers: { cookie: cookieA } });
    expect(mine.json().map((s: { id: string }) => s.id)).toContain(idA);
    expect(mine.body).not.toContain('SECRET1');
    expect(mine.body).not.toContain('ownerHash');
    const other = await app.inject({ url: '/api/scans', remoteAddress: B });
    expect(other.json()).toEqual([]);
    const otherWithCookie = await startAs(B, 'https://other.example.com/');
    const listB = await app.inject({ url: '/api/scans', remoteAddress: B, headers: { cookie: ownerCookie(otherWithCookie) } });
    expect(listB.json().map((s: { id: string }) => s.id)).not.toContain(idA);
  });

  it('another browser gets 404 on the record, files and exports', async () => {
    const rec = (await store.getScan(idA))!;
    rec.state = 'done';
    rec.finishedAt = new Date().toISOString();
    await store.saveScan(rec);
    writeFileSync(join(store.scanDir(idA), 'shot-1.png'), 'png');
    for (const url of [`/api/scans/${idA}`, `/api/scans/${idA}/files/shot-1.png`, `/api/scans/${idA}/export.json`, `/api/scans/${idA}/export.csv`, `/api/scans/${idA}/report.pdf`]) {
      const r = await app.inject({ url, remoteAddress: B });
      expect(r.statusCode, url).toBe(404);
    }
    const own = await app.inject({ url: `/api/scans/${idA}`, remoteAddress: A, headers: { cookie: cookieA } });
    expect(own.statusCode).toBe(200);
    expect(own.json().viewer).toBe('owner');
    expect(own.body).not.toContain('ownerHash');
    const file = await app.inject({ url: `/api/scans/${idA}/files/shot-1.png`, remoteAddress: A, headers: { cookie: cookieA } });
    expect(file.statusCode).toBe(200);
    const json = await app.inject({ url: `/api/scans/${idA}/export.json`, remoteAddress: A, headers: { cookie: cookieA } });
    expect(json.statusCode).toBe(200);
    expect(json.body).not.toContain('ownerHash');
  });

  it('share link gives read-only access with the query string redacted', async () => {
    const noShare = await app.inject({ method: 'POST', url: `/api/scans/${idA}/share`, remoteAddress: B });
    expect(noShare.statusCode).toBe(404);
    const made = await app.inject({ method: 'POST', url: `/api/scans/${idA}/share`, remoteAddress: A, headers: { cookie: cookieA } });
    expect(made.statusCode).toBe(200);
    const path: string = made.json().path;
    const open = await app.inject({ url: path, remoteAddress: B });
    expect(open.statusCode).toBe(303);
    expect(open.headers.location).toBe(`/#/scan/${idA}`);
    const share = open.cookies.find((c) => c.name === `sp_share_${idA}`)!;
    expect(share).toBeTruthy();
    const cookie = `${share.name}=${share.value}`;
    const view = await app.inject({ url: `/api/scans/${idA}`, remoteAddress: B, headers: { cookie } });
    expect(view.statusCode).toBe(200);
    expect(view.json().viewer).toBe('shared');
    expect(view.body).not.toContain('SECRET1');
    expect((await app.inject({ url: `/api/scans/${idA}/files/shot-1.png`, remoteAddress: B, headers: { cookie } })).statusCode).toBe(200);
    const csv = await app.inject({ url: `/api/scans/${idA}/export.csv`, remoteAddress: B, headers: { cookie } });
    expect(csv.statusCode).toBe(200);
    // read-only: no password retry, no re-sharing
    expect((await app.inject({ method: 'POST', url: `/api/scans/${idA}/share`, remoteAddress: B, headers: { cookie } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: `/api/scans/${idA}/access`, remoteAddress: B, headers: { cookie }, payload: { sitePassword: 'x' } })).statusCode).toBe(404);
    // a wrong token and a revoked link don't work
    expect((await app.inject({ url: `/api/scans/${idA}/open?share=nope`, remoteAddress: B })).statusCode).toBe(404);
    await app.inject({ method: 'DELETE', url: `/api/scans/${idA}/share`, remoteAddress: A, headers: { cookie: cookieA } });
    expect((await app.inject({ url: `/api/scans/${idA}`, remoteAddress: B, headers: { cookie } })).statusCode).toBe(404);
  });

  it('old scans without an owner are visible on loopback only', async () => {
    const id = 'legacy-0001';
    mkdirSync(store.scanDir(id), { recursive: true });
    const rec: ScanRecord = { id, url: 'https://old.example.com/', state: 'done', progress: { step: 'Done', pct: 100 }, createdAt: new Date().toISOString(), pages: [], results: [], notes: [] };
    writeFileSync(join(store.scanDir(id), 'scan.json'), JSON.stringify(rec));
    expect((await app.inject({ url: `/api/scans/${id}`, remoteAddress: B })).statusCode).toBe(404);
    expect((await app.inject({ url: `/api/scans/${id}`, remoteAddress: '127.0.0.1' })).statusCode).toBe(200);
  });
});

describe('password retry (POST /access)', () => {
  it('is owner-only, only while waiting for a password, one run at a time, rate-limited', async () => {
    // a browser with an owner cookie (its own first scan stays queued: nothing runs in tests)
    const start = await startAs('198.51.100.9', 'https://first.example.com/');
    const cookie = ownerCookie(start);
    const { hashToken } = await import('../src/core/secrets.js');
    const { newScanRecord } = await import('../src/core/scan.js');
    const rec = newScanRecord('https://locked.example.com/', hashToken(cookie.slice('sp_owner='.length)));
    await store.saveScan(rec);
    const id = rec.id;
    const body = { sitePassword: 'guess' };
    const post = (ip = '198.51.100.9') => app.inject({ method: 'POST', url: `/api/scans/${id}/access`, remoteAddress: ip, headers: { cookie }, payload: body });

    expect((await post()).statusCode).toBe(409); // state is queued, not needs_access
    rec.state = 'needs_access';
    await store.saveScan(rec);
    const [r1, r2] = await Promise.all([post('198.51.100.10'), post('198.51.100.11')]);
    expect([r1.statusCode, r2.statusCode].sort()).toEqual([200, 409]);
    expect((await store.getScan(id))!.state).toBe('queued');
    // rate limit: 2 per hour per IP (198.51.100.9 used 1 above)
    rec.state = 'needs_access';
    expect((await post()).statusCode).not.toBe(429);
    rec.state = 'needs_access';
    expect((await post()).statusCode).toBe(429);
  });
});

describe('limits', () => {
  it('per-IP hourly limit answers 429, a full queue answers 503', async () => {
    const { queuedCount } = await import('../src/core/scan.js');
    expect(queuedCount()).toBe(4); // 3 scans + 1 password retry above, all still waiting
    const ip = '203.0.113.50';
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) codes.push((await startAs(ip, `https://site${i}.example.com/`)).statusCode);
    expect(codes).toEqual([202, 202, 202, 429]);
    expect(queuedCount()).toBe(7);
    expect((await startAs('203.0.113.99', 'https://more.example.com/')).statusCode).toBe(202);
    const full = await startAs('203.0.113.100', 'https://more.example.com/');
    expect(full.statusCode).toBe(503);
    expect(full.json().error).toMatch(/busy/);
    expect(queuedCount()).toBe(8);
  });

  it('DELETE /api/access with a bad address is a 400, not a 500', async () => {
    const r = await app.inject({ method: 'DELETE', url: '/api/access?url=' + encodeURIComponent('http://[bad') });
    expect(r.statusCode).toBe(400);
  });

  it('file names with .. or a leading dot are refused', async () => {
    for (const name of ['..', '.hidden', 'a..b', 'scan.json', 'meta.json', 'x.json.tmp']) {
      const r = await app.inject({ url: `/api/scans/x-1/files/${encodeURIComponent(name)}`, remoteAddress: '127.0.0.1' });
      // ".." is folded away by the router (→ no route, 404); the rest are refused by the name check
      expect([400, 404], name).toContain(r.statusCode);
      if (name !== '..') expect(r.statusCode, name).toBe(400);
    }
  });
});

describe('store maintenance', () => {
  it('marks interrupted scans and deletes old ones', async () => {
    const old: ScanRecord = { id: 'old-0001', url: 'https://o.example.com/', state: 'done', progress: { step: 'Done', pct: 100 }, createdAt: new Date(Date.now() - 20 * 86_400_000).toISOString(), pages: [], results: [], notes: [] };
    const live: ScanRecord = { ...old, id: 'run-0001', state: 'running', createdAt: new Date().toISOString() };
    await store.saveScan(old);
    await store.saveScan(live);
    // simulate a restart: memory gone, files stay
    store.resetStoreMemory();
    expect(await store.markInterrupted()).toBeGreaterThanOrEqual(1);
    const after = await store.getScan('run-0001');
    expect(after!.state).toBe('error');
    expect(after!.error).toMatch(/Interrupted by a server restart/);
    expect(await store.sweepOld(14)).toBeGreaterThanOrEqual(1);
    expect(existsSync(store.scanDir('old-0001'))).toBe(false);
    expect(existsSync(store.scanDir('run-0001'))).toBe(true);
  });
});

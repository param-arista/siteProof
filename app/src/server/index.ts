/**
 * SiteProof web server. Open to the public (no login), so:
 *
 * - Ownership: each browser gets a random owner token in an HttpOnly, SameSite=Strict cookie
 *   (`sp_owner`, Secure over https). A scan stores only its sha256 (`ownerHash`); every
 *   /api/scans/:id* route answers 404 unless the caller owns the scan, holds its share token,
 *   or is the server's own PDF renderer. GET /api/scans lists only the caller's scans.
 *   Scans saved before ownership existed have no owner: they're listed / served only to
 *   loopback callers on a non-Render server, so local use keeps working.
 * - Share links: POST /api/scans/:id/share (owner) makes a random token (stored hashed);
 *   /api/scans/:id/open?share=… sets a per-scan read-only cookie and opens the report.
 *   Shared views get query strings in the scanned addresses redacted.
 * - Proxy: behind Render, `trustProxy` trusts exactly SITEPROOF_PROXY_HOPS (default 1) hop,
 *   so req.ip is the address Render's proxy saw — not the client-controlled left-most
 *   X-Forwarded-For entry. If Render ever adds a hop, raise SITEPROOF_PROXY_HOPS.
 * - Limits: per-IP scans/hour (SITEPROOF_SCANS_PER_HOUR, 20 on Render), all scans/hour
 *   (SITEPROOF_SCANS_PER_HOUR_TOTAL, 200 on Render), waiting queue (SITEPROOF_MAX_QUEUE, 10 → 503),
 *   password attempts (SITEPROOF_ACCESS_PER_HOUR, 20) and PDFs (SITEPROOF_PDFS_PER_HOUR, 30) per IP.
 */
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { createReadStream, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { closeSharedBrowser } from '../core/browser.js';
import { config } from '../core/config.js';
import { CHECKS, isPhase1 } from '../core/meta.js';
import { enqueue, newScanRecord, normalizeUrl, queuedCount, runScan } from '../core/scan.js';
import {
  COOKIE_PREFIX, OWNER_COOKIE, SHARE_COOKIE_PREFIX, accessCookie, clearCookie, cookieName, describeSaved,
  hashToken, newToken, parseCookies, sameHash, tokenCookie, unseal,
} from '../core/secrets.js';
import { RETENTION_DAYS, getScan, listScans, markInterrupted, saveScan, scanDir, sweepOld, type ScanListItem } from '../core/store.js';
import type { AccessSecrets, ScanOptions, ScanRecord } from '../core/types.js';
import { cachedPdf, publicRecord, toCsv, toJson } from './exports.js';

const env = process.env;
const onRender = !!env.RENDER;
const num = (v: string | undefined, d: number) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);

export const limits = {
  scansPerIp: config.scansPerHour || (onRender ? 20 : 0),
  scansTotal: num(env.SITEPROOF_SCANS_PER_HOUR_TOTAL, onRender ? 200 : 0),
  maxQueue: num(env.SITEPROOF_MAX_QUEUE, 10),
  accessPerIp: num(env.SITEPROOF_ACCESS_PER_HOUR, 20),
  pdfsPerIp: num(env.SITEPROOF_PDFS_PER_HOUR, 30),
};
const proxyHops = Math.max(1, num(env.SITEPROOF_PROXY_HOPS, 1));
const OWNER_DAYS = 365;
const RENDER_COOKIE = 'sp_render';
const HOUR = 3_600_000;

/** Sliding one-hour window per key (IP). 0 = unlimited. */
export class Limiter {
  private hits = new Map<string, number[]>();
  constructor(private limit: number, private windowMs = HOUR) {}
  /** Records a hit; true when the key is already at the limit (the hit isn't counted then). */
  hit(key: string, now = Date.now()): boolean {
    if (!this.limit) return false;
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length >= this.limit) { this.hits.set(key, list); return true; }
    list.push(now);
    this.hits.set(key, list);
    return false;
  }
  /** Would the next hit be refused? (doesn't count) */
  full(key: string, now = Date.now()): boolean {
    if (!this.limit) return false;
    return (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs).length >= this.limit;
  }
  /** Drops keys with no hit inside the window (keeps the map small). */
  prune(now = Date.now()) {
    for (const [k, list] of this.hits) {
      const live = list.filter((t) => now - t < this.windowMs);
      if (live.length) this.hits.set(k, live); else this.hits.delete(k);
    }
  }
  get size() { return this.hits.size; }
}

const isLoopback = (ip: string) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

/** Address without its query string ("?…" marks that there was one). */
export function stripQuery(url: string): string {
  try {
    const u = new URL(url);
    const had = u.search.length > 1;
    u.search = '';
    return u.toString() + (had ? '?…' : '');
  } catch { return url.replace(/\?.*$/, '?…'); }
}

/** For shared viewers: the start address's query string (bypass / preview tokens) removed everywhere. */
function redactForShare<T>(rec: ScanRecord, value: T): T {
  let search = '';
  try { search = new URL(rec.url).search; } catch { /* keep */ }
  if (search.length <= 1) return value;
  return JSON.parse(JSON.stringify(value).split(search).join('?…')) as T;
}

/** "user:pass@" typed into the address: never stored — used as the staging login for this scan. */
export function splitUserinfo(input: string): { url: string; basic?: { user: string; pass: string } } {
  let s = input.trim();
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  const u = new URL(s);
  const dec = (v: string) => { try { return decodeURIComponent(v); } catch { return v; } };
  const basic = u.username || u.password ? { user: dec(u.username), pass: dec(u.password) } : undefined;
  return { url: normalizeUrl(s), basic };
}

type Viewer = 'owner' | 'shared';

export function buildApp(opts: { logger?: boolean } = {}): FastifyInstance {
  const app = Fastify({
    logger: opts.logger === false ? false : { level: env.LOG_LEVEL ?? 'info' },
    bodyLimit: 64 * 1024,
    // a hop count, never `true`: `true` makes req.ip the client-controlled left-most X-Forwarded-For
    // (proxy-addr hop index: 0 = the proxy that connected to us)
    trustProxy: config.trustProxy ? (_addr: string, hop: number) => hop < proxyHops : false,
  });
  const publicDir = fileURLToPath(new URL('../../public', import.meta.url));

  app.register(fastifyStatic, { root: publicDir, index: ['index.html'] });

  app.addHook('onSend', async (req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'strict-origin-when-cross-origin');
    reply.header('x-frame-options', 'DENY');
    if (req.url.startsWith('/api/') && !reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
    // Scanned sites' text ends up in reports: even if some of it slipped past escaping, no script could run.
    reply.header('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  });

  const isHttps = (req: FastifyRequest) => req.protocol === 'https';

  function hostOf(url: string): string {
    return new URL(normalizeUrl(url)).host.toLowerCase();
  }

  function secretsFromCookie(req: FastifyRequest, host: string): AccessSecrets {
    const cookies = parseCookies(req.headers.cookie);
    return unseal(cookies[cookieName(host)], host) ?? {};
  }

  // ---------- ownership ----------
  const ownerHashOf = (req: FastifyRequest): string | undefined => {
    const t = parseCookies(req.headers.cookie)[OWNER_COOKIE];
    return t && t.length >= 32 && t.length <= 128 ? hashToken(t) : undefined;
  };
  /** Old scans with no owner: only on a local (non-Render) server, only to loopback callers. */
  const legacyAllowed = (req: FastifyRequest) => !onRender && isLoopback(req.ip);

  /** Short-lived tokens that let the PDF renderer (Chrome on this server) read one scan. */
  const renderTokens = new Map<string, { id: string; viewer: Viewer; exp: number }>();

  function viewerOf(req: FastifyRequest, rec: ScanRecord): Viewer | null {
    if (rec.ownerHash ? sameHash(ownerHashOf(req), rec.ownerHash) : legacyAllowed(req)) return 'owner';
    const cookies = parseCookies(req.headers.cookie);
    const rt = cookies[RENDER_COOKIE];
    if (rt) {
      const r = renderTokens.get(hashToken(rt));
      if (r && r.id === rec.id && r.exp > Date.now()) return r.viewer;
    }
    if (rec.shareHash) {
      const q = (req.query as { share?: unknown } | undefined)?.share;
      const token = typeof q === 'string' ? q : cookies[SHARE_COOKIE_PREFIX + rec.id];
      if (token && token.length <= 128 && sameHash(hashToken(token), rec.shareHash)) return 'shared';
    }
    return null;
  }

  /** The record if the caller may read it (404 is sent otherwise — never "forbidden", so ids don't leak). */
  async function readable(req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply, need: Viewer | 'any' = 'any') {
    const rec = await getScan(req.params.id);
    const viewer = rec ? viewerOf(req, rec) : null;
    if (!rec || !viewer || (need === 'owner' && viewer !== 'owner')) {
      reply.code(404).send({ error: 'Scan not found' });
      return null;
    }
    return { rec, viewer };
  }

  const clientRecord = (rec: ScanRecord, viewer: Viewer) => {
    const out = { ...publicRecord(rec), viewer, ...(viewer === 'owner' ? { shared: !!rec.shareHash } : {}) };
    return viewer === 'shared' ? redactForShare(rec, out) : out;
  };

  // ---------- limits ----------
  const scanLimiter = new Limiter(limits.scansPerIp);
  const totalLimiter = new Limiter(limits.scansTotal);
  const accessLimiter = new Limiter(limits.accessPerIp);
  const pdfLimiter = new Limiter(limits.pdfsPerIp);
  const pruneTimer = setInterval(() => {
    for (const l of [scanLimiter, totalLimiter, accessLimiter, pdfLimiter]) l.prune();
    const now = Date.now();
    for (const [k, v] of renderTokens) if (v.exp <= now) renderTokens.delete(k);
  }, 10 * 60_000);
  pruneTimer.unref();
  app.addHook('onClose', async () => clearInterval(pruneTimer));

  const busy = () => limits.maxQueue > 0 && queuedCount() >= limits.maxQueue;
  const BUSY_MSG = 'SiteProof is busy right now — other checks are waiting. Please try again in a few minutes.';

  // ---------- scans ----------
  const scanBody = z.object({
    url: z.string().min(3).max(2000),
    maxPages: z.number().int().min(1).max(25).optional(),
    lighthouse: z.boolean().optional(),
  });

  /** Ids with a job queued or running: one run per scan at a time. */
  const active = new Set<string>();
  function startScan(id: string, secrets: AccessSecrets, options: ScanOptions): boolean {
    if (active.has(id)) return false;
    active.add(id);
    enqueue(async () => {
      try {
        const rec = await getScan(id);
        if (!rec) return;
        await runScan(rec, secrets, options, { update: saveScan, log: (m) => app.log.info(m) });
      } catch (e) {
        app.log.error(e, `scan ${id} crashed`);
      } finally {
        active.delete(id);
        // small server: don't keep an idle Chrome around between scans
        if (config.lowMemory) await closeSharedBrowser().catch(() => {});
      }
    });
    return true;
  }

  const optionsFor = (b: { maxPages?: number; lighthouse?: boolean }): ScanOptions => ({
    maxPages: Math.min(b.maxPages ?? (config.lowMemory ? 5 : 10), config.lowMemory ? 8 : 25),
    // Lighthouse starts its own Chrome: too much for a small server
    lighthouse: config.lowMemory ? false : (b.lighthouse ?? true),
  });

  app.get('/api/health', async () => ({ ok: true, lowMemory: config.lowMemory, maxPages: config.lowMemory ? 8 : 25 }));

  app.get('/api/checks', async () => CHECKS.map((c) => ({ ...c, phase1: isPhase1(c.id) })));

  /** The caller's own scans only, query strings redacted. */
  app.get('/api/scans', async (req) => {
    const mine = ownerHashOf(req);
    const legacy = legacyAllowed(req);
    const include = (s: ScanListItem) => (s.ownerHash ? sameHash(mine, s.ownerHash) : legacy);
    if (!mine && !legacy) return [];
    return (await listScans(include)).map(({ id, url, state, createdAt, summary, detection }) => ({
      id, url: stripQuery(url), state, createdAt, summary, detection,
    }));
  });

  app.post('/api/scans', async (req, reply) => {
    const parsed = scanBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Enter a website address.' });
    let target: ReturnType<typeof splitUserinfo>;
    try { target = splitUserinfo(parsed.data.url); } catch { return reply.code(400).send({ error: "That doesn't look like a website address." }); }
    if (busy()) return reply.code(503).header('retry-after', '120').send({ error: BUSY_MSG });
    if (scanLimiter.full(req.ip)) {
      return reply.code(429).send({ error: `You've started ${limits.scansPerIp} scans in the last hour. Please wait a little and try again.` });
    }
    if (totalLimiter.hit('all')) {
      return reply.code(503).header('retry-after', '600').send({ error: 'SiteProof has run as many checks as it can this hour. Please try again later.' });
    }
    scanLimiter.hit(req.ip);

    const cookies: string[] = [];
    let owner = parseCookies(req.headers.cookie)[OWNER_COOKIE];
    if (!owner || owner.length < 32 || owner.length > 128) owner = newToken();
    cookies.push(tokenCookie(OWNER_COOKIE, owner, { secure: isHttps(req), maxAgeDays: OWNER_DAYS })); // refreshes the expiry

    const url = target.url;
    const host = hostOf(url);
    const secrets = secretsFromCookie(req, host);
    if (target.basic) {
      secrets.basicUser = target.basic.user;
      secrets.basicPass = target.basic.pass;
      // kept (encrypted, until the browser closes) so "try again" / the password prompt still have it
      cookies.push(accessCookie(host, { ...secrets, cookieHeader: undefined }, { remember: false, secure: isHttps(req) }));
    }
    const rec = newScanRecord(url, hashToken(owner));
    rec.options = optionsFor(parsed.data);
    await saveScan(rec);
    startScan(rec.id, secrets, rec.options);
    reply.header('set-cookie', cookies);
    return reply.code(202).send({ id: rec.id });
  });

  app.get<{ Params: { id: string } }>('/api/scans/:id', async (req, reply) => {
    const r = await readable(req, reply);
    return r ? clientRecord(r.rec, r.viewer) : reply;
  });

  const accessBody = z.object({
    basicUser: z.string().max(200).optional(),
    basicPass: z.string().max(500).optional(),
    sitePassword: z.string().max(500).optional(),
    remember: z.boolean().optional(),
  });

  /** QA answers an access request: save the encrypted cookie and restart the scan (owner only). */
  app.post<{ Params: { id: string } }>('/api/scans/:id/access', async (req, reply) => {
    const r = await readable(req, reply, 'owner');
    if (!r) return reply;
    const { rec } = r;
    if (accessLimiter.hit(req.ip)) return reply.code(429).send({ error: 'Too many password attempts. Please wait a while and try again.' });
    const parsed = accessBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid access details' });
    if (rec.state !== 'needs_access' || active.has(rec.id)) return reply.code(409).send({ error: "This check isn't waiting for a password." });
    if (busy()) return reply.code(503).header('retry-after', '120').send({ error: BUSY_MSG });
    // no await between the state check above and this line: a second request sees 'queued'
    rec.state = 'queued';
    rec.progress = { step: 'Trying again with the password', pct: 0 };
    const host = hostOf(rec.url);
    const merged: AccessSecrets = { ...secretsFromCookie(req, host) };
    if (parsed.data.basicUser !== undefined) { merged.basicUser = parsed.data.basicUser; merged.basicPass = parsed.data.basicPass ?? ''; }
    if (parsed.data.sitePassword) merged.sitePassword = parsed.data.sitePassword;
    delete merged.cookieHeader;
    reply.header('set-cookie', accessCookie(host, merged, { remember: !!parsed.data.remember, secure: isHttps(req) }));
    startScan(rec.id, merged, rec.options ?? optionsFor({}));
    await saveScan(rec);
    return { ok: true };
  });

  // ---------- share links ----------
  app.post<{ Params: { id: string } }>('/api/scans/:id/share', async (req, reply) => {
    const r = await readable(req, reply, 'owner');
    if (!r) return reply;
    const token = newToken(); // a new link replaces (and so revokes) the previous one
    r.rec.shareHash = hashToken(token);
    await saveScan(r.rec);
    return { path: `/api/scans/${encodeURIComponent(r.rec.id)}/open?share=${token}` };
  });

  app.delete<{ Params: { id: string } }>('/api/scans/:id/share', async (req, reply) => {
    const r = await readable(req, reply, 'owner');
    if (!r) return reply;
    delete r.rec.shareHash;
    await saveScan(r.rec);
    return { ok: true };
  });

  /** Opens a shared report: remembers the share token in a per-scan cookie, then shows the report. */
  app.get<{ Params: { id: string }; Querystring: { share?: string } }>('/api/scans/:id/open', async (req, reply) => {
    const rec = await getScan(req.params.id);
    const token = req.query.share;
    if (!rec || !token || !rec.shareHash || !sameHash(hashToken(token), rec.shareHash)) {
      return reply.code(404).type('text/html; charset=utf-8')
        .send('<!doctype html><title>Link not valid</title><p>This share link isn’t valid any more. Ask for a new one.</p>');
    }
    reply.header('set-cookie', tokenCookie(SHARE_COOKIE_PREFIX + rec.id, token, { secure: isHttps(req), maxAgeDays: Math.max(1, RETENTION_DAYS || 30) }));
    return reply.redirect(`/#/scan/${encodeURIComponent(rec.id)}`, 303);
  });

  // ---------- saved site passwords ----------
  /** What's saved for a site — hints only, never the secret. */
  app.get<{ Querystring: { url?: string } }>('/api/access', async (req, reply) => {
    if (!req.query.url) return reply.code(400).send({ error: 'url required' });
    let host: string;
    try { host = hostOf(req.query.url); } catch { return reply.code(400).send({ error: 'bad url' }); }
    return { host, saved: describeSaved(secretsFromCookie(req, host)) };
  });

  app.delete<{ Querystring: { url?: string; all?: string } }>('/api/access', async (req, reply) => {
    const secure = isHttps(req);
    if (req.query.all === '1') {
      const names = Object.keys(parseCookies(req.headers.cookie)).filter((n) => n.startsWith(COOKIE_PREFIX));
      reply.header('set-cookie', names.map((n) => clearCookie(n, secure)));
      return { cleared: names.length };
    }
    if (!req.query.url) return reply.code(400).send({ error: 'url required' });
    let host: string;
    try { host = hostOf(req.query.url); } catch { return reply.code(400).send({ error: 'bad url' }); }
    reply.header('set-cookie', clearCookie(cookieName(host), secure));
    return { cleared: 1 };
  });

  // ---------- files and exports ----------
  /** Screenshot / artifact names: plain names only (no "..", no leading dot, no internal files). */
  const FILE_NAME = /^[A-Za-z0-9][\w-]*(?:\.[\w-]+)*$/;
  app.get<{ Params: { id: string; name: string } }>('/api/scans/:id/files/:name', async (req, reply) => {
    const { id, name } = req.params;
    if (!/^[\w-]+$/.test(id) || name.length > 200 || !FILE_NAME.test(name) || name === 'scan.json' || name === 'meta.json' || name.endsWith('.tmp')) {
      return reply.code(400).send();
    }
    const r = await readable(req, reply);
    if (!r) return reply;
    const file = join(scanDir(id), name);
    if (!existsSync(file)) return reply.code(404).send();
    const type = name.endsWith('.png') ? 'image/png' : name.endsWith('.jpg') ? 'image/jpeg' : name.endsWith('.json') ? 'application/json' : 'text/plain; charset=utf-8';
    reply.header('cache-control', 'private, max-age=86400');
    return reply.type(type).send(createReadStream(file));
  });

  async function exportRoute(req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply, kind: 'json' | 'csv' | 'pdf') {
    const r = await readable(req, reply);
    if (!r) return reply;
    const { viewer } = r;
    if (r.rec.state !== 'done') return reply.code(404).send({ error: 'Report not ready' });
    const rec = viewer === 'shared' ? redactForShare(r.rec, r.rec) : r.rec;
    const host = new URL(rec.url).host.replace(/[^\w.-]/g, '_');
    const base = `siteproof-${host}-${rec.createdAt.slice(0, 10)}`;
    if (kind === 'json') return reply.header('content-disposition', `attachment; filename="${base}.json"`).type('application/json').send(toJson(rec));
    if (kind === 'csv') return reply.header('content-disposition', `attachment; filename="${base}.csv"`).type('text/csv; charset=utf-8').send(toCsv(rec));
    if (pdfLimiter.hit(req.ip)) return reply.code(429).send({ error: 'Too many PDF downloads in the last hour. Please wait a little and try again.' });
    const token = newToken();
    const key = hashToken(token);
    renderTokens.set(key, { id: r.rec.id, viewer, exp: Date.now() + 5 * 60_000 }); // covers time waiting for the render slot
    try {
      const pdf = await cachedPdf(r.rec, `http://127.0.0.1:${config.port}`, { name: RENDER_COOKIE, value: token }, viewer);
      return reply.header('content-disposition', `attachment; filename="${base}.pdf"`).type('application/pdf').send(pdf);
    } finally {
      renderTokens.delete(key);
    }
  }
  app.get<{ Params: { id: string } }>('/api/scans/:id/export.json', (q, r) => exportRoute(q, r, 'json'));
  app.get<{ Params: { id: string } }>('/api/scans/:id/export.csv', (q, r) => exportRoute(q, r, 'csv'));
  app.get<{ Params: { id: string } }>('/api/scans/:id/report.pdf', (q, r) => exportRoute(q, r, 'pdf'));

  return app;
}

/** On boot: scans cut off by a restart are marked as errors; old scans are deleted (and daily after). */
export async function bootTasks(log: (m: string) => void = console.log): Promise<void> {
  const interrupted = await markInterrupted().catch(() => 0);
  if (interrupted) log(`Marked ${interrupted} interrupted scan(s) as errors.`);
  const swept = await sweepOld().catch(() => 0);
  if (swept) log(`Deleted ${swept} scan(s) older than ${RETENTION_DAYS} days.`);
}

async function main() {
  const app = buildApp();
  if (config.secretIsEphemeral) app.log.warn('SITEPROOF_SECRET not set: saved site passwords stop working when the server restarts.');
  await bootTasks((m) => app.log.info(m));
  const daily = setInterval(() => { sweepOld().catch(() => {}); }, 24 * HOUR);
  daily.unref();

  const shutdown = async () => { await closeSharedBrowser(); await app.close(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await app.listen({ port: config.port, host: config.host });
  app.log.info(`SiteProof on http://${config.host}:${config.port}`);
}

const isMain = !!process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main().catch((e) => { console.error(e); process.exit(1); });

import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { createReadStream, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { closeSharedBrowser } from '../core/browser.js';
import { config } from '../core/config.js';
import { CHECKS, isPhase1 } from '../core/meta.js';
import { enqueue, newScanRecord, normalizeUrl, runScan } from '../core/scan.js';
import {
  COOKIE_PREFIX, accessCookie, clearCookie, cookieName, describeSaved, parseCookies, unseal,
} from '../core/secrets.js';
import { getScan, listScans, saveScan, scanDir } from '../core/store.js';
import type { AccessSecrets, ScanOptions } from '../core/types.js';
import { toCsv, toJson, toPdf } from './exports.js';

const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' }, bodyLimit: 64 * 1024, trustProxy: config.trustProxy });
const publicDir = fileURLToPath(new URL('../../public', import.meta.url));

app.register(fastifyStatic, { root: publicDir, index: ['index.html'] });

app.addHook('onSend', async (_req, reply) => {
  reply.header('x-content-type-options', 'nosniff');
  reply.header('referrer-policy', 'strict-origin-when-cross-origin');
  reply.header('x-frame-options', 'DENY');
  // Scanned sites' text ends up in reports: even if some of it slipped past escaping, no script could run.
  reply.header('content-security-policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
});

const isHttps = (req: FastifyRequest) => req.protocol === 'https' || req.headers['x-forwarded-proto'] === 'https';

function hostOf(url: string): string {
  return new URL(normalizeUrl(url)).host.toLowerCase();
}

function secretsFromCookie(req: FastifyRequest, host: string): AccessSecrets {
  const cookies = parseCookies(req.headers.cookie);
  return unseal(cookies[cookieName(host)], host) ?? {};
}

const scanBody = z.object({
  url: z.string().min(3).max(2000),
  maxPages: z.number().int().min(1).max(25).optional(),
  lighthouse: z.boolean().optional(),
});

function startScan(id: string, secrets: AccessSecrets, options: ScanOptions) {
  enqueue(async () => {
    const rec = await getScan(id);
    if (!rec) return;
    await runScan(rec, secrets, options, { update: saveScan, log: (m) => app.log.info(m) });
    // small server: don't keep an idle Chrome around between scans
    if (config.lowMemory) await closeSharedBrowser().catch(() => {});
  });
}

const optionsFor = (b: { maxPages?: number; lighthouse?: boolean }): ScanOptions => ({
  maxPages: Math.min(b.maxPages ?? (config.lowMemory ? 5 : 10), config.lowMemory ? 8 : 25),
  // Lighthouse starts its own Chrome: too much for a small server
  lighthouse: config.lowMemory ? false : (b.lighthouse ?? true),
});

/** Scans started per visitor IP in the last hour (in memory; resets on restart). */
const recentScans = new Map<string, number[]>();
function overLimit(ip: string): boolean {
  if (!config.scansPerHour) return false;
  const now = Date.now();
  const list = (recentScans.get(ip) ?? []).filter((t) => now - t < 3_600_000);
  if (list.length >= config.scansPerHour) { recentScans.set(ip, list); return true; }
  list.push(now);
  recentScans.set(ip, list);
  return false;
}

app.get('/api/health', async () => ({ ok: true, lowMemory: config.lowMemory, maxPages: config.lowMemory ? 8 : 25 }));

app.get('/api/checks', async () => CHECKS.map((c) => ({ ...c, phase1: isPhase1(c.id) })));

app.get('/api/scans', async () => listScans());

app.post('/api/scans', async (req, reply) => {
  const parsed = scanBody.safeParse(req.body);
  if (!parsed.success) return reply.code(400).send({ error: 'Enter a website address.' });
  if (overLimit(req.ip)) {
    return reply.code(429).send({ error: `You've started ${config.scansPerHour} scans in the last hour. Please wait a little and try again.` });
  }
  let url: string;
  try { url = normalizeUrl(parsed.data.url); } catch { return reply.code(400).send({ error: "That doesn't look like a website address." }); }
  const rec = newScanRecord(url);
  (rec as unknown as { options: ScanOptions }).options = optionsFor(parsed.data);
  await saveScan(rec);
  startScan(rec.id, secretsFromCookie(req, hostOf(url)), optionsFor(parsed.data));
  return reply.code(202).send({ id: rec.id });
});

app.get<{ Params: { id: string } }>('/api/scans/:id', async (req, reply) => {
  const rec = await getScan(req.params.id);
  return rec ? rec : reply.code(404).send({ error: 'Scan not found' });
});

const accessBody = z.object({
  basicUser: z.string().max(200).optional(),
  basicPass: z.string().max(500).optional(),
  sitePassword: z.string().max(500).optional(),
  remember: z.boolean().optional(),
});

/** QA answers an access request: save the encrypted cookie and restart the scan. */
app.post<{ Params: { id: string } }>('/api/scans/:id/access', async (req, reply) => {
  const rec = await getScan(req.params.id);
  if (!rec) return reply.code(404).send({ error: 'Scan not found' });
  const parsed = accessBody.safeParse(req.body);
  if (!parsed.success) return reply.code(400).send({ error: 'Invalid access details' });
  const host = hostOf(rec.url);
  const merged: AccessSecrets = { ...secretsFromCookie(req, host) };
  if (parsed.data.basicUser !== undefined) { merged.basicUser = parsed.data.basicUser; merged.basicPass = parsed.data.basicPass ?? ''; }
  if (parsed.data.sitePassword) merged.sitePassword = parsed.data.sitePassword;
  delete merged.cookieHeader;
  reply.header('set-cookie', accessCookie(host, merged, { remember: !!parsed.data.remember, secure: isHttps(req) }));
  rec.state = 'queued';
  rec.progress = { step: 'Trying again with the password', pct: 0 };
  await saveScan(rec);
  const opts = (rec as unknown as { options?: ScanOptions }).options ?? optionsFor({});
  startScan(rec.id, merged, opts);
  return { ok: true };
});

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
  reply.header('set-cookie', clearCookie(cookieName(hostOf(req.query.url)), secure));
  return { cleared: 1 };
});

app.get<{ Params: { id: string; name: string } }>('/api/scans/:id/files/:name', async (req, reply) => {
  const { id, name } = req.params;
  if (!/^[\w-]+$/.test(id) || !/^[\w.-]+$/.test(name) || name === 'scan.json') return reply.code(400).send();
  const file = join(scanDir(id), name);
  if (!existsSync(file)) return reply.code(404).send();
  const type = name.endsWith('.png') ? 'image/png' : name.endsWith('.jpg') ? 'image/jpeg' : name.endsWith('.json') ? 'application/json' : 'text/plain; charset=utf-8';
  reply.header('cache-control', 'private, max-age=86400');
  return reply.type(type).send(createReadStream(file));
});

async function exportRoute(req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply, kind: 'json' | 'csv' | 'pdf') {
  const rec = await getScan(req.params.id);
  if (!rec || rec.state !== 'done') return reply.code(404).send({ error: 'Report not ready' });
  const host = new URL(rec.url).host.replace(/[^\w.-]/g, '_');
  const base = `siteproof-${host}-${rec.createdAt.slice(0, 10)}`;
  if (kind === 'json') return reply.header('content-disposition', `attachment; filename="${base}.json"`).type('application/json').send(toJson(rec));
  if (kind === 'csv') return reply.header('content-disposition', `attachment; filename="${base}.csv"`).type('text/csv; charset=utf-8').send(toCsv(rec));
  const pdf = await toPdf(rec, `http://127.0.0.1:${config.port}`);
  return reply.header('content-disposition', `attachment; filename="${base}.pdf"`).type('application/pdf').send(pdf);
}
app.get<{ Params: { id: string } }>('/api/scans/:id/export.json', (q, r) => exportRoute(q, r, 'json'));
app.get<{ Params: { id: string } }>('/api/scans/:id/export.csv', (q, r) => exportRoute(q, r, 'csv'));
app.get<{ Params: { id: string } }>('/api/scans/:id/report.pdf', (q, r) => exportRoute(q, r, 'pdf'));

if (config.secretIsEphemeral) app.log.warn('SITEPROOF_SECRET not set: saved site passwords stop working when the server restarts.');

const shutdown = async () => { await closeSharedBrowser(); await app.close(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

app.listen({ port: config.port, host: config.host }).then(() => {
  app.log.info(`SiteProof on http://${config.host}:${config.port}`);
});

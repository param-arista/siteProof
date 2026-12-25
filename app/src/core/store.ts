/**
 * Scan records on disk (data/scans/<id>/scan.json + screenshots) with:
 * - a small LRU of full records in memory (a record with results can be several MB),
 * - a lightweight list index (data/scans/<id>/meta.json, also kept in memory) so the
 *   "Recent checks" list never reads every scan.json,
 * - atomic, per-id serialised writes (temp file + rename),
 * - a retention sweep (SITEPROOF_RETENTION_DAYS, default 14; 0 = keep forever).
 */
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from './config.js';
import type { Artifacts, ScanRecord } from './types.js';

const LRU_SIZE = Math.max(5, Number(process.env.SITEPROOF_RECORD_CACHE ?? 50));
export const RETENTION_DAYS = Number(process.env.SITEPROOF_RETENTION_DAYS ?? 14);

/** Full records, most recently used last. */
const scans = new Map<string, ScanRecord>();

/** What the scan list needs — small enough to keep for every scan. */
export type ScanListItem = Pick<ScanRecord, 'id' | 'url' | 'state' | 'createdAt' | 'summary' | 'detection' | 'ownerHash'>;
const index = new Map<string, ScanListItem>();
let indexLoaded: Promise<void> | null = null;

export const scanDir = (id: string) => join(config.dataDir, 'scans', id);
const scansRoot = () => join(config.dataDir, 'scans');
const validId = (id: string) => /^[a-z0-9-]+$/i.test(id) && id.length <= 64;

function remember(rec: ScanRecord) {
  scans.delete(rec.id);
  scans.set(rec.id, rec);
  if (scans.size <= LRU_SIZE) return;
  for (const [id, r] of scans) {
    if (scans.size <= LRU_SIZE) break;
    if (r.state === 'running' || r.state === 'queued') continue; // live scans stay put
    scans.delete(id);
  }
}

function listItem(rec: ScanRecord): ScanListItem {
  const { id, url, state, createdAt, detection, ownerHash } = rec;
  // only the summary fields the list shows; categories etc. stay in scan.json
  const summary = rec.summary ? { ...rec.summary, categories: [], byFixBy: {}, byEffort: {} } : undefined;
  return { id, url, state, createdAt, summary, detection, ownerHash };
}

async function atomicWrite(file: string, data: string) {
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await writeFile(tmp, data);
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
}

/** One write chain per id: writes never interleave; each serialises the record when it runs. */
const chains = new Map<string, Promise<void>>();

export function saveScan(rec: ScanRecord): Promise<void> {
  remember(rec);
  index.set(rec.id, listItem(rec));
  const prev = chains.get(rec.id) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    await mkdir(scanDir(rec.id), { recursive: true });
    await atomicWrite(join(scanDir(rec.id), 'scan.json'), JSON.stringify(rec));
    await atomicWrite(join(scanDir(rec.id), 'meta.json'), JSON.stringify(listItem(rec)));
  });
  chains.set(rec.id, next);
  next.catch(() => {}).finally(() => { if (chains.get(rec.id) === next) chains.delete(rec.id); });
  return next;
}

export async function getScan(id: string): Promise<ScanRecord | undefined> {
  const hit = scans.get(id);
  if (hit) { remember(hit); return hit; }
  if (!validId(id)) return undefined;
  try {
    const rec = JSON.parse(await readFile(join(scanDir(id), 'scan.json'), 'utf8')) as ScanRecord;
    const again = scans.get(id); // loaded by another request meanwhile: keep a single object
    if (again) return again;
    remember(rec);
    return rec;
  } catch {
    return undefined;
  }
}

async function readListItem(id: string): Promise<ScanListItem | undefined> {
  try {
    return JSON.parse(await readFile(join(scanDir(id), 'meta.json'), 'utf8')) as ScanListItem;
  } catch { /* older scan: no meta.json yet */ }
  try {
    const rec = JSON.parse(await readFile(join(scanDir(id), 'scan.json'), 'utf8')) as ScanRecord;
    const item = listItem(rec);
    await atomicWrite(join(scanDir(id), 'meta.json'), JSON.stringify(item)).catch(() => {});
    return item;
  } catch {
    return undefined;
  }
}

function loadIndex(): Promise<void> {
  indexLoaded ??= (async () => {
    const ids = (await readdir(scansRoot()).catch(() => [] as string[])).filter(validId);
    for (const id of ids) {
      if (index.has(id)) continue;
      const item = await readListItem(id); // one at a time: low memory
      if (item && !index.has(id)) index.set(id, item);
    }
  })();
  return indexLoaded;
}

/** Newest first, filtered by `include` (ownership). Reads only the small index. */
export async function listScans(filter?: number | ((item: ScanListItem) => boolean), limit = 50): Promise<ScanListItem[]> {
  if (typeof filter === 'number') limit = filter; // older callers: listScans(limit)
  const include = typeof filter === 'function' ? filter : () => true;
  await loadIndex();
  return [...index.values()]
    .filter(include)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

/** Scans left queued / running by a crash or restart can never finish: say so. Call on boot. */
export async function markInterrupted(): Promise<number> {
  await loadIndex();
  let n = 0;
  for (const item of [...index.values()]) {
    if (item.state !== 'running' && item.state !== 'queued') continue;
    const rec = await getScan(item.id);
    if (!rec || (rec.state !== 'running' && rec.state !== 'queued')) continue;
    rec.state = 'error';
    rec.error = 'Interrupted by a server restart — run it again';
    rec.finishedAt = new Date().toISOString();
    await saveScan(rec).catch(() => {});
    n++;
  }
  return n;
}

/** Creation time: from the record, else the id's base36 timestamp, else the folder's mtime. */
async function createdMs(id: string, item?: ScanListItem): Promise<number> {
  const t = item?.createdAt ? Date.parse(item.createdAt) : NaN;
  if (Number.isFinite(t)) return t;
  const fromId = parseInt(id.split('-')[0] ?? '', 36);
  if (Number.isFinite(fromId) && fromId > 1.5e12 && fromId < 4e12) return fromId;
  try { return (await stat(scanDir(id))).mtimeMs; } catch { return Date.now(); }
}

/** Deletes scans older than the retention period (never one still queued / running). */
export async function sweepOld(days = RETENTION_DAYS, now = Date.now()): Promise<number> {
  if (!(days > 0)) return 0;
  await loadIndex();
  const cutoff = now - days * 86_400_000;
  const ids = (await readdir(scansRoot()).catch(() => [] as string[])).filter(validId);
  let n = 0;
  for (const id of ids) {
    const item = index.get(id);
    if (item && (item.state === 'running' || item.state === 'queued')) continue;
    if ((await createdMs(id, item)) >= cutoff) continue;
    await rm(scanDir(id), { recursive: true, force: true }).catch(() => {});
    scans.delete(id);
    index.delete(id);
    n++;
  }
  return n;
}

export function artifactsFor(id: string): Artifacts {
  return {
    async save(name, data) {
      const safe = name.replace(/[^\w.-]/g, '_').replace(/^\.+/, '_');
      await mkdir(scanDir(id), { recursive: true });
      await writeFile(join(scanDir(id), safe), data);
      return safe;
    },
  };
}

/** Tests only: forget everything held in memory. */
export function resetStoreMemory() {
  scans.clear();
  index.clear();
  indexLoaded = null;
}

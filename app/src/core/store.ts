import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from './config.js';
import type { Artifacts, ScanRecord } from './types.js';

const scans = new Map<string, ScanRecord>();

export const scanDir = (id: string) => join(config.dataDir, 'scans', id);

export async function saveScan(rec: ScanRecord): Promise<void> {
  scans.set(rec.id, rec);
  await mkdir(scanDir(rec.id), { recursive: true });
  await writeFile(join(scanDir(rec.id), 'scan.json'), JSON.stringify(rec));
}

export async function getScan(id: string): Promise<ScanRecord | undefined> {
  if (scans.has(id)) return scans.get(id);
  if (!/^[a-z0-9-]+$/i.test(id)) return undefined;
  try {
    const rec = JSON.parse(await readFile(join(scanDir(id), 'scan.json'), 'utf8')) as ScanRecord;
    scans.set(id, rec);
    return rec;
  } catch {
    return undefined;
  }
}

export async function listScans(limit = 50): Promise<Pick<ScanRecord, 'id' | 'url' | 'state' | 'createdAt' | 'summary' | 'detection'>[]> {
  const ids = await readdir(join(config.dataDir, 'scans')).catch(() => [] as string[]);
  const recs = (await Promise.all(ids.map(getScan))).filter(Boolean) as ScanRecord[];
  return recs
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit)
    .map(({ id, url, state, createdAt, summary, detection }) => ({ id, url, state, createdAt, summary, detection }));
}

export function artifactsFor(id: string): Artifacts {
  return {
    async save(name, data) {
      const safe = name.replace(/[^\w.-]/g, '_');
      await mkdir(scanDir(id), { recursive: true });
      await writeFile(join(scanDir(id), safe), data);
      return safe;
    },
  };
}

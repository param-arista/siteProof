import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { CheckMeta } from './types.js';

const file = fileURLToPath(new URL('../data/checks.json', import.meta.url));

export const CHECKS: CheckMeta[] = JSON.parse(readFileSync(file, 'utf8'));
export const META: Map<string, CheckMeta> = new Map(CHECKS.map((c) => [c.id, c]));

/**
 * Phase 1 = checklist section 14, decision 7: sections 0, 1, 2a, 2b, 3, 4, 5,
 * 6 (FUN-01..07, FUN-13, FORM-01..10), 7 (RES-01..04).
 */
const PHASE1_PREFIX = /^(DET|HTTP|SEO|PERF|A11Y)-/;
const PHASE1_EXTRA = new Set([
  'FUN-01', 'FUN-02', 'FUN-03', 'FUN-04', 'FUN-05', 'FUN-06', 'FUN-07', 'FUN-13',
  'RES-01', 'RES-02', 'RES-03', 'RES-04', 'RES-05', 'RES-06', 'RES-07', 'RES-08', 'RES-09',
  ...Array.from({ length: 10 }, (_, i) => `FORM-${String(i + 1).padStart(2, '0')}`),
]);

export function isPhase1(id: string): boolean {
  if (PHASE1_PREFIX.test(id) || PHASE1_EXTRA.has(id)) return true;
  // 2a + 2b = SEC-01..34 (2c is DNS, 2d is SEC-40+, 2e is DEEP)
  const m = /^SEC-(\d+)$/.exec(id);
  return !!m && Number(m[1]) <= 34;
}

export const PHASE1_IDS = CHECKS.filter((c) => isPhase1(c.id)).map((c) => c.id);

export function meta(id: string): CheckMeta {
  const m = META.get(id);
  if (!m) throw new Error(`Unknown check id ${id} — not in checks.json (run npm run checks:sync)`);
  return m;
}

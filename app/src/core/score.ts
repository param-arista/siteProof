import type { CategoryScore, FullResult, ScanRecord, Status } from './types.js';

const WEIGHT: Record<string, number> = { C: 10, H: 5, M: 3, L: 1, I: 0 };
const VALUE: Partial<Record<Status, number>> = { pass: 1, warn: 0.5, fail: 0 };

function scoreOf(results: FullResult[]): number | null {
  let got = 0;
  let max = 0;
  for (const r of results) {
    const v = VALUE[r.status];
    const w = WEIGHT[r.severity] ?? 0;
    if (v === undefined || !w) continue;
    got += v * w;
    max += w;
  }
  return max ? Math.round((got / max) * 100) : null;
}

function count<T extends string>(items: T[]): Record<T, number> {
  const out = {} as Record<T, number>;
  for (const i of items) out[i] = (out[i] ?? 0) + 1;
  return out;
}

export function summarize(results: FullResult[]): NonNullable<ScanRecord['summary']> {
  const sections = new Map<string, { name: string; items: FullResult[] }>();
  for (const r of results) {
    const s = sections.get(r.meta.section) ?? { name: r.meta.sectionName, items: [] };
    s.items.push(r);
    sections.set(r.meta.section, s);
  }
  const categories: CategoryScore[] = [...sections.entries()]
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([section, s]) => ({ section, name: s.name, score: scoreOf(s.items), counts: count(s.items.map((i) => i.status)) }));

  const failed = results.filter((r) => r.status === 'fail');
  const score = scoreOf(results);
  const criticalFail = failed.some((r) => r.severity === 'C');
  const light = score === null ? null : criticalFail || score < 70 ? 'red' : score < 90 ? 'amber' : 'green';
  const actionable = results.filter((r) => r.status === 'fail' || r.status === 'warn');
  return {
    score,
    light,
    categories,
    counts: count(results.map((r) => r.status)),
    failedBySeverity: count(failed.map((r) => r.severity)),
    byFixBy: count(actionable.map((r) => r.meta.fixBy)),
    byEffort: count(actionable.map((r) => r.meta.effort)),
  };
}

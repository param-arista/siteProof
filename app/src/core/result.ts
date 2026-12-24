/** Small helpers every check module uses. */
import type { CheckResult, Evidence, Status } from './types.js';

export function result(id: string, status: Status, message: string, evidence?: Evidence[], data?: CheckResult['data']): CheckResult {
  const r: CheckResult = { id, status, message };
  if (evidence?.length) r.evidence = evidence.slice(0, 50);
  if (data) r.data = data;
  return r;
}

export const pass = (id: string, message: string, evidence?: Evidence[], data?: CheckResult['data']) => result(id, 'pass', message, evidence, data);
export const warn = (id: string, message: string, evidence?: Evidence[], data?: CheckResult['data']) => result(id, 'warn', message, evidence, data);
export const fail = (id: string, message: string, evidence?: Evidence[], data?: CheckResult['data']) => result(id, 'fail', message, evidence, data);
export const info = (id: string, message: string, evidence?: Evidence[], data?: CheckResult['data']) => result(id, 'info', message, evidence, data);
export const na = (id: string, message: string) => result(id, 'na', message);
export const blocked = (id: string, message: string, evidence?: Evidence[]) => result(id, 'blocked', message, evidence);
export const manual = (id: string, message: string, evidence?: Evidence[]) => result(id, 'manual', message, evidence);
export const notRun = (id: string, message: string) => result(id, 'not_run', message);

/** Plural helper: plural(3, 'page') → "3 pages". */
export function plural(n: number, word: string, many = word + 's'): string {
  return `${n} ${n === 1 ? word : many}`;
}

/** Same-origin check. */
export function sameOrigin(a: string, b: string): boolean {
  try { return new URL(a).origin === new URL(b).origin; } catch { return false; }
}

/** Trims text for evidence snippets. */
export function clip(text: string, max = 200): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

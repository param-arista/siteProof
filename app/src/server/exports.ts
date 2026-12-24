/**
 * Report exports. STUB — owned by the report-ui agent.
 * PDF: render the report page (public/report.html?print=1) with Playwright.
 */
import type { ScanRecord } from '../core/types.js';

export function toJson(rec: ScanRecord): string {
  return JSON.stringify(rec, null, 2);
}

export function toCsv(rec: ScanRecord): string {
  const q = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['ID', 'Status', 'Plain headline', 'Result', 'Severity', 'Fix by', 'Effort']];
  for (const r of rec.results) rows.push([r.id, r.status, r.meta.plain, r.message, r.severity, r.meta.fixBy, r.meta.effort]);
  return '\ufeff' + rows.map((r) => r.map(q).join(',')).join('\n');
}

export async function toPdf(_rec: ScanRecord, _baseUrl: string): Promise<Buffer> {
  throw new Error('PDF export not built yet');
}

/**
 * Report exports: JSON (raw record), CSV (one row per check, for Excel / Jira) and
 * PDF (the print version of the report page, public/report.html?id=…&print=1, rendered in Chrome).
 * Scan records never hold secrets, so nothing here needs redacting.
 */
import { sharedBrowser } from '../core/browser.js';
import type { ScanRecord, Status } from '../core/types.js';

const STATUS_WORDS: Record<Status, string> = {
  pass: 'Pass',
  warn: 'Warning',
  fail: 'Fail',
  info: 'Info',
  blocked: "Couldn't test",
  platform_managed: 'Platform-managed',
  na: "Doesn't apply",
  manual: 'Check by hand',
  not_run: 'Not checked',
  error: 'Tool error',
};
const SEVERITY_WORDS: Record<string, string> = { C: 'Critical', H: 'High', M: 'Medium', L: 'Low', I: 'Info' };
const AUTO_WORDS: Record<string, string> = { A: 'Automatic', P: 'Automatic flag, person confirms', M: 'Manual' };

export function toJson(rec: ScanRecord): string {
  return JSON.stringify(rec, null, 2);
}

/** Quote a CSV cell; cells that start like a formula are prefixed so Excel shows them as text. */
function cell(v: unknown): string {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function toCsv(rec: ScanRecord): string {
  const header = [
    'Section', 'Check ID', 'Check', 'Plain headline', 'Status', 'Status code', 'Result', 'Severity',
    'Fix by', 'Effort', 'Who confirms', 'Automation', 'WCAG', 'Rule', 'Evidence', 'Evidence pages',
    'Selectors', 'Screenshots',
  ];
  const fileBase = `/api/scans/${rec.id}/files/`;
  const rows = rec.results.map((r) => {
    const ev = r.evidence ?? [];
    return [
      `${r.meta.section}. ${r.meta.sectionName}`,
      r.id,
      r.meta.check,
      r.meta.plain,
      STATUS_WORDS[r.status] ?? r.status,
      r.status,
      r.message,
      SEVERITY_WORDS[r.severity] ?? r.severity,
      r.meta.fixBy,
      r.meta.effort,
      r.meta.whoConfirms,
      AUTO_WORDS[r.meta.auto] ?? r.meta.auto,
      r.meta.wcag,
      r.meta.rule,
      ev.map((e) => e.detail).filter(Boolean).join('\n'),
      [...new Set(ev.map((e) => e.url).filter(Boolean))].join('\n'),
      ev.map((e) => e.selector).filter(Boolean).join('\n'),
      ev.map((e) => (e.screenshot ? fileBase + e.screenshot : '')).filter(Boolean).join('\n'),
    ];
  });
  const lines = [header, ...rows].map((r) => r.map(cell).join(','));
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

const escHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);

/** Renders the print version of the report in Chrome and returns an A4 PDF. */
export async function toPdf(rec: ScanRecord, baseUrl: string): Promise<Buffer> {
  const browser = await sharedBrowser();
  const context = await browser.newContext({ viewport: { width: 1100, height: 1400 } });
  try {
    const page = await context.newPage();
    await page.goto(`${baseUrl}/report.html?id=${encodeURIComponent(rec.id)}&print=1`, { waitUntil: 'load', timeout: 30000 });
    await page.waitForSelector('body[data-ready="1"]', { timeout: 45000 });
    await page.emulateMedia({ media: 'print' });
    let host = rec.url;
    try { host = new URL(rec.url).host; } catch { /* keep the raw address */ }
    const pdf = await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: { top: '14mm', bottom: '16mm', left: '12mm', right: '12mm' },
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: `<div style="font-size:8px;color:#5b6575;width:100%;padding:0 12mm;display:flex;justify-content:space-between;font-family:system-ui,sans-serif">
        <span>SiteProof QA report · ${escHtml(host)} · ${escHtml(rec.createdAt.slice(0, 10))}</span>
        <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`,
    });
    return Buffer.from(pdf);
  } finally {
    await context.close();
  }
}

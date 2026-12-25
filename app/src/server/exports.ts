/**
 * Report exports: JSON (raw record), CSV (one row per check, for Excel / Jira) and
 * PDF (the print version of the report page, public/report.html?id=…&print=1, rendered in Chrome).
 * Scan records never hold secrets; the owner / share hashes are stripped by publicRecord().
 */
import { sharedBrowser } from '../core/browser.js';
import type { FixHint, FixWhere, ScanRecord, Status } from '../core/types.js';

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

/** The record as clients may see it: no owner / share hashes. */
export function publicRecord(rec: ScanRecord): Omit<ScanRecord, 'ownerHash' | 'shareHash'> {
  const { ownerHash: _o, shareHash: _s, ...rest } = rec;
  return rest;
}

export function toJson(rec: ScanRecord): string {
  return JSON.stringify(publicRecord(rec), null, 2);
}

/** Quote a CSV cell; cells that start like a formula are prefixed so Excel shows them as text. */
function cell(v: unknown): string {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/** "How to fix" as plain text for one CSV cell: summary, numbered steps, suggested code. */
export function fixText(fix: FixHint | undefined): string {
  if (!fix) return '';
  const parts = [fix.summary, ...fix.steps.map((s, i) => `${i + 1}. ${s}`)];
  if (fix.code?.before) parts.push(`Now:\n${fix.code.before}`);
  if (fix.code?.after) parts.push(`${fix.code.before ? 'Change to' : 'Suggested code'}:\n${fix.code.after}`);
  return parts.join('\n');
}

export function whereText(w: FixWhere): string {
  const file = w.file ? `${w.file}${w.line && !/line \d/.test(w.label) ? `:${w.line}` : ''}` : '';
  return [w.label, file, w.url, w.note].filter(Boolean).join(' — ');
}

export function toCsv(rec: ScanRecord): string {
  const header = [
    'Section', 'Check ID', 'Check', 'Plain headline', 'Status', 'Status code', 'Result', 'Severity',
    'Fix by', 'Effort', 'Who confirms', 'Automation', 'WCAG', 'Rule', 'Evidence', 'Evidence pages',
    'Selectors', 'Screenshots', 'how_to_fix', 'where',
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
      fixText(r.fix),
      (r.fix?.where ?? []).map(whereText).join('\n'),
    ];
  });
  const lines = [header, ...rows].map((r) => r.map(cell).join(','));
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

const escHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);

/** Recent PDFs (a handful, they are 1–3 MB each), keyed by scan + version + variant. */
const pdfCache = new Map<string, Buffer>();
const PDF_CACHE_SIZE = 4;
/** One PDF render at a time: each opens a Chrome tab, too much for a small server in parallel. */
let pdfChain: Promise<unknown> = Promise.resolve();

/** Changes whenever the record does (a re-run gets a new finishedAt / results). */
export const pdfKey = (rec: ScanRecord, variant: string) =>
  `${rec.id}|${variant}|${rec.state}|${rec.finishedAt ?? ''}|${rec.results.length}|${rec.summary?.score ?? ''}`;

/**
 * Cached, serialised PDF render. `cookie` lets the print page (which fetches the record over
 * HTTP) read this one scan without the visitor's own cookies.
 */
export function cachedPdf(rec: ScanRecord, baseUrl: string, cookie: { name: string; value: string }, variant: string): Promise<Buffer> {
  const key = pdfKey(rec, variant);
  const hit = pdfCache.get(key);
  if (hit) { pdfCache.delete(key); pdfCache.set(key, hit); return Promise.resolve(hit); }
  const job = pdfChain.catch(() => {}).then(async () => {
    const again = pdfCache.get(key); // rendered while this request waited
    if (again) return again;
    const pdf = await toPdf(rec, baseUrl, cookie);
    for (const k of pdfCache.keys()) if (k.startsWith(`${rec.id}|${variant}|`)) pdfCache.delete(k);
    pdfCache.set(key, pdf);
    while (pdfCache.size > PDF_CACHE_SIZE) pdfCache.delete(pdfCache.keys().next().value as string);
    return pdf;
  });
  pdfChain = job;
  return job;
}

/** Renders the print version of the report in Chrome and returns an A4 PDF. */
export async function toPdf(rec: ScanRecord, baseUrl: string, cookie?: { name: string; value: string }): Promise<Buffer> {
  const browser = await sharedBrowser();
  const context = await browser.newContext({ viewport: { width: 1100, height: 1400 } });
  try {
    if (cookie) await context.addCookies([{ ...cookie, url: baseUrl, httpOnly: true, sameSite: 'Strict' }]);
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

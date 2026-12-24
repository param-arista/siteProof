/** Pure rules for the RES checks. */
import * as cheerio from 'cheerio';

export interface ViewportMeta {
  present: boolean;
  content?: string;
  width?: string;
  initialScale?: number;
  maximumScale?: number;
  userScalable?: boolean;
}

/** Parses `<meta name="viewport" content="...">` content (comma or semicolon separated). */
export function parseViewportContent(content: string): ViewportMeta {
  const out: ViewportMeta = { present: true, content };
  for (const part of content.split(/[,;]/)) {
    const [k, v = ''] = part.split('=').map((s) => s.trim().toLowerCase());
    if (!k) continue;
    if (k === 'width') out.width = v;
    else if (k === 'initial-scale') out.initialScale = Number.isFinite(parseFloat(v)) ? parseFloat(v) : undefined;
    else if (k === 'maximum-scale') out.maximumScale = Number.isFinite(parseFloat(v)) ? parseFloat(v) : undefined;
    else if (k === 'user-scalable') out.userScalable = !(v === 'no' || v === '0' || v === 'false');
  }
  return out;
}

/** Reads the (last) viewport meta tag from HTML. */
export function viewportFromHtml(html: string): ViewportMeta {
  const $ = cheerio.load(html);
  const tags = $('meta').filter((_, el) => ($(el).attr('name') ?? '').trim().toLowerCase() === 'viewport');
  if (!tags.length) return { present: false };
  return parseViewportContent(tags.last().attr('content') ?? '');
}

export type ViewportGrade = { status: 'pass' | 'warn' | 'fail'; problems: string[] };

/** RES-04 rule: width=device-width + initial-scale=1; zoom must stay allowed. */
export function gradeViewport(v: ViewportMeta): ViewportGrade {
  if (!v.present) return { status: 'fail', problems: ['no viewport meta tag — phones show a shrunk desktop page'] };
  const problems: string[] = [];
  let fail = false;
  if (v.width !== 'device-width') {
    problems.push(v.width ? `width is "${v.width}" instead of device-width` : 'width=device-width is missing');
    fail = true;
  }
  if (v.initialScale === undefined) problems.push('initial-scale=1 is missing');
  else if (v.initialScale !== 1) problems.push(`initial-scale is ${v.initialScale} instead of 1`);
  if (v.userScalable === false) problems.push('zooming is turned off (user-scalable=no)');
  if (v.maximumScale !== undefined && v.maximumScale < 2) problems.push(`zoom is limited (maximum-scale=${v.maximumScale})`);
  return { status: fail ? 'fail' : problems.length ? 'warn' : 'pass', problems };
}

/** One element found by the in-page layout scan. */
export interface LayoutItem {
  selector: string;
  text?: string;
  /** px beyond the viewport / its box. */
  overflowPx: number;
  width?: number;
}

/** What the in-page scan returns for one page at one width. */
export interface LayoutReport {
  innerWidth: number;
  docScrollWidth: number;
  mainScroll?: { scrollWidth: number; clientWidth: number; selector: string };
  /** Page-level overflow hidden on html/body that masks wide content. */
  bodyClipsX: boolean;
  offenders: LayoutItem[];
  clipped: LayoutItem[];
  textOverflow: LayoutItem[];
  wideTables: LayoutItem[];
}

/** RES-02 rule for one width: page scrolls sideways, or `main` does. */
export function horizontalScroll(r: LayoutReport): { page: boolean; main: boolean; byPx: number } {
  const page = r.docScrollWidth > r.innerWidth + 1;
  const main = !!r.mainScroll && r.mainScroll.scrollWidth > r.mainScroll.clientWidth + 1;
  const byPx = Math.max(page ? r.docScrollWidth - r.innerWidth : 0, main ? r.mainScroll!.scrollWidth - r.mainScroll!.clientWidth : 0);
  return { page, main, byPx };
}

/** Merges items seen at several widths by selector, keeping the biggest overflow and the widths seen. */
export function mergeBySelector(rows: { width: number; url: string; items: LayoutItem[] }[]): (LayoutItem & { widths: number[]; url: string })[] {
  const m = new Map<string, LayoutItem & { widths: number[]; url: string }>();
  for (const row of rows) {
    for (const it of row.items) {
      const key = `${row.url}|${it.selector}`;
      const e = m.get(key);
      if (!e) m.set(key, { ...it, widths: [row.width], url: row.url });
      else {
        if (!e.widths.includes(row.width)) e.widths.push(row.width);
        if (it.overflowPx > e.overflowPx) e.overflowPx = it.overflowPx;
      }
    }
  }
  return [...m.values()].sort((a, b) => b.overflowPx - a.overflowPx);
}

/** Height to capture for a full-page screenshot (capped). */
export function screenshotHeight(docHeight: number, viewportHeight: number, cap = 6000): number {
  return Math.max(viewportHeight, Math.min(Math.ceil(docHeight), cap));
}

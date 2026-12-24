/**
 * In-page layout scan for RES-02 / RES-03. Kept as a plain JS string (not a TS
 * function handed to page.evaluate) so the TypeScript loader can't inject
 * helpers that don't exist in the page.
 *
 * Returns a LayoutReport (see res-rules.ts).
 */
import type { Page } from 'playwright';
import type { LayoutReport } from './res-rules.js';

const LAYOUT_SCRIPT = String.raw`(opts) => {
  const vw = window.innerWidth;
  const MAX = 6000;
  const INTENTIONAL = /(slider|carousel|swiper|slick|splide|glide|flickity|marquee|ticker|scroller|owl-|embla|keen-slider)/i;
  const sel = (el) => {
    if (el.id && /^[A-Za-z][\w-]*$/.test(el.id)) return '#' + el.id;
    const parts = [];
    let cur = el;
    for (let depth = 0; cur && cur.nodeType === 1 && depth < 4; depth++) {
      if (cur.id && /^[A-Za-z][\w-]*$/.test(cur.id)) { parts.unshift('#' + cur.id); break; }
      let p = cur.tagName.toLowerCase();
      const cls = Array.from(cur.classList).filter((c) => /^[A-Za-z_][\w-]*$/.test(c) && c.length < 40).slice(0, 2);
      if (cls.length) p += '.' + cls.join('.');
      const parent = cur.parentElement;
      if (parent && !cls.length) {
        const same = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);
        if (same.length > 1) p += ':nth-of-type(' + (same.indexOf(cur) + 1) + ')';
      }
      parts.unshift(p);
      if (cur.tagName === 'BODY' || cur.tagName === 'MAIN') break;
      cur = parent;
    }
    return parts.join(' > ');
  };
  const txt = (el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const visible = (el, cs, r) => r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0;
  const clipsX = (cs) => ['hidden', 'clip', 'auto', 'scroll'].includes(cs.overflowX);
  const srOnly = (el, cs, r) => (r.width <= 2 || r.height <= 2) || /rect\(0/.test(cs.clip) || cs.clipPath === 'inset(50%)';
  const insideIntentional = (el) => {
    for (let a = el; a && a !== document.body; a = a.parentElement) {
      if (INTENTIONAL.test(a.className && a.className.baseVal === undefined ? a.className : '') || a.getAttribute('aria-roledescription') === 'carousel') return true;
    }
    return false;
  };

  const all = Array.from(document.body ? document.body.querySelectorAll('*') : []).slice(0, MAX);
  const info = new Map();
  for (const el of all) {
    const cs = getComputedStyle(el);
    info.set(el, { cs, r: el.getBoundingClientRect() });
  }
  const clippedByAncestor = (el) => {
    for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      const i = info.get(a);
      if (i && clipsX(i.cs)) return true;
      if (i && i.cs.position === 'fixed') return true;
    }
    return false;
  };

  // RES-02: elements sticking out past the right edge of the viewport
  const offenders = [];
  const scrollX = window.scrollX;
  for (const el of all) {
    const { cs, r } = info.get(el);
    if (!visible(el, cs, r) || cs.position === 'fixed') continue;
    const right = r.right + scrollX;
    if (right <= vw + 1 && r.left + scrollX >= -1) continue;
    if (clippedByAncestor(el)) continue;
    const parent = el.parentElement;
    const pi = parent && info.get(parent);
    // report the outermost offender only
    if (pi && visible(parent, pi.cs, pi.r) && (pi.r.right + scrollX > vw + 1) && !clippedByAncestor(parent)) continue;
    offenders.push({ selector: sel(el), text: txt(el), overflowPx: Math.round(Math.max(right - vw, -(r.left + scrollX))), width: Math.round(r.width) });
  }
  offenders.sort((a, b) => b.overflowPx - a.overflowPx);

  const clipped = [];
  const textOverflow = [];
  const wideTables = [];
  if (opts.checkClip) {
    for (const el of all) {
      const { cs, r } = info.get(el);
      if (!visible(el, cs, r) || srOnly(el, cs, r)) continue;
      const over = el.scrollWidth - el.clientWidth;
      if (over <= 2 || el.clientWidth === 0) continue;
      const t = txt(el);
      if (!t) continue;
      if (cs.overflowX === 'hidden' || cs.overflowX === 'clip') {
        if (cs.textOverflow === 'ellipsis' || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') continue;
        if (insideIntentional(el)) continue;
        clipped.push({ selector: sel(el), text: t, overflowPx: over, width: Math.round(r.width) });
      } else if (cs.overflowX === 'visible' && cs.display !== 'inline' && !['HTML', 'BODY', 'TABLE', 'TBODY', 'THEAD', 'TR', 'MAIN'].includes(el.tagName)) {
        // text node directly inside this box that spills past it
        const ownText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim().length > 2);
        if (ownText && !insideIntentional(el)) textOverflow.push({ selector: sel(el), text: t, overflowPx: over, width: Math.round(r.width) });
      }
    }
    for (const tb of Array.from(document.querySelectorAll('table'))) {
      const i = info.get(tb);
      if (!i || !visible(tb, i.cs, i.r)) continue;
      let scrollable = false;
      for (let a = tb.parentElement; a && a !== document.documentElement; a = a.parentElement) {
        const ai = info.get(a) || { cs: getComputedStyle(a) };
        if (['auto', 'scroll'].includes(ai.cs.overflowX)) { scrollable = true; break; }
      }
      if (!scrollable && i.r.right + scrollX > vw + 1) wideTables.push({ selector: sel(tb), text: txt(tb).slice(0, 60), overflowPx: Math.round(i.r.right + scrollX - vw), width: Math.round(i.r.width) });
    }
  }
  clipped.sort((a, b) => b.overflowPx - a.overflowPx);
  textOverflow.sort((a, b) => b.overflowPx - a.overflowPx);

  const main = document.querySelector('main, [role="main"]');
  const de = document.scrollingElement || document.documentElement;
  const hcs = getComputedStyle(document.documentElement);
  const bcs = document.body ? getComputedStyle(document.body) : hcs;
  return {
    innerWidth: vw,
    docScrollWidth: de.scrollWidth,
    mainScroll: main ? { scrollWidth: main.scrollWidth, clientWidth: main.clientWidth, selector: sel(main) } : undefined,
    bodyClipsX: ['hidden', 'clip'].includes(hcs.overflowX) || ['hidden', 'clip'].includes(bcs.overflowX),
    offenders: offenders.slice(0, 10),
    clipped: clipped.slice(0, 10),
    textOverflow: textOverflow.slice(0, 10),
    wideTables: wideTables.slice(0, 10),
  };
}`;

export async function measureLayout(page: Page, opts: { checkClip: boolean }): Promise<LayoutReport> {
  return page.evaluate(`(${LAYOUT_SCRIPT})(${JSON.stringify(opts)})`) as Promise<LayoutReport>;
}

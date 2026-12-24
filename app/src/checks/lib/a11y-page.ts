/**
 * Browser-side helpers for the accessibility checks. Everything here runs
 * inside the page via page.evaluate, so each function must be self-contained
 * (no imports, no closures over Node values). Shared helpers are installed once
 * per page as window.__spA11y by installHelpers().
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { Page } from 'playwright';
import { selectAxeRules, type AxeRuleLite, type FocusStyle } from './a11y-rules.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type W = any;

/** tsx / esbuild wrap named functions with __name(); give the page a no-op one. */
export const NAME_SHIM = 'globalThis.__name = globalThis.__name || function (f) { return f; };';

let axeSource: string | null = null;
let axeRules: string[] | null = null;

export function loadAxe(): { source: string; rules: string[] } {
  if (!axeSource || !axeRules) {
    const require = createRequire(import.meta.url);
    axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
    const axe = require('axe-core') as { getRules(): { ruleId: string; tags: string[] }[] };
    axeRules = selectAxeRules(axe.getRules());
  }
  return { source: axeSource, rules: axeRules };
}

/** Installs window.__spA11y (selector builder, visibility, background colour, style snapshot). */
export async function installHelpers(page: Page): Promise<void> {
  await page.evaluate(NAME_SHIM);
  await page.evaluate(() => {
    const w = window as W;
    if (w.__spA11y) return;
    const cssPath = (el: Element): string => {
      if (!(el instanceof Element)) return '';
      const parts: string[] = [];
      let cur: Element | null = el;
      while (cur && cur.nodeType === 1 && parts.length < 5) {
        if (cur.id && document.querySelectorAll('#' + CSS.escape(cur.id)).length === 1) {
          parts.unshift('#' + CSS.escape(cur.id));
          break;
        }
        let part = cur.tagName.toLowerCase();
        const parent: Element | null = cur.parentElement;
        if (parent) {
          const same = Array.from(parent.children).filter((c) => c.tagName === cur!.tagName);
          if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
        }
        parts.unshift(part);
        if (cur.tagName === 'BODY') break;
        cur = parent;
      }
      return parts.join(' > ');
    };
    const isVisible = (el: Element): boolean => {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      const s = getComputedStyle(el);
      return s.visibility !== 'hidden' && s.display !== 'none' && parseFloat(s.opacity) > 0.05;
    };
    const bgBehind = (el: Element): string => {
      let cur: Element | null = el;
      while (cur) {
        const c = getComputedStyle(cur).backgroundColor;
        if (c && c !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(c)) return c;
        cur = cur.parentElement;
      }
      return 'rgb(255, 255, 255)';
    };
    const style = (el: Element) => {
      const s = getComputedStyle(el);
      const b = getComputedStyle(el, '::before');
      const a = getComputedStyle(el, '::after');
      const pseudo = [b, a].map((p) => [p.content, p.boxShadow, p.backgroundColor, p.borderBottomColor, p.borderBottomWidth, p.outlineStyle, p.opacity, p.transform, p.width].join('|')).join('#');
      return {
        outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth, outlineColor: s.outlineColor,
        boxShadow: s.boxShadow,
        borderColor: [s.borderTopColor, s.borderRightColor, s.borderBottomColor, s.borderLeftColor].join(' '),
        borderWidth: [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].join(' '),
        backgroundColor: s.backgroundColor, color: s.color, textDecoration: s.textDecorationLine,
        pseudo, transform: s.transform, opacity: s.opacity,
      };
    };
    const text = (el: Element, max = 60) => {
      const t = ((el as HTMLElement).getAttribute('aria-label') || (el as HTMLElement).innerText || (el as HTMLInputElement).value || el.getAttribute('title') || el.getAttribute('alt') || '').replace(/\s+/g, ' ').trim();
      return t.length > max ? t.slice(0, max - 1) + '…' : t;
    };
    const fixedAncestor = (el: Element | null): Element | null => {
      let cur = el;
      while (cur && cur !== document.documentElement) {
        const p = getComputedStyle(cur).position;
        if (p === 'fixed' || p === 'sticky') return cur;
        cur = cur.parentElement;
      }
      return null;
    };
    w.__spA11y = { cssPath, isVisible, bgBehind, style, text, fixedAncestor, before: new WeakMap() };
  });
}

// ───────────────────────── axe ─────────────────────────

export interface AxeRun {
  violations: AxeRuleLite[];
  incomplete: { id: string; nodeCount: number }[];
  passes: string[];
  inapplicable: string[];
}

export async function runAxe(page: Page): Promise<AxeRun> {
  const { source, rules } = loadAxe();
  await page.evaluate(NAME_SHIM);
  const has = await page.evaluate(() => typeof (window as W).axe?.run === 'function');
  if (!has) await page.evaluate(source); // Runtime.evaluate: not blocked by the site's CSP
  return page.evaluate(async (ruleIds: string[]) => {
    const w = window as W;
    const res = await w.axe.run(document, {
      runOnly: { type: 'rule', values: ruleIds },
      resultTypes: ['violations', 'incomplete'],
      iframes: false,
      elementRef: false,
    });
    const clipText = (s: string, n: number) => (s && s.length > n ? s.slice(0, n - 1) + '…' : s ?? '');
    return {
      violations: res.violations.map((v: W) => ({
        id: v.id, impact: v.impact ?? null, tags: v.tags, help: v.help, helpUrl: v.helpUrl, nodeCount: v.nodes.length,
        nodes: v.nodes.slice(0, 10).map((n: W) => {
          const d = n.any?.find((c: W) => c.data && c.data.contrastRatio !== undefined)?.data;
          return {
            target: (n.target ?? []).map((t: W) => (Array.isArray(t) ? t.join(' >>> ') : String(t))),
            html: clipText(n.html, 300),
            summary: clipText((n.failureSummary ?? '').replace(/^Fix (any|all) of the following:\s*/i, '').split('\n')[0].trim(), 240),
            contrast: d ? { ratio: d.contrastRatio, expected: d.expectedContrastRatio, fg: d.fgColor, bg: d.bgColor, fontSize: d.fontSize } : undefined,
          };
        }),
      })),
      incomplete: res.incomplete.map((v: W) => ({ id: v.id, nodeCount: v.nodes.length })),
      passes: res.passes.map((v: W) => v.id),
      inapplicable: res.inapplicable.map((v: W) => v.id),
    };
  }, rules);
}

/** Screenshot around one element with a red outline, JPEG; null if it isn't visible. */
export async function shootElement(page: Page, selector: string): Promise<Buffer | null> {
  try {
    const loc = page.locator(selector).first();
    if (!(await loc.count())) return null;
    await loc.scrollIntoViewIfNeeded({ timeout: 2000 });
    const box = await loc.boundingBox({ timeout: 2000 });
    if (!box || box.width < 1 || box.height < 1) return null;
    await loc.evaluate((el: HTMLElement) => {
      (el as W).__spOutline = el.style.outline;
      el.style.outline = '3px solid #e11d48';
      el.style.outlineOffset = '2px';
    });
    const vp = page.viewportSize() ?? { width: 1280, height: 900 };
    const padX = 160;
    const padY = 70;
    const x = Math.max(0, box.x - padX);
    const y = Math.max(0, box.y - padY);
    const clip = { x, y, width: Math.min(vp.width - x, box.x - x + box.width + padX, 1000), height: Math.min(vp.height - y, box.y - y + box.height + padY, 500) };
    if (clip.width < 4 || clip.height < 4) return null;
    const buf = await page.screenshot({ type: 'jpeg', quality: 70, clip, timeout: 5000 });
    await loc.evaluate((el: HTMLElement) => { el.style.outline = (el as W).__spOutline ?? ''; el.style.outlineOffset = ''; });
    return buf;
  } catch {
    return null;
  }
}

// ───────────────────────── keyboard walk ─────────────────────────

export interface FocusStep {
  tag: string;
  selector: string;
  text: string;
  href?: string;
  role?: string;
  inNav: boolean;
  isButton: boolean;
  visible: boolean;
  inViewport: boolean;
  rect: { x: number; y: number; w: number; h: number };
  pageX: number;
  pageY: number;
  before: FocusStyle | null;
  after: FocusStyle;
  bg: string;
  covered: number;
  samples: number;
  coveredBy?: string;
  coveredByText?: string;
  skipTarget?: { exists: boolean; isMain: boolean; id: string };
  /** Viewport screenshot taken when the focused item was hidden (set in Node). */
  screenshot?: string;
}

/** Records every focusable element's resting style before the walk starts. */
export async function snapshotFocusables(page: Page): Promise<number> {
  return page.evaluate(() => {
    const h = (window as W).__spA11y;
    const els = Array.from(document.querySelectorAll('a[href], button, input:not([type=hidden]), select, textarea, summary, iframe, [tabindex]:not([tabindex="-1"]), [contenteditable="true"], [contenteditable=""], audio[controls], video[controls]')).slice(0, 600);
    for (const el of els) h.before.set(el, h.style(el));
    return els.filter((e) => !(e as HTMLElement).hasAttribute('disabled') && h.isVisible(e)).length;
  });
}

/** Facts about the element that has focus now (after a Tab press). */
export async function focusFacts(page: Page): Promise<FocusStep | null> {
  return page.evaluate(() => {
    const h = (window as W).__spA11y;
    let el = document.activeElement as Element | null;
    while (el && (el as W).shadowRoot?.activeElement) el = (el as W).shadowRoot.activeElement;
    if (!el || el === document.body || el === document.documentElement) return null;
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const visible = h.isVisible(el);
    const inViewport = r.right > 0 && r.bottom > 0 && r.left < vw && r.top < vh;
    // 3×3 grid of points inside the visible part of the element
    let covered = 0;
    let samples = 0;
    let coveredBy: Element | null = null;
    if (visible && inViewport) {
      const x0 = Math.max(r.left, 0) + 2;
      const x1 = Math.min(r.right, vw) - 2;
      const y0 = Math.max(r.top, 0) + 2;
      const y1 = Math.min(r.bottom, vh) - 2;
      if (x1 > x0 && y1 > y0) {
        for (const fx of [0, 0.5, 1]) {
          for (const fy of [0, 0.5, 1]) {
            const x = x0 + (x1 - x0) * fx;
            const y = y0 + (y1 - y0) * fy;
            samples++;
            const hit = document.elementFromPoint(x, y);
            if (!hit || hit === el || el.contains(hit) || hit.contains(el)) continue;
            const fixed: Element | null = h.fixedAncestor(hit);
            if (fixed && !fixed.contains(el)) { covered++; coveredBy = fixed; }
          }
        }
      }
    }
    let skipTarget: { exists: boolean; isMain: boolean; id: string } | undefined;
    const href = el.getAttribute('href') ?? undefined;
    if (el.tagName === 'A' && href && href.startsWith('#') && href.length > 1) {
      const id = decodeURIComponent(href.slice(1));
      const t = document.getElementById(id) ?? document.querySelector(`[name="${CSS.escape(id)}"]`);
      skipTarget = { exists: !!t, isMain: !!t && (t.matches('main,[role=main]') || !!t.closest('main,[role=main]') || !!t.querySelector('main,[role=main]')), id };
    }
    return {
      tag: el.tagName.toLowerCase(),
      selector: h.cssPath(el),
      text: h.text(el),
      href,
      role: el.getAttribute('role') ?? undefined,
      inNav: !!el.closest('nav,[role=navigation],header,[role=banner]'),
      isButton: el.tagName === 'BUTTON' || el.getAttribute('role') === 'button' || (el.tagName === 'INPUT' && /^(submit|button|reset)$/i.test((el as HTMLInputElement).type)),
      visible,
      inViewport,
      rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
      pageX: Math.round(r.left + window.scrollX),
      pageY: Math.round(r.top + window.scrollY),
      before: h.before.get(el) ?? null,
      after: h.style(el),
      bg: h.bgBehind(el),
      covered,
      samples,
      coveredBy: coveredBy ? h.cssPath(coveredBy) : undefined,
      coveredByText: coveredBy ? h.text(coveredBy, 50) : undefined,
      skipTarget,
    };
  });
}

/** Draws numbered badges at each focus stop (document coordinates). */
export async function drawTabMap(page: Page, stops: { pageX: number; pageY: number; rect: { w: number; h: number } }[]): Promise<void> {
  await page.evaluate((list) => {
    const layer = document.createElement('div');
    layer.id = '__sp-tabmap';
    layer.setAttribute('aria-hidden', 'true');
    layer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
    const placed: { x: number; y: number }[] = [];
    list.forEach((s, i) => {
      let bx = Math.max(0, s.pageX - 10);
      const by = Math.max(0, s.pageY - 10);
      while (placed.some((p) => Math.abs(p.x - bx) < 24 && Math.abs(p.y - by) < 20)) bx += 24; // don't hide an earlier number
      placed.push({ x: bx, y: by });
      const box = document.createElement('div');
      box.style.cssText = `position:absolute;left:${s.pageX}px;top:${s.pageY}px;width:${Math.max(s.rect.w, 4)}px;height:${Math.max(s.rect.h, 4)}px;outline:2px solid #e11d48;`;
      const b = document.createElement('div');
      b.textContent = String(i + 1);
      b.style.cssText = `position:absolute;left:${bx}px;top:${by}px;min-width:20px;height:20px;padding:0 4px;border-radius:10px;background:#e11d48;color:#fff;font:bold 12px/20px system-ui,sans-serif;text-align:center;box-shadow:0 0 0 2px #fff;`;
      layer.appendChild(box);
      layer.appendChild(b);
    });
    document.documentElement.appendChild(layer);
  }, stops);
}

export async function removeTabMap(page: Page): Promise<void> {
  await page.evaluate(() => document.getElementById('__sp-tabmap')?.remove());
}

// ───────────────────────── media / motion / live regions ─────────────────────────

export interface MotionFacts {
  media: { kind: string; selector: string; autoplay: boolean; muted: boolean; paused: boolean; controls: boolean; captions: boolean; loop: boolean }[];
  infiniteAnimations: number;
  animationSamples: string[];
  reducedMotionRules: number;
  carousels: { selector: string; hasPause: boolean }[];
  gifs: number;
}

export async function motionFacts(page: Page): Promise<MotionFacts> {
  return page.evaluate(() => {
    const h = (window as W).__spA11y;
    const media = Array.from(document.querySelectorAll('video, audio')).slice(0, 30).map((m) => {
      const v = m as HTMLMediaElement;
      return {
        kind: m.tagName.toLowerCase(), selector: h.cssPath(m), autoplay: v.autoplay, muted: v.muted || v.volume === 0,
        paused: v.paused, controls: v.controls, loop: v.loop,
        captions: Array.from(m.querySelectorAll('track')).some((t) => /captions|subtitles/i.test(t.getAttribute('kind') ?? '')),
      };
    });
    const anims = (document.getAnimations?.() ?? []).filter((a) => a.playState === 'running' && a.effect?.getTiming().iterations === Infinity);
    const samples = anims.slice(0, 5).map((a) => {
      const t = (a.effect as KeyframeEffect | null)?.target;
      return t instanceof Element ? h.cssPath(t) : '';
    }).filter(Boolean);
    let reduced = 0;
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        const walk = (rules: CSSRuleList) => {
          for (const r of Array.from(rules)) {
            if (r instanceof CSSMediaRule) {
              if (/prefers-reduced-motion/.test(r.conditionText ?? r.media.mediaText)) reduced++;
              walk(r.cssRules);
            }
          }
        };
        walk(sheet.cssRules);
      } catch { /* cross-origin sheet */ }
    }
    const re = /\b(swiper|slick|carousel|splide|flickity|glide|owl-carousel|slideshow)\b/i;
    const carouselEls = Array.from(document.querySelectorAll('[aria-roledescription="carousel"], [class]'))
      .filter((el) => el.getAttribute('aria-roledescription') === 'carousel' || re.test(typeof (el as HTMLElement).className === 'string' ? (el as HTMLElement).className : ''))
      .filter((el, _i, arr) => !arr.some((o) => o !== el && o.contains(el)))
      .filter((el) => h.isVisible(el))
      .slice(0, 10);
    const carousels = carouselEls.map((el) => ({
      selector: h.cssPath(el),
      hasPause: Array.from(el.querySelectorAll('button, [role=button]')).some((b) => /pause|stop|anhalten/i.test((b.getAttribute('aria-label') ?? '') + ' ' + (b as HTMLElement).innerText)),
    }));
    return { media, infiniteAnimations: anims.length, animationSamples: samples, reducedMotionRules: reduced, carousels, gifs: document.querySelectorAll('img[src*=".gif" i]').length };
  });
}

export async function runningInfiniteAnimations(page: Page): Promise<number> {
  return page.evaluate(() => (document.getAnimations?.() ?? []).filter((a) => a.playState === 'running' && a.effect?.getTiming().iterations === Infinity).length);
}

// ───────────────────────── menus / dialogs (A11Y-08) ─────────────────────────

export async function toggleCandidates(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const h = (window as W).__spA11y;
    return Array.from(document.querySelectorAll('button[aria-expanded="false"], [role="button"][aria-expanded="false"]'))
      .filter((el) => el.tagName !== 'A' && h.isVisible(el))
      .slice(0, 3)
      .map((el) => h.cssPath(el));
  });
}

export async function openDialogs(page: Page): Promise<{ selector: string; text: string }[]> {
  return page.evaluate(() => {
    const h = (window as W).__spA11y;
    return Array.from(document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]'))
      .filter((el) => h.isVisible(el))
      .slice(0, 3)
      .map((el) => ({ selector: h.cssPath(el), text: h.text(el, 80) }));
  });
}

export async function toggleState(page: Page, selector: string): Promise<{ expanded: string | null; focused: boolean; dialogs: number }> {
  return page.evaluate((sel) => {
    const h = (window as W).__spA11y;
    const el = document.querySelector(sel);
    const dialogs = Array.from(document.querySelectorAll('dialog[open], [role="dialog"], [aria-modal="true"]')).filter((d) => h.isVisible(d)).length;
    return { expanded: el?.getAttribute('aria-expanded') ?? null, focused: !!el && (document.activeElement === el || el.contains(document.activeElement)), dialogs };
  }, selector);
}

// ───────────────────────── text spacing (A11Y-17) ─────────────────────────

const TEXT_SPACING_CSS = '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }';

/** Applies WCAG 1.4.12 spacing and lists text containers that start clipping. */
export async function textSpacingClips(page: Page): Promise<{ checked: number; clipped: { selector: string; text: string }[] }> {
  return page.evaluate(async (css) => {
    const h = (window as W).__spA11y;
    const textEls = Array.from(document.body.querySelectorAll('*')).filter((el) =>
      Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? '').trim().length > 1) && h.isVisible(el),
    ).slice(0, 1500);
    const nodes = new Set<Element>();
    for (const el of textEls) {
      let cur: Element | null = el;
      for (let i = 0; i < 4 && cur && cur !== document.body; i++) { nodes.add(cur); cur = cur.parentElement; }
    }
    const isClipped = (el: Element) => {
      const s = getComputedStyle(el);
      const he = el as HTMLElement;
      if (he.clientWidth <= 2 || he.clientHeight <= 2) return false; // visually-hidden text
      const hidY = /hidden|clip/.test(s.overflowY);
      const hidX = /hidden|clip/.test(s.overflowX);
      const clamp = s.webkitLineClamp && s.webkitLineClamp !== 'none';
      return (hidY && he.scrollHeight > he.clientHeight + 2) || (hidX && he.scrollWidth > he.clientWidth + 2) || (!!clamp && he.scrollHeight > he.clientHeight + 2);
    };
    const before = new Map<Element, boolean>();
    for (const n of nodes) before.set(n, isClipped(n));
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await new Promise((r) => setTimeout(r, 250));
    const clipped: { selector: string; text: string }[] = [];
    for (const n of nodes) {
      if (before.get(n)) continue;
      if (isClipped(n) && !Array.from(nodes).some((o) => o !== n && n.contains(o) && clipped.some((c) => c.selector === h.cssPath(o)))) {
        clipped.push({ selector: h.cssPath(n), text: h.text(n, 60) });
        if (clipped.length >= 15) break;
      }
    }
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
    return { checked: nodes.size, clipped };
  }, TEXT_SPACING_CSS);
}

// ───────────────────────── reflow (A11Y-16) ─────────────────────────

export async function reflowFacts(page: Page): Promise<{ scrollWidth: number; innerWidth: number; cut: { selector: string; text: string; right: number }[] }> {
  return page.evaluate(() => {
    const h = (window as W).__spA11y;
    const vw = window.innerWidth;
    const scrollWidth = Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth ?? 0);
    const scrollsX = (el: Element | null) => {
      let cur = el?.parentElement ?? null;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        const o = getComputedStyle(cur).overflowX;
        if (o === 'auto' || o === 'scroll') return true;
        cur = cur.parentElement;
      }
      return false;
    };
    const cut: { selector: string; text: string; right: number }[] = [];
    const els = Array.from(document.body.querySelectorAll('*')).slice(0, 4000);
    for (const el of els) {
      if (!Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? '').trim().length > 1) && !/^(IMG|INPUT|BUTTON|SELECT|TEXTAREA|VIDEO)$/.test(el.tagName)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      // straddles the right / left edge = partly cut off (fully off-screen = off-canvas menu, ignored)
      const straddles = (r.left < vw - 1 && r.right > vw + 2) || (r.left < -2 && r.right > 1);
      if (!straddles || !h.isVisible(el) || el.closest('[aria-hidden="true"]') || scrollsX(el)) continue;
      cut.push({ selector: h.cssPath(el), text: h.text(el, 50), right: Math.round(r.right) });
      if (cut.length >= 10) break;
    }
    return { scrollWidth, innerWidth: vw, cut };
  });
}

// ───────────────────────── simulations (A11Y-31 / 32) ─────────────────────────

export const CVD_FILTERS: Record<string, string> = {
  protanopia: '0.567 0.433 0 0 0  0.558 0.442 0 0 0  0 0.242 0.758 0 0  0 0 0 1 0',
  deuteranopia: '0.625 0.375 0 0 0  0.7 0.3 0 0 0  0 0.3 0.7 0 0  0 0 0 1 0',
  tritanopia: '0.95 0.05 0 0 0  0 0.433 0.567 0 0  0 0.475 0.525 0 0  0 0 0 1 0',
  achromatopsia: '0.299 0.587 0.114 0 0  0.299 0.587 0.114 0 0  0.299 0.587 0.114 0 0  0 0 0 1 0',
};

/** Applies a CSS filter to the whole page (SVG colour matrix by name, or a raw CSS filter). */
export async function applyPageFilter(page: Page, filter: { matrix?: string; css?: string } | null): Promise<void> {
  await page.evaluate((f) => {
    document.getElementById('__sp-filter-svg')?.remove();
    if (!f) { document.documentElement.style.removeProperty('filter'); return; }
    let value = f.css ?? '';
    if (f.matrix) {
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.id = '__sp-filter-svg';
      svg.setAttribute('aria-hidden', 'true');
      svg.setAttribute('style', 'position:absolute;width:0;height:0;overflow:hidden');
      const filter = document.createElementNS(ns, 'filter');
      filter.id = '__sp-cvd';
      filter.setAttribute('color-interpolation-filters', 'linearRGB');
      const m = document.createElementNS(ns, 'feColorMatrix');
      m.setAttribute('type', 'matrix');
      m.setAttribute('values', f.matrix);
      filter.appendChild(m);
      svg.appendChild(filter);
      document.body.appendChild(svg);
      value = 'url(#__sp-cvd)';
    }
    document.documentElement.style.setProperty('filter', value, 'important');
  }, filter);
  await page.waitForTimeout(150);
}

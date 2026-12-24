/**
 * Pure accessibility rules (no browser, no network): axe rule → checklist
 * mapping, grouping of axe violations, colour maths, focus-indicator verdicts,
 * viewport parsing and the screen-reader transcript summary.
 * Tested in test/accessibility.test.ts.
 */

// ───────────────────────── axe result shapes (trimmed in the page) ─────────────────────────

export type Impact = 'critical' | 'serious' | 'moderate' | 'minor';

export interface AxeNodeLite {
  target: string[];
  html: string;
  summary: string;
  /** color-contrast only. */
  contrast?: { ratio: number; expected: number; fg: string; bg: string; fontSize?: string };
}

export interface AxeRuleLite {
  id: string;
  impact: Impact | null;
  tags: string[];
  help: string;
  helpUrl: string;
  nodeCount: number;
  nodes: AxeNodeLite[];
}

export interface AxePageResult {
  url: string;
  violations: AxeRuleLite[];
  incomplete: { id: string; nodeCount: number }[];
  passes: string[];
  inapplicable: string[];
}

// ───────────────────────── rule selection ─────────────────────────

export const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'];
/** Experimental axe rules we want anyway (they are off by default). */
export const EXTRA_EXPERIMENTAL = ['css-orientation-lock', 'td-has-header', 'table-fake-caption'];

/** Picks the axe rules to run from axe.getRules(): WCAG A/AA + best practice, no other experimental ones. */
export function selectAxeRules(rules: { ruleId: string; tags: string[] }[]): string[] {
  return rules
    .filter((r) => {
      if (EXTRA_EXPERIMENTAL.includes(r.ruleId)) return true;
      if (r.tags.includes('experimental')) return false;
      return r.tags.some((t) => WCAG_TAGS.includes(t)) || r.tags.includes('best-practice');
    })
    .map((r) => r.ruleId);
}

export const isWcagRule = (tags: string[]) => tags.some((t) => WCAG_TAGS.includes(t));

/** Explicit axe rule → checklist ID mapping (prefix rules handled in checkForRule). */
const RULE_TO_CHECK: Record<string, string> = {
  'color-contrast': 'A11Y-02',
  'image-alt': 'A11Y-03', 'svg-img-alt': 'A11Y-03', 'input-image-alt': 'A11Y-03', 'role-img-alt': 'A11Y-03',
  'area-alt': 'A11Y-03', 'object-alt': 'A11Y-03', 'button-name': 'A11Y-03', 'image-redundant-alt': 'A11Y-03',
  label: 'A11Y-04', 'select-name': 'A11Y-04', 'aria-input-field-name': 'A11Y-04', 'aria-toggle-field-name': 'A11Y-04',
  'input-button-name': 'A11Y-04', 'label-title-only': 'A11Y-04', 'form-field-multiple-labels': 'A11Y-04',
  region: 'A11Y-05',
  bypass: 'A11Y-06', 'skip-link': 'A11Y-06',
  'meta-viewport': 'A11Y-09', 'meta-viewport-large': 'A11Y-09',
  'duplicate-id-aria': 'A11Y-10', 'nested-interactive': 'A11Y-10', 'presentation-role-conflict': 'A11Y-10',
  'link-name': 'A11Y-11',
  'link-in-text-block': 'A11Y-21',
  'css-orientation-lock': 'A11Y-24',
  'td-headers-attr': 'A11Y-25', 'th-has-data-cells': 'A11Y-25', 'td-has-header': 'A11Y-25', 'frame-title': 'A11Y-25',
  'frame-title-unique': 'A11Y-25', 'frame-focusable-content': 'A11Y-25', 'scope-attr-valid': 'A11Y-25',
  'empty-table-header': 'A11Y-25', 'table-duplicate-name': 'A11Y-25', 'table-fake-caption': 'A11Y-25',
  'video-caption': 'A11Y-12', 'audio-caption': 'A11Y-12', 'no-autoplay-audio': 'A11Y-28', blink: 'A11Y-28', marquee: 'A11Y-13',
  'meta-refresh': 'A11Y-13',
};

/** Which checklist check an axe rule belongs to (undefined = only in the A11Y-01 summary). */
export function checkForRule(ruleId: string): string | undefined {
  if (RULE_TO_CHECK[ruleId]) return RULE_TO_CHECK[ruleId];
  if (ruleId.startsWith('landmark-')) return 'A11Y-05';
  if (ruleId.startsWith('aria-')) return 'A11Y-10';
  return undefined;
}

/** axe rules that feed each check (for "did this rule apply anywhere"). */
export function rulesForCheck(checkId: string): string[] {
  return Object.entries(RULE_TO_CHECK).filter(([, c]) => c === checkId).map(([r]) => r);
}

// ───────────────────────── grouping ─────────────────────────

export const IMPACT_ORDER: Impact[] = ['critical', 'serious', 'moderate', 'minor'];

export interface GroupedRule {
  id: string;
  impact: Impact | null;
  help: string;
  helpUrl: string;
  wcag: boolean;
  check?: string;
  pages: string[];
  nodeCount: number;
  examples: (AxeNodeLite & { url: string })[];
}

/** Groups violations across pages by rule, worst impact first, then by element count. */
export function groupViolations(pages: AxePageResult[]): GroupedRule[] {
  const byId = new Map<string, GroupedRule>();
  for (const p of pages) {
    for (const v of p.violations) {
      let g = byId.get(v.id);
      if (!g) {
        g = { id: v.id, impact: v.impact, help: v.help, helpUrl: v.helpUrl, wcag: isWcagRule(v.tags), check: checkForRule(v.id), pages: [], nodeCount: 0, examples: [] };
        byId.set(v.id, g);
      }
      if (!g.pages.includes(p.url)) g.pages.push(p.url);
      g.nodeCount += v.nodeCount;
      if (worse(v.impact, g.impact)) g.impact = v.impact;
      for (const n of v.nodes) if (g.examples.length < 8) g.examples.push({ ...n, url: p.url });
    }
  }
  return [...byId.values()].sort((a, b) => rank(a.impact) - rank(b.impact) || b.nodeCount - a.nodeCount);
}

const rank = (i: Impact | null) => (i ? IMPACT_ORDER.indexOf(i) : 9);
const worse = (a: Impact | null, b: Impact | null) => rank(a) < rank(b);

export function countByImpact(groups: GroupedRule[]): Record<Impact, number> {
  const out: Record<Impact, number> = { critical: 0, serious: 0, moderate: 0, minor: 0 };
  for (const g of groups) if (g.impact) out[g.impact] += g.nodeCount;
  return out;
}

/** fail for critical / serious, warn for moderate / minor, pass for none. */
export function statusForGroups(groups: GroupedRule[]): 'pass' | 'warn' | 'fail' {
  if (!groups.length) return 'pass';
  return groups.some((g) => g.impact === 'critical' || g.impact === 'serious') ? 'fail' : 'warn';
}

/** Did any of these rules apply (pass, fail or incomplete) on any page? */
export function ruleApplied(pages: AxePageResult[], ruleIds: string[]): boolean {
  return pages.some((p) =>
    ruleIds.some((r) => p.passes.includes(r) || p.violations.some((v) => v.id === r) || p.incomplete.some((i) => i.id === r)));
}

export function incompleteCount(pages: AxePageResult[], ruleIds: string[]): number {
  let n = 0;
  for (const p of pages) for (const i of p.incomplete) if (ruleIds.includes(i.id)) n += i.nodeCount;
  return n;
}

/** Plain-words description of an axe rule for messages. */
export const PLAIN_RULE: Record<string, string> = {
  'color-contrast': 'text too light to read',
  'image-alt': 'images with no description',
  'svg-img-alt': 'icons with no description',
  'button-name': 'buttons with no name',
  'input-image-alt': 'image buttons with no description',
  'role-img-alt': 'images with no description',
  label: 'form fields with no label',
  'select-name': 'drop-downs with no label',
  'aria-input-field-name': 'form fields with no label',
  'link-name': 'links with no name',
  region: 'content outside the page areas',
  bypass: 'no way to skip to the content',
  'meta-viewport': 'zoom turned off',
  'duplicate-id-aria': 'duplicate IDs used by labels',
  'frame-title': 'embedded frames with no title',
  'link-in-text-block': 'links that only differ by colour',
  'css-orientation-lock': 'layout locked to one orientation',
};

// ───────────────────────── colour maths ─────────────────────────

export type RGBA = { r: number; g: number; b: number; a: number };

/** Parses rgb()/rgba()/#hex colours as computed styles return them; null for other formats. */
export function parseColor(s: string | undefined | null): RGBA | null {
  if (!s) return null;
  const t = s.trim().toLowerCase();
  if (t === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  const m = t.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/);
  if (m) {
    let a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    if (Number.isNaN(a)) a = 1;
    return { r: +m[1], g: +m[2], b: +m[3], a };
  }
  const h = t.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (h) {
    const x = h[1].length === 3 ? h[1].split('').map((c) => c + c).join('') : h[1];
    return { r: parseInt(x.slice(0, 2), 16), g: parseInt(x.slice(2, 4), 16), b: parseInt(x.slice(4, 6), 16), a: 1 };
  }
  return null;
}

/** Composites fg over an opaque bg. */
export function blend(fg: RGBA, bg: RGBA): RGBA {
  const a = fg.a;
  return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a), a: 1 };
}

function luminance(c: RGBA): number {
  const ch = [c.r, c.g, c.b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

/** WCAG contrast ratio between two colours (fg blended over bg when translucent). */
export function contrastRatio(fg: RGBA, bg: RGBA): number {
  const b = bg.a < 1 ? blend(bg, { r: 255, g: 255, b: 255, a: 1 }) : bg;
  const f = fg.a < 1 ? blend(fg, b) : fg;
  const [l1, l2] = [luminance(f), luminance(b)].sort((x, y) => y - x);
  return Math.round(((l1 + 0.05) / (l2 + 0.05)) * 100) / 100;
}

// ───────────────────────── focus indicator (A11Y-19) ─────────────────────────

export interface FocusStyle {
  outlineStyle: string;
  outlineWidth: string;
  outlineColor: string;
  boxShadow: string;
  borderColor: string; // four sides joined
  borderWidth: string; // four sides joined
  backgroundColor: string;
  color: string;
  textDecoration: string;
  pseudo: string; // ::before + ::after signature
  transform: string;
  opacity: string;
}

export type FocusVerdict = 'ok' | 'weak' | 'none';

function firstColorIn(s: string): RGBA | null {
  const m = s.match(/rgba?\([^)]*\)/);
  return m ? parseColor(m[0]) : null;
}

/**
 * Compares an element's styles before and on keyboard focus. 'ok' = a visible
 * change with at least 3:1 contrast (where we can measure it), 'weak' = a change
 * we can't see well, 'none' = nothing changes.
 */
export function focusIndicator(before: FocusStyle, after: FocusStyle, bgBehind: string): { verdict: FocusVerdict; how: string } {
  const bg = parseColor(bgBehind) ?? { r: 255, g: 255, b: 255, a: 1 };
  const solidBg = bg.a < 1 ? blend(bg, { r: 255, g: 255, b: 255, a: 1 }) : bg;
  const measure = (c: RGBA | null, against: RGBA = solidBg) => (c ? contrastRatio(c, against) : 99);

  const outlineOn = after.outlineStyle !== 'none' && parseFloat(after.outlineWidth) > 0;
  const outlineChanged = outlineOn && (before.outlineStyle !== after.outlineStyle || before.outlineWidth !== after.outlineWidth || before.outlineColor !== after.outlineColor);
  if (outlineChanged) {
    const c = parseColor(after.outlineColor);
    if (c && c.a === 0) return { verdict: 'none', how: 'transparent outline' };
    const ratio = measure(c);
    return ratio >= 3 ? { verdict: 'ok', how: 'outline' } : { verdict: 'weak', how: `outline with ${ratio}:1 contrast` };
  }
  if (after.boxShadow !== before.boxShadow && after.boxShadow !== 'none') {
    const ratio = measure(firstColorIn(after.boxShadow));
    return ratio >= 3 ? { verdict: 'ok', how: 'shadow ring' } : { verdict: 'weak', how: `shadow with ${ratio}:1 contrast` };
  }
  if (after.borderColor !== before.borderColor || after.borderWidth !== before.borderWidth) {
    const a = firstColorIn(after.borderColor);
    const b = firstColorIn(before.borderColor);
    const ratio = a && b && before.borderWidth === after.borderWidth ? contrastRatio(a, blend(b, solidBg)) : measure(a);
    return ratio >= 3 ? { verdict: 'ok', how: 'border' } : { verdict: 'weak', how: `border change with ${ratio}:1 contrast` };
  }
  if (after.textDecoration !== before.textDecoration && /underline/.test(after.textDecoration)) return { verdict: 'ok', how: 'underline' };
  if (after.pseudo !== before.pseudo) return { verdict: 'ok', how: 'decoration (::before / ::after)' };
  if (after.backgroundColor !== before.backgroundColor) {
    const b = parseColor(before.backgroundColor);
    const a = parseColor(after.backgroundColor);
    const from = b && b.a > 0 ? blend(b, solidBg) : solidBg;
    const ratio = a ? contrastRatio(blend(a, solidBg), from) : 99;
    return ratio >= 3 ? { verdict: 'ok', how: 'background colour' } : { verdict: 'weak', how: `background change with ${ratio}:1 contrast` };
  }
  if (after.color !== before.color) {
    const a = parseColor(after.color);
    const b = parseColor(before.color);
    const ratio = a && b ? contrastRatio(a, b) : 99;
    return ratio >= 3 ? { verdict: 'ok', how: 'text colour' } : { verdict: 'weak', how: `text colour change with ${ratio}:1 contrast` };
  }
  if (after.transform !== before.transform || after.opacity !== before.opacity) return { verdict: 'weak', how: 'only size / opacity changes' };
  return { verdict: 'none', how: 'no visible change' };
}

// ───────────────────────── focus obscured (A11Y-18) ─────────────────────────

/** Covered sample points (of a 3×3 grid) → verdict. WCAG 2.4.11 fails only when entirely hidden. */
export function obscuredVerdict(covered: number, total: number): 'clear' | 'partly' | 'hidden' {
  if (!total || covered === 0) return 'clear';
  if (covered >= total) return 'hidden';
  return covered / total >= 1 / 3 ? 'partly' : 'clear';
}

// ───────────────────────── viewport (A11Y-09) ─────────────────────────

/** Does a meta viewport content string stop people zooming? */
export function viewportBlocksZoom(content: string | undefined | null): string | null {
  if (!content) return null;
  const parts = Object.fromEntries(
    content.toLowerCase().split(/[,;]/).map((p) => p.split('=').map((s) => s.trim())).filter((p) => p.length === 2),
  ) as Record<string, string>;
  const us = parts['user-scalable'];
  if (us === 'no' || us === '0') return 'user-scalable=no';
  const max = parseFloat(parts['maximum-scale']);
  if (!Number.isNaN(max) && max < 2) return `maximum-scale=${parts['maximum-scale']}`;
  return null;
}

// ───────────────────────── link text (A11Y-11) ─────────────────────────

const VAGUE = new Set([
  'click here', 'click', 'here', 'read more', 'more', 'learn more', 'more info', 'more information', 'details',
  'link', 'this link', 'go', 'continue', 'see more', 'view more', 'find out more', 'this', 'info', 'view',
  'hier', 'mehr', 'weiterlesen', 'mehr erfahren', 'hier klicken', 'en savoir plus', 'lire la suite', 'cliquez ici',
]);

/** Is this link text too vague to say where the link goes? */
export function isVagueLinkText(text: string): boolean {
  const t = text.toLowerCase().replace(/[\s\u00a0]+/g, ' ').replace(/[.…:!»›>→\-–—]+$/g, '').replace(/^[«‹<←]+/, '').trim();
  return VAGUE.has(t);
}

// ───────────────────────── screen-reader transcript (A11Y-33) ─────────────────────────

export interface AriaSummary {
  lines: number;
  headings: number;
  h1: number;
  links: number;
  buttons: number;
  unnamedLinks: number;
  unnamedButtons: number;
  images: number;
  unnamedImages: number;
  formFields: number;
  landmarks: string[];
}

/** Counts what Playwright's aria snapshot (YAML-ish) contains. */
export function summarizeAriaSnapshot(text: string): AriaSummary {
  const s: AriaSummary = { lines: 0, headings: 0, h1: 0, links: 0, buttons: 0, unnamedLinks: 0, unnamedButtons: 0, images: 0, unnamedImages: 0, formFields: 0, landmarks: [] };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    const m = line.match(/^- ([a-z]+)(?:\s+"(.*?)"|\s+\/(.*?)\/)?(.*)$/);
    if (!m) continue;
    s.lines++;
    const role = m[1];
    const name = (m[2] ?? m[3] ?? '').trim();
    const rest = m[4] ?? '';
    // "- link: Text" puts the text after the colon when there's no name in quotes
    const inlineText = !name && /^:\s*\S/.test(rest) ? rest.replace(/^:\s*/, '').trim() : '';
    const named = Boolean(name || inlineText);
    if (role === 'heading') { s.headings++; if (/\[level=1\]/.test(rest)) s.h1++; }
    else if (role === 'link') { s.links++; if (!named) s.unnamedLinks++; }
    else if (role === 'button') { s.buttons++; if (!named) s.unnamedButtons++; }
    else if (role === 'img') { s.images++; if (!named) s.unnamedImages++; }
    else if (['textbox', 'combobox', 'checkbox', 'radio', 'spinbutton', 'searchbox', 'slider', 'switch', 'listbox'].includes(role)) s.formFields++;
    else if (['banner', 'navigation', 'main', 'contentinfo', 'complementary', 'search', 'region', 'form'].includes(role)) {
      if (!s.landmarks.includes(role)) s.landmarks.push(role);
    }
  }
  return s;
}

// ───────────────────────── overlays (A11Y-30) ─────────────────────────

export const OVERLAY_VENDORS: { name: string; patterns: RegExp[] }[] = [
  { name: 'accessiBe', patterns: [/acsbapp\.com/i, /accessibe\.com/i, /\bacsbJS\b/, /acsb\.js/i, /accessiway\.com/i] },
  { name: 'UserWay', patterns: [/userway\.org/i, /_userway_config/i] },
  { name: 'EqualWeb', patterns: [/equalweb\.com/i, /nagishli/i, /window\.interdeal|interdeal\s*=/i] },
  { name: 'AudioEye', patterns: [/audioeye\.com/i] },
  { name: 'Recite Me', patterns: [/reciteme\.com/i] },
  { name: 'Equally AI', patterns: [/equally\.ai/i] },
  { name: 'Allyable', patterns: [/allyable\.com/i] },
  { name: 'Accessibly', patterns: [/accessibly\.app/i, /onthemapmarketing\.com/i] },
  { name: 'MaxAccess', patterns: [/maxaccess\.io/i] },
  { name: 'TruAbilities', patterns: [/truabilities\.com/i] },
  { name: 'Purple Lens', patterns: [/purplelens\./i] },
  { name: 'Level Access / Essential Accessibility', patterns: [/essentialaccessibility\.com/i] },
  { name: 'One Click Accessibility (WordPress)', patterns: [/pojo-a11y/i, /one-click-accessibility/i] },
  { name: 'WP Accessibility Helper', patterns: [/wp-accessibility-helper/i] },
  { name: 'Sienna accessibility widget', patterns: [/accessibility-widget\.pages\.dev|sienna-accessibility/i] },
];

/** Overlay vendors seen in request URLs or page source. */
export function detectOverlays(sources: string[]): string[] {
  const found: string[] = [];
  for (const v of OVERLAY_VENDORS) {
    if (sources.some((s) => v.patterns.some((p) => p.test(s)))) found.push(v.name);
  }
  return found;
}

// ───────────────────────── reflow (A11Y-16) ─────────────────────────

export interface ReflowFacts { scrollWidth: number; innerWidth: number; cut: unknown[] }

export function reflowVerdict(f: ReflowFacts): 'pass' | 'warn' | 'fail' {
  if (f.scrollWidth > f.innerWidth + 2) return 'fail';
  if (f.cut.length) return 'warn';
  return 'pass';
}

// ───────────────────────── keyboard walk (A11Y-07 / 20) ─────────────────────────

/** Unique focus stops until the walk wraps back to the first one. */
export function uniqueStops<T extends { selector: string }>(steps: T[]): T[] {
  const out: T[] = [];
  for (const s of steps) {
    if (out.length && s.selector === out[0].selector) break;
    if (!out.some((o) => o.selector === s.selector)) out.push(s);
  }
  return out;
}

/** Focus stayed on the same (non-iframe) element for `n` presses in a row: possible keyboard trap. */
export function findTrap<T extends { selector: string; tag: string }>(steps: T[], n = 3): T | null {
  let run = 1;
  for (let i = 1; i < steps.length; i++) {
    if (steps[i].selector === steps[i - 1].selector && steps[i].tag !== 'iframe' && steps[i].tag !== 'body') {
      run++;
      if (run >= n) return steps[i];
    } else run = 1;
  }
  return null;
}

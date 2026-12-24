/** Pure robots.txt and sitemap parsing for SEO-08 / SEO-09. */

export interface RobotsGroup {
  agents: string[];
  rules: { type: 'allow' | 'disallow'; path: string }[];
}

export interface RobotsInfo {
  groups: RobotsGroup[];
  sitemaps: string[];
}

export function parseRobots(text: string): RobotsInfo {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | null = null;
  let lastWasAgent = false;
  for (const rawLine of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === 'sitemap') { if (value) sitemaps.push(value); continue; }
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) { current = { agents: [], rules: [] }; groups.push(current); }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if ((key === 'allow' || key === 'disallow') && current) current.rules.push({ type: key, path: value });
  }
  return { groups, sitemaps };
}

/** The group Googlebot obeys: the most specific matching group, else `*`. */
export function googlebotGroups(info: RobotsInfo): RobotsGroup[] {
  const named = info.groups.filter((g) => g.agents.some((a) => a === 'googlebot'));
  if (named.length) return named;
  return info.groups.filter((g) => g.agents.includes('*'));
}

/** True when Googlebot (or every bot) is told `Disallow: /` with no `Allow: /` to undo it. */
export function blocksWholeSite(info: RobotsInfo): boolean {
  const rules = googlebotGroups(info).flatMap((g) => g.rules);
  const disallowAll = rules.some((r) => r.type === 'disallow' && (r.path === '/' || r.path === '/*'));
  const allowAll = rules.some((r) => r.type === 'allow' && (r.path === '/' || r.path === '/*' || r.path === '/$'));
  return disallowAll && !allowAll;
}

/** A body that is an HTML page, not a robots file (soft 404 / catch-all route). */
export function looksLikeHtml(body: string, contentType = ''): boolean {
  return /text\/html/i.test(contentType) || /^\s*(<!doctype html|<html)/i.test(body);
}

export interface SitemapInfo {
  kind: 'urlset' | 'index' | 'invalid';
  locs: string[];
  error?: string;
}

/** Light well-formedness check: tags balance (ignores comments, CDATA, declarations, self-closing tags). */
export function xmlBalanced(xml: string): string | null {
  const stripped = xml
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<![^>]*>/g, '');
  const stack: string[] = [];
  for (const m of stripped.matchAll(/<(\/?)([A-Za-z_][\w:.-]*)[^>]*?(\/?)>/g)) {
    const [, close, name, self] = m;
    if (self) continue;
    if (!close) stack.push(name);
    else {
      const top = stack.pop();
      if (top !== name) return `closing </${name}> doesn't match <${top ?? 'nothing'}>`;
    }
  }
  if (stack.length) return `<${stack[stack.length - 1]}> is never closed`;
  return null;
}

export function parseSitemap(xml: string): SitemapInfo {
  const body = xml.replace(/^\uFEFF/, '').trim();
  if (!body) return { kind: 'invalid', locs: [], error: 'empty file' };
  if (/^\s*(<!doctype html|<html)/i.test(body)) return { kind: 'invalid', locs: [], error: 'an HTML page, not XML' };
  const bad = xmlBalanced(body);
  if (bad) return { kind: 'invalid', locs: [], error: `not valid XML (${bad})` };
  const rootM = /<([A-Za-z_][\w.-]*:)?([A-Za-z_][\w.-]*)[\s>\/]/.exec(body.replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, ''));
  const rootName = (rootM?.[2] ?? '').toLowerCase();
  const decode = (t: string) => t.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").trim();
  const locs = (tag: string) => {
    const out: string[] = [];
    const re = new RegExp(`<(?:[\\w.-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?${tag}>`, 'gi');
    for (const m of body.matchAll(re)) {
      const loc = /<(?:sm:|ns\d*:)?loc\b[^>]*>([\s\S]*?)<\/(?:sm:|ns\d*:)?loc>/i.exec(m[1]);
      if (loc) { const v = decode(loc[1]); if (v) out.push(v); }
    }
    return out;
  };
  if (rootName === 'urlset') return { kind: 'urlset', locs: locs('url') };
  if (rootName === 'sitemapindex') return { kind: 'index', locs: locs('sitemap') };
  return { kind: 'invalid', locs: [], error: `root element is <${rootName || 'none'}>, expected <urlset> or <sitemapindex>` };
}

/** Evenly spaced sample of up to n items, always including the first. */
export function spreadSample<T>(items: T[], n: number): T[] {
  if (items.length <= n) return items.slice();
  const out: T[] = [];
  const step = items.length / n;
  for (let i = 0; i < n; i++) out.push(items[Math.floor(i * step)]);
  return out;
}

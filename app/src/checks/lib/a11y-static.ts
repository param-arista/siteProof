/**
 * Pure facts read from a page's rendered HTML (cheerio, no browser):
 * landmarks, link texts, PDFs, help / accessibility-statement links, login
 * fields, captchas, data tables without headers, media and live regions.
 * Tested in test/accessibility.test.ts.
 */
import * as cheerio from 'cheerio';
import { clip } from '../../core/result.js';
import { isVagueLinkText, viewportBlocksZoom } from './a11y-rules.js';

type Region = 'header' | 'nav' | 'main' | 'footer' | 'aside' | 'body';

export interface LinkFact { text: string; href: string; region: Region; order: number }

export interface StaticFacts {
  url: string;
  lang: string;
  landmarks: { header: number; nav: number; main: number; footer: number };
  viewport?: string;
  viewportBlock: string | null;
  vagueLinks: LinkFact[];
  pdfLinks: { text: string; href: string }[];
  statementLinks: { text: string; href: string }[];
  helpLinks: LinkFact[];
  passwordFields: { name: string; autocomplete?: string; blocksPaste: boolean }[];
  loginLinks: { text: string; href: string }[];
  captchas: string[];
  tablesWithoutHeaders: { snippet: string; rows: number; cols: number }[];
  liveRegions: number;
  tooltips: number;
  popupTriggers: number;
  dialogs: number;
  marquee: number;
  blink: number;
  mediaEmbeds: { kind: 'video' | 'audio' | 'iframe'; src: string; captions: boolean; controls: boolean; autoplay: boolean; muted: boolean }[];
  carousels: number;
  scriptSources: string[];
  /** IDs that appear more than once AND are pointed at by a label / ARIA attribute. */
  duplicateReferencedIds: string[];
}

const HELP_RE = /\b(contact|help|support|faq|kontakt|hilfe|customer service|kundenservice|get in touch|aide|contacto)\b/i;
const STATEMENT_RE = /accessibilit|barrierefrei|accessibilité|accesibilidad|toegankelijkheid|a11y/i;
const LOGIN_RE = /\b(log ?in|sign ?in|my account|account\/login|anmelden|customer\/account)\b/i;
const CAROUSEL_RE = /\b(swiper|slick|carousel|splide|flickity|glide|owl-carousel|slideshow|slider)\b/i;

function regionOf($: cheerio.CheerioAPI, el: Parameters<cheerio.CheerioAPI>[0]): Region {
  const $el = $(el as never);
  if ($el.closest('footer,[role=contentinfo]').length) return 'footer';
  if ($el.closest('nav,[role=navigation]').length) return $el.closest('header,[role=banner]').length ? 'header' : 'nav';
  if ($el.closest('header,[role=banner]').length) return 'header';
  if ($el.closest('aside,[role=complementary]').length) return 'aside';
  if ($el.closest('main,[role=main]').length) return 'main';
  return 'body';
}

function linkText($: cheerio.CheerioAPI, a: Parameters<cheerio.CheerioAPI>[0]): string {
  const $a = $(a as never);
  const label = $a.attr('aria-label');
  if (label?.trim()) return label.trim();
  const text = $a.text().replace(/\s+/g, ' ').trim();
  if (text) return text;
  return ($a.find('img[alt]').first().attr('alt') ?? '').trim();
}

export function staticFacts(html: string, url: string): StaticFacts {
  const $ = cheerio.load(html);
  const abs = (h: string) => { try { return new URL(h, url).toString(); } catch { return h; } };

  const facts: StaticFacts = {
    url,
    lang: $('html').attr('lang') ?? '',
    landmarks: {
      header: $('header,[role=banner]').length,
      nav: $('nav,[role=navigation]').length,
      main: $('main,[role=main]').length,
      footer: $('footer,[role=contentinfo]').length,
    },
    viewport: $('meta[name="viewport"]').attr('content'),
    viewportBlock: null,
    vagueLinks: [], pdfLinks: [], statementLinks: [], helpLinks: [], passwordFields: [], loginLinks: [], captchas: [],
    tablesWithoutHeaders: [], liveRegions: 0, tooltips: 0, popupTriggers: 0, dialogs: 0, marquee: 0, blink: 0,
    mediaEmbeds: [], carousels: 0, scriptSources: [], duplicateReferencedIds: [],
  };
  facts.viewportBlock = viewportBlocksZoom(facts.viewport);

  const orderInRegion = new Map<Region, number>();
  $('a[href]').each((_, a) => {
    const href = ($(a).attr('href') ?? '').trim();
    if (!href || href.startsWith('javascript:')) return;
    const text = linkText($, a);
    const region = regionOf($, a);
    const order = (orderInRegion.get(region) ?? 0) + 1;
    orderInRegion.set(region, order);
    const fact: LinkFact = { text: clip(text, 80), href: abs(href), region, order };
    if (text && isVagueLinkText(text)) facts.vagueLinks.push(fact);
    if (/\.pdf($|[?#])/i.test(href)) facts.pdfLinks.push({ text: clip(text, 80), href: abs(href) });
    if (STATEMENT_RE.test(text) || /accessibility|barrierefreiheit/i.test(href)) facts.statementLinks.push({ text: clip(text, 80), href: abs(href) });
    if (HELP_RE.test(text) || /\/(contact|kontakt|help|support|faq)/i.test(href) || /^mailto:|^tel:/i.test(href)) facts.helpLinks.push(fact);
    if (LOGIN_RE.test(text) || /\/(login|signin|account\/login|customer\/account\/login|my-account)/i.test(href)) facts.loginLinks.push({ text: clip(text, 80), href: abs(href) });
  });

  $('input[type=password]').each((_, el) => {
    const $el = $(el);
    facts.passwordFields.push({
      name: $el.attr('name') ?? $el.attr('id') ?? 'password',
      autocomplete: $el.attr('autocomplete'),
      blocksPaste: /return\s+false|preventDefault/i.test($el.attr('onpaste') ?? '') || $el.attr('onpaste') !== undefined,
    });
  });

  const src = (s: string | undefined) => s ?? '';
  const scriptAndFrames = [
    ...$('script[src]').map((_, el) => src($(el).attr('src'))).get(),
    ...$('iframe[src]').map((_, el) => src($(el).attr('src'))).get(),
  ];
  facts.scriptSources = scriptAndFrames.map(abs);
  const htmlLower = html.toLowerCase();
  if (scriptAndFrames.some((s) => /recaptcha/i.test(s)) || $('.g-recaptcha').length) facts.captchas.push('Google reCAPTCHA');
  if (scriptAndFrames.some((s) => /hcaptcha/i.test(s)) || $('.h-captcha').length) facts.captchas.push('hCaptcha');
  if (scriptAndFrames.some((s) => /challenges\.cloudflare\.com\/turnstile/i.test(s)) || $('.cf-turnstile').length) facts.captchas.push('Cloudflare Turnstile');
  if (/captcha/i.test(htmlLower) && !facts.captchas.length && $('img[src*="captcha" i], input[name*="captcha" i]').length) facts.captchas.push('image captcha');

  $('table').each((_, t) => {
    const $t = $(t);
    if (/^(presentation|none)$/i.test($t.attr('role') ?? '')) return;
    if ($t.find('table').length) return; // layout table holding tables
    if ($t.find('th,[role=columnheader],[role=rowheader]').length) return;
    const rows = $t.find('tr');
    const cols = Math.max(0, ...rows.map((_, r) => $(r).children('td').length).get());
    if (rows.length >= 3 && cols >= 2) facts.tablesWithoutHeaders.push({ snippet: clip($.html($t).slice(0, 300), 160), rows: rows.length, cols });
  });

  facts.liveRegions = $('[aria-live]:not([aria-live=off]),[role=status],[role=alert],[role=log],output').length;
  facts.tooltips = $('[role=tooltip]').length + $('[title]').not('img,iframe,link,abbr,svg title,html,head *').length;
  facts.popupTriggers = $('[aria-haspopup]:not([aria-haspopup=false]),[aria-expanded]').length;
  facts.dialogs = $('dialog,[role=dialog],[role=alertdialog],[aria-modal=true]').length;
  facts.marquee = $('marquee').length;
  facts.blink = $('blink').length;

  $('video').each((_, v) => {
    const $v = $(v);
    facts.mediaEmbeds.push({
      kind: 'video',
      src: abs($v.attr('src') ?? $v.find('source').first().attr('src') ?? ''),
      captions: $v.find('track[kind=captions],track[kind=subtitles]').length > 0,
      controls: $v.attr('controls') !== undefined,
      autoplay: $v.attr('autoplay') !== undefined,
      muted: $v.attr('muted') !== undefined,
    });
  });
  $('audio').each((_, v) => {
    const $v = $(v);
    facts.mediaEmbeds.push({
      kind: 'audio', src: abs($v.attr('src') ?? $v.find('source').first().attr('src') ?? ''),
      captions: false, controls: $v.attr('controls') !== undefined, autoplay: $v.attr('autoplay') !== undefined, muted: $v.attr('muted') !== undefined,
    });
  });
  $('iframe[src]').each((_, f) => {
    const s = $(f).attr('src') ?? '';
    if (!/youtube(-nocookie)?\.com|youtu\.be|vimeo\.com|wistia|loom\.com|dailymotion/i.test(s)) return;
    facts.mediaEmbeds.push({
      kind: 'iframe', src: abs(s), captions: /cc_load_policy=1|texttrack=/i.test(s), controls: !/controls=0/i.test(s),
      autoplay: /autoplay=1|autoplay=true/i.test(s), muted: /mute=1|muted=1|muted=true/i.test(s),
    });
  });

  const idCount = new Map<string, number>();
  $('[id]').each((_, el) => { const id = $(el).attr('id') ?? ''; if (id) idCount.set(id, (idCount.get(id) ?? 0) + 1); });
  const referenced = new Set<string>();
  $('[aria-labelledby],[aria-describedby],[aria-controls],[aria-owns],[aria-activedescendant],label[for]').each((_, el) => {
    for (const a of ['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-owns', 'aria-activedescendant', 'for']) {
      for (const id of ($(el).attr(a) ?? '').split(/\s+/)) if (id) referenced.add(id);
    }
  });
  facts.duplicateReferencedIds = [...referenced].filter((id) => (idCount.get(id) ?? 0) > 1);

  facts.carousels = $('[aria-roledescription=carousel]').length +
    $('[class]').filter((_, el) => CAROUSEL_RE.test($(el).attr('class') ?? '') && !$(el).parents('[class]').filter((__, p) => CAROUSEL_RE.test($(p).attr('class') ?? '')).length).length;
  return facts;
}

/** Media that plays sound by itself (autoplay and not muted). */
export function audibleAutoplay(f: StaticFacts) {
  return f.mediaEmbeds.filter((m) => m.autoplay && !m.muted);
}

/**
 * Consistent help (WCAG 3.2.6): is there a contact / help link, and is it in
 * the same region and order on every page that has one?
 */
export function consistentHelp(pages: { url: string; helpLinks: LinkFact[] }[]): {
  pagesWithHelp: number;
  pages: number;
  consistent: boolean;
  placement?: string;
  differing: string[];
} {
  const withHelp = pages.filter((p) => p.helpLinks.length);
  if (!withHelp.length) return { pagesWithHelp: 0, pages: pages.length, consistent: false, differing: [] };
  // every help link on a page as "region:path"; the placement is the one found on the most pages
  const keysOf = (p: { helpLinks: LinkFact[] }) => new Set(p.helpLinks.map((l) => {
    let path = l.href;
    try { const u = new URL(l.href); path = u.protocol.startsWith('http') ? u.pathname : u.protocol; } catch { /* keep */ }
    return `${l.region}:${path}`;
  }));
  const keySets = pages.map((p) => keysOf(p));
  const counts = new Map<string, number>();
  for (const ks of keySets) for (const k of ks) counts.set(k, (counts.get(k) ?? 0) + 1);
  const [placement] = [...counts.entries()].sort((a, b) => b[1] - a[1] || regionRank(a[0]) - regionRank(b[0]))[0];
  const differing = pages.filter((_, i) => !keySets[i].has(placement)).map((p) => p.url);
  return {
    pagesWithHelp: withHelp.length,
    pages: pages.length,
    consistent: differing.length === 0,
    placement,
    differing,
  };
}

const regionRank = (key: string) => ['header', 'nav', 'footer', 'aside', 'main', 'body'].indexOf(key.split(':')[0]);

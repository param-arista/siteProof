/**
 * Scanned pages are hostile. Every function here used to run a regex that
 * restarted at each unclosed opener ("<nav ", "<a>", "<script", "<!--", a
 * quote…) and scanned to the end of the input: a 2 MB page meant ~10^11 steps
 * of synchronous work, freezing the whole server. Each must now finish a 2 MB
 * adversarial input in well under a second.
 */
import { describe, expect, it } from 'vitest';
import { detectPlatform, frontEndStack, lockedPage, maintenancePage, shopifyStoreAddress, splitHtml } from '../src/core/detect.js';
import { extractLinks, parseSitemap, robotsSitemaps } from '../src/core/discover.js';
import { capHtml, elementBlocks, matchByGroup, removeComments, stripTags, tagList, tagsStartingWith } from '../src/core/html-scan.js';
import type { HttpResponse } from '../src/core/types.js';
import { htmlTitle } from '../src/checks/lib/http-rules.js';
import { PLACEHOLDER_PATTERNS } from '../src/checks/lib/content-rules.js';
import { DEBUG_PATTERNS } from '../src/checks/lib/security-exposed.js';
import { linkHeaderCanonical } from '../src/checks/lib/seo-parse.js';
import { inlineScriptBodies, insecureEmbeds, linkTags, metaContent, scriptSrcs, scriptTagsWithSrc } from '../src/checks/security.js';

const SIZE = 2_000_000;
const LIMIT_MS = 500;
/** CPU time of fn in ms: wall time swings 10x on a loaded machine; the quadratic cases this guards against took minutes. */
function cpuMs(fn: () => unknown): number {
  const start = process.cpuUsage();
  fn();
  const d = process.cpuUsage(start);
  return (d.user + d.system) / 1000;
}
const fill = (unit: string) => unit.repeat(Math.ceil(SIZE / unit.length)).slice(0, SIZE);

const INPUTS: Record<string, string> = {
  'unclosed <nav': fill('<nav '),
  '<a> without </a>': fill('<a>'),
  'unclosed <a': fill('<a '),
  'unclosed <script': fill('<script'),
  '<script> without </script>': fill('<script>'),
  'unclosed <!--': fill('<!--'),
  '<style> without </style>': fill('<style>'),
  '<header without </header>': fill('<header '),
  '<footer> without </footer>': fill('<footer>'),
  '<noscript without end': fill('<noscript'),
  'bare <': fill('<'),
  '<title> without </title>': fill('<title>'),
  'unclosed <title': fill('<title '),
  'unclosed <meta': fill('<meta '),
  'unclosed <body': fill('<body '),
  'unclosed <input': fill('<input '),
  'unclosed <link': fill('<link '),
  'unclosed <img': fill('<img '),
  'unclosed quote in attribute': fill('<meta content="'),
  'unclosed href quote': fill('<a href="'),
  'quotes only': fill('"'),
  'one huge tag of <meta': `<x ${fill('<meta ')}>`,
  'one huge tag of <body': `<x ${fill('<body ')}>`,
  'one huge tag of attributes': `<x ${fill('<meta http-equiv="content-security-policy" name="robots" name="referrer" property="og:type" ')}>`,
  'unclosed script src': fill('<script src="a" '),
  'a.a.a. run': fill('a.'),
  'a-a-a- run': fill('a-'),
  'webflow chain': `<x ${fill('webflow.')}>`,
  'Shopify.theme without }': fill('Shopify.theme = {'),
  'var urls without ]': fill('var urls = ['),
  'wp-includes without ?ver': fill('/wp-includes/js/'),
  'newlines': '\n'.repeat(SIZE),
  '<loc> + whitespace': `<loc>${' '.repeat(SIZE)}x`,
  'many < in a header value': fill('<'),
  'Stack trace: + whitespace': `Stack trace:${' '.repeat(SIZE)}`,
  'repeated Stack trace:': fill('Stack trace:  '),
};

function home(body: string): HttpResponse {
  return { url: 'https://e.com/', finalUrl: 'https://e.com/', status: 200, headers: {}, setCookies: [], body, redirects: [], ttfbMs: 1, totalMs: 1 };
}

// The scanner runs the linear finder, not the regex (kept only as documentation of what it matches).
const demoEmail = PLACEHOLDER_PATTERNS.find((p) => p.label === 'Demo email address')!.find!;

const FUNCTIONS: Record<string, (s: string) => unknown> = {
  'discover.extractLinks': (s) => extractLinks(s, 'https://e.com/'),
  'discover.parseSitemap': (s) => parseSitemap(s),
  'discover.robotsSitemaps': (s) => robotsSitemaps(s),
  'detect.splitHtml': (s) => splitHtml(s),
  'detect.detectPlatform': (s) => detectPlatform(home(s)),
  'detect.detectPlatform (Shopify page)': (s) => detectPlatform(home(`<script src="https://cdn.shopify.com/s.js"></script><script>window.Shopify.x=1;${s}</script>${s}`)),
  'detect.detectPlatform (WordPress page)': (s) => detectPlatform(home(`<link href="/wp-content/x.css"><meta name="generator" content="WordPress">${s}`)),
  'detect.lockedPage': (s) => lockedPage(s, 'https://e.com/password'),
  'detect.maintenancePage': (s) => maintenancePage(503, s),
  'detect.frontEndStack': (s) => frontEndStack(s),
  'detect.shopifyStoreAddress': (s) => shopifyStoreAddress(s),
  'http-rules.htmlTitle': (s) => htmlTitle(s),
  'seo-parse.linkHeaderCanonical': (s) => linkHeaderCanonical(s),
  'content-rules demo e-mail finder': (s) => demoEmail(s),
  'security-exposed debug patterns': (s) => DEBUG_PATTERNS.map((p) => p.re.exec(s)),
  'security.insecureEmbeds': (s) => insecureEmbeds(s),
  'security.linkTags': (s) => linkTags(s),
  'security.scriptTagsWithSrc': (s) => scriptTagsWithSrc(s),
  'security.scriptSrcs': (s) => scriptSrcs(s),
  'security.inlineScriptBodies': (s) => inlineScriptBodies(s),
  'security.metaContent': (s) => [metaContent(s, 'http-equiv', 'content-security-policy'), metaContent(s, 'name', 'referrer')],
  'html-scan helpers': (s) => [
    removeComments(s), stripTags(s), tagList(s), tagsStartingWith(s, /<meta/gi),
    elementBlocks(s, ['nav', 'header', 'footer'], { openTag: false }), elementBlocks(s, ['script', 'style']),
    matchByGroup(s, /<script\b/gi, /<script\b[^>]*\bsrc=["']([^"']+)["']/i),
  ],
};

describe('ReDoS: linear time on hostile 2 MB inputs', () => {
  for (const [fname, fn] of Object.entries(FUNCTIONS)) {
    it(fname, () => {
      const slow: string[] = [];
      for (const [iname, input] of Object.entries(INPUTS)) {
        const ms = cpuMs(() => fn(input));
        if (ms > LIMIT_MS) slow.push(`${iname}: ${Math.round(ms)} ms`);
      }
      expect(slow).toEqual([]);
    }, 60_000);
  }
});

describe('html-scan matches the regexes it replaces', () => {
  const samples = [
    '<!-- a --><p>x</p><!-- b',
    '<a href="/x">A <b>bold</b></a><a>unclosed',
    '<SCRIPT type="x">a<b</script>tail<script>never closed',
    '<nav><a href="/n">n</a></nav><header class=h>…</HEADER><footer>',
    '<<>><a <b>> <>',
  ];
  it('removeComments / stripTags / tagList', () => {
    for (const s of samples) {
      expect(removeComments(s)).toBe(s.replace(/<!--[\s\S]*?-->/g, ' '));
      expect(stripTags(s)).toBe(s.replace(/<[^>]+>/g, ' '));
      expect(tagList(s)).toEqual(s.match(/<[a-z][^>]*>/gi) ?? []);
    }
  });
  it('elementBlocks', () => {
    for (const s of samples) {
      const re = [...s.matchAll(/<(script|nav|header|a)\b[^>]*>[\s\S]*?<\/\1>/gi)].map((m) => [m.index, m.index! + m[0].length]);
      expect(elementBlocks(s, ['script', 'nav', 'header', 'a']).map((b) => [b.start, b.end])).toEqual(re);
      const loose = [...s.matchAll(/<(nav|header|footer)\b[\s\S]*?<\/\1>/gi)].map((m) => [m.index, m.index! + m[0].length]);
      expect(elementBlocks(s, ['nav', 'header', 'footer'], { openTag: false }).map((b) => [b.start, b.end])).toEqual(loose);
    }
  });
  it('matchByGroup', () => {
    const s = '<script src="a.js"></script><script x <script src=\'b.js\'><script>inline</script><script src="c.js"';
    expect(matchByGroup(s, /<script\b/gi, /<script\b[^>]*\bsrc=["']([^"']+)["']/i).map((m) => m[1]))
      .toEqual([...s.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)].map((m) => m[1]));
  });
  it('capHtml only cuts huge inputs', () => {
    expect(capHtml('abc')).toBe('abc');
    expect(capHtml('x'.repeat(10), 4)).toBe('xxxx');
  });
});

describe('security page scanners match the old regexes', () => {
  const page = `<meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src https:">
    <script src="https://cdn.x/a.js" integrity="sha"></script><script>var a=1</script><script src='http://insecure/b.js'></script>
    <img src="http://insecure/i.png"><link rel="stylesheet" href="http://insecure/s.css">`;
  it('metaContent', () => {
    expect(metaContent(page, 'name', 'referrer')).toBe('no-referrer');
    expect(metaContent(page, 'http-equiv', 'content-security-policy')).toBe('default-src https:');
  });
  it('script and embed scanners', () => {
    expect(scriptSrcs(page)).toEqual(['https://cdn.x/a.js', 'http://insecure/b.js']);
    expect(scriptTagsWithSrc(page).map((x) => x[1])).toEqual(['https://cdn.x/a.js', 'http://insecure/b.js']);
    expect(inlineScriptBodies(page)).toEqual(['var a=1']);
    expect(insecureEmbeds(page)).toEqual([['script', 'http://insecure/b.js'], ['img', 'http://insecure/i.png']]);
    expect(linkTags(page)).toEqual(['<link rel="stylesheet" href="http://insecure/s.css">']);
  });
});

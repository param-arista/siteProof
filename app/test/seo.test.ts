import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  allTypes, checkProductSchema, duplicateGroups, extractSeo, headingSkips, langMatchesText, lengthIssue,
  linkHeaderCanonical, sameUrl, saysNoindex, textSimilarity, titleSimilarity, urlHygiene, validLangCode,
} from '../src/checks/lib/seo-parse.js';
import { blocksWholeSite, parseRobots, parseSitemap, spreadSample, xmlBalanced } from '../src/checks/lib/seo-robots.js';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/site/${name}`, import.meta.url), 'utf8');

describe('extractSeo', () => {
  it('reads the good fixture', () => {
    const s = extractSeo(fixture('seo-good.html'), 'http://127.0.0.1:4320/seo-good.html');
    expect(s.title).toBe('Good SEO page with a sensible title — Fixture Co');
    expect(lengthIssue(s.title, 30, 60)).toBe('ok');
    expect(lengthIssue(s.description, 70, 160)).toBe('ok');
    expect(s.h1).toEqual(['Good SEO page']);
    expect(headingSkips(s.headings.map((h) => h.level))).toEqual([]);
    expect(s.canonicals).toEqual(['http://127.0.0.1:4320/seo-good.html']);
    expect(s.og['og:image']).toContain('perf-hero.png');
    expect(s.lang).toBe('en');
    expect(s.icons[0]).toEqual({ rel: 'icon', href: '/perf-hero.png' });
    expect(allTypes(s.jsonLd)).toContain('BreadcrumbList');
    expect(s.images.filter((i) => !i.tiny && i.alt === null)).toHaveLength(0);
  });

  it('finds the problems in the bad fixture', () => {
    const s = extractSeo(fixture('seo-bad.html'), 'http://127.0.0.1:4320/seo-bad.html');
    expect(lengthIssue(s.title, 30, 60)).toBe('short');
    expect(s.description).toBeNull();
    expect(s.h1).toHaveLength(2);
    expect(headingSkips(s.headings.map((h) => h.level))).toEqual([{ from: 2, to: 4, index: 3 }]);
    expect(s.canonicals).toEqual(['/seo-missing-target.html']);
    expect(s.metaRobots.some(saysNoindex)).toBe(true);
    expect(s.lang).toBeNull();
    expect(s.jsonLd[0].ok).toBe(false);
    expect(s.images.filter((i) => i.alt === null)).toHaveLength(1);
  });

  it('reads hreflang alternates and ignores scripts in main text', () => {
    const s = extractSeo(fixture('seo-hreflang-en.html'), 'http://127.0.0.1:4320/seo-hreflang-en.html');
    expect(s.hreflang.map((h) => h.lang)).toEqual(['en', 'de', 'en-UK']);
    const t = extractSeo('<html><body><nav>Menu</nav><main><p>Hello</p><p>world</p><script>var x=1</script></main></body></html>', 'http://x/');
    expect(t.mainText).toBe('Hello world');
    expect(t.wordCount).toBe(2);
  });

  it('treats role=presentation and 1×1 pixels as decorative', () => {
    const s = extractSeo('<html><body><img src="a.png" role="presentation"><img src="p.gif" width="1" height="1"><img src="b.png"></body></html>', 'http://x/');
    expect(s.images.map((i) => i.decorative || i.tiny)).toEqual([true, true, false]);
  });
});

describe('length and duplicates', () => {
  it('classifies lengths', () => {
    expect(lengthIssue(null, 30, 60)).toBe('missing');
    expect(lengthIssue('  ', 30, 60)).toBe('empty');
    expect(lengthIssue('x'.repeat(61), 30, 60)).toBe('long');
  });
  it('groups duplicate titles case-insensitively', () => {
    const g = duplicateGroups([
      { url: 'a', text: 'Home | Shop' }, { url: 'b', text: 'home |  shop' }, { url: 'c', text: 'Other' }, { url: 'd', text: null },
    ]);
    expect(g).toHaveLength(1);
    expect(g[0].urls).toEqual(['a', 'b']);
  });
});

describe('robots directives', () => {
  it('detects noindex in meta and X-Robots-Tag forms', () => {
    expect(saysNoindex('noindex, follow')).toBe(true);
    expect(saysNoindex('none')).toBe(true);
    expect(saysNoindex('index, follow')).toBe(false);
    expect(saysNoindex('googlebot: noindex')).toBe(true);
    expect(saysNoindex('otherbot: noindex')).toBe(false);
    expect(saysNoindex('otherbot: noindex, googlebot: nofollow')).toBe(false);
    expect(saysNoindex('max-image-preview:large')).toBe(false);
    expect(saysNoindex(undefined)).toBe(false);
  });
  it('reads a canonical from a Link header', () => {
    expect(linkHeaderCanonical('<https://x.com/a>; rel="preload", <https://x.com/b>; rel="canonical"')).toBe('https://x.com/b');
    expect(linkHeaderCanonical('<https://x.com/a>; rel=preload')).toBeNull();
  });
});

describe('robots.txt', () => {
  it('parses the fixture: no full block, sitemap listed', () => {
    const r = parseRobots(fixture('robots.txt'));
    expect(r.sitemaps).toEqual(['http://127.0.0.1:4320/sitemap.xml']);
    expect(blocksWholeSite(r)).toBe(false);
  });
  it('flags Disallow: / for everyone', () => {
    expect(blocksWholeSite(parseRobots('User-agent: *\nDisallow: /\n'))).toBe(true);
    expect(blocksWholeSite(parseRobots('User-agent: *\nDisallow: /   # everything\n'))).toBe(true);
    expect(blocksWholeSite(parseRobots('User-agent: *\nDisallow: /admin\n'))).toBe(false);
    expect(blocksWholeSite(parseRobots('User-agent: *\nDisallow:\n'))).toBe(false);
  });
  it('lets a Googlebot group override *', () => {
    expect(blocksWholeSite(parseRobots('User-agent: *\nDisallow: /\n\nUser-agent: Googlebot\nAllow: /\n'))).toBe(false);
    expect(blocksWholeSite(parseRobots('User-agent: Googlebot\nUser-agent: Bingbot\nDisallow: /\n\nUser-agent: *\nAllow: /\n'))).toBe(true);
  });
});

describe('sitemap', () => {
  it('parses the fixture urlset', () => {
    const s = parseSitemap(fixture('sitemap.xml'));
    expect(s.kind).toBe('urlset');
    expect(s.locs[0]).toBe('http://127.0.0.1:4320/');
    expect(s.locs.length).toBeGreaterThan(5);
  });
  it('parses an index and decodes entities', () => {
    const s = parseSitemap('<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>https://x.com/a.xml?x=1&amp;y=2</loc></sitemap></sitemapindex>');
    expect(s).toEqual({ kind: 'index', locs: ['https://x.com/a.xml?x=1&y=2'] });
  });
  it('ignores image:loc inside url entries', () => {
    const s = parseSitemap('<urlset><url><loc>https://x.com/p</loc><image:image><image:loc>https://cdn/x.jpg</image:loc></image:image></url></urlset>');
    expect(s.locs).toEqual(['https://x.com/p']);
  });
  it('rejects broken XML and HTML', () => {
    expect(parseSitemap('<urlset><url><loc>x</loc></urlset>').kind).toBe('invalid');
    expect(parseSitemap('<!doctype html><html></html>').error).toMatch(/HTML/);
    expect(parseSitemap('<rss></rss>').error).toMatch(/root element/);
    expect(xmlBalanced('<a><b/></a>')).toBeNull();
  });
  it('samples evenly', () => {
    expect(spreadSample([1, 2, 3], 5)).toEqual([1, 2, 3]);
    expect(spreadSample(Array.from({ length: 100 }, (_, i) => i), 4)).toEqual([0, 25, 50, 75]);
  });
});

describe('language codes', () => {
  it('accepts valid codes and rejects common mistakes', () => {
    for (const c of ['en', 'en-GB', 'de-AT', 'zh-Hant-TW', 'es-419', 'pt-br']) expect(validLangCode(c), c).toBe(true);
    for (const c of ['en-UK', 'english', 'xx', 'en_GB', '']) expect(validLangCode(c), c).toBe(false);
    expect(validLangCode('x-default')).toBe(false);
    expect(validLangCode('x-default', true)).toBe(true);
  });
  it('matches lang to the script of the text', () => {
    const russian = 'Это пример текста на русском языке, достаточно длинный для проверки письменности страницы.';
    expect(langMatchesText('en', russian)).toBe(false);
    expect(langMatchesText('ru', russian)).toBe(true);
    expect(langMatchesText('de', 'Dies ist ein deutscher Beispieltext, lang genug, um die Schrift zu erkennen.')).toBe(true);
    expect(langMatchesText('en', 'short')).toBeNull();
  });
});

describe('structured data', () => {
  it('flattens @graph and type arrays', () => {
    const s = extractSeo(`<html><head><script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":["Organization","Brand"]},{"@type":"WebSite","publisher":{"@type":"Person"}}]}</script></head></html>`, 'http://x/');
    expect(allTypes(s.jsonLd).sort()).toEqual(['Brand', 'Organization', 'Person', 'WebSite']);
  });
  it('checks Product offers fields', () => {
    const p = extractSeo(fixture('seo-product.html'), 'http://x/');
    expect(checkProductSchema(p)).toMatchObject({ found: true, missing: ['availability'] });
    const ok = extractSeo('<script type="application/ld+json">{"@type":"Product","offers":[{"@type":"AggregateOffer","lowPrice":1,"priceCurrency":"USD","availability":"https://schema.org/InStock"}],"aggregateRating":{"ratingValue":4}}</script>', 'http://x/');
    expect(checkProductSchema(ok)).toMatchObject({ found: true, missing: [], hasRating: true });
    expect(checkProductSchema(extractSeo('<p>no schema</p>', 'http://x/')).found).toBe(false);
  });
  it('falls back to microdata', () => {
    const html = '<div itemscope itemtype="https://schema.org/Product"><div itemprop="offers" itemscope itemtype="https://schema.org/Offer"><span itemprop="price">5</span><meta itemprop="priceCurrency" content="EUR"></div></div>';
    const r = checkProductSchema(extractSeo(html, 'http://x/'), html);
    expect(r).toMatchObject({ found: true, source: 'microdata', missing: ['availability'] });
  });
});

describe('urls and similarity', () => {
  it('compares URLs ignoring trailing slash and hash', () => {
    expect(sameUrl('https://x.com/a/', 'https://x.com/a#top')).toBe(true);
    expect(sameUrl('https://x.com/a?x=1', 'https://x.com/a')).toBe(false);
  });
  it('flags messy URLs', () => {
    expect(urlHygiene('https://x.com/Some_Page')).toEqual(['capital letters in the path', 'underscores instead of hyphens']);
    expect(urlHygiene('https://x.com/p?PHPSESSID=abc')).toContain('session ID in the address');
    expect(urlHygiene('https://x.com/clean-page')).toEqual([]);
  });
  it('scores near-duplicate titles and bodies', () => {
    expect(titleSimilarity('Red running shoes | Shop', 'Red running shoes | Shop')).toBe(1);
    expect(titleSimilarity('Red shoes | Shop', 'Blue hats | Shop')).toBe(0);
    const body = 'one two three four five six seven eight nine ten eleven twelve';
    expect(textSimilarity(body, body)).toBe(1);
    expect(textSimilarity(body, 'completely different words that share nothing at all here')).toBe(0);
  });
});

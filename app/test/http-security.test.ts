import { describe, expect, it } from 'vitest';
import {
  cacheLifetime, clickjackingVerdict, cookieProblems, corsVerdict, hstsMaxAge, isFirstParty, isHttpsUpgrade, isLongCache,
  looksLikeBaseline, median, parseSetCookie, siteKey, toggleTrailingSlash, ttfbVerdict, versionDisclosures, wwwTwin,
} from '../src/checks/lib/http-rules.js';
import { assessLibrary, compareVersions, libraryFromUrl, librariesFromText, unversionedLibraryHint } from '../src/checks/lib/security-libs.js';
import { envKeyNames, findDebugOutput, joomlaVersion, markers } from '../src/checks/lib/security-exposed.js';
import { isStrongSpam, scanSpam } from '../src/checks/lib/security-spam.js';
import { looksLikeInterception } from '../src/checks/lib/security-tls.js';
import { mapLimit } from '../src/checks/lib/http-util.js';

describe('http rules', () => {
  it('finds the www twin only for apex-style hosts', () => {
    expect(wwwTwin('example.com')).toBe('www.example.com');
    expect(wwwTwin('www.example.com')).toBe('example.com');
    expect(wwwTwin('shop.co.uk')).toBe('www.shop.co.uk');
    expect(wwwTwin('shop.example.com')).toBeNull();
    expect(wwwTwin('siteproof-weld-kappa.vercel.app')).toBeNull();
    expect(wwwTwin('127.0.0.1:4320')).toBeNull();
  });

  it('applies the TTFB thresholds', () => {
    expect(ttfbVerdict(300)).toBe('pass');
    expect(ttfbVerdict(800)).toBe('warn');
    expect(ttfbVerdict(1800)).toBe('warn');
    expect(ttfbVerdict(1801)).toBe('fail');
    expect(median([900, 100, 300])).toBe(300);
  });

  it('spots catch-all pages that copy the not-found baseline', () => {
    const base = { status: 200, length: 1000, title: 'Shop', finalUrl: 'https://x.com/' };
    expect(looksLikeBaseline({ status: 404, body: '' }, base)).toBe(true);
    expect(looksLikeBaseline({ status: 200, body: '<title>Shop</title>' + 'a'.repeat(980) }, base)).toBe(true);
    expect(looksLikeBaseline({ status: 200, body: 'ref: refs/heads/main\n' }, base)).toBe(false);
    expect(looksLikeBaseline({ status: 200, body: 'anything' }, { status: 404, length: 10, title: 'Not found' })).toBe(false);
  });

  it('reads cache lifetimes', () => {
    expect(cacheLifetime({ 'cache-control': 'public, max-age=31536000, immutable' })).toEqual({ seconds: 31536000, immutable: true });
    expect(cacheLifetime({ 'cache-control': 'no-cache' }).seconds).toBe(0);
    expect(isLongCache({ 'cache-control': 'max-age=3600' })).toBe(false);
    const now = Date.parse('2026-01-01T00:00:00Z');
    expect(isLongCache({ expires: 'Mon, 01 Jun 2026 00:00:00 GMT' }, now)).toBe(true);
    expect(cacheLifetime({}).seconds).toBeNull();
  });

  it('parses HSTS and clickjacking headers', () => {
    expect(hstsMaxAge('max-age=63072000; includeSubDomains; preload')).toBe(63072000);
    expect(hstsMaxAge(undefined)).toBeNull();
    expect(clickjackingVerdict({ 'x-frame-options': 'SAMEORIGIN' }).verdict).toBe('pass');
    expect(clickjackingVerdict({ 'content-security-policy': "default-src 'self'; frame-ancestors 'none'" }).verdict).toBe('pass');
    expect(clickjackingVerdict({ 'content-security-policy': 'frame-ancestors *' }).verdict).toBe('fail');
    expect(clickjackingVerdict({ 'x-frame-options': 'ALLOW-FROM https://a.com' }).verdict).toBe('warn');
    expect(clickjackingVerdict({}).verdict).toBe('fail');
  });

  it('flags version numbers in server headers only', () => {
    expect(versionDisclosures({ server: 'nginx/1.18.0', 'x-powered-by': 'PHP/8.1.2' })).toHaveLength(2);
    expect(versionDisclosures({ server: 'cloudflare', 'x-powered-by': 'Next.js' })).toHaveLength(0);
    expect(versionDisclosures({ 'x-aspnet-version': '4.0.30319' })).toHaveLength(1);
  });

  it('parses cookie flags without keeping values', () => {
    const c = parseSetCookie('PHPSESSID=abc123secret; path=/; HttpOnly');
    expect(c).toEqual({ name: 'PHPSESSID', secure: false, httpOnly: true, sameSite: null, session: true });
    expect(JSON.stringify(c)).not.toContain('abc123secret');
    expect(cookieProblems(c, true)).toEqual(['Secure', 'SameSite']);
    expect(parseSetCookie('_ga=GA1.1; Path=/').session).toBe(false);
    const ok = parseSetCookie('session=x; Secure; HttpOnly; SameSite=Lax');
    expect(cookieProblems(ok, true)).toEqual([]);
    expect(cookieProblems(parseSetCookie('csrftoken=x; Secure; SameSite=Lax'), true)).toEqual([]);
  });

  it('judges CORS responses', () => {
    expect(corsVerdict({}, 'https://example.org').verdict).toBe('pass');
    expect(corsVerdict({ 'access-control-allow-origin': '*' }, 'https://example.org').verdict).toBe('pass');
    expect(corsVerdict({ 'access-control-allow-origin': '*', 'access-control-allow-credentials': 'true' }, 'https://example.org').verdict).toBe('fail');
    expect(corsVerdict({ 'access-control-allow-origin': 'https://example.org', 'access-control-allow-credentials': 'true' }, 'https://example.org').verdict).toBe('fail');
    expect(corsVerdict({ 'access-control-allow-origin': 'https://example.org' }, 'https://example.org').verdict).toBe('warn');
  });

  it('groups first-party hosts', () => {
    expect(siteKey('cdn.example.co.uk')).toBe('example.co.uk');
    expect(siteKey('a.vercel.app')).toBe('a.vercel.app');
    expect(isFirstParty('https://cdn.example.com/x.js', 'www.example.com')).toBe(true);
    expect(isFirstParty('https://b.vercel.app/x.js', 'a.vercel.app')).toBe(false);
    expect(isFirstParty('https://www.googletagmanager.com/gtm.js', 'example.com')).toBe(false);
  });

  it('toggles trailing slashes and recognises https upgrades', () => {
    expect(toggleTrailingSlash('https://x.com/about')).toBe('https://x.com/about/');
    expect(toggleTrailingSlash('https://x.com/about/?a=1')).toBe('https://x.com/about?a=1');
    expect(toggleTrailingSlash('https://x.com/')).toBeNull();
    expect(toggleTrailingSlash('https://x.com/about.html')).toBeNull();
    expect(isHttpsUpgrade('https://www.x.com/', 'http://x.com/')).toBe(true);
    expect(isHttpsUpgrade('/login', 'http://x.com/')).toBe(false);
    expect(isHttpsUpgrade('https://evil.com/', 'http://x.com/')).toBe(false);
  });

  it('limits concurrency and keeps order', async () => {
    let active = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5], 2, async (n) => {
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10]);
    expect(peak).toBe(2);
  });
});

describe('outdated libraries', () => {
  it('compares versions', () => {
    expect(compareVersions('3.4.1', '3.5.0')).toBe(-1);
    expect(compareVersions('3.5', '3.5.0')).toBe(0);
    expect(compareVersions('1.12.4', '1.9.0')).toBe(1);
  });

  it('reads versions from script URLs', () => {
    expect(libraryFromUrl('https://code.jquery.com/jquery-1.12.4.min.js')).toMatchObject({ id: 'jquery', version: '1.12.4' });
    expect(libraryFromUrl('https://cdnjs.cloudflare.com/ajax/libs/jquery/3.4.1/jquery.min.js')).toMatchObject({ id: 'jquery', version: '3.4.1' });
    expect(libraryFromUrl('https://x.com/wp-includes/js/jquery/jquery.min.js?ver=3.7.1')).toMatchObject({ id: 'jquery', version: '3.7.1' });
    expect(libraryFromUrl('https://x.com/wp-includes/js/jquery/ui/jquery-ui.min.js?ver=1.13.2')).toMatchObject({ id: 'jquery-ui', version: '1.13.2' });
    expect(libraryFromUrl('https://cdn.jsdelivr.net/npm/bootstrap@4.3.1/dist/js/bootstrap.min.js')).toMatchObject({ id: 'bootstrap', version: '4.3.1' });
    expect(libraryFromUrl('https://x.com/jquery-migrate.min.js?ver=3.4.1')).toBeNull();
    expect(unversionedLibraryHint('https://x.com/js/jquery.min.js')).toBe('jquery');
    expect(unversionedLibraryHint('https://x.com/js/app.js')).toBeNull();
  });

  it('reads banners', () => {
    expect(librariesFromText('/*! jQuery v3.3.1 | (c) JS Foundation */', 'x')[0]).toMatchObject({ id: 'jquery', version: '3.3.1' });
    expect(librariesFromText('/*!\n * Bootstrap v3.3.7 (http://getbootstrap.com)', 'x')[0]).toMatchObject({ id: 'bootstrap', version: '3.3.7' });
    expect(librariesFromText('/** @license AngularJS v1.6.9', 'x')[0]).toMatchObject({ id: 'angularjs', version: '1.6.9' });
  });

  it('maps versions to CVEs', () => {
    const old = assessLibrary({ id: 'jquery', name: 'jQuery', version: '1.12.4', source: 'x' });
    expect(old.cves).toEqual(expect.arrayContaining(['CVE-2015-9251', 'CVE-2019-11358', 'CVE-2020-11022']));
    expect(old.cves).not.toContain('CVE-2012-6708');
    expect(assessLibrary({ id: 'jquery', name: 'jQuery', version: '3.7.1', source: 'x' }).cves).toEqual([]);
    expect(assessLibrary({ id: 'lodash', name: 'Lodash', version: '4.17.21', source: 'x' }).cves).toEqual([]);
    expect(assessLibrary({ id: 'vue', name: 'Vue', version: '2.7.16', source: 'x' }).eol).toMatch(/end of life/);
    expect(assessLibrary({ id: 'vue', name: 'Vue', version: '3.4.0', source: 'x' }).cves).toEqual([]);
  });
});

describe('exposed file markers', () => {
  it('recognises real files and ignores HTML pages', () => {
    expect(markers.gitHead('ref: refs/heads/main\n')).toBe(true);
    expect(markers.gitHead('<html>')).toBe(false);
    expect(markers.env('APP_NAME=Shop\nDB_PASSWORD=hunter2\n', { 'content-type': 'text/plain' })).toBe(true);
    expect(markers.env('<!doctype html><p>A=B</p>\nC=D', { 'content-type': 'text/html' })).toBe(false);
    expect(markers.sql('-- MySQL dump 10.13\nCREATE TABLE `users`', {})).toBe(true);
    expect(markers.dirListing('<html><head><title>Index of /uploads</title>')).toBe(true);
    expect(markers.zip('PK\u0003\u0004rest')).toBe(true);
    expect(markers.dsStore('\u0000\u0000\u0000\u0001Bud1')).toBe(true);
    expect(markers.phpLog('[01-Jan-2026] PHP Warning:  foo', {})).toBe(true);
    expect(markers.magentoEnv("<?php\nreturn ['backend' => ['frontName' => 'x'], 'crypt' => []];", {})).toBe(true);
    expect(markers.joomlaManifest('<extension type="file"><name>files_joomla</name><version>4.4.1</version>')).toBe(true);
  });

  it('returns key names, never values', () => {
    const names = envKeyNames('APP_KEY=base64:supersecret\n# comment\nexport DB_HOST=localhost\nlower=1');
    expect(names).toEqual(['APP_KEY', 'DB_HOST']);
    expect(names.join()).not.toContain('supersecret');
    expect(joomlaVersion('<version>4.4.1</version>')).toBe('4.4.1');
  });

  it('finds debug output', () => {
    expect(findDebugOutput('<b>Warning</b>:  include(x.php): failed to open stream')?.name).toBe('PHP error');
    expect(findDebugOutput('Traceback (most recent call last):\n  File "app.py"')?.name).toBe('Python traceback');
    expect(findDebugOutput('<title>phpinfo()</title>')?.name).toBe('phpinfo() page');
    expect(findDebugOutput('<p>We had a warning: please read the stack trace article.</p>')).toBeNull();
  });
});

describe('spam scan', () => {
  it('flags hidden spam links', () => {
    const html = '<html lang="en"><body><p>Welcome</p><div style="display:none"><a href="https://spam.example/x">cheap viagra</a></div></body></html>';
    const f = scanSpam(html, 'shop.com');
    expect(f.hiddenLinks).toHaveLength(1);
    expect(f.hiddenSpam).toContain('viagra');
    expect(isStrongSpam(f)).toBe(true);
  });

  it('flags the Japanese keyword hack only on non-Japanese pages', () => {
    const jp = '<p>ブランドコピー 激安 通販</p>';
    expect(scanSpam(`<html lang="en"><body>${jp}</body></html>`, 'x.com').japaneseHack).toBe(true);
    expect(scanSpam(`<html lang="ja"><body>${jp}</body></html>`, 'x.com').japaneseHack).toBe(false);
  });

  it('leaves clean pages alone', () => {
    const f = scanSpam('<html lang="en"><body><a href="/about">About</a><a href="https://facebook.com/x">FB</a></body></html>', 'x.com');
    expect(f.keywords).toEqual([]);
    expect(f.hiddenLinks).toEqual([]);
    expect(isStrongSpam(f)).toBe(false);
  });
});

describe('TLS interception', () => {
  it('tells public CAs from inspection proxies', () => {
    expect(looksLikeInterception("CN=R11, O=Let's Encrypt", 'CN=ISRG Root X1')).toBe(false);
    expect(looksLikeInterception('CN=WE1, O=Google Trust Services')).toBe(false);
    expect(looksLikeInterception('CN=Zscaler Intermediate Root CA, O=Zscaler Inc.')).toBe(true);
    expect(looksLikeInterception('CN=Acme Corp Inspection CA')).toBe(true);
  });
});

describe('bot challenge pages', () => {
  it('recognises shields', async () => {
    const { botChallenge } = await import('../src/checks/lib/http-rules.js');
    expect(botChallenge({ status: 403, headers: {}, body: '<title>Vercel Security Checkpoint</title>' })).toBe('Vercel Security Checkpoint');
    expect(botChallenge({ status: 403, headers: { 'cf-mitigated': 'challenge' }, body: '' })).toBe('Cloudflare');
    expect(botChallenge({ status: 503, headers: {}, body: '<title>Just a moment...</title>' })).toBe('Cloudflare');
    expect(botChallenge({ status: 200, headers: {}, body: '<title>Home</title>' })).toBeNull();
  });
});

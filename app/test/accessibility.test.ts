import { describe, expect, it } from 'vitest';
import {
  checkForRule, contrastRatio, detectOverlays, findTrap, focusIndicator, groupViolations, isVagueLinkText,
  obscuredVerdict, parseColor, reflowVerdict, ruleApplied, selectAxeRules, statusForGroups, summarizeAriaSnapshot,
  uniqueStops, viewportBlocksZoom, type AxePageResult, type FocusStyle,
} from '../src/checks/lib/a11y-rules.js';
import { audibleAutoplay, consistentHelp, staticFacts } from '../src/checks/lib/a11y-static.js';

const base: FocusStyle = {
  outlineStyle: 'none', outlineWidth: '0px', outlineColor: 'rgb(0, 0, 0)', boxShadow: 'none',
  borderColor: 'rgb(0, 0, 0) rgb(0, 0, 0) rgb(0, 0, 0) rgb(0, 0, 0)', borderWidth: '0px 0px 0px 0px',
  backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(34, 34, 34)', textDecoration: 'none', pseudo: 'a', transform: 'none', opacity: '1',
};

describe('colour maths', () => {
  it('parses computed colours', () => {
    expect(parseColor('rgb(10, 20, 30)')).toEqual({ r: 10, g: 20, b: 30, a: 1 });
    expect(parseColor('rgba(10, 20, 30, 0.5)')?.a).toBe(0.5);
    expect(parseColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(parseColor('oklch(0.5 0.1 200)')).toBeNull();
  });
  it('computes WCAG contrast', () => {
    expect(contrastRatio(parseColor('#000')!, parseColor('#fff')!)).toBe(21);
    expect(contrastRatio(parseColor('#777')!, parseColor('#fff')!)).toBeCloseTo(4.48, 1);
  });
});

describe('focus indicator', () => {
  it('none when nothing changes', () => {
    expect(focusIndicator(base, { ...base }, 'rgb(255, 255, 255)').verdict).toBe('none');
  });
  it('ok for a dark outline on white', () => {
    expect(focusIndicator(base, { ...base, outlineStyle: 'solid', outlineWidth: '3px', outlineColor: 'rgb(29, 78, 216)' }, 'rgb(255, 255, 255)').verdict).toBe('ok');
  });
  it('weak for a pale outline on white', () => {
    expect(focusIndicator(base, { ...base, outlineStyle: 'solid', outlineWidth: '2px', outlineColor: 'rgb(230, 230, 230)' }, 'rgb(255, 255, 255)').verdict).toBe('weak');
  });
  it('ok for an underline appearing', () => {
    expect(focusIndicator(base, { ...base, textDecoration: 'underline' }, 'rgb(255, 255, 255)').verdict).toBe('ok');
  });
  it('weak for a faint background tint', () => {
    expect(focusIndicator(base, { ...base, backgroundColor: 'rgb(245, 245, 245)' }, 'rgb(255, 255, 255)').verdict).toBe('weak');
  });
  it('none for a transparent outline', () => {
    expect(focusIndicator(base, { ...base, outlineStyle: 'solid', outlineWidth: '2px', outlineColor: 'rgba(0, 0, 0, 0)' }, 'rgb(255,255,255)').verdict).toBe('none');
  });
});

describe('axe mapping and grouping', () => {
  it('maps rules to checks', () => {
    expect(checkForRule('color-contrast')).toBe('A11Y-02');
    expect(checkForRule('image-alt')).toBe('A11Y-03');
    expect(checkForRule('landmark-one-main')).toBe('A11Y-05');
    expect(checkForRule('aria-valid-attr-value')).toBe('A11Y-10');
    expect(checkForRule('frame-title')).toBe('A11Y-25');
    expect(checkForRule('heading-order')).toBeUndefined();
  });
  it('selects WCAG + best-practice rules and chosen experimental ones', () => {
    const ids = selectAxeRules([
      { ruleId: 'a', tags: ['wcag2a'] }, { ruleId: 'b', tags: ['best-practice'] }, { ruleId: 'c', tags: ['wcag2aaa'] },
      { ruleId: 'd', tags: ['experimental', 'wcag2a'] }, { ruleId: 'css-orientation-lock', tags: ['experimental', 'wcag21aa'] },
    ]);
    expect(ids).toEqual(['a', 'b', 'css-orientation-lock']);
  });
  const page = (url: string, impact: 'serious' | 'minor', id = 'color-contrast'): AxePageResult => ({
    url, passes: ['image-alt'], inapplicable: [], incomplete: [],
    violations: [{ id, impact, tags: ['wcag2aa'], help: 'h', helpUrl: 'u', nodeCount: 2, nodes: [{ target: ['p'], html: '<p>', summary: 's' }] }],
  });
  it('groups across pages', () => {
    const g = groupViolations([page('/a', 'minor'), page('/b', 'serious'), page('/b', 'minor', 'region')]);
    expect(g[0].id).toBe('color-contrast');
    expect(g[0].pages).toEqual(['/a', '/b']);
    expect(g[0].nodeCount).toBe(4);
    expect(g[0].impact).toBe('serious');
    expect(statusForGroups(g)).toBe('fail');
    expect(statusForGroups(g.filter((x) => x.id === 'region'))).toBe('warn');
    expect(statusForGroups([])).toBe('pass');
  });
  it('knows when a rule applied', () => {
    expect(ruleApplied([page('/a', 'minor')], ['image-alt'])).toBe(true);
    expect(ruleApplied([page('/a', 'minor')], ['label'])).toBe(false);
  });
});

describe('small verdicts', () => {
  it('viewport zoom blocking', () => {
    expect(viewportBlocksZoom('width=device-width, initial-scale=1')).toBeNull();
    expect(viewportBlocksZoom('width=device-width, user-scalable=no')).toBe('user-scalable=no');
    expect(viewportBlocksZoom('width=device-width, maximum-scale=1.0')).toBe('maximum-scale=1.0');
    expect(viewportBlocksZoom('width=device-width, maximum-scale=5')).toBeNull();
  });
  it('vague link text', () => {
    expect(isVagueLinkText('Read more')).toBe(true);
    expect(isVagueLinkText('Click here!')).toBe(true);
    expect(isVagueLinkText('Read more »')).toBe(true);
    expect(isVagueLinkText('Read more about returns')).toBe(false);
  });
  it('obscured focus', () => {
    expect(obscuredVerdict(0, 9)).toBe('clear');
    expect(obscuredVerdict(9, 9)).toBe('hidden');
    expect(obscuredVerdict(4, 9)).toBe('partly');
    expect(obscuredVerdict(1, 9)).toBe('clear');
  });
  it('reflow', () => {
    expect(reflowVerdict({ scrollWidth: 320, innerWidth: 320, cut: [] })).toBe('pass');
    expect(reflowVerdict({ scrollWidth: 900, innerWidth: 320, cut: [] })).toBe('fail');
    expect(reflowVerdict({ scrollWidth: 320, innerWidth: 320, cut: [{}] })).toBe('warn');
  });
  it('overlay vendors', () => {
    expect(detectOverlays(['https://cdn.userway.org/widget.js', 'https://x.com/a.js'])).toEqual(['UserWay']);
    expect(detectOverlays(['<script>window.acsbJS.init()</script>'])).toEqual(['accessiBe']);
    expect(detectOverlays(['https://example.com/app.js'])).toEqual([]);
  });
  it('tab stops and traps', () => {
    const s = (selector: string, tag = 'a') => ({ selector, tag });
    expect(uniqueStops([s('a'), s('b'), s('c'), s('a'), s('b')]).map((x) => x.selector)).toEqual(['a', 'b', 'c']);
    expect(findTrap([s('a'), s('b'), s('b'), s('b')])?.selector).toBe('b');
    expect(findTrap([s('a'), s('f', 'iframe'), s('f', 'iframe'), s('f', 'iframe')])).toBeNull();
  });
});

describe('aria snapshot summary', () => {
  it('counts headings, links and unnamed controls', () => {
    const text = [
      '- banner:', '  - navigation "Main":', '    - link "About":', '      - /url: /about', '    - link:', '      - /url: /x',
      '- main:', '  - heading "Shop" [level=1]', '  - heading "Deals" [level=2]', '  - button "Buy"', '  - button', '  - img',
      '  - img "Logo"', '  - textbox "Email"', '  - link: Plain text link',
    ].join('\n');
    const s = summarizeAriaSnapshot(text);
    expect(s.headings).toBe(2);
    expect(s.h1).toBe(1);
    expect(s.links).toBe(3);
    expect(s.unnamedLinks).toBe(1);
    expect(s.buttons).toBe(2);
    expect(s.unnamedButtons).toBe(1);
    expect(s.unnamedImages).toBe(1);
    expect(s.formFields).toBe(1);
    expect(s.landmarks).toEqual(expect.arrayContaining(['banner', 'navigation', 'main']));
  });
});

describe('static facts', () => {
  const html = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, user-scalable=no">
    <script src="https://cdn.userway.org/widget.js"></script><script src="https://www.google.com/recaptcha/api.js"></script></head><body>
    <header><nav><a href="/contact">Contact us</a></nav></header>
    <main><p><a href="/x">Read more</a> <a href="/guide.pdf">Guide</a></p>
      <table><tr><td>a</td><td>b</td></tr><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>
      <table><tr><th>h</th><th>i</th></tr><tr><td>1</td><td>2</td></tr><tr><td>1</td><td>2</td></tr></table>
      <input type="password" name="pw" autocomplete="off" onpaste="return false">
      <video src="v.mp4" autoplay></video><video src="w.mp4" autoplay muted controls><track kind="captions"></video>
      <iframe src="https://www.youtube.com/embed/abc?autoplay=1"></iframe>
      <div role="status"></div><span id="d">x</span><span id="d">y</span><div aria-labelledby="d"></div><i id="u"></i><i id="u"></i><marquee>hi</marquee><div class="swiper"><div class="swiper-slide"></div></div>
    </main><footer><a href="/accessibility">Accessibility</a></footer></body></html>`;
  const f = staticFacts(html, 'https://shop.test/');
  it('reads landmarks, viewport and links', () => {
    expect(f.landmarks).toEqual({ header: 1, nav: 1, main: 1, footer: 1 });
    expect(f.viewportBlock).toBe('user-scalable=no');
    expect(f.vagueLinks.map((l) => l.text)).toEqual(['Read more']);
    expect(f.pdfLinks[0].href).toBe('https://shop.test/guide.pdf');
    expect(f.statementLinks).toHaveLength(1);
    expect(f.helpLinks[0]).toMatchObject({ region: 'header', href: 'https://shop.test/contact' });
  });
  it('reads login, captcha, tables, media', () => {
    expect(f.passwordFields[0]).toMatchObject({ autocomplete: 'off', blocksPaste: true });
    expect(f.captchas).toEqual(['Google reCAPTCHA']);
    expect(f.tablesWithoutHeaders).toHaveLength(1);
    expect(f.liveRegions).toBe(1);
    expect(f.duplicateReferencedIds).toEqual(['d']);
    expect(f.marquee).toBe(1);
    expect(f.carousels).toBe(1);
    expect(f.mediaEmbeds).toHaveLength(3);
    expect(audibleAutoplay(f).map((m) => m.src)).toEqual(['https://shop.test/v.mp4', 'https://www.youtube.com/embed/abc?autoplay=1']);
  });
  it('consistent help', () => {
    const l = (region: 'header' | 'footer', href = 'https://s.test/contact') => ({ text: 'Contact', href, region, order: 1 });
    expect(consistentHelp([{ url: '/a', helpLinks: [l('footer')] }, { url: '/b', helpLinks: [l('footer')] }]).consistent).toBe(true);
    const mixed = consistentHelp([{ url: '/a', helpLinks: [l('footer')] }, { url: '/b', helpLinks: [l('footer')] }, { url: '/c', helpLinks: [l('header')] }]);
    expect(mixed.consistent).toBe(false);
    expect(mixed.differing).toEqual(['/c']);
    expect(consistentHelp([{ url: '/a', helpLinks: [] }]).pagesWithHelp).toBe(0);
    // a page with the link in both header and footer still counts as consistent with footer-only pages
    expect(consistentHelp([{ url: '/a', helpLinks: [l('header'), l('footer')] }, { url: '/b', helpLinks: [l('footer')] }]).consistent).toBe(true);
  });
});

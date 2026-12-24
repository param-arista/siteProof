import { describe, expect, it } from 'vitest';
import { decodePng, diffImages, encodePng, thumbSize, toGreyThumb, type RawImage } from '../src/checks/lib/devices-png.js';
import {
  MATRIX, baselineKey, browsersResult, coverageShare, engineOnlyErrors, fontResult, isSafeLink, judgeTapTargets, normalizeError,
  pickExtraPages, regressionResult, stickyResult, tapTargetsResult, type Combo, type ComboRun, type TapTarget,
} from '../src/checks/lib/devices-rules.js';
import { deflateSync } from 'node:zlib';

const combo = (key: string) => MATRIX.find((c) => c.key === key)! as Combo;

function run(key: string, extra: Partial<ComboRun> = {}): ComboRun {
  const c = combo(key);
  return {
    combo: c, page: 'https://x.test/', pageIndex: 0, loaded: true, status: 200, loadMs: 100, jsErrors: [], consoleErrors: [],
    overflowPx: 0, brokenImages: [], nav: { ok: true, detail: 'ok' }, cookieBanner: false,
    viewport: c.viewport ?? { width: 393, height: 659 }, screenshot: `${key}.jpg`, ...extra,
  };
}

const allRuns = (over: Record<string, Partial<ComboRun>> = {}) => MATRIX.map((c) => run(c.key, over[c.key]));

function solid(w: number, h: number, v: number, channels: 1 | 3 | 4 = 3): RawImage {
  const data = new Uint8Array(w * h * channels).fill(v);
  if (channels === 4) for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return { width: w, height: h, channels, data };
}

describe('PNG codec', () => {
  it('round-trips grey, RGB and RGBA', () => {
    for (const ch of [1, 3, 4] as const) {
      const img = solid(7, 5, 0, ch);
      for (let i = 0; i < img.data.length; i++) img.data[i] = (i * 37) % 256;
      const back = decodePng(encodePng(img));
      expect(back.width).toBe(7);
      expect(back.height).toBe(5);
      expect(back.channels).toBe(ch);
      expect(Array.from(back.data)).toEqual(Array.from(img.data));
    }
  });

  it('decodes every filter type (Sub, Up, Average, Paeth)', () => {
    // 2×3 RGB, rows with filters 1, 2, 3, then 4 on a 4th row
    const w = 2;
    const rows = [[10, 20, 30, 40, 50, 60], [11, 21, 31, 41, 51, 61], [5, 5, 5, 200, 200, 200], [9, 8, 7, 6, 5, 4]];
    const filters = [1, 2, 3, 4];
    const bpp = 3;
    const raw: number[] = [];
    rows.forEach((row, y) => {
      raw.push(filters[y]);
      row.forEach((v, x) => {
        const a = x >= bpp ? row[x - bpp] : 0;
        const b = y > 0 ? rows[y - 1][x] : 0;
        const c = x >= bpp && y > 0 ? rows[y - 1][x - bpp] : 0;
        let pred = 0;
        if (filters[y] === 1) pred = a;
        if (filters[y] === 2) pred = b;
        if (filters[y] === 3) pred = (a + b) >> 1;
        if (filters[y] === 4) { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
        raw.push((v - pred + 256) % 256);
      });
    });
    const base = encodePng({ width: w, height: rows.length, channels: 3, data: new Uint8Array(rows.flat()) });
    // swap the IDAT for our hand-filtered one
    const idatStart = base.indexOf(Buffer.from('IDAT')) - 4;
    const len = base.readUInt32BE(idatStart);
    const head = base.subarray(0, idatStart);
    const tail = base.subarray(idatStart + 12 + len);
    const body = deflateSync(Buffer.from(raw));
    const l = Buffer.alloc(4); l.writeUInt32BE(body.length);
    const png = Buffer.concat([head, l, Buffer.from('IDAT'), body, Buffer.alloc(4), tail]);
    expect(Array.from(decodePng(png).data)).toEqual(rows.flat());
  });

  it('rejects non-PNG input', () => {
    expect(() => decodePng(Buffer.from('hello world'))).toThrow();
  });
});

describe('image diff', () => {
  it('identical images differ by 0, opposite ones by 100%', () => {
    expect(diffImages(solid(200, 100, 128), solid(200, 100, 128)).changed).toBe(0);
    const d = diffImages(solid(200, 100, 0), solid(200, 100, 255));
    expect(d.changed).toBe(1);
    expect(d.mean).toBeCloseTo(1);
  });

  it('a changed block shows up in proportion; different sizes are resampled', () => {
    const a = solid(400, 200, 255);
    const b = solid(380, 190, 255);
    for (let y = 0; y < 95; y++) for (let x = 0; x < 190; x++) b.data.fill(0, (y * 380 + x) * 3, (y * 380 + x) * 3 + 3);
    const d = diffImages(a, b);
    expect(d.changed).toBeGreaterThan(0.2);
    expect(d.changed).toBeLessThan(0.3);
  });

  it('thumbnails keep the aspect ratio', () => {
    expect(thumbSize(1440, 900)).toEqual({ width: 64, height: 40 });
    const t = toGreyThumb(solid(1440, 900, 100), 64, 40);
    expect(t.channels).toBe(1);
    expect(t.data.every((v) => v === 100)).toBe(true);
  });
});

const tt = (selector: string, x: number, y: number, w: number, h: number, extra: Partial<TapTarget> = {}): TapTarget => ({ selector, text: selector, rect: { x, y, w, h }, important: false, inNav: false, ...extra });

describe('tap targets (RES-05)', () => {
  it('small but well-spaced targets pass (spacing exception)', () => {
    const j = judgeTapTargets([tt('a', 0, 0, 16, 16), tt('b', 100, 0, 16, 16)]);
    expect(j.small).toHaveLength(0);
  });

  it('small crowded targets fail; important controls under 48 px are noted', () => {
    const j = judgeTapTargets([tt('a', 0, 0, 14, 14), tt('b', 16, 0, 14, 14), tt('btn', 200, 0, 100, 30, { important: true })]);
    expect(j.small.map((t) => t.selector)).toEqual(['a', 'b']);
    expect(j.under48.map((t) => t.selector)).toEqual(['btn']);
  });

  it('overlapping targets are reported, nested ones are not', () => {
    const j = judgeTapTargets([tt('a', 0, 0, 50, 50), tt('b', 20, 20, 50, 50), tt('c', 200, 0, 60, 60), tt('d', 210, 10, 30, 30)]);
    expect(j.overlaps.map((o) => `${o.a.selector}${o.b.selector}`)).toEqual(['ab']);
  });

  it('crowded nav links fail the check', () => {
    const targets = [tt('nav a1', 0, 0, 14, 14, { inNav: true, important: true }), tt('nav a2', 16, 0, 14, 14, { inNav: true, important: true })];
    const r = tapTargetsResult([run('iphone15-safari', { targets })]);
    expect(r.status).toBe('fail');
    expect(r.message).toMatch(/Menu links/);
  });

  it('no phone run → blocked', () => {
    expect(tapTargetsResult([run('desktop1366-chrome')]).status).toBe('blocked');
  });
});

describe('font size (RES-06)', () => {
  const fonts = { bodyPx: 16, chars: 1000, smallChars: 100, tinyChars: 0, samples: [], inputs: [] };
  it('passes with mostly 16 px text', () => {
    expect(fontResult([run('iphone15-safari', { fonts })]).status).toBe('pass');
  });
  it('warns on tiny text and on iPhone-zooming inputs', () => {
    const r = fontResult([run('iphone15-safari', { fonts: { ...fonts, tinyChars: 400, inputs: [{ selector: 'input', px: 13 }] } })]);
    expect(r.status).toBe('warn');
    expect(r.message).toMatch(/12 px/);
    expect(r.message).toMatch(/zoom/);
  });
});

describe('cross-browser (RES-07)', () => {
  it('normalises error text', () => {
    expect(normalizeError('Error at https://a.test/x.js:12:4 "foo"')).toBe(normalizeError('Error at https://b.test/y.js:9:1 foo'));
  });

  it('finds errors that happen in one engine only', () => {
    const runs = allRuns({ 'phone-firefox': { jsErrors: ['null has no properties'] }, 'desktop1440-firefox': { jsErrors: ['null has no properties'] } });
    const e = engineOnlyErrors(runs);
    expect(e).toHaveLength(1);
    expect(e[0].engine).toBe('firefox');
  });

  it('the same uncaught error everywhere is not engine-only', () => {
    const runs = allRuns(Object.fromEntries(MATRIX.map((c) => [c.key, { jsErrors: ['boom'] }])));
    expect(engineOnlyErrors(runs)).toHaveLength(0);
  });

  it('all good → pass with a plain message', () => {
    const r = browsersResult(allRuns(), [], []);
    expect(r.status).toBe('pass');
    expect(r.message).toBe('Works in Chrome, Firefox and Safari on phone, tablet and desktop.');
    expect(r.evidence?.length).toBe(MATRIX.length);
  });

  it('menu broken on iPhone → fail naming the device', () => {
    const r = browsersResult(allRuns({ 'iphone15-safari': { nav: { ok: false, detail: "Tapping didn't open the menu" } } }), [], []);
    expect(r.status).toBe('fail');
    expect(r.message).toMatch(/menu doesn't work on iPhone 15 \(Safari\)/);
  });

  it('a page with no menu anywhere is not a menu failure; a menu missing only on phones is', () => {
    const missing = { ok: false, missing: true, detail: "Couldn't find a menu" };
    const none = Object.fromEntries(MATRIX.map((c) => [c.key, { nav: c.form === 'desktop' ? { ok: null, detail: 'No header navigation found' } : missing }]));
    expect(browsersResult(allRuns(none), [], []).status).toBe('pass');
    expect(browsersResult(allRuns({ 'pixel7-chrome': { nav: missing } }), [], []).status).toBe('fail');
  });

  it('engine-only error or big visual difference → warn', () => {
    expect(browsersResult(allRuns({ 'desktop1440-safari': { consoleErrors: ['x failed'] } }), [], []).status).toBe('warn');
    const diff = { a: 'desktop1440-firefox', b: 'desktop1440-safari', page: 'https://x.test/', changed: 0.6, mean: 0.3, labelA: 'Desktop 1440×900 · Firefox', labelB: 'Desktop 1440×900 · Safari' };
    const r = browsersResult(allRuns(), [diff], []);
    expect(r.status).toBe('warn');
    expect(r.message).toMatch(/Firefox vs Safari/);
  });

  it('a skipped engine is named; two skipped → blocked', () => {
    const runs = allRuns().filter((r) => r.combo.engine !== 'webkit');
    const r = browsersResult(runs, [], [{ engine: 'webkit', reason: 'missing deps' }]);
    expect(r.status).toBe('pass');
    expect(r.message).toMatch(/Safari couldn't be started/);
    const only = allRuns().filter((x) => x.combo.engine === 'chromium');
    expect(browsersResult(only, [], [{ engine: 'webkit', reason: '' }, { engine: 'firefox', reason: '' }]).status).toBe('blocked');
  });

  it('page loading nowhere → blocked', () => {
    expect(browsersResult(allRuns(Object.fromEntries(MATRIX.map((c) => [c.key, { loaded: false, status: 503 }]))), [], []).status).toBe('blocked');
  });
});

describe('sticky elements (RES-08)', () => {
  it('coverage of overlapping rects is the union', () => {
    expect(coverageShare([{ x: 0, y: 0, w: 100, h: 50 }, { x: 0, y: 0, w: 100, h: 50 }], 100, 100)).toBeCloseTo(0.5, 1);
    expect(coverageShare([{ x: 0, y: 0, w: 100, h: 30 }, { x: 0, y: 70, w: 100, h: 30 }], 100, 100)).toBeCloseTo(0.6, 1);
  });

  it('nothing fixed → pass; a big bar → manual with the share', () => {
    expect(stickyResult([run('iphone15-safari', { fixed: [] })]).status).toBe('pass');
    const r = stickyResult([run('iphone15-safari', { viewport: { width: 400, height: 800 }, fixed: [{ selector: '.promo', position: 'fixed', kind: 'bar', text: 'Sale', rect: { x: 0, y: 400, w: 400, h: 400 } }] })]);
    expect(r.status).toBe('manual');
    expect(r.message).toMatch(/50%/);
  });
});

describe('visual regression (RES-09)', () => {
  const thumbs = { 'iphone15-safari': { thumb: 't.png', shot: 's.jpg' } };
  it('first run is the baseline', () => {
    const r = regressionResult([], null, thumbs);
    expect(r.status).toBe('info');
    expect(r.message).toMatch(/First run/);
    expect(r.data?.thumbs).toEqual(thumbs);
  });
  it('a big change warns with before / after', () => {
    const r = regressionResult([{ key: 'iphone15-safari', label: 'iPhone 15 · Safari', changed: 0.5, before: 'b.jpg', after: 'a.jpg' }], { scanId: 'x', createdAt: '2026-12-01T00:00:00Z' }, thumbs);
    expect(r.status).toBe('warn');
    expect(r.evidence?.map((e) => e.screenshot)).toEqual(['b.jpg', 'a.jpg']);
  });
  it('small changes pass', () => {
    expect(regressionResult([{ key: 'k', label: 'L', changed: 0.05 }], { scanId: 'x', createdAt: '2026-12-01T00:00:00Z' }, thumbs).status).toBe('pass');
  });
});

describe('page choice and link safety', () => {
  it('never picks cart / checkout / login and prefers product pages', () => {
    const pages = [
      { finalUrl: 'https://x.test/', kind: 'home', status: 200 },
      { finalUrl: 'https://x.test/about', kind: 'other', status: 200 },
      { finalUrl: 'https://x.test/cart', kind: 'cart', status: 200 },
      { finalUrl: 'https://x.test/p/1', kind: 'product', status: 200 },
      { finalUrl: 'https://x.test/gone', kind: 'blog', status: 404 },
    ];
    expect(pickExtraPages(pages, 5)).toEqual(['https://x.test/p/1', 'https://x.test/about']);
    expect(pickExtraPages(pages, 1)).toEqual([]);
  });

  it('safe links are same-origin, not checkout / login, not the same page', () => {
    const o = 'https://x.test';
    expect(isSafeLink('/about', o, 'https://x.test/')).toBe(true);
    expect(isSafeLink('/checkout', o, 'https://x.test/')).toBe(false);
    expect(isSafeLink('/account/login', o, 'https://x.test/')).toBe(false);
    expect(isSafeLink('https://other.test/', o, 'https://x.test/')).toBe(false);
    expect(isSafeLink('/#top', o, 'https://x.test/')).toBe(false);
    expect(isSafeLink('mailto:a@b.c', o, 'https://x.test/')).toBe(false);
    expect(isSafeLink('/menu.pdf', o, 'https://x.test/')).toBe(false);
  });

  it('baseline key ignores the trailing slash and hash', () => {
    expect(baselineKey('https://x.test/#a')).toBe(baselineKey('https://x.test'));
  });
});

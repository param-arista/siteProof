/**
 * Detection checks: DET-01..09 as `info` results describing what was found.
 * Uses ctx.detection (from the home page HTTP response) plus the rendered
 * home page (client-side sites show more after JavaScript runs) and two cheap
 * version lookups (WordPress feed generator, Magento /magento_version).
 */
import { PLATFORM_NAMES, detectPlatform, frontEndStack } from '../core/detect.js';
import { clip, info, plural } from '../core/result.js';
import type { CheckModule, CheckResult, Detection, Evidence, ScanContext } from '../core/types.js';

const ENV_TEXT: Record<Detection['environment'], string> = {
  live: 'This looks like the live site',
  staging: 'This looks like a staging or preview copy, not the live site',
  password: 'The site is behind a password page',
  maintenance: 'The site shows a maintenance or coming-soon page',
  unknown: "Couldn't tell whether this is the live site",
};

const HOSTED_TEXT = 'a hosted platform, so there is no version to manage';

function list(xs: string[], max = 6): string {
  if (xs.length <= max) return xs.join(', ');
  return `${xs.slice(0, max).join(', ')} and ${xs.length - max} more`;
}

/** Adds what only the rendered page shows (client-side apps, Wix, headless). Pure. */
export function mergeRendered(d: Detection, renderedHtml: string | undefined, ctxHome: ScanContext['home']): Detection {
  if (!renderedHtml) return d;
  const r = detectPlatform({ ...ctxHome, body: renderedHtml });
  const merged: Detection = {
    ...d,
    plugins: [...new Set([...d.plugins, ...(r.platform === d.platform ? r.plugins : [])])],
    frontEnd: [...new Set([...d.frontEnd, ...frontEndStack(renderedHtml, ctxHome.headers)])],
    theme: d.theme ?? (r.platform === d.platform ? r.theme : undefined),
    version: d.version ?? (r.platform === d.platform ? r.version : undefined),
    isStore: d.isStore || r.isStore,
  };
  // a client-rendered builder site the raw HTML didn't reveal
  if (d.platform === 'custom' && r.platform !== 'custom') {
    merged.platform = r.platform;
    merged.signals = [...d.signals, ...r.signals.map((s) => `rendered: ${s}`)];
  }
  return merged;
}

async function lookupVersion(ctx: ScanContext, d: Detection): Promise<{ version?: string; source?: string }> {
  try {
    if ((d.platform === 'wordpress' || d.platform === 'woocommerce') && !d.version) {
      const feed = await ctx.http.get(`${ctx.origin}/feed/`, { timeoutMs: 8000 });
      const v = /<generator>https?:\/\/wordpress\.org\/\?v=([\d.]+)<\/generator>/.exec(feed.body)?.[1];
      if (v) return { version: v, source: `${ctx.origin}/feed/` };
    }
    if (d.platform === 'magento') {
      const r = await ctx.http.get(`${ctx.origin}/magento_version`, { timeoutMs: 8000 });
      const m = r.status === 200 ? /Magento\/(\d+\.\d+)\s*\(([^)]+)\)/.exec(r.body) : null;
      if (m) return { version: `${m[1]} (${m[2]})`, source: `${ctx.origin}/magento_version` };
    }
  } catch { /* best effort */ }
  return {};
}

export const detectionModule: CheckModule = {
  name: 'Detection',
  covers: ['DET-01', 'DET-02', 'DET-03', 'DET-04', 'DET-05', 'DET-06', 'DET-07', 'DET-08', 'DET-09'],
  timeoutMs: 30_000,
  async run(ctx) {
    const home = ctx.pages[0];
    const d = mergeRendered(ctx.detection, home?.html, ctx.home);
    const url = ctx.home.finalUrl;
    const name = PLATFORM_NAMES[d.platform];
    const hosted = ctx.hosted;
    const out: CheckResult[] = [];
    const sig: Evidence[] = d.signals.slice(0, 20).map((s) => ({ url, detail: s }));

    // DET-01 platform
    const extra = [d.version && d.platform !== 'magento' ? d.version : '', d.theme ? `(theme ${d.theme})` : ''].filter(Boolean).join(' ');
    out.push(
      d.platform === 'custom'
        ? info('DET-01', d.frontEnd.length
            ? `No known platform found — a custom build using ${list(d.frontEnd, 3)}`
            : 'No known platform found — this looks like a custom-built site', sig, { platform: d.platform, signals: d.signals })
        : d.platform === 'woocommerce'
          ? info('DET-01', `Built with WordPress${extra ? ' ' + extra : ''} and WooCommerce`, sig, { platform: d.platform, signals: d.signals })
          : info('DET-01', `Built with ${name}${extra ? ' ' + extra : ''}`, sig, { platform: d.platform, signals: d.signals }),
    );

    // DET-02 version
    const looked = await lookupVersion(ctx, d);
    const version = looked.version ?? d.version;
    const vname = d.platform === 'woocommerce' ? 'WordPress' : name;
    if (hosted) out.push(info('DET-02', `${name} is ${HOSTED_TEXT}`, undefined, { platform: d.platform }));
    else if (d.platform === 'custom') out.push(info('DET-02', 'No platform version to report for a custom build', undefined, { platform: d.platform }));
    else if (version) {
      out.push(info('DET-02', `${vname} version ${version} is shown publicly`, [
        { url: looked.source ?? url, detail: looked.source ? 'Read from a public file' : 'Read from the page (generator tag or asset version)' },
      ], { version }));
    } else out.push(info('DET-02', `The ${vname} version isn't shown publicly — a developer can confirm it in the admin`, undefined, { version: null }));

    // DET-03 theme
    if (d.theme) out.push(info('DET-03', `Theme: ${d.theme}`, [{ url, detail: `Theme found in asset paths / theme settings` }], { theme: d.theme }));
    else if (d.platform === 'custom') out.push(info('DET-03', 'No platform theme — the design is custom', undefined, { theme: null }));
    else out.push(info('DET-03', `The ${name} theme name isn't visible from outside`, undefined, { theme: null }));

    // DET-04 plugins / apps / modules
    const word = d.platform === 'shopify' ? 'app' : d.platform === 'drupal' || d.platform === 'magento' || d.platform === 'joomla' || d.platform === 'prestashop' ? 'module' : d.platform === 'custom' ? 'third-party service' : 'plugin';
    if (d.plugins.length) {
      out.push(info('DET-04', `${plural(d.plugins.length, word)} seen: ${list(d.plugins)}`,
        d.plugins.slice(0, 30).map((p) => ({ url, detail: clip(p, 120) })), { plugins: d.plugins }));
    } else {
      out.push(info('DET-04', `No ${word}s visible from the public pages`, undefined, { plugins: [] }));
    }

    // DET-05 front-end stack
    out.push(info('DET-05', d.frontEnd.length ? `Front end: ${list(d.frontEnd)}` : 'Plain HTML and CSS — no front-end framework found',
      undefined, { frontEnd: d.frontEnd }));

    // DET-06 hosting
    out.push(info('DET-06', d.hosting.length ? `Hosting / CDN: ${list(d.hosting)}` : "The hosting company isn't shown in the response headers",
      d.hosting.length ? [{ url, detail: 'From response headers', snippet: clip(['server', 'via', 'x-served-by', 'x-powered-by'].map((k) => ctx.home.headers[k] ? `${k}: ${ctx.home.headers[k]}` : '').filter(Boolean).join(' · '), 200) || undefined }] : undefined,
      { hosting: d.hosting }));

    // DET-07 site type
    const storeSignals = d.signals.filter((s) => s.startsWith('store:')).map((s) => s.slice(7));
    out.push(info('DET-07', d.isStore ? 'Online store — shop checks are included' : 'Information site — no online shop found',
      storeSignals.map((s) => ({ url, detail: s })), { isStore: d.isStore }));

    // DET-08 environment
    const envSignal = d.signals.find((s) => s.startsWith('environment:'))?.slice(13);
    if (ctx.secrets.cookieHeader || (ctx.secrets.basicUser !== undefined && d.environment === 'live')) {
      const env = ctx.secrets.cookieHeader ? 'password' : 'staging';
      out.push(info('DET-08', ctx.secrets.cookieHeader
        ? 'The site is behind a password page, so it is not open to the public yet (unlocked for this scan)'
        : 'This site is behind a staging login, so it looks like a staging copy, not the live site',
      envSignal ? [{ url, detail: envSignal }] : undefined, { environment: env }));
    } else {
      out.push(info('DET-08', ENV_TEXT[d.environment], envSignal ? [{ url, detail: envSignal }] : undefined, { environment: d.environment }));
    }

    // DET-09 access (never the password itself)
    const s = ctx.secrets;
    const how: string[] = [];
    if (s.basicUser !== undefined) how.push('the staging login');
    if (s.cookieHeader) how.push(d.platform === 'shopify' ? 'the store password' : 'the site password');
    out.push(info('DET-09', how.length ? `Unlocked with ${how.join(' and ')}` : 'No password needed — the site is open to visitors',
      undefined, { basicAuth: s.basicUser !== undefined, unlocked: !!s.cookieHeader }));

    return out;
  },
};

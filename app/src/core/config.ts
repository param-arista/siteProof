import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const env = process.env;

export const config = {
  port: Number(env.PORT ?? 4310),
  host: env.HOST ?? '127.0.0.1',
  dataDir: env.SITEPROOF_DATA_DIR ?? fileURLToPath(new URL('../../data', import.meta.url)),
  /** Allow scanning localhost / private IPs (local fixtures, intranet staging). Off by default. */
  allowPrivate: env.SITEPROOF_ALLOW_PRIVATE === '1',
  /** Secret for the encrypted access cookie. Set it in production, or keys die on restart. */
  secret: env.SITEPROOF_SECRET ?? randomBytes(32).toString('hex'),
  secretIsEphemeral: !env.SITEPROOF_SECRET,
  /** Chrome to drive: CHROME_PATH, else Playwright's own Chromium, else the installed Google Chrome. */
  chromePath: env.CHROME_PATH,
  /** Small servers (e.g. 512 MB): one scan at a time, one page at a time, browsers one after another, no Lighthouse. */
  lowMemory: env.SITEPROOF_LOW_MEMORY === '1',
  /** Heavy check groups (devices, accessibility, forms…) run side by side; small servers one at a time. */
  heavyParallel: Number(env.SITEPROOF_HEAVY_PARALLEL ?? (env.SITEPROOF_LOW_MEMORY === '1' ? 1 : 4)),
  /** Devices checked at once per browser engine (RES-05..09). */
  deviceParallel: Number(env.SITEPROOF_DEVICE_PARALLEL ?? 2),
  /** Pages audited for accessibility at once. */
  a11yParallel: Number(env.SITEPROOF_A11Y_PARALLEL ?? 2),
  /** Pages loaded in the browser at once. */
  pageBatch: Math.max(1, Number(env.SITEPROOF_PAGE_BATCH ?? 4)),
  maxConcurrentScans: Number(env.SITEPROOF_MAX_SCANS ?? (env.SITEPROOF_LOW_MEMORY === '1' ? 1 : 2)),
  /** Browser engines for the device checks (RES-05..09). Small servers: Chromium only. */
  engines: (env.SITEPROOF_ENGINES ?? (env.SITEPROOF_LOW_MEMORY === '1' ? 'chromium' : 'chromium,firefox,webkit'))
    .split(',').map((e) => e.trim()).filter(Boolean),
  /** Scans one visitor (IP) may start per hour; 0 = unlimited. */
  scansPerHour: Number(env.SITEPROOF_SCANS_PER_HOUR ?? 0),
  /** Behind a proxy (Render, Fly, nginx): read the visitor IP / https from X-Forwarded-*. */
  trustProxy: env.SITEPROOF_TRUST_PROXY === '1' || !!env.RENDER,
  httpTimeoutMs: Number(env.SITEPROOF_HTTP_TIMEOUT_MS ?? 15000),
  /** Minimum gap between requests to the scanned host (politeness). */
  requestGapMs: Number(env.SITEPROOF_REQUEST_GAP_MS ?? 100),
  userAgent:
    env.SITEPROOF_USER_AGENT ??
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 SiteProof/0.1',
  keys: {
    pagespeed: env.PAGESPEED_API_KEY || undefined,
    safeBrowsing: env.SAFE_BROWSING_API_KEY || undefined,
    wpscan: env.WPSCAN_API_TOKEN || undefined,
  },
};

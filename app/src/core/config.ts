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
  maxConcurrentScans: Number(env.SITEPROOF_MAX_SCANS ?? 2),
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

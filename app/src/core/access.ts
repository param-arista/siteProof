/**
 * Locked sites (DET-09).
 *
 * accessNeeded(): decides from the home page response whether SiteProof must
 * ask QA for something before scanning (basic auth, store / site password,
 * coming-soon bypass). Pure.
 * unlock(): types the password QA gave into the site's own password page in a
 * real browser (like a visitor), confirms the site opened, and returns the
 * origin's cookies as a header to send on every later request.
 */
import { PLATFORM_NAMES, lockedPage, maintenancePage, shopifyStoreAddress } from './detect.js';

const hostOf = (u: string): string => { try { return new URL(u).hostname; } catch { return ''; } };
import type { AccessNeed, AccessSecrets, BrowserHandle, Detection, HttpResponse, Platform } from './types.js';

export function basicRealm(header: string | undefined): string | undefined {
  return /realm="?([^",]*)"?/i.exec(header ?? '')?.[1] || undefined;
}

export function accessNeeded(homeRaw: HttpResponse, home: HttpResponse, detection: Detection, secrets: AccessSecrets): AccessNeed | null {
  // 1. HTTP basic / digest auth (staging login box)
  for (const r of [home, homeRaw]) {
    const auth = r.headers['www-authenticate'];
    if (r.status === 401 && auth && /basic|digest/i.test(auth)) {
      const realm = basicRealm(auth);
      return secrets.basicUser === undefined
        ? { kind: 'basic', realm, message: 'This site asks for a username and password (staging login).' }
        : { kind: 'basic', realm, message: "That username and password didn't open the site. Check them and try again." };
    }
  }

  // 2. Store / site password page
  const lock = lockedPage(home.body, home.finalUrl);
  if (lock) {
    const platform: Platform = lock.platform ?? detection.platform;
    const name = platform === 'custom' ? 'site' : `${PLATFORM_NAMES[platform]} ${platform === 'shopify' || platform === 'bigcommerce' ? 'store' : 'site'}`;
    const message = secrets.sitePassword && secrets.cookieHeader
      ? "That password didn't unlock the site. Check it and try again."
      : `This ${name} is behind a password page. Enter the password to scan it.`;
    const storeAddress = platform === 'shopify' ? detection.storeAddress ?? shopifyStoreAddress(home.body ?? '', hostOf(home.finalUrl)) : undefined;
    return { kind: 'password', platform, message, passwordUrl: home.finalUrl, ...(storeAddress ? { storeAddress } : {}) };
  }

  // 3. Coming-soon / maintenance page: ask for the bypass link
  if (!secrets.cookieHeader) {
    const m = maintenancePage(home.status, home.body);
    if (m) {
      return {
        kind: 'bypass',
        message: 'This site shows a coming-soon or maintenance page. Scan the bypass link from the plugin or platform settings instead, or scan again once the site is live.',
      };
    }
  }
  return null;
}

const PASSWORD_INPUT = 'input[type="password"]';

/** Returns a cookie header for the unlocked session, or null when the password was wrong. */
export async function unlock(origin: string, need: AccessNeed, secrets: AccessSecrets, browser: BrowserHandle): Promise<string | null> {
  if (need.kind !== 'password' || !secrets.sitePassword) return null;
  const target = need.passwordUrl ?? `${origin}/`;
  // the password form is POSTed to the site on purpose, so this context may send writes
  const context = await browser.newContext({ allowWrites: true });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 30000 });
    // Shopify themes sometimes hide the form behind an "Enter using password" toggle
    let field = page.locator(PASSWORD_INPUT).first();
    if (!(await field.isVisible().catch(() => false))) {
      const toggle = page.locator('a, button, summary').filter({ hasText: /password/i }).first();
      if (await toggle.isVisible().catch(() => false)) await toggle.click().catch(() => {});
      await page.waitForSelector(PASSWORD_INPUT, { state: 'visible', timeout: 5000 }).catch(() => {});
      field = page.locator(PASSWORD_INPUT).first();
    }
    if (!(await field.count())) return null;
    await field.fill(secrets.sitePassword);

    const form = field.locator('xpath=ancestor::form[1]');
    const submit = (await form.count())
      ? form.locator('button[type="submit"], input[type="submit"], button:not([type])').first()
      : page.locator('button[type="submit"], input[type="submit"]').first();
    const navigated = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => null);
    if (await submit.count().catch(() => 0)) await submit.click({ timeout: 5000 }).catch(() => field.press('Enter'));
    else await field.press('Enter');
    await navigated;
    await page.waitForLoadState('load', { timeout: 10000 }).catch(() => {});
    // Client-side forms (Wix, Squarespace) may unlock without a navigation
    await page.waitForTimeout(500);

    // Still locked? Reload the start page and look again, as a fresh visit would.
    await page.goto(`${origin}${new URL(target).pathname.replace(/\/password\/?$/, '/')}`, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    const html = await page.content().catch(() => '');
    if (lockedPage(html, page.url())) return null;

    const cookies = await context.cookies(origin);
    if (!cookies.length) return null;
    return cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  } catch {
    return null;
  } finally {
    await context.close().catch(() => {});
  }
}

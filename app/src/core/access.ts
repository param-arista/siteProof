/**
 * Locked sites (DET-09). STUB — owned by the detection agent.
 *
 * accessNeeded(): decides from the home page response whether SiteProof must
 * ask QA for something before scanning (basic auth, store / site password).
 * unlock(): uses the password QA gave to unlock the site and returns the cookie
 * header to send on every later request (browser contexts and plain fetches).
 */
import type { AccessNeed, AccessSecrets, BrowserHandle, Detection, HttpResponse } from './types.js';

export function accessNeeded(homeRaw: HttpResponse, home: HttpResponse, detection: Detection, secrets: AccessSecrets): AccessNeed | null {
  if (home.status === 401 && secrets.basicUser === undefined) {
    return { kind: 'basic', message: 'This site asks for a username and password (staging login).' };
  }
  if (/\/password\/?$/.test(new URL(home.finalUrl).pathname) && !secrets.sitePassword) {
    return { kind: 'password', platform: detection.platform, message: 'This store is behind its password page.' };
  }
  return null;
}

/** Returns a cookie header for the unlocked session, or null when the password was wrong. */
export async function unlock(_origin: string, _need: AccessNeed, _secrets: AccessSecrets, _browser: BrowserHandle): Promise<string | null> {
  return null;
}

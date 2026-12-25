/**
 * Encrypted access cookie (checklist section 15): the server sets one
 * HttpOnly, SameSite=Strict cookie per scanned host holding the site password /
 * staging login, AES-256-GCM encrypted with SITEPROOF_SECRET. Page scripts can't
 * read it; the UI only ever sees "saved, ending …ab".
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import type { AccessSecrets } from './types.js';

const key = createHash('sha256').update(config.secret).digest();
export const COOKIE_PREFIX = 'sp_access_';
const IV_BYTES = 12;
const TAG_BYTES = 16;

export function cookieName(host: string): string {
  return COOKIE_PREFIX + createHash('sha256').update(host.toLowerCase()).digest('hex').slice(0, 16);
}

export function seal(data: AccessSecrets, host: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(host.toLowerCase()));
  const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

export function unseal(token: string | undefined, host: string): AccessSecrets | null {
  if (!token) return null;
  try {
    const raw = Buffer.from(token, 'base64url');
    // iv + full 16-byte tag + at least one byte of data; a short tag would weaken GCM
    if (raw.length < IV_BYTES + TAG_BYTES + 1) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(host.toLowerCase()));
    decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    const text = Buffer.concat([decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
    return JSON.parse(text) as AccessSecrets;
  } catch {
    return null; // tampered, other host, or server secret changed
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const v = part.slice(i + 1).trim();
    try { out[part.slice(0, i).trim()] = decodeURIComponent(v); } catch { out[part.slice(0, i).trim()] = v; }
  }
  return out;
}

export function accessCookie(host: string, data: AccessSecrets, opts: { remember: boolean; secure: boolean }): string {
  const days = 7; // site passwords / staging logins (admin keys would be 1 day — phase 2)
  return [
    `${cookieName(host)}=${seal(data, host)}`,
    'Path=/api',
    'HttpOnly',
    'SameSite=Strict',
    opts.secure ? 'Secure' : '',
    opts.remember ? `Max-Age=${days * 86400}` : '',
  ].filter(Boolean).join('; ');
}

export function clearCookie(name: string, secure: boolean): string {
  return [`${name}=`, 'Path=/api', 'HttpOnly', 'SameSite=Strict', secure ? 'Secure' : '', 'Max-Age=0'].filter(Boolean).join('; ');
}

/** "ending …ab" hints for the UI — never the secret itself. */
export function describeSaved(s: AccessSecrets): { kind: string; hint: string }[] {
  const tail = (v?: string) => (v && v.length > 3 ? `ending …${v.slice(-2)}` : 'saved');
  const out: { kind: string; hint: string }[] = [];
  if (s.basicUser !== undefined) out.push({ kind: 'Staging login', hint: `user ${s.basicUser}, password ${tail(s.basicPass)}` });
  if (s.sitePassword) out.push({ kind: 'Site password', hint: tail(s.sitePassword) });
  return out;
}

/**
 * Owner / share tokens (no login): each browser gets a random owner token in an
 * HttpOnly cookie; a scan record keeps only its sha256. Share links carry a second
 * random token, also stored hashed.
 */
export const OWNER_COOKIE = 'sp_owner';
export const SHARE_COOKIE_PREFIX = 'sp_share_';

export const newToken = (): string => randomBytes(32).toString('base64url');

export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

/** Constant-time compare of two hex hashes (undefined never matches). */
export function sameHash(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export function tokenCookie(name: string, value: string, opts: { secure: boolean; maxAgeDays?: number }): string {
  return [
    `${name}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    opts.secure ? 'Secure' : '',
    opts.maxAgeDays ? `Max-Age=${Math.round(opts.maxAgeDays * 86400)}` : '',
  ].filter(Boolean).join('; ');
}

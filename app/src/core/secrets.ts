/**
 * Encrypted access cookie (checklist section 15): the server sets one
 * HttpOnly, SameSite=Strict cookie per scanned host holding the site password /
 * staging login, AES-256-GCM encrypted with SITEPROOF_SECRET. Page scripts can't
 * read it; the UI only ever sees "saved, ending …ab".
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { config } from './config.js';
import type { AccessSecrets } from './types.js';

const key = createHash('sha256').update(config.secret).digest();
export const COOKIE_PREFIX = 'sp_access_';

export function cookieName(host: string): string {
  return COOKIE_PREFIX + createHash('sha256').update(host.toLowerCase()).digest('hex').slice(0, 16);
}

export function seal(data: AccessSecrets, host: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(host.toLowerCase()));
  const body = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

export function unseal(token: string | undefined, host: string): AccessSecrets | null {
  if (!token) return null;
  try {
    const raw = Buffer.from(token, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(host.toLowerCase()));
    decipher.setAuthTag(raw.subarray(12, 28));
    const text = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
    return JSON.parse(text) as AccessSecrets;
  } catch {
    return null; // tampered, other host, or server secret changed
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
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

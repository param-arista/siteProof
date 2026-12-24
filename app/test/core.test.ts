import { describe, expect, it } from 'vitest';
import { botWall } from '../src/core/scan.js';

describe('botWall', () => {
  it('spots a Vercel challenge', () => {
    expect(botWall({ status: 403, headers: { 'x-vercel-mitigated': 'challenge' }, body: '' })).toMatch(/Vercel/);
  });
  it('spots a Cloudflare challenge', () => {
    expect(botWall({ status: 403, headers: { server: 'cloudflare' }, body: '<title>Just a moment...</title>' })).toMatch(/Cloudflare/);
  });
  it('ignores a normal page or a plain 403', () => {
    expect(botWall({ status: 200, headers: { server: 'cloudflare' }, body: 'Just a moment...' })).toBeNull();
    expect(botWall({ status: 403, headers: {}, body: 'Forbidden' })).toBeNull();
  });
});

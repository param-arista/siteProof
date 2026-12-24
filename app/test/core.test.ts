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

describe('shopifyStoreAddress', () => {
  it('reads Shopify.shop from a custom-domain page', async () => {
    const { shopifyStoreAddress } = await import('../src/core/detect.js');
    expect(shopifyStoreAddress('<script>var Shopify = Shopify || {};\nShopify.shop = "8thwndr.myshopify.com";</script>', '8thwndr.com')).toBe('8thwndr.myshopify.com');
  });
  it('reads it from an app script URL or the host itself', async () => {
    const { shopifyStoreAddress } = await import('../src/core/detect.js');
    expect(shopifyStoreAddress('<script src="https://app.example/x.js?shop=my-store.myshopify.com"></script>', 'shop.example.com')).toBe('my-store.myshopify.com');
    expect(shopifyStoreAddress('', 'Demo-1.myshopify.com')).toBe('demo-1.myshopify.com');
    expect(shopifyStoreAddress('<p>no store here</p>', 'example.com')).toBeUndefined();
  });
});

describe('isBlockedBrowserUrl', () => {
  it('blocks internal hosts and private IPs, lets public and data: URLs through', async () => {
    const { isBlockedBrowserUrl } = await import('../src/core/ssrf.js');
    const c = new Map<string, Promise<boolean>>();
    expect(await isBlockedBrowserUrl('http://169.254.169.254/latest/meta-data/', c)).toBe(true);
    expect(await isBlockedBrowserUrl('http://127.0.0.1:4310/api/scans', c)).toBe(true);
    expect(await isBlockedBrowserUrl('http://10.0.0.5/x.png', c)).toBe(true);
    expect(await isBlockedBrowserUrl('http://localhost/', c)).toBe(true);
    expect(await isBlockedBrowserUrl('ws://[::1]:9222/', c)).toBe(true);
    expect(await isBlockedBrowserUrl('https://93.184.215.14/', c)).toBe(false);
    expect(await isBlockedBrowserUrl('data:image/png;base64,AAAA', c)).toBe(false);
  });
});

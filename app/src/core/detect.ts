/**
 * Platform detection (DET-01..08). STUB — owned by the detection agent.
 * Contract: pure function over the home page's HTTP response; no network.
 */
import type { Detection, HttpResponse } from './types.js';

export function detectPlatform(home: HttpResponse): Detection {
  const html = home.body;
  const signals: string[] = [];
  let platform: Detection['platform'] = 'custom';
  if (/cdn\.shopify\.com|window\.Shopify/.test(html) || home.headers['x-shopid']) { platform = 'shopify'; signals.push('Shopify assets'); }
  else if (/\/wp-content\/|\/wp-includes\//.test(html)) { platform = /woocommerce/i.test(html) ? 'woocommerce' : 'wordpress'; signals.push('wp-content'); }
  return {
    platform, plugins: [], frontEnd: [], hosting: [], signals,
    isStore: ['shopify', 'woocommerce', 'magento', 'bigcommerce', 'prestashop'].includes(platform),
    environment: 'unknown',
  };
}

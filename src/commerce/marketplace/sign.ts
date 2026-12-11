// Request signing — pure functions, unit-tested.
import { createHmac } from 'node:crypto';

/**
 * TikTok Shop Partner API (also Tokopedia since the 2024 merger).
 * Source: partner.tiktokshop.com/docv2/page/create-hash-to-sign-your-test-api-call
 * and the official Postman pre-request script:
 *   1. query params except `sign` and `access_token`, sorted by key
 *   2. concatenated as key+value, prefixed with the API path
 *   3. + the raw JSON body (when the request has one)
 *   4. wrapped as app_secret + string + app_secret
 *   5. HMAC-SHA256 keyed with app_secret, hex
 */
export function tiktokSign(path: string, query: Record<string, string>, body: string, appSecret: string): string {
  const keys = Object.keys(query).filter((k) => k !== 'sign' && k !== 'access_token').sort();
  const base = path + keys.map((k) => k + query[k]).join('') + (body || '');
  return createHmac('sha256', appSecret).update(appSecret + base + appSecret).digest('hex');
}

/**
 * Shopee Open Platform v2. UNVERIFIED against open.shopee.com (docs page is an
 * SPA our tools can't read) — from public SDKs. The adapter keeps its
 * capabilities OFF until verified (docs/marketplace-api.md).
 *   public:  partner_id + path + timestamp
 *   shop:    partner_id + path + timestamp + access_token + shop_id
 *   HMAC-SHA256 keyed with partner_key, hex
 */
export function shopeeSign(partnerId: string, path: string, timestamp: number, partnerKey: string, accessToken = '', shopId = ''): string {
  return createHmac('sha256', partnerKey).update(`${partnerId}${path}${timestamp}${accessToken}${shopId}`).digest('hex');
}

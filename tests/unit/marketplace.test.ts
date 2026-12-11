import { describe, it, expect, beforeAll } from 'vitest';
import { createHmac, randomBytes } from 'node:crypto';
import { seal, open } from '../../src/lib/secret-box.js';
import { tiktokSign, shopeeSign } from '../../src/commerce/marketplace/sign.js';
import { mapTiktokProduct, tiktok } from '../../src/commerce/marketplace/tiktok.js';
import { mapShopeeItem, shopee } from '../../src/commerce/marketplace/shopee.js';
import { checkBatch, holdDeactivation } from '../../src/commerce/marketplace/sync.js';
import { formatMarketplaceOrders, maybeMarketplaceOrderId } from '../../src/commerce/marketplace/orders.js';
import { signState, verifyState } from '../../src/commerce/marketplace/connections.js';
import type { ExternalProduct } from '../../src/commerce/marketplace/types.js';

const KEY = randomBytes(32).toString('base64');

describe('secret-box', () => {
  it('round-trips and never stores plaintext', () => {
    const s = seal('ROW-access-token-123', KEY);
    expect(s).not.toContain('ROW-access-token');
    expect(open(s, KEY)).toBe('ROW-access-token-123');
  });
  it('rejects a wrong key or a tampered value', () => {
    const s = seal('x', KEY);
    expect(() => open(s, randomBytes(32).toString('base64'))).toThrow();
    const parts = s.split(':'); parts[3] = Buffer.from('y').toString('base64url');
    expect(() => open(parts.join(':'), KEY)).toThrow();
    expect(() => seal('x', 'short')).toThrow(/32 bytes/);
  });
});

describe('signing', () => {
  it('tiktok: sorted key+value, path prefix, body, secret-wrapped HMAC; ignores sign/access_token', () => {
    const q = { timestamp: '1700000000', app_key: 'ak', shop_cipher: 'C1', sign: 'old', access_token: 'tok' };
    const want = createHmac('sha256', 'sec').update('sec' + '/order/202309/orders' + 'app_keyak' + 'shop_cipherC1' + 'timestamp1700000000' + '{"a":1}' + 'sec').digest('hex');
    expect(tiktokSign('/order/202309/orders', q, '{"a":1}', 'sec')).toBe(want);
    expect(tiktokSign('/p', { b: '2', a: '1' }, '', 's')).toBe(tiktokSign('/p', { a: '1', b: '2' }, '', 's'));
  });
  it('shopee: partner_id+path+timestamp(+token+shop)', () => {
    expect(shopeeSign('1', '/api/v2/x', 5, 'k')).toBe(createHmac('sha256', 'k').update('1/api/v2/x5').digest('hex'));
    expect(shopeeSign('1', '/api/v2/x', 5, 'k', 'T', '9')).toBe(createHmac('sha256', 'k').update('1/api/v2/x5T9').digest('hex'));
  });
});

describe('OAuth state', () => {
  beforeAll(() => { process.env.ADMIN_SESSION_SECRET ??= 'test-secret'; });
  it('accepts its own fresh state only for the same platform', () => {
    const s = signState({ companyId: 7, platform: 'tiktok', user: 'owner' });
    expect(verifyState(s, 'tiktok')).toEqual({ companyId: 7, user: 'owner' });
    expect(verifyState(s, 'shopee')).toBeNull();
  });
  it('rejects forged, tampered and expired states', () => {
    const s = signState({ companyId: 7, platform: 'tiktok', user: 'owner' });
    const [body] = s.split('.');
    const forged = Buffer.from(JSON.stringify({ c: 8, p: 'tiktok', u: 'x', e: Date.now() + 1e6 })).toString('base64url');
    expect(verifyState(`${forged}.${s.split('.')[1]}`, 'tiktok')).toBeNull();
    expect(verifyState(`${body}.AAAA`, 'tiktok')).toBeNull();
    expect(verifyState(undefined, 'tiktok')).toBeNull();
    const old = signState({ companyId: 7, platform: 'tiktok', user: 'o' }, Date.now() - 16 * 60_000);
    expect(verifyState(old, 'tiktok')).toBeNull();
  });
});

describe('product mapping', () => {
  it('tiktok: one row per SKU, variant names, summed stock, inactive status', () => {
    const rows = mapTiktokProduct({ id: '1729', title: 'Kaos Polos', status: 'ACTIVATE', description: '<p>Katun&nbsp;30s</p>', main_images: [{ urls: ['https://p16.cdn/x.jpg'] }],
      skus: [{ id: 'A', seller_sku: 'KP-M', price: { sale_price: '79000', currency: 'IDR' }, inventory: [{ quantity: 3 }, { quantity: 2 }], sales_attributes: [{ name: 'Ukuran', value_name: 'M' }] },
             { id: 'B', seller_sku: 'KP-L', price: { amount: '85000' }, inventory: [{ quantity: 0 }], sales_attributes: [{ name: 'Ukuran', value_name: 'L' }] }] });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ externalId: 'tiktok:1729:A', name: 'Kaos Polos – M', price: 79000, stock: 5, sku: 'KP-M', image: 'https://p16.cdn/x.jpg', description: 'Katun 30s', active: true });
    expect(rows[1]).toMatchObject({ externalId: 'tiktok:1729:B', price: 85000, stock: 0 });
    expect(mapTiktokProduct({ id: '2', title: 'X', status: 'SELLER_DEACTIVATED', skus: [] })[0]!.active).toBe(false);
  });
  it('tiktok: a missing price is NaN (fails L1), never 0', () => {
    expect(Number.isNaN(mapTiktokProduct({ id: '3', title: 'Y', status: 'ACTIVATE', skus: [{ id: 'z' }] })[0]!.price)).toBe(true);
  });
  it('shopee: models → variants via tier_index', () => {
    const rows = mapShopeeItem({ item_id: 11, item_name: 'Sepatu', item_status: 'NORMAL', image: { image_url_list: ['https://cf.shopee/x'] } },
      { tier_variation: [{ option_list: [{ option: 'Hitam' }, { option: 'Putih' }] }, { option_list: [{ option: '40' }] }],
        model: [{ model_id: 5, tier_index: [1, 0], price_info: [{ current_price: 250000 }], stock_info_v2: { summary_info: { total_available_stock: 4 } } }] }, '99');
    expect(rows[0]).toMatchObject({ externalId: 'shopee:11:5', name: 'Sepatu – Putih / 40', price: 250000, stock: 4, url: 'https://shopee.co.id/product/99/11' });
  });
});

const P = (id: string, over: Partial<ExternalProduct> = {}): ExternalProduct => ({ externalId: `tiktok:${id}:1`, name: `P${id}`, description: null, sku: null, price: 1000, stock: 1, image: null, category: null, active: true, url: null, ...over });

describe('QA validator', () => {
  it('L1: aborts when >20% of live products are invalid', () => {
    const items = [P('1'), P('2'), P('3', { price: NaN }), P('4', { price: NaN })];
    expect(checkBatch(items, 4).abort).toMatch(/^L1/);
    expect(checkBatch([P('1'), P('2'), P('3'), P('4'), P('5', { price: NaN })], 5).abort).toBeNull();
  });
  it('L1 ignores inactive products', () => {
    expect(checkBatch([P('1'), P('2', { active: false, price: NaN })], 2).abort).toBeNull();
  });
  it('L2: aborts when fetched != API total (variants count once)', () => {
    expect(checkBatch([P('1'), P('1', { externalId: 'tiktok:1:2' }), P('2')], 2).abort).toBeNull();
    expect(checkBatch([P('1'), P('2')], 3).abort).toMatch(/^L2/);
  });
  it('L3: holds mass deactivation / big drops, not normal churn', () => {
    expect(holdDeactivation(100, 40, 60, 100)).toMatch(/^L3/);
    expect(holdDeactivation(100, 3, 97, 100)).toBeNull();
    expect(holdDeactivation(20, 4, 16, 20)).toBeNull();          // ≤5 rows
    expect(holdDeactivation(0, 0, 4, 40)).toMatch(/^L3/);         // count halved
    expect(holdDeactivation(0, 0, 4, null)).toBeNull();           // first sync
  });
});

describe('order numbers + reply', () => {
  it('finds TikTok/Tokopedia and Shopee ids', () => {
    expect(tiktok.orderIdsIn('status pesanan 576461413038785752 ya')).toEqual(['576461413038785752']);
    expect(tiktok.orderIdsIn('no rek 1234567890')).toEqual([]);
    expect(shopee.orderIdsIn('order 240101ABCD1234 kak')).toEqual(['240101ABCD1234']);
    expect(shopee.orderIdsIn('20240101123456')).toEqual([]);      // all digits → not an order_sn
    expect(maybeMarketplaceOrderId('576461413038785752')).toBe(true);
    expect(maybeMarketplaceOrderId('ORD-261127-XG5PX')).toBe(false);
  });
  it('formats status in Indonesian with items and tracking, no buyer data', () => {
    const t = formatMarketplaceOrders('tiktok', [{ id: '5764', status: 'IN_TRANSIT', updatedAt: null, items: [{ name: 'Kaos – M', qty: 2 }], tracking: 'JX123', carrier: 'J&T' }], 'id');
    expect(t).toContain('dalam perjalanan');
    expect(t).toContain('2× Kaos – M');
    expect(t).toContain('JX123 (J&T)');
    expect(formatMarketplaceOrders('shopee', [{ id: 'X', status: 'WEIRD_NEW', updatedAt: null, items: [], tracking: null, carrier: null }], 'en')).toContain('weird new');
  });
});

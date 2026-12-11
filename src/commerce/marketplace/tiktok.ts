// TikTok Shop Partner API adapter — also the ONLY route to Tokopedia shops:
// Tokopedia's own Open API was terminated (migration deadline 30 Sep 2025,
// partner.tiktokshop.com/docv2/page/p48h74af) and Indonesian sellers run one
// Tokopedia + TikTok Shop catalog behind this API. READ-ONLY.
//
// Sources (official, partner.tiktokshop.com/docv2/page/…):
//   partner-authorization-guide     token get / refresh, grant_type=authorized_code
//   6509da7d0fcef602bf1caddf        Get Authorized Shops → shops[].cipher
//   650aa8094a0bb702c06df242        Search Products (POST /product/202309/products/search)
//   get-product                     Get Product (GET /product/202309/products/{id})
//   get-order-detail-202507 / order-api-overview   Get Order Detail, status enum
// Field names marked "≈" were taken from the official edit-product schema and
// are read defensively; a mismatch shows up as L1 validation failures and the
// sync aborts before writing (sync.ts), it never writes zero prices.
import { fetchJson, htmlToText, mapLimit, num } from './http.js';
import { tiktokSign } from './sign.js';
import { MarketplaceError, MAX_PRODUCTS, type AppCreds, type Conn, type ExternalOrder, type ExternalProduct, type MarketplaceAdapter, type ShopIdentity, type TokenSet } from './types.js';

const API = 'https://open-api.tiktokglobalshop.com';
const AUTH = 'https://auth.tiktok-shops.com';
const AUTHORIZE = 'https://services.tiktokshop.com/open/authorize';

type Envelope = { code?: number; message?: string; data?: Record<string, unknown> };
const creds = (app: AppCreds | null) => ({ key: app?.appKey ?? '', secret: app?.appSecret ?? '', service: app?.serviceId ?? '' });

function unwrap(j: unknown, label: string): Record<string, unknown> {
  const e = j as Envelope;
  if (e?.code !== 0) {
    const kind = /token|auth|expired|unauthori/i.test(e?.message ?? '') ? 'auth' : 'api';
    throw new MarketplaceError(`${label}: ${e?.code ?? '?'} ${String(e?.message ?? '').slice(0, 160)}`, kind);
  }
  return e.data ?? {};
}

async function call(app: AppCreds, conn: Pick<Conn, 'accessToken' | 'shopCipher'> | null, method: 'GET' | 'POST', path: string, query: Record<string, string> = {}, body?: unknown): Promise<Record<string, unknown>> {
  const { key, secret } = creds(app);
  const q: Record<string, string> = { app_key: key, timestamp: String(Math.floor(Date.now() / 1000)), ...query };
  if (conn?.shopCipher) q.shop_cipher = conn.shopCipher;
  const raw = body === undefined ? '' : JSON.stringify(body);
  q.sign = tiktokSign(path, q, raw, secret);
  const url = `${API}${path}?${new URLSearchParams(q)}`;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (conn) headers['x-tts-access-token'] = conn.accessToken;
  const j = await fetchJson(url, { method, headers, body: raw || undefined, label: `tiktok ${path.replace(/\d{6,}/g, ':id')}`,
    isThrottle: (x) => /rate limit|too many/i.test(String((x as Envelope)?.message ?? '')) });
  return unwrap(j, `tiktok ${path}`);
}

function tokens(d: Record<string, unknown>): TokenSet {
  const at = String(d.access_token ?? ''), rt = String(d.refresh_token ?? '');
  if (!at || !rt) throw new MarketplaceError('tiktok token: no token in response', 'auth');
  // *_expire_in are UNIX timestamps (seconds), not durations (official guide).
  const ts = (v: unknown, fallbackSec: number) => { const n = num(v); return new Date((n && n > 1e9 ? n : Math.floor(Date.now() / 1000) + fallbackSec) * 1000); };
  return { accessToken: at, refreshToken: rt, accessExpiresAt: ts(d.access_token_expire_in, 6 * 86400), refreshExpiresAt: ts(d.refresh_token_expire_in, 30 * 86400) };
}

async function authGet(path: string, q: Record<string, string>): Promise<Record<string, unknown>> {
  const j = await fetchJson(`${AUTH}${path}?${new URLSearchParams(q)}`, { method: 'GET', label: `tiktok ${path}` });
  return unwrap(j, `tiktok ${path}`);
}

type Sku = { id?: unknown; seller_sku?: unknown; price?: Record<string, unknown>; inventory?: Array<{ quantity?: unknown }>; sales_attributes?: Array<{ name?: unknown; value_name?: unknown }> };
type Product = { id?: unknown; title?: unknown; status?: unknown; description?: unknown; main_images?: Array<{ urls?: unknown[] }>; skus?: Sku[]; category_chains?: Array<{ local_name?: unknown; is_leaf?: unknown }> };

const skuPrice = (s: Sku): number | null => num(s.price?.sale_price) ?? num(s.price?.amount) ?? num(s.price?.tax_exclusive_price); // ≈
const skuStock = (s: Sku): number | null => Array.isArray(s.inventory) ? s.inventory.reduce((a, i) => a + (num(i.quantity) ?? 0), 0) : null;

export function mapTiktokProduct(p: Product): ExternalProduct[] {
  const pid = String(p.id ?? '');
  const title = String(p.title ?? '').trim();
  const active = p.status === 'ACTIVATE';
  const image = (p.main_images?.[0]?.urls ?? []).find((u): u is string => typeof u === 'string' && u.startsWith('https://')) ?? null;
  const category = (p.category_chains ?? []).find((c) => c.is_leaf)?.local_name;
  const skus = p.skus?.length ? p.skus : [{} as Sku];
  return skus.map((s) => {
    const variant = (s.sales_attributes ?? []).map((a) => String(a.value_name ?? '').trim()).filter(Boolean).join(' / ');
    return {
      externalId: `tiktok:${pid}:${String(s.id ?? '0')}`,
      name: (skus.length > 1 && variant ? `${title} – ${variant}` : title).slice(0, 120),
      description: htmlToText(p.description),
      sku: s.seller_sku ? String(s.seller_sku).slice(0, 60) : null,
      price: skuPrice(s) ?? NaN,              // NaN → fails L1, never stored as 0
      stock: skuStock(s),
      image,
      category: typeof category === 'string' ? category.slice(0, 60) : null,
      active,
      url: null,
    };
  });
}

// Order status (official enum, order-api-overview).
export const TIKTOK_ORDER_STATUS = ['UNPAID', 'ON_HOLD', 'AWAITING_SHIPMENT', 'PARTIALLY_SHIPPING', 'AWAITING_COLLECTION', 'IN_TRANSIT', 'DELIVERED', 'COMPLETED', 'CANCELLED'] as const;

export const tiktok: MarketplaceAdapter = {
  platform: 'tiktok',
  capabilities: { products: true, orders: true },
  credentialFields: [
    { key: 'appKey', label: 'App Key', secret: false, placeholder: '6abc123…', pattern: /^[A-Za-z0-9]{6,64}$/ },
    { key: 'appSecret', label: 'App Secret', secret: true, pattern: /^[A-Za-z0-9_-]{16,200}$/ },
    { key: 'serviceId', label: 'Service ID', secret: false, placeholder: '7123456789012345678', pattern: /^\d{6,25}$/, hint: 'TikTok Shop Partner Center › App & Service › (app) — dipakai untuk link otorisasi toko' },
  ],
  configured: (app) => { const c = creds(app); return !!(c.key && c.secret && c.service); },
  authorizeUrl: (state, _redirect, app) => `${AUTHORIZE}?${new URLSearchParams({ service_id: creds(app).service, state })}`,
  async exchangeCode(query, _redirect, app): Promise<TokenSet & ShopIdentity> {
    if (!query.code) throw new MarketplaceError('tiktok: no authorization code in callback', 'auth');
    const { key, secret } = creds(app);
    const t = tokens(await authGet('/api/v2/token/get', { app_key: key, app_secret: secret, auth_code: query.code, grant_type: 'authorized_code' }));
    const d = await call(app, { accessToken: t.accessToken, shopCipher: null }, 'GET', '/authorization/202309/shops');
    const shops = (d.shops as Array<Record<string, unknown>> | undefined) ?? [];
    const shop = shops.find((s) => s.region === 'ID') ?? shops[0];
    if (!shop?.cipher) throw new MarketplaceError('tiktok: no authorised shop returned', 'auth');
    return { ...t, shopId: String(shop.id ?? shop.cipher), shopCipher: String(shop.cipher), shopName: shop.name ? String(shop.name) : null };
  },
  async refresh(refreshToken, _shopId, app) {
    const { key, secret } = creds(app);
    return tokens(await authGet('/api/v2/token/refresh', { app_key: key, app_secret: secret, refresh_token: refreshToken, grant_type: 'refresh_token' }));
  },
  async listProducts(conn) {
    const ids: Array<{ id: string; status: string; summary: Product }> = [];
    let pageToken = '';
    let total: number | null = null;
    for (let guard = 0; guard < 200; guard++) {
      const d = await call(conn.app, conn, 'POST', '/product/202309/products/search', { page_size: '100', ...(pageToken ? { page_token: pageToken } : {}) }, {});
      total = num(d.total_count) ?? total;
      for (const p of (d.products as Product[] | undefined) ?? []) ids.push({ id: String(p.id), status: String(p.status ?? ''), summary: p });
      pageToken = String(d.next_page_token ?? '');
      if (!pageToken || ids.length >= MAX_PRODUCTS) break;
    }
    if (ids.length > MAX_PRODUCTS) throw new MarketplaceError(`tiktok: more than ${MAX_PRODUCTS} products`, 'api');
    // Details (description, images, variant names) only for live products;
    // the rest only need to be marked inactive.
    const items = (await mapLimit(ids, 4, async (x) => x.status === 'ACTIVATE'
      ? mapTiktokProduct(await call(conn.app, conn, 'GET', `/product/202309/products/${x.id}`) as Product)
      : mapTiktokProduct(x.summary))).flat();
    return { items, total };
  },
  async getOrders(conn, orderIds) {
    if (!orderIds.length) return [];
    const d = await call(conn.app, conn, 'GET', '/order/202309/orders', { ids: orderIds.slice(0, 50).join(',') });
    return ((d.orders as Array<Record<string, unknown>> | undefined) ?? []).map((o): ExternalOrder => {
      const counts = new Map<string, number>();
      for (const li of (o.line_items as Array<Record<string, unknown>> | undefined) ?? []) {
        const name = [li.product_name, li.sku_name].filter((x) => typeof x === 'string' && x.trim()).join(' – ') || 'Produk';
        counts.set(name, (counts.get(name) ?? 0) + (num(li.quantity) ?? 1));
      }
      const upd = num(o.update_time);
      return {
        id: String(o.id ?? ''), status: String(o.status ?? ''), updatedAt: upd ? new Date(upd * 1000).toISOString() : null,
        items: [...counts].map(([name, qty]) => ({ name, qty })),
        tracking: o.tracking_number ? String(o.tracking_number) : null,
        carrier: o.shipping_provider ? String(o.shipping_provider) : null,
      };
    });
  },
  // TikTok Shop / Tokopedia order ids are long numbers (e.g. 576461413038785752).
  orderIdsIn: (text) => [...new Set((text || '').match(/(?<!\d)\d{16,19}(?!\d)/g) ?? [])].slice(0, 5),
};

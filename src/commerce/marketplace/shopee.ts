// Shopee Open Platform v2 adapter — READ-ONLY.
//
// ⚠ UNVERIFIED: open.shopee.com is a client-rendered site our tools could not
// read on 2026-12-09, so paths / params / fields below come from public SDKs
// (github.com/congminh1254/shopee-sdk, pkg.go.dev/github.com/ultramcu/go-shopee).
// CLAUDE.md "never invent endpoints": capabilities stay OFF — Connect/Sync and
// order lookup refuse with a clear reason — until each item is checked against
// the official docs and recorded in docs/marketplace-api.md. Flip the flags
// below only then.
import { fetchJson, htmlToText, mapLimit, num } from './http.js';
import { shopeeSign } from './sign.js';
import { MarketplaceError, MAX_PRODUCTS, type AppCreds, type Conn, type ExternalOrder, type ExternalProduct, type MarketplaceAdapter, type TokenSet } from './types.js';

const host = (app: AppCreds) => (app.env === 'test' ? 'https://partner.test-stable.shopeemobile.com' : 'https://partner.shopeemobile.com');
const creds = (app: AppCreds | null) => ({ id: app?.partnerId ?? '', key: app?.partnerKey ?? '' });

type Envelope = { error?: string; message?: string; response?: Record<string, unknown> } & Record<string, unknown>;
function check(j: unknown, label: string): Envelope {
  const e = j as Envelope;
  if (e?.error) throw new MarketplaceError(`${label}: ${e.error} ${String(e.message ?? '').slice(0, 160)}`, /token|auth|permission/i.test(e.error) ? 'auth' : 'api');
  return e;
}

async function call(app: AppCreds, conn: Pick<Conn, 'accessToken' | 'shopId'> | null, method: 'GET' | 'POST', path: string, query: Record<string, string | string[]> = {}, body?: unknown): Promise<Envelope> {
  const { id, key } = creds(app);
  const ts = Math.floor(Date.now() / 1000);
  const q = new URLSearchParams({ partner_id: id, timestamp: String(ts), sign: shopeeSign(id, path, ts, key, conn?.accessToken ?? '', conn?.shopId ?? '') });
  if (conn) { q.set('access_token', conn.accessToken); q.set('shop_id', conn.shopId); }
  for (const [k, v] of Object.entries(query)) for (const x of Array.isArray(v) ? v : [v]) q.append(k, x);
  const j = await fetchJson(`${host(app)}${path}?${q}`, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    label: `shopee ${path}`, isThrottle: (x) => /rate_limit|too_many/i.test(String((x as Envelope)?.error ?? '')) });
  return check(j, `shopee ${path}`);
}

function tokens(e: Envelope): TokenSet {
  const at = String(e.access_token ?? ''), rt = String(e.refresh_token ?? '');
  if (!at || !rt) throw new MarketplaceError('shopee token: no token in response', 'auth');
  const sec = num(e.expire_in) ?? 4 * 3600; // ≈ 4 h (SDK docs)
  return { accessToken: at, refreshToken: rt, accessExpiresAt: new Date(Date.now() + sec * 1000), refreshExpiresAt: new Date(Date.now() + 30 * 86400_000) };
}

type Item = { item_id?: unknown; item_name?: unknown; description?: unknown; item_sku?: unknown; item_status?: unknown; has_model?: unknown;
  image?: { image_url_list?: unknown[] }; price_info?: Array<{ current_price?: unknown }>; stock_info_v2?: { summary_info?: { total_available_stock?: unknown } } };
type Model = { model_id?: unknown; model_sku?: unknown; tier_index?: number[]; price_info?: Array<{ current_price?: unknown }>; stock_info_v2?: { summary_info?: { total_available_stock?: unknown } } };

export function mapShopeeItem(it: Item, models: { model?: Model[]; tier_variation?: Array<{ option_list?: Array<{ option?: unknown }> }> } | null, shopId: string): ExternalProduct[] {
  const iid = String(it.item_id ?? '');
  const base = {
    description: htmlToText(it.description), category: null,
    image: (it.image?.image_url_list ?? []).find((u): u is string => typeof u === 'string' && u.startsWith('https://')) ?? null,
    active: it.item_status === 'NORMAL', url: iid && shopId ? `https://shopee.co.id/product/${shopId}/${iid}` : null,
  };
  const name = String(it.item_name ?? '').trim();
  if (!models?.model?.length) {
    return [{ ...base, externalId: `shopee:${iid}:0`, name: name.slice(0, 120), sku: it.item_sku ? String(it.item_sku).slice(0, 60) : null,
      price: num(it.price_info?.[0]?.current_price) ?? NaN, stock: num(it.stock_info_v2?.summary_info?.total_available_stock) }];
  }
  return models.model.map((m) => {
    const variant = (m.tier_index ?? []).map((ix, t) => String(models.tier_variation?.[t]?.option_list?.[ix]?.option ?? '')).filter(Boolean).join(' / ');
    return { ...base, externalId: `shopee:${iid}:${String(m.model_id ?? '0')}`, name: (variant ? `${name} – ${variant}` : name).slice(0, 120),
      sku: m.model_sku ? String(m.model_sku).slice(0, 60) : null, price: num(m.price_info?.[0]?.current_price) ?? NaN,
      stock: num(m.stock_info_v2?.summary_info?.total_available_stock) };
  });
}

export const shopee: MarketplaceAdapter = {
  platform: 'shopee',
  capabilities: { products: false, orders: false }, // UNVERIFIED — see header
  credentialFields: [
    { key: 'partnerId', label: 'Partner ID', secret: false, placeholder: '2001234', pattern: /^\d{3,15}$/ },
    { key: 'partnerKey', label: 'Partner Key', secret: true, pattern: /^[A-Za-z0-9_-]{16,200}$/ },
    { key: 'env', label: 'Lingkungan', secret: false, options: ['live', 'test'], hint: 'test = sandbox Shopee (partner.test-stable)' },
  ],
  configured: (app) => { const c = creds(app); return !!(c.id && c.key); },
  authorizeUrl(state, redirectUrl, app) {
    const { id, key } = creds(app);
    const path = '/api/v2/shop/auth_partner';
    const ts = Math.floor(Date.now() / 1000);
    const redirect = `${redirectUrl}${redirectUrl.includes('?') ? '&' : '?'}state=${encodeURIComponent(state)}`;
    return `${host(app)}${path}?${new URLSearchParams({ partner_id: id, timestamp: String(ts), sign: shopeeSign(id, path, ts, key), redirect })}`;
  },
  async exchangeCode(query, _redirect, app) {
    if (!query.code || !query.shop_id) throw new MarketplaceError('shopee: no code / shop_id in callback', 'auth');
    const { id } = creds(app);
    const t = tokens(await call(app, null, 'POST', '/api/v2/auth/token/get', {}, { code: query.code, shop_id: Number(query.shop_id), partner_id: Number(id) }));
    const info = await call(app, { accessToken: t.accessToken, shopId: query.shop_id }, 'GET', '/api/v2/shop/get_shop_info').catch(() => ({} as Envelope));
    return { ...t, shopId: query.shop_id, shopCipher: null, shopName: info.shop_name ? String(info.shop_name) : null };
  },
  async refresh(refreshToken, shopId, app) {
    const { id } = creds(app);
    return tokens(await call(app, null, 'POST', '/api/v2/auth/access_token/get', {}, { refresh_token: refreshToken, shop_id: Number(shopId), partner_id: Number(id) }));
  },
  async listProducts(conn) {
    const ids: string[] = [];
    let offset = 0, total: number | null = null;
    for (let guard = 0; guard < 200; guard++) {
      const r = (await call(conn.app, conn, 'GET', '/api/v2/product/get_item_list', { offset: String(offset), page_size: '100', item_status: ['NORMAL', 'UNLIST'] })).response ?? {};
      total = num(r.total_count) ?? total;
      for (const it of (r.item as Item[] | undefined) ?? []) ids.push(String(it.item_id));
      if (!r.has_next_page || ids.length >= MAX_PRODUCTS) break;
      offset = num(r.next_offset) ?? offset + 100;
    }
    if (ids.length > MAX_PRODUCTS) throw new MarketplaceError(`shopee: more than ${MAX_PRODUCTS} products`, 'api');
    const batches: string[][] = [];
    for (let i = 0; i < ids.length; i += 50) batches.push(ids.slice(i, i + 50));
    const items = (await mapLimit(batches, 3, async (b) => ((await call(conn.app, conn, 'GET', '/api/v2/product/get_item_base_info', { item_id_list: b.join(',') })).response?.item_list as Item[] | undefined) ?? [])).flat();
    const out = await mapLimit(items, 4, async (it) => mapShopeeItem(it, it.has_model
      ? ((await call(conn.app, conn, 'GET', '/api/v2/product/get_model_list', { item_id: String(it.item_id) })).response as Parameters<typeof mapShopeeItem>[1]) ?? null
      : null, conn.shopId));
    return { items: out.flat(), total };
  },
  async getOrders(conn, sns) {
    if (!sns.length) return [];
    const r = (await call(conn.app, conn, 'GET', '/api/v2/order/get_order_detail', { order_sn_list: sns.slice(0, 50).join(','), response_optional_fields: 'item_list' })).response ?? {};
    return ((r.order_list as Array<Record<string, unknown>> | undefined) ?? []).map((o): ExternalOrder => {
      const upd = num(o.update_time);
      return {
        id: String(o.order_sn ?? ''), status: String(o.order_status ?? ''), updatedAt: upd ? new Date(upd * 1000).toISOString() : null,
        items: ((o.item_list as Array<Record<string, unknown>> | undefined) ?? []).map((li) => ({
          name: [li.item_name, li.model_name].filter((x) => typeof x === 'string' && x.trim()).join(' – ') || 'Produk',
          qty: num(li.model_quantity_purchased) ?? 1 })),
        tracking: null, carrier: null,
      };
    });
  },
  // Shopee order_sn ≈ 6-digit date + 8 alphanumerics, e.g. 240101ABCD1234 (UNVERIFIED).
  orderIdsIn: (text) => [...new Set(((text || '').toUpperCase().match(/(?<![A-Z0-9])\d{6}[A-Z0-9]{8}(?![A-Z0-9])/g) ?? []).filter((x) => /[A-Z]/.test(x.slice(6))))].slice(0, 5),
};

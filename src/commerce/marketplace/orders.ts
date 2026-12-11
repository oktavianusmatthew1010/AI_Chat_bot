// "Status pesanan 576461413038785752?" → live lookup on the company's own
// connected Shopee / TikTok Shop (Tokopedia) store. Read-only; nothing stored.
//
// GUARD (rule 4c): a number is looked up only through the chat's OWN company
// connection — the platform API returns only that shop's orders, so a
// customer can never read another shop's order. The reply shows status,
// items and tracking — never the buyer's name, phone or address.
// False trigger: any 16–19-digit number (e.g. a bank account) in a chat of a
// company with a TikTok connection is tried as an order id → "not found"
// reply. Mitigated: only tried when the message is about an order or is just
// the number. Bypass: none needed (a not-found reply is harmless).
import { db } from '../../db/pool.js';
import { logger } from '../../lib/logger.js';
import { usableConn } from './connections.js';
import { adapterFor } from './index.js';
import type { ExternalOrder, Platform } from './types.js';

const LABEL: Record<Platform, Record<string, { id: string; en: string }>> = {
  tiktok: {
    UNPAID: { id: 'menunggu pembayaran', en: 'awaiting payment' },
    ON_HOLD: { id: 'sedang ditahan sementara (verifikasi)', en: 'on hold (verification)' },
    AWAITING_SHIPMENT: { id: 'dibayar, menunggu dikirim', en: 'paid, awaiting shipment' },
    PARTIALLY_SHIPPING: { id: 'sebagian sudah dikirim', en: 'partially shipped' },
    AWAITING_COLLECTION: { id: 'menunggu diambil kurir', en: 'awaiting courier pickup' },
    IN_TRANSIT: { id: 'dalam perjalanan', en: 'in transit' },
    DELIVERED: { id: 'sudah sampai', en: 'delivered' },
    COMPLETED: { id: 'selesai', en: 'completed' },
    CANCELLED: { id: 'dibatalkan', en: 'cancelled' },
  },
  shopee: {
    UNPAID: { id: 'menunggu pembayaran', en: 'awaiting payment' },
    READY_TO_SHIP: { id: 'dibayar, siap dikirim', en: 'paid, ready to ship' },
    PROCESSED: { id: 'sedang diproses penjual', en: 'being processed' },
    SHIPPED: { id: 'sudah dikirim', en: 'shipped' },
    TO_CONFIRM_RECEIVE: { id: 'sudah sampai, menunggu konfirmasi diterima', en: 'delivered, awaiting receipt confirmation' },
    COMPLETED: { id: 'selesai', en: 'completed' },
    IN_CANCEL: { id: 'sedang proses pembatalan', en: 'cancellation in progress' },
    CANCELLED: { id: 'dibatalkan', en: 'cancelled' },
    TO_RETURN: { id: 'dalam proses pengembalian', en: 'return in progress' },
  },
};
const NAME: Record<Platform, string> = { shopee: 'Shopee', tiktok: 'Tokopedia/TikTok Shop' };

export function formatMarketplaceOrders(platform: Platform, orders: ExternalOrder[], lang: 'id' | 'en'): string {
  const blocks = orders.slice(0, 5).map((o) => {
    const st = LABEL[platform][o.status]?.[lang] ?? o.status.toLowerCase().replace(/_/g, ' ');
    const items = o.items.slice(0, 10).map((i) => `  • ${i.qty}× ${i.name}`).join('\n');
    const track = o.tracking ? `  ${lang === 'en' ? 'Tracking' : 'No. resi'}: ${o.tracking}${o.carrier ? ` (${o.carrier})` : ''}` : '';
    return [`**${o.id}** — ${st}`, items, track].filter(Boolean).join('\n');
  });
  const intro = lang === 'en' ? `Your ${NAME[platform]} order:` : `Status pesanan ${NAME[platform]} Anda:`;
  return `${intro}\n${blocks.join('\n\n')}`;
}

type ConnRow = { id: number; platform: Platform };
async function liveConnections(market: string, company: string): Promise<ConnRow[]> {
  return (await (await db()).query<ConnRow>(
    `SELECT mc.id, mc.platform FROM marketplace_connections mc
       JOIN companies c ON c.id = mc.company_id JOIN markets m ON m.id = c.market_id
      WHERE (upper(m.code) = upper($1) OR upper(COALESCE(m.ai_market,'')) = upper($1)) AND lower(c.name) = lower($2)
        AND mc.status IN ('active','error') AND mc.access_token_enc IS NOT NULL`, [market, company])).rows;
}

/** Cheap precheck for the pipeline: could this text carry a marketplace order number? */
export function maybeMarketplaceOrderId(text: string): boolean {
  return adapterFor('tiktok').orderIdsIn(text).length > 0 || adapterFor('shopee').orderIdsIn(text).length > 0;
}

export async function companyHasMarketplace(market: string, company: string | null | undefined): Promise<Platform[]> {
  if (!company) return [];
  return [...new Set((await liveConnections(market, company).catch(() => [])).filter((c) => adapterFor(c.platform).capabilities.orders).map((c) => c.platform))];
}

const cache = new Map<string, { at: number; orders: ExternalOrder[] }>();

export async function marketplaceOrderReply(input: { market: string; company: string | null | undefined; text: string; lang: 'id' | 'en'; aboutOrder: boolean }):
  Promise<{ text: string; kind: 'marketplace' | 'marketplace-not-found' | 'marketplace-unavailable' } | null> {
  const { market, company, text, lang } = input;
  if (!company) return null;
  const conns = (await liveConnections(market, company)).filter((c) => adapterFor(c.platform).capabilities.orders);
  if (!conns.length) return null;
  const bareNumber = /^\s*[#:]?\s*[A-Z0-9]{14,19}\s*[.?!]?\s*$/i.test(text);
  if (!input.aboutOrder && !bareNumber) return null;
  for (const c of conns) {
    const a = adapterFor(c.platform);
    const ids = a.orderIdsIn(text);
    if (!ids.length) continue;
    const key = `${c.id}:${ids.join(',')}`;
    let orders = cache.get(key)?.at && Date.now() - cache.get(key)!.at < 60_000 ? cache.get(key)!.orders : null;
    if (!orders) {
      try {
        orders = await a.getOrders(await usableConn(c.id), ids);
        cache.set(key, { at: Date.now(), orders });
        if (cache.size > 500) cache.clear();
      } catch (err) {
        logger.warn({ err: String(err), connectionId: c.id }, 'marketplace order lookup failed');
        return { kind: 'marketplace-unavailable', text: lang === 'en'
          ? `Sorry, I can't reach ${NAME[c.platform]} right now to check order ${ids.join(', ')}. Please try again in a few minutes, or type "agent" to talk to our team.`
          : `Maaf, saat ini saya belum bisa terhubung ke ${NAME[c.platform]} untuk cek pesanan ${ids.join(', ')}. Silakan coba lagi beberapa menit lagi, atau ketik "agent" untuk dibantu tim kami.` };
      }
    }
    if (orders.length) return { kind: 'marketplace', text: formatMarketplaceOrders(c.platform, orders, lang) };
    return { kind: 'marketplace-not-found', text: lang === 'en'
      ? `I couldn't find ${NAME[c.platform]} order ${ids.join(', ')} in our store. Please check the number in your ${NAME[c.platform]} app (Pesanan Saya) and send it again.`
      : `Pesanan ${NAME[c.platform]} ${ids.join(', ')} tidak ditemukan di toko kami. Mohon cek kembali nomor pesanan di aplikasi ${NAME[c.platform]} (menu Pesanan Saya) lalu kirim ulang.` };
  }
  return null;
}

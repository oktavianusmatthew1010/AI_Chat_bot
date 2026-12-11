// "Status pesanan ORD-261127-XG5PX?" → answered from the orders table
// (owner 2026-12-02: the bot ignored an order number sent from a NEW chat
// session and fell into the casino "username" flow).
//
// GUARD (rule 4c): an order is looked up by its code only inside the chat's own
// company, and the reply shows status / items / total / the shipping note —
// never the name, phone or address. Protects against one shop's customer
// reading another shop's orders. False trigger: someone who guessed a code sees
// that order's status (codes are random 5-char tokens; no personal data shown).
// Bypass: none needed. Runs AFTER the risk gate (pipeline/index.ts).
import { asksOrderStatus, shopEnabled } from './catalog-intent.js';
import { companyRow, formatMoney, ordersByCode, ordersForChat, type Order } from './store.js';

export const ORDER_CODE_RE = /\bORD-\d{6}-[A-Z0-9]{5}\b/gi;
export function orderCodesIn(text: string): string[] {
  return [...new Set(((text || '').match(ORDER_CODE_RE) ?? []).map((c) => c.toUpperCase()))].slice(0, 5);
}

// "saya mau tau pesanan saya" / "cek orderan saya" — about one's own order, no status word.
const ABOUT_MY_ORDER_RE = /\b(tau|tahu|cek|lihat|info|tanya|track|lacak)\b[^.?!]{0,25}\b(pesanan|order|orderan)\s*(saya|ku|aku|my)?\b|\bmy\s+order\b/i;
export const asksAboutMyOrder = (t: string): boolean => (t || '').length <= 200 && ABOUT_MY_ORDER_RE.test(t || '');

const LABEL_ID: Record<string, string> = { pending_payment: 'menunggu pembayaran', payment_review: 'bukti transfer sedang dicek', paid: 'lunas, sedang disiapkan', shipped: 'sudah dikirim', completed: 'selesai', cancelled: 'dibatalkan' };
const LABEL_EN: Record<string, string> = { pending_payment: 'awaiting payment', payment_review: 'payment proof under review', paid: 'paid, being prepared', shipped: 'shipped', completed: 'completed', cancelled: 'cancelled' };

export function formatOrderStatus(orders: Order[], lang: 'id' | 'en', detailed: boolean): string {
  const L = lang === 'en' ? LABEL_EN : LABEL_ID;
  const blocks = orders.slice(0, 5).map((o) => {
    const head = `**${o.code}** — ${L[o.status] ?? o.status} (${formatMoney(o.total, o.currency)})`;
    const items = detailed ? o.items.map((i) => `  • ${i.qty}× ${i.name}`).join('\n') : '';
    const note = (o.status === 'shipped' || o.status === 'completed') && o.staffNote ? `  ${lang === 'en' ? 'Note' : 'Catatan'}: ${o.staffNote}` : '';
    return [head, items, note].filter(Boolean).join('\n');
  });
  const intro = lang === 'en' ? (orders.length > 1 ? 'Your orders:' : 'Your order:') : (orders.length > 1 ? 'Status pesanan Anda:' : 'Status pesanan Anda:');
  const pay = orders.some((o) => o.status === 'pending_payment')
    ? (lang === 'en' ? '\n\nFor an order awaiting payment, please upload the transfer proof with the button under the payment instructions.' : '\n\nUntuk pesanan yang menunggu pembayaran, silakan upload bukti transfer lewat tombol di bawah instruksi pembayaran.')
    : '';
  return `${intro}\n${blocks.join('\n\n')}${pay}`;
}

/** The reply for an order-status turn, or null when this turn isn't one (normal pipeline). */
export async function orderStatusReply(input: { market: string; company: string | null | undefined; chatId: string; text: string; lang: 'id' | 'en' }): Promise<{ text: string; kind: 'by-code' | 'code-not-found' | 'chat' | 'ask-code' | 'marketplace' | 'marketplace-not-found' | 'marketplace-unavailable' } | null> {
  const { market, company, chatId, text, lang } = input;
  const codes = orderCodesIn(text);
  if (codes.length && company) {
    const c = await companyRow(market, company);
    if (!c) return null;
    const found = await ordersByCode(c.id, codes);
    if (found.length) return { text: formatOrderStatus(found, lang, true), kind: 'by-code' };
    return {
      kind: 'code-not-found',
      text: lang === 'en'
        ? `I couldn't find order ${codes.join(', ')}. Please check the number (it looks like ORD-123456-ABCDE) and send it again.`
        : `Pesanan ${codes.join(', ')} tidak ditemukan. Mohon cek kembali nomornya (formatnya seperti ORD-123456-ABCDE) lalu kirim ulang.`,
    };
  }
  const aboutOrder = asksOrderStatus(text) || ABOUT_MY_ORDER_RE.test(text);
  // Shopee / Tokopedia-TikTok Shop order number → live lookup on the company's
  // own connected store (src/commerce/marketplace/orders.ts, owner 2026-12-09).
  const { marketplaceOrderReply, companyHasMarketplace } = await import('./marketplace/orders.js');
  const mp = await marketplaceOrderReply({ market, company, text, lang, aboutOrder });
  if (mp) return mp;
  if (!aboutOrder) return null;
  const mine = await ordersForChat(chatId);
  if (mine.length) return { text: formatOrderStatus(mine, lang, false), kind: 'chat' };
  const platforms = await companyHasMarketplace(market, company);
  if (!platforms.length && !(await shopEnabled(market, company))) return null;
  const mpNames = platforms.map((p) => (p === 'shopee' ? 'Shopee' : 'Tokopedia/TikTok Shop')).join(lang === 'en' ? ' or ' : ' atau ');
  return {
    kind: 'ask-code',
    text: lang === 'en'
      ? `Sure, I can check it. Please send your order number${mpNames ? ` (your ${mpNames} order number from the app, or ORD-123456-ABCDE for an order placed here in chat)` : ' (it looks like ORD-123456-ABCDE — you can find it in the order confirmation)'}.`
      : `Baik, saya bantu cek. Silakan kirim nomor pesanan Anda${mpNames ? ` (nomor pesanan ${mpNames} dari aplikasi, atau ORD-123456-ABCDE untuk pesanan lewat chat ini)` : ' (formatnya seperti ORD-123456-ABCDE, ada di konfirmasi pesanan)'}.`,
  };
}

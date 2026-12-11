// Shop assistant (owner 2026-12-02): for a company whose online shop is ON,
// "mau cari kado buat cowok" / "rekomendasi tas buat kerja dong" → the AI asks
// what the item is for (use, budget, size, colour…) when that's unclear, or
// suggests 1–3 products from THIS company's catalog when it's clear enough.
//
// GROUNDING (CLAUDE.md "answer ONLY from retrieved"): the model only picks
// product ids from the catalog it is shown + writes a short reason; names and
// prices in the reply come from the products table. An id that isn't in the
// catalog is dropped; no valid pick → the clarifying question instead.
//
// GUARD (rule 4c): runs only when (a) the shop is on and has active products,
// (b) the message reads as a shopping need / request for a suggestion — or it
// answers the bot's own need question within 30 min — and (c) the RISK GATE
// passed (pipeline/index.ts). Protects every other question (payments, orders,
// complaints) from being turned into a sales pitch. False trigger: "saya butuh
// bantuan" — the model returns action "none" and the normal pipeline answers.
// Bypass: none needed.
import { llm } from '../llm/index.js';
import { recordLlmCall } from '../llm/budget.js';
import { logger } from '../lib/logger.js';
import { companyRow, formatMoney, listProducts, readSettings, shopActive, type Product } from './store.js';

const NEED_RE = /\b(rekomendasi(kan)?|rekomen|saran(kan)?|sarankan|suggest(ion)?|recommend(ation)?|cocok(nya)?|yang\s+bagus|paling\s+bagus|best\s*seller|terlaris|butuh|perlu|cari(in)?|nyari|lagi\s+cari|mencari|mau\s+(beli|belanja|order|pesan)|ingin\s+(beli|belanja|order)|pengen\s+(beli|punya)|kado|hadiah|gift|buat\s+(olahraga|kerja|kantor|kuliah|sekolah|jalan|traveling|travel|liburan|hadiah|kado|pacar|istri|suami|anak|ayah|ibu|cowok|cewek)|untuk\s+(olahraga|kerja|kantor|kuliah|sekolah|jalan|traveling|travel|liburan|hadiah|kado)|budget|bujet|looking\s+for|i\s+need|need\s+a|what\s+should\s+i\s+buy)\b/i;
// Not a shopping need: an existing order, a payment, a complaint, help/account.
const NOT_RE = /\b(status|resi|lacak|track|bukti|transfer|refund|retur|return|batal|cancel|komplain|complain|rusak|cacat|salah\s+kirim|belum\s+(sampai|datang|dikirim)|password|akun|login|bantuan\s+cs|admin)\b|ORD-\d/i;

export function looksLikeShoppingNeed(text: string): boolean {
  const t = (text || '').trim();
  return t.length > 0 && t.length <= 300 && NEED_RE.test(t) && !NOT_RE.test(t);
}

// The bot asked "untuk keperluan apa?" in this chat → its next message is the answer.
const NEED_TTL_MS = 30 * 60_000;
const asked = new Map<number, { at: number; context: string }>();
export function noteNeedAsked(convId: number, context: string, at = Date.now()): void {
  asked.set(convId, { at, context: context.slice(0, 400) });
  if (asked.size > 5000) asked.delete(asked.keys().next().value!);
}
export function pendingNeed(convId: number, now = Date.now()): string | null {
  const a = asked.get(convId);
  if (!a) return null;
  if (now - a.at > NEED_TTL_MS) { asked.delete(convId); return null; }
  return a.context;
}
export function clearNeed(convId: number): void { asked.delete(convId); }

interface Decision { action: 'ask' | 'recommend' | 'none'; question: string; intro: string; picks: Array<{ id: number; reason: string }> }
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'question', 'intro', 'picks'],
  properties: {
    action: { type: 'string', enum: ['ask', 'recommend', 'none'] },
    question: { type: 'string' },
    intro: { type: 'string' },
    picks: { type: 'array', maxItems: 3, items: { type: 'object', additionalProperties: false, required: ['id', 'reason'], properties: { id: { type: 'integer' }, reason: { type: 'string' } } } },
  },
};

function system(lang: 'id' | 'en'): string {
  return `You are a friendly shop assistant for an online store. You see the store's CATALOG and the customer's message (plus, if present, what they said before).
Decide ONE action:
- "ask": the need is too vague to pick well (e.g. "mau beli sesuatu", "rekomendasi dong", "cari kado"). Write ONE short, warm question about what matters most for choosing — what it is for / who it is for, budget, and if relevant size/colour. Max 2 sentences. You may mention the kinds of items the store has (from the catalog categories).
- "recommend": the need is clear enough. Pick 1–3 catalog products that genuinely fit (respect any budget). For each pick give a one-sentence reason tied to the customer's need, based ONLY on the product's catalog description. Write a short "intro" line (one sentence).
- "none": the message is not a shopping need (support question, complaint, order/payment issue, small talk) OR nothing in the catalog fits at all.
Rules: only ids from the CATALOG. Never invent products, prices, stock, discounts or features. If nothing fits the stated need, use "ask" to offer the closest categories instead of forcing a pick. Reply language: ${lang === 'en' ? 'English' : 'Bahasa Indonesia (natural, polite, "Anda")'}. Leave unused fields as "" / [].`;
}

export interface ShopSuggestion { text: string; kind: 'ask' | 'recommend'; productIds: number[] }
const OUTRO_TEXT_ONLY = { id: 'Mau pesan yang mana? Sebutkan produk dan jumlahnya, atau ceritakan lebih detail (budget, ukuran, warna) supaya saya bantu pilihkan.', en: 'Which one would you like? Tell me the product and quantity, or share more details (budget, size, colour) and I will narrow it down.' };

/** The shop assistant's reply, or null when this turn isn't for it. */
export async function shopSuggestion(input: { market: string; company: string | null | undefined; convId: number; text: string; lang: 'id' | 'en'; textOnly?: boolean }): Promise<ShopSuggestion | null> {
  const { market, company, convId, text, lang } = input;
  if (!company || !text?.trim()) return null;
  const before = pendingNeed(convId);
  if (!before && !looksLikeShoppingNeed(text)) return null;
  if (before && NOT_RE.test(text)) { clearNeed(convId); return null; }
  const c = await companyRow(market, company);
  if (!c || !(await shopActive(c))) return null;
  const products = (await listProducts(c.id, { activeOnly: true })).filter((p) => p.stock == null || p.stock > 0).slice(0, 80);
  if (!products.length) return null;
  const currency = readSettings(c.commerce).currency ?? 'IDR';
  const catalog = products.map((p) => `#${p.id} | ${p.name} | ${p.category ?? '-'} | ${formatMoney(p.price, currency)} | ${(p.description ?? '').replace(/\s+/g, ' ').slice(0, 160)}`).join('\n');
  let d: Decision;
  try {
    const r = await llm().classify<Decision>({
      system: system(lang),
      user: `CATALOG:\n${catalog}\n\n${before ? `CUSTOMER SAID BEFORE: ${before}\n` : ''}CUSTOMER: ${text.trim().slice(0, 500)}`,
      schemaName: 'shop_suggestion',
      schema: SCHEMA as unknown as Record<string, unknown>,
      maxTokens: 700,
    });
    try { await recordLlmCall({ conversationId: convId, stage: 'shop_suggest', model: r.model, usage: r.usage }); } catch { /* telemetry only */ }
    d = r.data;
  } catch (err) {
    logger.warn({ err: String(err), convId }, 'shop suggestion failed; normal pipeline');
    return null;
  }
  return composeSuggestion(d, products, currency, lang, convId, before ? `${before} / ${text}` : text, !!input.textOnly);
}

/** Decision → reply text, grounded on the catalog rows. Exported for tests. */
export function composeSuggestion(d: Decision | null | undefined, products: Product[], currency: string, lang: 'id' | 'en', convId: number, context: string, textOnly = false): ShopSuggestion | null {
  if (!d || d.action === 'none') { clearNeed(convId); return null; }
  const byId = new Map(products.map((p) => [p.id, p]));
  const picks = (d.picks ?? []).filter((p) => byId.has(p.id)).slice(0, 3);
  if (d.action === 'recommend' && picks.length) {
    clearNeed(convId);
    const lines = picks.map((p, i) => {
      const prod = byId.get(p.id)!;
      return `${i + 1}. **${prod.name}** — ${formatMoney(prod.price, currency)}${p.reason?.trim() ? `\n   ${p.reason.trim()}` : ''}`;
    });
    const intro = d.intro?.trim() || (lang === 'en' ? 'Here are a few that fit what you need:' : 'Berikut beberapa pilihan yang cocok untuk kebutuhan Anda:');
    const outro = textOnly ? OUTRO_TEXT_ONLY[lang] : lang === 'en'
      ? 'Tap a product in the catalog below to add it to your cart, or tell me more (budget, size, colour) and I will narrow it down.'
      : 'Ketuk produk di katalog di bawah untuk memasukkan ke keranjang, atau ceritakan lebih detail (budget, ukuran, warna) supaya saya bantu pilihkan.';
    return { text: `${intro}\n\n${lines.join('\n')}\n\n${outro}`, kind: 'recommend', productIds: picks.map((p) => p.id) };
  }
  // "ask" (or a "recommend" whose picks were all invalid): one clarifying question.
  const q = d.question?.trim() || (lang === 'en'
    ? 'Happy to help you choose! What will you use it for, and do you have a budget in mind?'
    : 'Dengan senang hati saya bantu pilihkan! Barangnya untuk keperluan apa, dan kira-kira budget-nya berapa?');
  noteNeedAsked(convId, context);
  return { text: q, kind: 'ask', productIds: [] };
}

/**
 * The catalog as text, for channels without the widget's catalog card
 * (WhatsApp / Telegram / LINE — owner 2026-12-02: "Ketuk produk di katalog"
 * made no sense on WhatsApp). Names / prices straight from the products table.
 */
export async function catalogText(market: string, company: string, lang: 'id' | 'en', max = 20): Promise<string | null> {
  const c = await companyRow(market, company);
  if (!c || !(await shopActive(c))) return null;
  const currency = readSettings(c.commerce).currency ?? 'IDR';
  const products = (await listProducts(c.id, { activeOnly: true })).filter((p) => p.stock == null || p.stock > 0);
  if (!products.length) return null;
  const groups = new Map<string, Product[]>();
  for (const p of products.slice(0, max)) {
    const k = p.category?.trim() || (lang === 'en' ? 'Other' : 'Lainnya');
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  const body = [...groups.entries()].map(([cat, ps]) => `**${cat}**\n${ps.map((p) => `• ${p.name} — ${formatMoney(p.price, currency)}`).join('\n')}`).join('\n\n');
  const more = products.length > max ? (lang === 'en' ? `\n\n…and ${products.length - max} more.` : `\n\n…dan ${products.length - max} produk lainnya.`) : '';
  return body + more;
}
/** Text-only channels have no catalog card / cart. */
export const hasCatalogCard = (chatId: string): boolean => chatId.startsWith('__sandbox__:');

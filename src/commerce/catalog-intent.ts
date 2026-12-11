// "Show me your products" → the catalog card in the chat (owner 2026-11-27).
// GUARD (rule 4c): only for a company whose shop is ON, only a message that
// asks to browse / buy, and never one about an existing order (status, proof,
// cancel, complaint — those go to the normal pipeline / an agent). The risk
// gate runs before the card (pipeline/index.ts). False trigger: "menu" in a
// question that is not about products ("menu deposit di mana?") — the card
// still comes with a normal reply line; the customer can just keep typing.
import { db } from '../db/pool.js';
import { shopActive } from './store.js';

const ASK_RE = /\b(katalog|catalog(ue)?|daftar\s+(produk|harga|menu|barang)|price\s*list|pricelist|lihat\s+(produk|menu|barang|katalog)|produk(nya)?\s+apa|ada\s+(produk|barang|menu)\s+apa|jual\s+apa|menu\s*(nya)?\s*(apa|dong|ya)?$|mau\s+(beli|order|pesan|belanja)|ingin\s+(beli|order|pesan|belanja)|cara\s+(beli|order|pesan|belanja)|belanja|shop(ping)?|what\s+do\s+you\s+sell|see\s+(your\s+)?products|show\s+(me\s+)?(the\s+)?(products|catalog|menu)|i\s+want\s+to\s+(buy|order))\b/i;
const NOT_RE = /\b(status|sudah|belum|kapan|dimana|di\s*mana|lacak|track|resi|bukti|batal|cancel|refund|komplain|complain|rusak|salah|kurang|retur|return)\b|ORD-\d/i;

export function asksForCatalog(text: string): boolean {
  const t = (text || '').trim();
  return t.length > 0 && t.length <= 160 && ASK_RE.test(t) && !NOT_RE.test(t);
}

/** The company's shop is on (catalog card allowed). */
export async function shopEnabled(market: string, company: string | null | undefined): Promise<boolean> {
  if (!company) return false;
  const r = await (await db()).query<{ commerce: unknown; code: string; n: number }>(
    `SELECT c.commerce, m.code, (SELECT count(*)::int FROM products p WHERE p.company_id = c.id AND p.active) n
       FROM companies c JOIN markets m ON m.id = c.market_id
      WHERE (upper(m.code) = upper($1) OR upper(COALESCE(m.ai_market, '')) = upper($1)) AND lower(c.name) = lower($2)
      ORDER BY (upper(m.code) = upper($1)) DESC LIMIT 1`, [market, company]).catch(() => ({ rows: [] as Array<{ commerce: unknown; code: string; n: number }> }));
  const row = r.rows[0];
  return !!row && row.n > 0 && await shopActive({ marketCode: row.code, commerce: row.commerce });
}

// "Pesanan saya sudah dikirim?" / "status order ORD-…" — answered from this
// chat's own orders (never another chat's: the chat key is the lookup).
const STATUS_RE = /\b(status|cek|lacak|track|sudah\s+(dikirim|sampai|diproses|dikonfirmasi)|kapan\s+(dikirim|sampai|diproses))\b[^.?!]{0,40}\b(pesanan|order|orderan|paket|pembayaran)\b|\b(pesanan|order|orderan|paket|pembayaran)\b[^.?!]{0,40}\b(status|sudah|belum|kapan|dikirim|diproses|dikonfirmasi|sampai)\b|ORD-\d{6}-[A-Z0-9]{5}/i;
export function asksOrderStatus(text: string): boolean { return (text || '').length <= 200 && STATUS_RE.test(text || ''); }

// The turn's "show the catalog card" flag, read by the widget path (simulate.ts).
const turns = new Set<number>();
export function markCatalogTurn(convId: number): void { turns.add(convId); }
export function takeCatalogTurn(convId: number): boolean { return turns.delete(convId); }

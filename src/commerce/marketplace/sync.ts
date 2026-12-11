// Marketplace → Katalog product sync, with the inline QA validator
// (global rule 4a). Nothing is written to the shop.
//
//   L1  every live product passes validateProduct (name, price ≥ 0, whole-number stock).
//       > 20 % failing → ABORT before writing: almost always a field-mapping
//       mismatch (e.g. the price field moved), and writing would wipe prices.
//   L2  products fetched == the total the API reports, pagination finished.
//       Mismatch → ABORT before writing (a partial page would deactivate the rest).
//   L3  this sync would switch off > 30 % of the connection's live products
//       (and > 5), or the live count fell below half of the last sync →
//       new / changed products are written, deactivation is HELD and the
//       admin sees a warning with "Tetap nonaktifkan" (force = the bypass).
//
// GUARD (4c) false triggers: a seller who really unlisted most of the shop
// (L3 → press "Tetap nonaktifkan"); a shop whose products legitimately lack
// a price, e.g. all variants on pre-order without price (L1 → contact us).
import { db } from '../../db/pool.js';
import { logger } from '../../lib/logger.js';
import { scheduleCatalogKnowledge, validateProduct } from '../store.js';
import { markError, markOk, usableConn, connectionRow } from './connections.js';
import { adapterFor } from './index.js';
import { MarketplaceError, type ExternalProduct } from './types.js';

export interface SyncResult {
  ok: boolean;
  created: number; updated: number; deactivated: number;
  fetched: number; invalid: number; invalidSamples: string[];
  heldDeactivation: number;     // L3: how many would have been switched off
  reason?: string;              // abort / hold reason (Indonesian, shown in the UI)
  at: string;
}

const productKey = (x: ExternalProduct) => x.externalId.split(':').slice(0, 2).join(':');

/** Pure L1 + L2 check — exported for tests. */
export function checkBatch(items: ExternalProduct[], apiTotal: number | null): { valid: ExternalProduct[]; invalid: number; samples: string[]; abort: string | null } {
  const live = items.filter((x) => x.active);
  const valid: ExternalProduct[] = [];
  const samples: string[] = [];
  let invalid = 0;
  for (const x of live) {
    const v = validateProduct({ name: x.name, price: x.price, stock: x.stock, image: x.image, sku: x.sku, description: x.description, category: x.category });
    if (v.ok) valid.push(x); else { invalid++; if (samples.length < 5) samples.push(`${x.name || x.externalId}: ${v.reason}`); }
  }
  if (live.length && invalid / live.length > 0.2) {
    return { valid, invalid, samples, abort: `L1: ${invalid} dari ${live.length} produk aktif tidak valid (mis. harga kosong) — sinkron dibatalkan, tidak ada yang diubah. Kemungkinan format API berubah.` };
  }
  const distinct = new Set(items.map(productKey)).size;
  if (apiTotal !== null && distinct !== apiTotal) {
    return { valid, invalid, samples, abort: `L2: API menyebut ${apiTotal} produk tapi yang terambil ${distinct} — sinkron dibatalkan agar produk tidak salah dinonaktifkan. Coba lagi nanti.` };
  }
  return { valid, invalid, samples, abort: null };
}

/** Pure L3 check — exported for tests. */
export function holdDeactivation(currentLive: number, toDeactivate: number, newLive: number, lastLive: number | null): string | null {
  if (toDeactivate > 5 && currentLive > 0 && toDeactivate / currentLive > 0.3) return `L3: sinkron ini akan menonaktifkan ${toDeactivate} dari ${currentLive} produk aktif (>30%).`;
  if (lastLive !== null && lastLive >= 10 && newLive < lastLive / 2) return `L3: jumlah produk aktif turun dari ${lastLive} ke ${newLive} (>50%).`;
  return null;
}

export async function syncConnection(connectionId: number, opts: { force?: boolean } = {}): Promise<SyncResult> {
  const at = new Date().toISOString();
  const base: SyncResult = { ok: false, created: 0, updated: 0, deactivated: 0, fetched: 0, invalid: 0, invalidSamples: [], heldDeactivation: 0, at };
  const row = await connectionRow(connectionId);
  if (!row) return { ...base, reason: 'Koneksi tidak ditemukan.' };
  const adapter = adapterFor(row.platform);
  const finish = async (r: SyncResult) => {
    await (await db()).query('UPDATE marketplace_connections SET last_sync_at=now(), last_result=$2, updated_at=now() WHERE id=$1', [connectionId, JSON.stringify(r)]);
    logger.info({ connectionId, platform: row.platform, ok: r.ok, created: r.created, updated: r.updated, deactivated: r.deactivated, held: r.heldDeactivation, reason: r.reason }, 'marketplace sync');
    return r;
  };
  if (!adapter.capabilities.products) return finish({ ...base, reason: `Sinkron produk ${row.platform === 'shopee' ? 'Shopee' : 'TikTok'} belum diaktifkan: endpoint belum diverifikasi dengan dokumen resmi.` });

  let page;
  try {
    const conn = await usableConn(connectionId);
    page = await adapter.listProducts(conn);
    await markOk(connectionId);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!(err instanceof MarketplaceError && err.kind === 'auth')) await markError(connectionId, msg);
    return finish({ ...base, reason: `Gagal mengambil produk: ${msg.slice(0, 200)}` });
  }

  const chk = checkBatch(page.items, page.total);
  const res: SyncResult = { ...base, fetched: page.items.length, invalid: chk.invalid, invalidSamples: chk.samples };
  if (chk.abort) return finish({ ...res, reason: chk.abort });

  const pool = await db();
  const seen: string[] = [];
  for (const x of chk.valid) {
    const v = validateProduct({ name: x.name, price: x.price, stock: x.stock, image: x.image, sku: x.sku, description: x.description, category: x.category });
    if (!v.ok) continue;
    const p = v.p;
    seen.push(x.externalId);
    const r = await pool.query<{ inserted: boolean }>(
      `INSERT INTO products (company_id, external_id, sku, name, description, category, price, image, stock, active, source, connection_id, marketplace_url)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,TRUE,$10,$11,$12)
       ON CONFLICT (company_id, external_id) WHERE external_id IS NOT NULL DO UPDATE SET sku=EXCLUDED.sku, name=EXCLUDED.name, description=EXCLUDED.description,
         category=EXCLUDED.category, price=EXCLUDED.price, image=EXCLUDED.image, stock=EXCLUDED.stock, active=TRUE, source=EXCLUDED.source,
         connection_id=EXCLUDED.connection_id, marketplace_url=EXCLUDED.marketplace_url, updated_at=NOW()
       RETURNING (xmax = 0) AS inserted`,
      [row.company_id, x.externalId, p.sku, p.name, p.description, p.category, p.price, p.image, p.stock, row.platform, connectionId, x.url]);
    if (r.rows[0]?.inserted) res.created++; else res.updated++;
  }

  // Deactivate only this connection's own products that are no longer live.
  const cur = (await pool.query<{ live: number; gone: number }>(
    `SELECT count(*) FILTER (WHERE active)::int live, count(*) FILTER (WHERE active AND NOT (external_id = ANY($2::text[])))::int gone
       FROM products WHERE connection_id = $1`, [connectionId, seen])).rows[0]!;
  const last = row.last_result && typeof row.last_result === 'object' ? (row.last_result as Partial<SyncResult>) : null;
  const lastLive = last?.ok ? (last.created ?? 0) + (last.updated ?? 0) : null;
  const hold = opts.force ? null : holdDeactivation(cur.live, cur.gone, seen.length, lastLive);
  if (hold) {
    res.heldDeactivation = cur.gone;
    res.reason = `${hold} Produk baru/berubah sudah disimpan; ${cur.gone} produk BELUM dinonaktifkan. Tekan "Tetap nonaktifkan" bila memang benar.`;
  } else {
    const off = await pool.query(`UPDATE products SET active=FALSE, updated_at=NOW() WHERE connection_id=$1 AND active AND NOT (external_id = ANY($2::text[]))`, [connectionId, seen]);
    res.deactivated = off.rowCount ?? 0;
  }
  res.ok = true;
  scheduleCatalogKnowledge(row.company_id);
  return finish(res);
}

/** Scheduled: every active connection whose last sync is older than `everyMs`. */
export async function syncDueConnections(everyMs = 6 * 3600_000): Promise<void> {
  const rows = (await (await db()).query<{ id: number }>(
    `SELECT id FROM marketplace_connections WHERE status IN ('active','error') AND access_token_enc IS NOT NULL
       AND (last_sync_at IS NULL OR last_sync_at < now() - make_interval(secs => $1))`, [everyMs / 1000])).rows;
  for (const r of rows) await syncConnection(r.id).catch((err) => logger.warn({ err: String(err), connectionId: r.id }, 'scheduled marketplace sync failed'));
}

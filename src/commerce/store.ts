// Catalog + order in chat (owner 2026-11-27). One catalog per company.
//
//   products  — entered on the dashboard, imported from CSV/Excel, or synced
//               from the company's own product feed (a JSON URL + field map).
//   orders    — created from the web widget's cart (server recomputes every
//               price; the browser's numbers are never trusted), paid by
//               manual transfer + proof, confirmed by staff.
//   knowledge — every active product is mirrored as a knowledge chunk
//               (source "catalog:<company>") so the AI answers "berapa harga X?".
//
// CLAUDE.md "never move money": nothing here charges or refunds anyone — the
// customer transfers to the company's own account and staff confirm it.
import { randomBytes } from 'node:crypto';
import * as XLSX from 'xlsx';
import { db } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { dedupeIndex, findSimilarProducts, type DedupeMatch } from './dedupe.js';

// ── settings (companies.commerce) ────────────────────────────────────────────
export interface BankAccount { bank: string; number: string; holder: string }
export interface SyncConfig {
  url: string; itemsPath: string; authHeader: string; authValue: string;
  map: { id: string; name: string; price: string; image: string; description: string; category: string; stock: string; sku: string };
  lastSyncAt?: string | null; lastResult?: string | null;
}
export interface CommerceSettings {
  enabled: boolean;
  currency: string;
  bankAccounts: BankAccount[];
  qrisImage: string | null;         // data:image/… of a static QRIS
  paymentNote: string;              // extra instructions shown with the order
  requireAddress: boolean;
  sync: SyncConfig | null;
  design: CatalogDesign;
}

// How the catalog looks in the chat widget (owner 2026-12-08: "design catalog
// seperti ini, bisa di-update sendiri seperti plugin"). Edited on the dashboard
// (Katalog & Order → Tampilan); the widget reads it from /chatbot/catalog on
// every open, so a change shows without a deploy. Colours are #rrggbb only and
// labels are plain text (the widget sets them with textContent).
export interface CatalogDesign {
  style: 'showcase' | 'compact';  // showcase = big rounded card, price + pill button; compact = the original small card with a +/- stepper
  columns: 1 | 2;
  buttonColor: string;            // "Tambah" pill
  addedColor: string;             // the pill once the product is in the cart
  imageBg: string;                // behind product photos
  radius: number;                 // card corner radius, px
  addLabel: string;
  addedLabel: string;
  showDescription: boolean;
}
export const DEFAULT_DESIGN: CatalogDesign = {
  style: 'showcase', columns: 2, buttonColor: '#2b2f26', addedColor: '#0b8a3e', imageBg: '#efe6da', radius: 18,
  addLabel: 'Tambah', addedLabel: 'Ditambahkan', showDescription: false,
};
export const DEFAULT_SETTINGS: CommerceSettings = {
  enabled: false, currency: 'IDR', bankAccounts: [], qrisImage: null, paymentNote: '', requireAddress: true, sync: null, design: DEFAULT_DESIGN,
};

// ── which markets get the shop (owner 2026-12-08) ────────────────────────────
// "Menu ini akan muncul jika jenis market online shop atau marketplace."
// Guard: the catalog / order features (dashboard menu, widget 🛍️ button, AI
// catalog card, product recommendations) only run for markets whose business
// type is E-commerce or Marketplace (admin/components/markets.tsx presets) —
// so a broker or casino market never shows a shop by accident.
// Falsely blocks: a shop market whose type was set to "Other (describe)" with
// free text, or to another preset (e.g. Retail / F&B that also sells online).
// Bypass: config override `shop_enabled` = true for that market
// (config_overrides, market=<CODE>, key='shop_enabled') turns it on regardless.
export const SHOP_BUSINESS_SUFFIXES = ['an online shop (e-commerce)', 'an online marketplace'] as const;
export function isShopBusiness(desc: unknown): boolean {
  const d = typeof desc === 'string' ? desc.trim() : '';
  return SHOP_BUSINESS_SUFFIXES.some((s) => d.endsWith(`, ${s}`));
}
export async function marketAllowsShop(marketCode: string): Promise<boolean> {
  const { getConfig } = await import('../config/store.js');
  const [force, desc] = await Promise.all([
    getConfig<unknown>(marketCode, 'shop_enabled').catch(() => null),
    getConfig<unknown>(marketCode, 'business_description').catch(() => null),
  ]);
  return force === true || isShopBusiness(desc);
}
/** Shop on for this company: switched on in its settings AND its market is a shop market. */
export async function shopActive(c: { marketCode: string; commerce: unknown }): Promise<boolean> {
  return readSettings(c.commerce).enabled && await marketAllowsShop(c.marketCode);
}
const DEFAULT_MAP: SyncConfig['map'] = { id: 'id', name: 'name', price: 'price', image: 'image', description: 'description', category: 'category', stock: 'stock', sku: 'sku' };

const MAX_IMAGE_BYTES = 1_000_000;
const IMG_DATA_RE = /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/;
const clean = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, max) : '');

export function validImage(v: unknown): string | null | { error: string } {
  if (v == null || v === '') return null;
  if (typeof v !== 'string') return { error: 'Image must be an upload or an https URL.' };
  if (v.startsWith('data:')) {
    if (!IMG_DATA_RE.test(v)) return { error: 'Image must be PNG, JPEG or WebP.' };
    if (Buffer.byteLength(v.split(',')[1] ?? '', 'base64') > MAX_IMAGE_BYTES) return { error: 'Image is larger than 1 MB — compress it first.' };
    return v;
  }
  try { const u = new URL(v); if (u.protocol !== 'https:') return { error: 'Image URL must start with https://' }; return u.toString().slice(0, 1000); }
  catch { return { error: 'Image URL is not valid.' }; }
}

export async function companyRow(market: string, company: string): Promise<{ id: number; name: string; marketId: number; marketCode: string; commerce: unknown } | null> {
  const r = await (await db()).query<{ id: number; name: string; market_id: number; code: string; commerce: unknown }>(
    `SELECT c.id, c.name, c.market_id, m.code, c.commerce FROM companies c JOIN markets m ON m.id = c.market_id
      WHERE (upper(m.code) = upper($1) OR upper(COALESCE(m.ai_market, '')) = upper($1)) AND lower(c.name) = lower($2)
      ORDER BY (upper(m.code) = upper($1)) DESC LIMIT 1`, [market, company]);
  const x = r.rows[0];
  return x ? { id: x.id, name: x.name, marketId: x.market_id, marketCode: x.code, commerce: x.commerce } : null;
}

export function readSettings(raw: unknown): CommerceSettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Partial<CommerceSettings>;
  return {
    ...DEFAULT_SETTINGS, ...o,
    bankAccounts: Array.isArray(o.bankAccounts) ? o.bankAccounts : [],
    sync: o.sync ? { ...o.sync, map: { ...DEFAULT_MAP, ...(o.sync.map ?? {}) } } : null,
    design: { ...DEFAULT_DESIGN, ...(o.design && typeof o.design === 'object' ? o.design : {}) },
  };
}

export function validateSettings(input: unknown, prev: CommerceSettings): { ok: true; settings: CommerceSettings } | { ok: false; reason: string } {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const s: CommerceSettings = { ...prev };
  if (o.enabled !== undefined) s.enabled = o.enabled === true;
  if (o.currency !== undefined) {
    const c = clean(o.currency, 10).toUpperCase();
    if (!/^[A-Z]{3}$/.test(c)) return { ok: false, reason: 'Currency must be a 3-letter code (IDR, USD…).' };
    s.currency = c;
  }
  if (o.bankAccounts !== undefined) {
    if (!Array.isArray(o.bankAccounts) || o.bankAccounts.length > 5) return { ok: false, reason: 'Up to 5 bank accounts.' };
    s.bankAccounts = o.bankAccounts.map((b) => ({ bank: clean((b as BankAccount)?.bank, 40), number: clean((b as BankAccount)?.number, 40), holder: clean((b as BankAccount)?.holder, 80) }))
      .filter((b) => b.bank && b.number);
  }
  if (o.qrisImage !== undefined) {
    if (o.qrisImage === null || o.qrisImage === '') s.qrisImage = null;
    else { const v = validImage(o.qrisImage); if (v && typeof v === 'object') return { ok: false, reason: v.error }; if (typeof v === 'string' && !v.startsWith('data:')) return { ok: false, reason: 'Upload the QRIS image file.' }; s.qrisImage = v; }
  }
  if (o.paymentNote !== undefined) s.paymentNote = clean(o.paymentNote, 500);
  if (o.requireAddress !== undefined) s.requireAddress = o.requireAddress !== false;
  if (o.sync !== undefined) {
    if (o.sync === null) s.sync = null;
    else {
      const x = o.sync as Record<string, unknown>;
      const url = clean(x.url, 1000);
      if (url) { try { if (new URL(url).protocol !== 'https:') return { ok: false, reason: 'Sync URL must be https://' }; } catch { return { ok: false, reason: 'Sync URL is not valid.' }; } }
      const map = { ...DEFAULT_MAP } as SyncConfig['map'];
      const xm = (x.map ?? {}) as Record<string, unknown>;
      for (const k of Object.keys(map) as Array<keyof SyncConfig['map']>) { const v = clean(xm[k], 60); if (v) map[k] = v; }
      // An empty authValue keeps the stored secret (the dashboard never receives it back).
      const authValue = typeof x.authValue === 'string' && x.authValue !== '' ? clean(x.authValue, 500) : prev.sync?.authValue ?? '';
      s.sync = { url, itemsPath: clean(x.itemsPath, 100), authHeader: clean(x.authHeader, 60), authValue, map, lastSyncAt: prev.sync?.lastSyncAt ?? null, lastResult: prev.sync?.lastResult ?? null };
    }
  }
  if (o.design !== undefined) {
    const v = validateDesign(o.design, prev.design);
    if (!v.ok) return v;
    s.design = v.design;
  }
  return { ok: true, settings: s };
}

const HEX_RE = /^#[0-9a-f]{6}$/i;
export function validateDesign(input: unknown, prev: CatalogDesign = DEFAULT_DESIGN): { ok: true; design: CatalogDesign } | { ok: false; reason: string } {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const d: CatalogDesign = { ...prev };
  if (o.style !== undefined) { if (o.style !== 'showcase' && o.style !== 'compact') return { ok: false, reason: 'Unknown catalog style.' }; d.style = o.style; }
  if (o.columns !== undefined) { const n = Number(o.columns); if (n !== 1 && n !== 2) return { ok: false, reason: 'Columns must be 1 or 2.' }; d.columns = n; }
  for (const k of ['buttonColor', 'addedColor', 'imageBg'] as const) {
    if (o[k] === undefined) continue;
    const c = clean(o[k], 7);
    if (!HEX_RE.test(c)) return { ok: false, reason: 'Colours must be #rrggbb.' };
    d[k] = c.toLowerCase();
  }
  if (o.radius !== undefined) { const r = Number(o.radius); if (!Number.isInteger(r) || r < 0 || r > 28) return { ok: false, reason: 'Corner radius must be 0–28.' }; d.radius = r; }
  for (const k of ['addLabel', 'addedLabel'] as const) {
    if (o[k] === undefined) continue;
    const t = clean(o[k], 24);
    if (!t) return { ok: false, reason: 'Button labels cannot be empty.' };
    d[k] = t;
  }
  if (o.showDescription !== undefined) d.showDescription = o.showDescription === true;
  return { ok: true, design: d };
}

/** Settings without secrets, for the dashboard. */
export function publicSettings(s: CommerceSettings): Omit<CommerceSettings, 'sync'> & { sync: (Omit<SyncConfig, 'authValue'> & { hasAuthValue: boolean }) | null } {
  const { sync, ...rest } = s;
  return { ...rest, sync: sync ? { ...(({ authValue: _a, ...k }) => k)(sync), hasAuthValue: !!sync.authValue } : null };
}

export async function saveSettings(companyId: number, s: CommerceSettings): Promise<void> {
  await (await db()).query('UPDATE companies SET commerce = $2 WHERE id = $1', [companyId, JSON.stringify(s)]);
}

// ── products ─────────────────────────────────────────────────────────────────
export interface Product { id: number; sku: string | null; name: string; description: string | null; category: string | null; price: number; image: string | null; stock: number | null; active: boolean; sort: number; source: string; updatedAt: string; marketplaceUrl?: string | null }
type ProductRowDb = { id: number; sku: string | null; name: string; description: string | null; category: string | null; price: string; image: string | null; stock: number | null; active: boolean; sort: number; source: string; updated_at: Date; marketplace_url?: string | null };
const toProduct = (r: ProductRowDb): Product => ({ id: r.id, sku: r.sku, name: r.name, description: r.description, category: r.category, price: Number(r.price), image: r.image, stock: r.stock, active: r.active, sort: r.sort, source: r.source, updatedAt: new Date(r.updated_at).toISOString(), marketplaceUrl: r.marketplace_url ?? null });

export async function listProducts(companyId: number, opts: { activeOnly?: boolean } = {}): Promise<Product[]> {
  const r = await (await db()).query<ProductRowDb>(
    `SELECT id, sku, name, description, category, price, image, stock, active, sort, source, updated_at, marketplace_url FROM products
      WHERE company_id = $1 ${opts.activeOnly ? 'AND active' : ''} ORDER BY sort, lower(name), id`, [companyId]);
  return r.rows.map(toProduct);
}

export function validateProduct(input: unknown): { ok: true; p: Omit<Product, 'id' | 'source' | 'updatedAt'> } | { ok: false; reason: string } {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const name = clean(o.name, 120);
  if (!name) return { ok: false, reason: 'Product name is required.' };
  const price = Number(o.price);
  if (!Number.isFinite(price) || price < 0 || price > 1e12) return { ok: false, reason: 'Price must be a number ≥ 0.' };
  const stock = o.stock === null || o.stock === '' || o.stock === undefined ? null : Number(o.stock);
  if (stock !== null && (!Number.isInteger(stock) || stock < 0)) return { ok: false, reason: 'Stock must be a whole number ≥ 0, or empty (not tracked).' };
  const image = validImage(o.image);
  if (image && typeof image === 'object') return { ok: false, reason: image.error };
  return { ok: true, p: { sku: clean(o.sku, 60) || null, name, description: clean(o.description, 2000) || null, category: clean(o.category, 60) || null, price: Math.round(price * 100) / 100, image: image as string | null, stock, active: o.active !== false, sort: Number.isInteger(Number(o.sort)) ? Number(o.sort) : 0 } };
}

export async function upsertProduct(companyId: number, id: number | null, input: unknown): Promise<{ ok: true; product: Product } | { ok: false; reason: string }> {
  const v = validateProduct(input);
  if (!v.ok) return v;
  const p = v.p;
  const conn = await db();
  const r = id == null
    ? await conn.query<ProductRowDb>(
      `INSERT INTO products (company_id, sku, name, description, category, price, image, stock, active, sort) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING id, sku, name, description, category, price, image, stock, active, sort, source, updated_at`,
      [companyId, p.sku, p.name, p.description, p.category, p.price, p.image, p.stock, p.active, p.sort])
    : await conn.query<ProductRowDb>(
      `UPDATE products SET sku=$3, name=$4, description=$5, category=$6, price=$7, image=$8, stock=$9, active=$10, sort=$11, updated_at=NOW()
        WHERE id=$1 AND company_id=$2 RETURNING id, sku, name, description, category, price, image, stock, active, sort, source, updated_at`,
      [id, companyId, p.sku, p.name, p.description, p.category, p.price, p.image, p.stock, p.active, p.sort]);
  if (!r.rows[0]) return { ok: false, reason: 'Product not found.' };
  scheduleCatalogKnowledge(companyId);
  return { ok: true, product: toProduct(r.rows[0]) };
}

export async function deleteProduct(companyId: number, id: number): Promise<boolean> {
  const r = await (await db()).query('DELETE FROM products WHERE id = $1 AND company_id = $2', [id, companyId]);
  scheduleCatalogKnowledge(companyId);
  return (r.rowCount ?? 0) > 0;
}

export async function productImage(id: number): Promise<{ mime: string; bytes: Buffer } | { url: string } | null> {
  const r = await (await db()).query<{ image: string | null }>('SELECT image FROM products WHERE id = $1 AND active', [id]);
  const img = r.rows[0]?.image;
  if (!img) return null;
  const m = /^data:(image\/[a-z]+);base64,(.+)$/s.exec(img);
  return m ? { mime: m[1]!, bytes: Buffer.from(m[2]!, 'base64') } : { url: img };
}

// ── CSV / Excel import ───────────────────────────────────────────────────────
// Header names (any case, Indonesian or English): name/nama/produk, price/harga,
// description/deskripsi, category/kategori, image/gambar/foto (https URL),
// stock/stok, sku/kode, active/aktif. Rows match existing products by SKU, then name.
const COLS: Record<string, RegExp> = {
  name: /^(name|nama|produk|product|nama produk|product name)$/i, price: /^(price|harga|harga jual)$/i,
  description: /^(description|deskripsi|keterangan|desc)$/i, category: /^(category|kategori)$/i,
  image: /^(image|gambar|foto|image url|url gambar|picture|photo)$/i, stock: /^(stock|stok|qty)$/i,
  sku: /^(sku|kode|code|kode produk)$/i, active: /^(active|aktif|status)$/i,
};
export interface ImportRow { name: string; price: number; description: string; category: string; image: string | null; stock: number | null; sku: string; active: boolean }
/** Read a CSV / Excel file into product rows (row = the spreadsheet row number). */
export function parseImportFile(buf: Buffer): { ok: true; rows: Array<{ row: number; input: ImportRow }> } | { ok: false; reason: string } {
  let rows: unknown[][];
  try {
    // raw: CSV cells stay text, so "79.000" (Indonesian thousands) isn't read as 79 — the price parser below handles it. Excel number cells stay numbers.
    const wb = XLSX.read(buf, { type: 'buffer', raw: true });
    rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]!]!, { header: 1, raw: true, defval: '', blankrows: false });
  } catch { return { ok: false, reason: 'Could not read the file — upload a .csv or .xlsx.' }; }
  if (rows.length < 2) return { ok: false, reason: 'The file has no product rows.' };
  const head = rows[0]!.map((h) => String(h ?? '').trim());
  const idx: Record<string, number> = {};
  for (const [k, re] of Object.entries(COLS)) idx[k] = head.findIndex((h) => re.test(h));
  if (idx.name! < 0 || idx.price! < 0) return { ok: false, reason: 'The first row needs at least the columns "nama" and "harga" (or "name" and "price").' };
  if (rows.length > 2001) return { ok: false, reason: 'Max 2000 products per file.' };
  const cell = (r: unknown[], k: string) => (idx[k]! >= 0 ? r[idx[k]!] : undefined);
  return { ok: true, rows: rows.slice(1).map((r, j) => {
    const priceRaw = cell(r, 'price');
    const price = typeof priceRaw === 'number' ? priceRaw : Number(String(priceRaw ?? '').replace(/[^0-9,.-]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'));
    const activeRaw = String(cell(r, 'active') ?? '').trim().toLowerCase();
    return { row: j + 2, input: {
      name: String(cell(r, 'name') ?? ''), price, description: String(cell(r, 'description') ?? ''), category: String(cell(r, 'category') ?? ''),
      image: String(cell(r, 'image') ?? '').trim() || null, stock: String(cell(r, 'stock') ?? '').trim() === '' ? null : Number(cell(r, 'stock')),
      sku: String(cell(r, 'sku') ?? ''), active: !/^(0|no|tidak|nonaktif|inactive|false)$/.test(activeRaw),
    } };
  }) };
}

// Import plan (owner 2026-12-08: duplicates detected and confirmed before saving).
//   create  — no look-alike → added
//   update  — the SAME product already exists (SKU / name) → it is updated, never doubled
//   confirm — a SIMILAR product exists, or the row repeats an earlier row of the
//             file → the user picks: update that product / add as new / skip
export type ImportDecision = 'new' | 'skip' | `update:${number}`;
export interface ImportPlanRow {
  row: number; name: string; sku: string | null; price: number;
  action: 'create' | 'update' | 'confirm' | 'error';
  error?: string;
  matches: DedupeMatch[];                       // existing catalog products, best first
  inFile?: { row: number; name: string; kind: 'same' | 'similar'; score: number };
  suggested: ImportDecision;
}
export async function planImport(companyId: number, rows: Array<{ row: number; input: ImportRow }>): Promise<ImportPlanRow[]> {
  const existing = await listProducts(companyId);
  const ix = dedupeIndex(existing.map((p) => ({ id: p.id, name: p.name, sku: p.sku, price: p.price })));
  const fileIx = dedupeIndex([]);
  const fileNames = new Map<number, string>();
  return rows.map(({ row, input }) => {
    const v = validateProduct(input);
    const base = { row, name: input.name.trim(), sku: input.sku.trim() || null, price: Number.isFinite(input.price) ? input.price : 0, matches: [] as DedupeMatch[] };
    if (!v.ok) return { ...base, action: 'error' as const, error: v.reason, suggested: 'skip' as const };
    const matches = ix.find({ name: v.p.name, sku: v.p.sku });
    const dupInFile = fileIx.find({ name: v.p.name, sku: v.p.sku })[0];
    fileIx.add({ id: -row, name: v.p.name, sku: v.p.sku }); fileNames.set(row, v.p.name);
    const top = matches[0];
    if (top?.kind === 'same' && !dupInFile) return { ...base, matches, action: 'update' as const, suggested: `update:${top.id}` as const };
    const inFile = dupInFile ? { row: -dupInFile.id, name: fileNames.get(-dupInFile.id) ?? dupInFile.name, kind: dupInFile.kind, score: dupInFile.score } : undefined;
    if (inFile) return { ...base, matches, inFile, action: 'confirm' as const, suggested: 'skip' as const };
    if (top) return { ...base, matches, action: 'confirm' as const, suggested: `update:${top.id}` as const };
    return { ...base, matches, action: 'create' as const, suggested: 'new' as const };
  });
}

export type ImportResult =
  | { ok: true; created: number; updated: number; skipped: number; errors: string[] }
  | { ok: true; preview: true; plan: ImportPlanRow[] }
  | { ok: false; reason: string; needsConfirm?: boolean; plan?: ImportPlanRow[] };
/**
 * opts.preview → only the plan, nothing saved. Without decisions, a file with
 * look-alikes is NOT saved (needsConfirm + plan): the dashboard shows the
 * review, then re-sends the file with the user's decisions (row → decision).
 */
export async function importProducts(companyId: number, buf: Buffer, opts: { preview?: boolean; decisions?: Record<string, string> | null } = {}): Promise<ImportResult> {
  const parsed = parseImportFile(buf);
  if (!parsed.ok) return parsed;
  const plan = await planImport(companyId, parsed.rows);
  if (opts.preview) return { ok: true, preview: true, plan };
  if (!opts.decisions && plan.some((r) => r.action === 'confirm')) return { ok: false, needsConfirm: true, reason: 'Ada produk yang sama / mirip — konfirmasi dulu.', plan };
  const sortOf = new Map((await listProducts(companyId)).map((p) => [p.id, p.sort]));
  let created = 0, updated = 0, skipped = 0; const errors: string[] = [];
  for (const pr of plan) {
    if (pr.action === 'error') { if (errors.length < 20) errors.push(`Baris ${pr.row}: ${pr.error}`); continue; }
    const raw = opts.decisions?.[String(pr.row)] ?? pr.suggested;
    const m = /^update:(\d+)$/.exec(raw);
    const decision: 'new' | 'skip' | number | null = raw === 'new' || raw === 'skip' ? raw : m && sortOf.has(Number(m[1])) ? Number(m[1]) : null;
    if (decision === null) { if (errors.length < 20) errors.push(`Baris ${pr.row}: pilihan tidak valid.`); continue; }
    if (decision === 'skip') { skipped++; continue; }
    const input = parsed.rows.find((r) => r.row === pr.row)!.input;
    const id = decision === 'new' ? null : decision;
    const res = await upsertProduct(companyId, id, { ...input, sort: id ? sortOf.get(id) ?? 0 : 0 });
    if (!res.ok) { if (errors.length < 20) errors.push(`Baris ${pr.row}: ${res.reason}`); continue; }
    if (id) updated++; else created++;
  }
  await (await db()).query("UPDATE products SET source = 'csv' WHERE company_id = $1 AND source = 'manual' AND updated_at > NOW() - interval '5 minutes'", [companyId]);
  return { ok: true, created, updated, skipped, errors };
}

/** Look-alikes of a product being added / renamed on the dashboard (409 until confirmed). */
export async function similarProducts(companyId: number, input: { name?: unknown; sku?: unknown }, excludeId: number | null): Promise<DedupeMatch[]> {
  const name = typeof input.name === 'string' ? input.name : '';
  if (!name.trim()) return [];
  const existing = await listProducts(companyId);
  return findSimilarProducts({ name, sku: typeof input.sku === 'string' ? input.sku : null }, existing.map((p) => ({ id: p.id, name: p.name, sku: p.sku, price: p.price })), excludeId);
}

// ── sync from the company's own product feed ─────────────────────────────────
// GUARD (rule 4c): https only, no private/loopback hosts, 20 s timeout, 5 MB
// cap, max 2000 products. Protects this server from being pointed at internal
// addresses (SSRF) or a huge file. False trigger: a feed on a private network
// — publish it on an https URL (an auth header can protect it).
const PRIVATE_HOST = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[?::1\]?$|\[?f[cd][0-9a-f]{2}:)/i;
const pick = (o: unknown, path: string): unknown => path.split('.').filter(Boolean).reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), o);

export async function syncProducts(companyId: number, s: CommerceSettings): Promise<{ ok: true; created: number; updated: number; deactivated: number } | { ok: false; reason: string }> {
  const cfg = s.sync;
  if (!cfg?.url) return { ok: false, reason: 'Set the product feed URL first.' };
  const u = new URL(cfg.url);
  if (u.protocol !== 'https:' || PRIVATE_HOST.test(u.hostname)) return { ok: false, reason: 'The feed URL must be a public https address.' };
  const headers: Record<string, string> = { accept: 'application/json' };
  if (cfg.authHeader && cfg.authValue) headers[cfg.authHeader] = cfg.authValue;
  let data: unknown;
  try {
    const res = await fetch(u, { headers, signal: AbortSignal.timeout(20_000), redirect: 'error' });
    if (!res.ok) return { ok: false, reason: `The feed answered HTTP ${res.status}.` };
    const text = await res.text();
    if (text.length > 5_000_000) return { ok: false, reason: 'The feed is larger than 5 MB.' };
    data = JSON.parse(text);
  } catch (err) { return { ok: false, reason: `Could not read the feed: ${String(err instanceof Error ? err.message : err).slice(0, 160)}` }; }
  const list = cfg.itemsPath ? pick(data, cfg.itemsPath) : data;
  if (!Array.isArray(list)) return { ok: false, reason: `No product list found${cfg.itemsPath ? ` at "${cfg.itemsPath}"` : ''} — set "Path to the list" (e.g. data.products).` };
  if (list.length > 2000) return { ok: false, reason: 'The feed has more than 2000 products.' };
  const conn = await db();
  let created = 0, updated = 0; const seen: string[] = [];
  for (const item of list) {
    const ext = String(pick(item, cfg.map.id) ?? '').trim().slice(0, 120);
    if (!ext) continue;
    const v = validateProduct({ name: pick(item, cfg.map.name), price: Number(pick(item, cfg.map.price)), description: pick(item, cfg.map.description), category: pick(item, cfg.map.category), image: pick(item, cfg.map.image) || null, stock: pick(item, cfg.map.stock) ?? null, sku: pick(item, cfg.map.sku) });
    if (!v.ok) continue;
    const p = v.p;
    seen.push(ext);
    const r = await conn.query<{ inserted: boolean }>(
      `INSERT INTO products (company_id, external_id, sku, name, description, category, price, image, stock, active, source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,TRUE,'sync')
       ON CONFLICT (company_id, external_id) WHERE external_id IS NOT NULL DO UPDATE SET sku=EXCLUDED.sku, name=EXCLUDED.name, description=EXCLUDED.description,
         category=EXCLUDED.category, price=EXCLUDED.price, image=EXCLUDED.image, stock=EXCLUDED.stock, active=TRUE, updated_at=NOW()
       RETURNING (xmax = 0) AS inserted`,
      [companyId, ext, p.sku, p.name, p.description, p.category, p.price, p.image, p.stock]);
    if (r.rows[0]?.inserted) created++; else updated++;
  }
  const off = await conn.query("UPDATE products SET active = FALSE, updated_at = NOW() WHERE company_id = $1 AND source = 'sync' AND active AND NOT (external_id = ANY($2::text[]))", [companyId, seen]);
  scheduleCatalogKnowledge(companyId);
  return { ok: true, created, updated, deactivated: off.rowCount ?? 0 };
}

// ── catalog → knowledge (AI answers price / product questions) ───────────────
export function formatMoney(n: number, currency: string): string {
  try { return new Intl.NumberFormat('id-ID', { style: 'currency', currency, maximumFractionDigits: currency === 'IDR' ? 0 : 2 }).format(n); }
  catch { return `${currency} ${n}`; }
}
const pendingKb = new Map<number, NodeJS.Timeout>();
export function scheduleCatalogKnowledge(companyId: number): void {
  const t = pendingKb.get(companyId);
  if (t) clearTimeout(t);
  pendingKb.set(companyId, setTimeout(() => { pendingKb.delete(companyId); void rebuildCatalogKnowledge(companyId).catch((err) => logger.warn({ err: String(err), companyId }, 'catalog knowledge rebuild failed')); }, 4000));
}
export async function rebuildCatalogKnowledge(companyId: number): Promise<number> {
  const conn = await db();
  const c = (await conn.query<{ name: string; market_id: number; commerce: unknown }>('SELECT name, market_id, commerce FROM companies WHERE id = $1', [companyId])).rows[0];
  if (!c) return 0;
  const s = readSettings(c.commerce);
  const source = `catalog:${c.name}`;
  const { upsertChunks, deleteChunksBySource } = await import('../retrieval/pgvector.js');
  await deleteChunksBySource(c.market_id, source);
  if (!s.enabled) return 0;
  const products = (await listProducts(companyId, { activeOnly: true })).slice(0, 500);
  if (!products.length) return 0;
  const chunks = products.map((p) => {
    const text = [`Produk: ${p.name}`, `Harga: ${formatMoney(p.price, s.currency)}`, p.category ? `Kategori: ${p.category}` : '', p.sku ? `Kode: ${p.sku}` : '',
      p.stock === null ? '' : p.stock > 0 ? 'Stok: tersedia' : 'Stok: habis', p.description ?? '',
      'Cara pesan: ketik "katalog" atau ketuk tombol Katalog di chat, tambahkan ke keranjang, lalu checkout.'].filter(Boolean).join('\n');
    return { intent: null, lang: 'id', company: c.name, heading: `${p.name} — ${formatMoney(p.price, s.currency)}`, text, sourceFile: source, category: 'sop' };
  });
  return upsertChunks(c.market_id, chunks);
}

// ── orders ───────────────────────────────────────────────────────────────────
export type OrderStatus = 'pending_payment' | 'payment_review' | 'paid' | 'shipped' | 'completed' | 'cancelled';
export const ORDER_STATUSES: OrderStatus[] = ['pending_payment', 'payment_review', 'paid', 'shipped', 'completed', 'cancelled'];
export interface OrderItem { productId: number; name: string; price: number; qty: number }
export interface Order { id: number; code: string; company: string; conversationId: number | null; customerName: string; phone: string; address: string | null; note: string | null; items: OrderItem[]; total: number; currency: string; status: OrderStatus; hasProof: boolean; paymentProofAt: string | null; staffNote: string | null; updatedBy: string | null; createdAt: string; updatedAt: string }
type OrderDb = { id: number; code: string; company: string; conversation_id: number | null; customer_name: string; phone: string; address: string | null; note: string | null; items: OrderItem[]; total: string; currency: string; status: OrderStatus; has_proof: boolean; payment_proof_at: Date | null; staff_note: string | null; updated_by: string | null; created_at: Date; updated_at: Date };
const ORDER_SELECT = `SELECT o.id, o.code, c.name company, o.conversation_id, o.customer_name, o.phone, o.address, o.note, o.items, o.total, o.currency, o.status,
  (o.payment_proof IS NOT NULL) has_proof, o.payment_proof_at, o.staff_note, o.updated_by, o.created_at, o.updated_at FROM orders o JOIN companies c ON c.id = o.company_id`;
const toOrder = (r: OrderDb): Order => ({ id: r.id, code: r.code, company: r.company, conversationId: r.conversation_id, customerName: r.customer_name, phone: r.phone, address: r.address, note: r.note, items: r.items, total: Number(r.total), currency: r.currency, status: r.status, hasProof: r.has_proof, paymentProofAt: r.payment_proof_at ? new Date(r.payment_proof_at).toISOString() : null, staffNote: r.staff_note, updatedBy: r.updated_by, createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString() });

function orderCode(): string {
  const d = new Date(); const ymd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; const b = randomBytes(5);
  return `ORD-${ymd}-${[...b].map((x) => A[x % A.length]).join('')}`;
}

export async function createOrder(input: { companyId: number; chatKey: string; conversationId: number | null; items: unknown; customer: unknown; settings: CommerceSettings }):
  Promise<{ ok: true; order: Order } | { ok: false; reason: string }> {
  const items = Array.isArray(input.items) ? input.items : [];
  const want = new Map<number, number>();
  for (const it of items.slice(0, 50)) {
    const id = Number((it as { productId?: unknown })?.productId); const qty = Number((it as { qty?: unknown })?.qty);
    if (!Number.isInteger(id) || !Number.isInteger(qty) || qty < 1 || qty > 999) return { ok: false, reason: 'Jumlah produk tidak valid.' };
    want.set(id, (want.get(id) ?? 0) + qty);
  }
  if (!want.size) return { ok: false, reason: 'Keranjang masih kosong.' };
  const c = (input.customer && typeof input.customer === 'object' ? input.customer : {}) as Record<string, unknown>;
  const name = clean(c.name, 80), phone = clean(c.phone, 30), address = clean(c.address, 500), note = clean(c.note, 500);
  if (!name) return { ok: false, reason: 'Nama wajib diisi.' };
  if (!/^\+?[0-9][0-9 ()-]{6,24}$/.test(phone)) return { ok: false, reason: 'Nomor HP tidak valid.' };
  if (input.settings.requireAddress && address.length < 8) return { ok: false, reason: 'Alamat pengiriman wajib diisi.' };
  const conn = await db();
  // GUARD: prices, names and stock come from the DB, never from the browser —
  // a tampered cart cannot change a price. Stock is taken with a conditional
  // UPDATE per line (never below 0); if a later line fails, the earlier ones
  // are given back, so a failed checkout leaves stock unchanged.
  const rows = (await conn.query<{ id: number; name: string; price: string; stock: number | null; active: boolean }>(
    'SELECT id, name, price, stock, active FROM products WHERE company_id = $1 AND id = ANY($2::int[])', [input.companyId, [...want.keys()]])).rows;
  const lines: OrderItem[] = [];
  for (const [id, qty] of want) {
    const p = rows.find((r) => r.id === id);
    if (!p || !p.active) return { ok: false, reason: 'Ada produk yang sudah tidak tersedia — muat ulang katalog.' };
    lines.push({ productId: id, name: p.name, price: Number(p.price), qty });
  }
  const taken: OrderItem[] = [];
  for (const l of lines) {
    const u = await conn.query('UPDATE products SET stock = CASE WHEN stock IS NULL THEN NULL ELSE stock - $2 END WHERE id = $1 AND active AND (stock IS NULL OR stock >= $2)', [l.productId, l.qty]);
    if (!u.rowCount) {
      for (const t of taken) await conn.query('UPDATE products SET stock = stock + $2 WHERE id = $1 AND stock IS NOT NULL', [t.productId, t.qty]);
      const left = rows.find((r) => r.id === l.productId)?.stock;
      return { ok: false, reason: `Stok ${l.name} tidak cukup${left != null ? ` (tersisa ${Math.max(0, left)})` : ''}.` };
    }
    taken.push(l);
  }
  const total = Math.round(lines.reduce((sum, l) => sum + l.price * l.qty, 0) * 100) / 100;
  const r = await conn.query<{ id: number }>(
    `INSERT INTO orders (code, company_id, conversation_id, chat_key, customer_name, phone, address, note, items, total, currency)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [orderCode(), input.companyId, input.conversationId, input.chatKey, name, phone, address || null, note || null, JSON.stringify(lines), total, input.settings.currency]);
  scheduleCatalogKnowledge(input.companyId);
  return { ok: true, order: (await getOrder(r.rows[0]!.id))! };
}

export async function getOrder(id: number): Promise<Order | null> {
  const r = await (await db()).query<OrderDb>(`${ORDER_SELECT} WHERE o.id = $1`, [id]);
  return r.rows[0] ? toOrder(r.rows[0]) : null;
}
export async function ordersForChat(chatKey: string): Promise<Order[]> {
  return (await (await db()).query<OrderDb>(`${ORDER_SELECT} WHERE o.chat_key = $1 ORDER BY o.id DESC LIMIT 20`, [chatKey])).rows.map(toOrder);
}
/** Orders by code (ORD-…), within ONE company — a customer often asks from a new chat session. */
export async function ordersByCode(companyId: number, codes: string[]): Promise<Order[]> {
  if (!codes.length) return [];
  return (await (await db()).query<OrderDb>(`${ORDER_SELECT} WHERE o.company_id = $1 AND upper(o.code) = ANY($2::text[]) ORDER BY o.id DESC LIMIT 10`, [companyId, codes.map((c) => c.toUpperCase())])).rows.map(toOrder);
}
export async function listOrders(companyIds: number[], status?: string): Promise<Order[]> {
  const st = status && ORDER_STATUSES.includes(status as OrderStatus) ? status : null;
  return (await (await db()).query<OrderDb>(`${ORDER_SELECT} WHERE o.company_id = ANY($1::int[]) ${st ? 'AND o.status = $2' : ''} ORDER BY o.id DESC LIMIT 500`, st ? [companyIds, st] : [companyIds])).rows.map(toOrder);
}
export async function orderProof(id: number): Promise<{ mime: string; bytes: Buffer } | null> {
  const p = (await (await db()).query<{ p: string | null }>('SELECT payment_proof p FROM orders WHERE id = $1', [id])).rows[0]?.p;
  const m = p ? /^data:([a-z]+\/[a-z0-9.+-]+);base64,(.+)$/s.exec(p) : null;
  return m ? { mime: m[1]!, bytes: Buffer.from(m[2]!, 'base64') } : null;
}

export async function attachProof(chatKey: string, code: string, dataUri: string): Promise<{ ok: true; order: Order } | { ok: false; reason: string }> {
  if (!/^data:(image\/(png|jpe?g|webp)|application\/pdf);base64,/.test(dataUri)) return { ok: false, reason: 'Bukti harus berupa foto (PNG/JPG/WebP) atau PDF.' };
  if (Buffer.byteLength(dataUri.split(',')[1] ?? '', 'base64') > 5_000_000) return { ok: false, reason: 'File bukti maksimal 5 MB.' };
  const r = await (await db()).query<{ id: number }>(
    `UPDATE orders SET payment_proof = $3, payment_proof_at = NOW(), status = CASE WHEN status = 'pending_payment' THEN 'payment_review' ELSE status END, updated_at = NOW()
      WHERE chat_key = $1 AND code = $2 AND status IN ('pending_payment', 'payment_review') RETURNING id`, [chatKey, code, dataUri]);
  if (!r.rows[0]) return { ok: false, reason: 'Order tidak ditemukan atau sudah diproses.' };
  return { ok: true, order: (await getOrder(r.rows[0].id))! };
}

export async function setOrderStatus(id: number, companyIds: number[], status: unknown, staffNote: unknown, by: string | null): Promise<{ ok: true; order: Order; changed: boolean } | { ok: false; reason: string }> {
  if (!ORDER_STATUSES.includes(status as OrderStatus)) return { ok: false, reason: 'Unknown status.' };
  const conn = await db();
  // One statement reads the old status and writes the new one (row lock inside
  // the UPDATE), so two staff clicking at once can't both restock an order.
  const r = (await conn.query<{ old: OrderStatus; items: OrderItem[]; company_id: number }>(
    `WITH cur AS (SELECT id, status FROM orders WHERE id = $1 AND company_id = ANY($2::int[]) FOR UPDATE)
     UPDATE orders o SET status = $3, staff_note = COALESCE($4, o.staff_note), updated_by = $5, updated_at = NOW()
       FROM cur WHERE o.id = cur.id RETURNING cur.status AS old, o.items, o.company_id`,
    [id, companyIds, status, typeof staffNote === 'string' ? clean(staffNote, 500) : null, by])).rows[0];
  if (!r) return { ok: false, reason: 'Order not found.' };
  const changed = r.old !== status;
  // Stock goes back when an order is cancelled, and out again if it is revived.
  if (changed && status === 'cancelled') for (const l of r.items) await conn.query('UPDATE products SET stock = stock + $2 WHERE id = $1 AND stock IS NOT NULL', [l.productId, l.qty]);
  if (changed && r.old === 'cancelled') for (const l of r.items) await conn.query('UPDATE products SET stock = GREATEST(stock - $2, 0) WHERE id = $1 AND stock IS NOT NULL', [l.productId, l.qty]);
  if (changed) scheduleCatalogKnowledge(r.company_id);
  return { ok: true, order: (await getOrder(id))!, changed };
}

// ── chat messages for an order (shown in the widget and the dashboard) ──────
export function paymentInstructions(o: Order, s: CommerceSettings): string {
  const lines = [`🧾 **Pesanan ${o.code}**`, ...o.items.map((i) => `• ${i.name} × ${i.qty} — ${formatMoney(i.price * i.qty, o.currency)}`), `**Total: ${formatMoney(o.total, o.currency)}**`, ''];
  if (s.bankAccounts.length) {
    lines.push('Silakan transfer tepat sesuai total ke:');
    for (const b of s.bankAccounts) lines.push(`🏦 **${b.bank}** ${b.number}${b.holder ? ` a.n. ${b.holder}` : ''}`);
  }
  if (s.qrisImage) lines.push(s.bankAccounts.length ? 'Atau scan QRIS di bawah.' : 'Silakan bayar dengan scan QRIS di bawah.');
  if (s.paymentNote) lines.push('', s.paymentNote);
  lines.push('', 'Setelah transfer, ketuk **Upload bukti transfer** agar pesanan segera kami proses.');
  return lines.join('\n');
}
export const STATUS_MESSAGE: Record<OrderStatus, (o: Order) => string> = {
  pending_payment: (o) => `Pesanan ${o.code} menunggu pembayaran.`,
  payment_review: (o) => `✅ Bukti transfer untuk pesanan ${o.code} sudah kami terima dan sedang dicek. Kami kabari setelah pembayaran terkonfirmasi.`,
  paid: (o) => `💳 Pembayaran pesanan ${o.code} sudah terkonfirmasi. Terima kasih! Pesanan Anda sedang kami siapkan.`,
  shipped: (o) => `🚚 Pesanan ${o.code} sudah dikirim.${o.staffNote ? `\n${o.staffNote}` : ''}`,
  completed: (o) => `🎉 Pesanan ${o.code} selesai. Terima kasih sudah berbelanja!`,
  cancelled: (o) => `Pesanan ${o.code} dibatalkan.${o.staffNote ? `\n${o.staffNote}` : ''} Jika ada pertanyaan, silakan balas pesan ini.`,
};

let seq = 0;
/** Posts a bot message into the order's chat (the widget picks it up with its reply poll). */
export async function postOrderMessage(conversationId: number | null, text: string): Promise<void> {
  if (conversationId == null) return;
  seq += 1;
  await (await db()).query(
    `INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via, auto_sent) VALUES ($1, $2, 'bot', $3, 'livechat', TRUE)`,
    [conversationId, `__async__:order:${Date.now()}:${seq}`, text]);
}

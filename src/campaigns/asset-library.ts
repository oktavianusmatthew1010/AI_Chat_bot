// Gamification brand assets (owner 2026-12-13, scripts/AICS_Gamification.md §3).
//
// GUARD (rule 4c) — unsafe / oversized uploads: the file TYPE is read from its
// bytes (never the name or the browser's mime), dimensions are measured on the
// server, size caps 2 MB (logo / icon / stamp) and 5 MB (large images), and an
// SVG is refused if it carries a script, an event handler, a foreignObject or
// ANY external reference. Protects customers' browsers on the public game page
// and the dashboard. False trigger: a legitimate SVG that links an external
// font or image — export it with the reference embedded / as PNG. Bypass:
// upload PNG/WebP instead.
//
// GUARD (rule 4c) — cross-market leakage: every read and every attach checks
// asset.market_id = the caller's market (assetsOwnedBy), so an id typed from
// another market is refused. False trigger: none known. Bypass: upload the file
// again in this market.
import { createHash } from 'node:crypto';
import { db } from '../db/pool.js';

export const ASSET_KINDS = ['logo', 'logo_dark', 'cover', 'background', 'card', 'stamp', 'mascot', 'reward', 'share'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];
const SMALL: AssetKind[] = ['logo', 'logo_dark', 'stamp'];
export function maxBytesFor(kind: AssetKind): number { return SMALL.includes(kind) ? 2 * 1024 * 1024 : 5 * 1024 * 1024; }

export type ImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/svg+xml';
/** The real type from the first bytes; null = not an image we accept. */
export function sniffImage(buf: Buffer): ImageMime | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  const head = buf.subarray(0, 1024).toString('utf8').replace(/^﻿/, '').trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head)) return 'image/svg+xml';
  return null;
}

/** Why an SVG is unsafe, or null when it is clean. */
export function unsafeSvgReason(svg: string): string | null {
  const t = svg.replace(/<!--[\s\S]*?-->/g, '');
  if (/<script[\s>]/i.test(t)) return 'SVG berisi script.';
  if (/\son[a-z]+\s*=/i.test(t)) return 'SVG berisi event handler (onload/onclick…).';
  if (/<foreignObject[\s>]/i.test(t)) return 'SVG berisi foreignObject.';
  if (/<!ENTITY/i.test(t)) return 'SVG berisi entity.';
  if (/javascript:/i.test(t)) return 'SVG berisi tautan javascript:.';
  // Any href / xlink:href / url(...) / @import that is not a same-document #fragment or an inline data:image.
  const refs = [...t.matchAll(/(?:xlink:)?href\s*=\s*["']([^"']*)["']/gi)].map((m) => m[1]!)
    .concat([...t.matchAll(/url\(\s*["']?([^"')]*)["']?\s*\)/gi)].map((m) => m[1]!));
  if (/@import/i.test(t)) return 'SVG memuat file eksternal (@import).';
  for (const r of refs) if (!(r.startsWith('#') || /^data:image\/(png|jpeg|webp|gif);base64,/i.test(r))) return 'SVG memuat referensi eksternal.';
  return null;
}

export interface ValidatedImage { mime: ImageMime; width: number | null; height: number | null; mobileWebp: Buffer | null }
export async function validateImage(buf: Buffer, kind: AssetKind): Promise<{ ok: true; img: ValidatedImage } | { ok: false; reason: string }> {
  const max = maxBytesFor(kind);
  if (!buf.length) return { ok: false, reason: 'File kosong.' };
  if (buf.length > max) return { ok: false, reason: `File terlalu besar (${(buf.length / 1048576).toFixed(1)} MB). Maksimal ${max / 1048576} MB untuk jenis ini — kecilkan atau ekspor ulang sebagai WebP.` };
  const mime = sniffImage(buf);
  if (!mime) return { ok: false, reason: 'Format tidak didukung. Gunakan PNG, JPG, WebP, atau SVG.' };
  if (mime === 'image/svg+xml') {
    if (!SMALL.includes(kind) && kind !== 'card') return { ok: false, reason: 'SVG hanya untuk logo, ikon stempel, dan kartu. Gunakan JPG/WebP untuk gambar besar.' };
    const why = unsafeSvgReason(buf.toString('utf8'));
    if (why) return { ok: false, reason: `${why} Ekspor ulang tanpa script/referensi luar, atau unggah PNG.` };
    const vb = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(buf.toString('utf8'));
    return { ok: true, img: { mime, width: vb ? Math.round(Number(vb[1])) : null, height: vb ? Math.round(Number(vb[2])) : null, mobileWebp: null } };
  }
  try {
    const { default: sharp } = await import('sharp');
    const meta = await sharp(buf, { failOn: 'error' }).metadata();
    if (!meta.width || !meta.height) return { ok: false, reason: 'Gambar tidak bisa dibaca.' };
    if (meta.width > 6000 || meta.height > 6000) return { ok: false, reason: 'Dimensi maksimal 6000 × 6000 px.' };
    if (meta.width < 32 || meta.height < 32) return { ok: false, reason: 'Gambar terlalu kecil (minimal 32 × 32 px).' };
    // Mobile derivative: ≤ 1080 px wide WebP; the original is kept for editing.
    const mobileWebp = await sharp(buf).rotate().resize({ width: 1080, withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
    return { ok: true, img: { mime, width: meta.width, height: meta.height, mobileWebp } };
  } catch {
    return { ok: false, reason: 'Gambar rusak atau tidak bisa dibaca. Simpan ulang file lalu coba lagi.' };
  }
}

/** Up to 4 dominant colours of a logo (palette suggestion, spec §2 step 2). */
export async function paletteOf(buf: Buffer): Promise<string[]> {
  try {
    const { default: sharp } = await import('sharp');
    const { data, info } = await sharp(buf).resize(48, 48, { fit: 'inside' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const bins = new Map<string, number>();
    for (let i = 0; i < data.length; i += info.channels) {
      if (data[i + 3]! < 160) continue;
      const q = (v: number) => Math.min(255, Math.round(v / 32) * 32);
      const r = q(data[i]!), g = q(data[i + 1]!), b = q(data[i + 2]!);
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      if (max > 235 && min > 235) continue; // near-white background
      const k = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
      bins.set(k, (bins.get(k) ?? 0) + 1);
    }
    return [...bins.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => k);
  } catch { return []; }
}

export interface AssetRow { id: number; kind: string; name: string; tags: string[]; mime: string; width: number | null; height: number | null; bytes: number; createdAt: string; archived: boolean; usedBy: Array<{ id: number; name: string }> }

export async function saveAsset(marketId: number, kind: AssetKind, name: string, buf: Buffer, by: string | null): Promise<{ ok: true; asset: { id: number; palette: string[] } } | { ok: false; reason: string }> {
  const v = await validateImage(buf, kind);
  if (!v.ok) return v;
  const sha = createHash('sha256').update(buf).digest('hex');
  const conn = await db();
  const dupe = (await conn.query<{ id: number }>('SELECT id FROM campaign_assets WHERE market_id = $1 AND sha256 = $2 AND kind = $3 AND archived_at IS NULL LIMIT 1', [marketId, sha, kind])).rows[0];
  const palette = kind.startsWith('logo') && v.img.mime !== 'image/svg+xml' ? await paletteOf(buf) : [];
  if (dupe) return { ok: true, asset: { id: dupe.id, palette } };
  const id = (await conn.query<{ id: number }>(
    `INSERT INTO campaign_assets (market_id, kind, name, mime, width, height, bytes, sha256, original, mobile_webp, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [marketId, kind, name.slice(0, 120), v.img.mime, v.img.width, v.img.height, buf.length, sha, buf, v.img.mobileWebp, by])).rows[0]!.id;
  return { ok: true, asset: { id, palette } };
}

/** The subset of ids that belong to this market (and are not archived unless allowArchived). */
export async function assetsOwnedBy(marketId: number, ids: number[], allowArchived = false): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const r = await (await db()).query<{ id: number }>(
    `SELECT id FROM campaign_assets WHERE market_id = $1 AND id = ANY($2::int[]) ${allowArchived ? '' : 'AND archived_at IS NULL'}`, [marketId, ids]);
  return new Set(r.rows.map((x) => x.id));
}

export async function listAssets(marketId: number, q: { kind?: string; search?: string; archived?: boolean } = {}): Promise<AssetRow[]> {
  const conn = await db();
  const rows = (await conn.query<any>(
    `SELECT id, kind, name, tags, mime, width, height, bytes, created_at, archived_at FROM campaign_assets
      WHERE market_id = $1 AND ($2::text IS NULL OR kind = $2) AND ($3::text IS NULL OR name ILIKE '%' || $3 || '%' OR $3 = ANY(tags))
        AND (archived_at IS NULL) <> $4
      ORDER BY id DESC LIMIT 500`, [marketId, q.kind || null, q.search || null, !!q.archived])).rows;
  // Which campaigns use each asset (draft config or a published version).
  const used = (await conn.query<{ asset: number; id: number; name: string }>(
    `SELECT DISTINCT u.asset, c.id, c.name FROM campaigns c
       CROSS JOIN LATERAL (SELECT unnest(v.asset_ids) asset FROM campaign_versions v WHERE v.campaign_id = c.id
                           UNION SELECT (regexp_matches(c.config::text, '"(?:assetId|darkAssetId|heroAssetId|imageAssetId|backgroundAssetId)": ?([0-9]+)', 'g'))[1]::int) u
      WHERE c.market_id = $1 AND c.type = 'passport'`, [marketId])).rows;
  const by = new Map<number, Array<{ id: number; name: string }>>();
  for (const u of used) by.set(u.asset, [...(by.get(u.asset) ?? []), { id: u.id, name: u.name }]);
  return rows.map((r) => ({
    id: r.id, kind: r.kind, name: r.name, tags: r.tags ?? [], mime: r.mime, width: r.width, height: r.height, bytes: r.bytes,
    createdAt: new Date(r.created_at).toISOString(), archived: !!r.archived_at, usedBy: by.get(r.id) ?? [],
  }));
}

export async function updateAsset(marketId: number, id: number, patch: { name?: string; tags?: string[]; archived?: boolean }): Promise<boolean> {
  const tags = Array.isArray(patch.tags) ? patch.tags.map((t) => String(t).trim().toLowerCase().slice(0, 30)).filter(Boolean).slice(0, 12) : null;
  const r = await (await db()).query(
    `UPDATE campaign_assets SET name = COALESCE($3, name), tags = COALESCE($4, tags),
        archived_at = CASE WHEN $5::boolean IS NULL THEN archived_at WHEN $5 THEN COALESCE(archived_at, NOW()) ELSE NULL END
      WHERE id = $2 AND market_id = $1 RETURNING id`, [marketId, id, typeof patch.name === 'string' ? patch.name.slice(0, 120) : null, tags, patch.archived ?? null]);
  return r.rows.length > 0;
}

/** Bytes to serve. The public page uses mobile WebP when present. A wrong market → null. */
export async function assetBytes(id: number, opts: { marketId?: number; mobile?: boolean }): Promise<{ mime: string; body: Buffer } | null> {
  const r = (await (await db()).query<{ mime: string; original: Buffer; mobile_webp: Buffer | null; market_id: number }>(
    'SELECT mime, original, mobile_webp, market_id FROM campaign_assets WHERE id = $1', [id])).rows[0];
  if (!r || (opts.marketId != null && r.market_id !== opts.marketId)) return null;
  if (opts.mobile && r.mobile_webp) return { mime: 'image/webp', body: r.mobile_webp };
  return { mime: r.mime, body: r.original };
}

// Per-market marketplace app credentials (owner 2026-12-09, L-268).
// Each online-shop market enters its own Shopee Partner ID/Key and TikTok Shop
// (Tokopedia) App Key/Secret/Service ID. Sealed at rest; the UI only ever gets
// the non-secret fields back plus "tersimpan" flags for the secret ones.
import { db } from '../../db/pool.js';
import { open, seal } from '../../lib/secret-box.js';
import { adapterFor } from './index.js';
import type { AppCreds, Platform } from './types.js';

export async function getAppCreds(marketId: number, platform: Platform): Promise<AppCreds | null> {
  const r = (await (await db()).query<{ creds_enc: string }>('SELECT creds_enc FROM marketplace_app_credentials WHERE market_id=$1 AND platform=$2', [marketId, platform])).rows[0];
  if (!r) return null;
  try { return JSON.parse(open(r.creds_enc)) as AppCreds; } catch { return null; }
}

export interface PublicCreds { platform: Platform; configured: boolean; values: Record<string, string>; saved: Record<string, boolean>; updatedBy: string | null; updatedAt: string | null }

/** Safe view for the dashboard: non-secret values, which secrets are stored. */
export async function publicCreds(marketId: number, platform: Platform): Promise<PublicCreds> {
  const a = adapterFor(platform);
  const row = (await (await db()).query<{ updated_by: string | null; updated_at: Date }>('SELECT updated_by, updated_at FROM marketplace_app_credentials WHERE market_id=$1 AND platform=$2', [marketId, platform])).rows[0];
  const c = await getAppCreds(marketId, platform);
  const values: Record<string, string> = {}; const saved: Record<string, boolean> = {};
  for (const f of a.credentialFields) {
    saved[f.key] = !!c?.[f.key];
    if (!f.secret && c?.[f.key]) values[f.key] = c[f.key]!;
  }
  return { platform, configured: a.configured(c), values, saved, updatedBy: row?.updated_by ?? null, updatedAt: row ? new Date(row.updated_at).toISOString() : null };
}

/**
 * Patch semantics: a field left empty keeps its stored value (so the owner can
 * change the Service ID without re-typing the secret). Returns a reason on a
 * malformed value (format only — the platform itself is the real check, at Connect).
 */
export async function saveAppCreds(marketId: number, platform: Platform, patch: Record<string, unknown>, by: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const a = adapterFor(platform);
  const next: AppCreds = { ...(await getAppCreds(marketId, platform)) };
  for (const f of a.credentialFields) {
    const raw = patch[f.key];
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== 'string') return { ok: false, reason: `${f.label} harus berupa teks.` };
    const v = raw.trim();
    if (!v) continue;
    if (f.options && !f.options.includes(v)) return { ok: false, reason: `${f.label} harus salah satu dari: ${f.options.join(', ')}.` };
    if (f.pattern && !f.pattern.test(v)) return { ok: false, reason: `${f.label} tidak valid — cek lagi dari halaman app ${platform === 'shopee' ? 'Shopee Open Platform' : 'TikTok Shop Partner Center'} (salin tanpa spasi).` };
    next[f.key] = v;
  }
  const pub: Record<string, string> = {};
  for (const f of a.credentialFields) if (!f.secret && next[f.key]) pub[f.key] = next[f.key]!;
  await (await db()).query(
    `INSERT INTO marketplace_app_credentials (market_id, platform, creds_enc, public, updated_by) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (market_id, platform) DO UPDATE SET creds_enc=EXCLUDED.creds_enc, public=EXCLUDED.public, updated_by=EXCLUDED.updated_by, updated_at=now()`,
    [marketId, platform, seal(JSON.stringify(next)), JSON.stringify(pub), by]);
  return { ok: true };
}

export async function deleteAppCreds(marketId: number, platform: Platform): Promise<boolean> {
  return ((await (await db()).query('DELETE FROM marketplace_app_credentials WHERE market_id=$1 AND platform=$2', [marketId, platform])).rowCount ?? 0) > 0;
}

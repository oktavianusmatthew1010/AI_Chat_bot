// Voucher codes (owner 2026-12-04): generated automatically when a campaign or
// a points reward hands out a voucher, plus look-up / "mark as used" for the
// agent or cashier who honours the code.
//
// Codes: PREFIX-XXXXXX from crypto.randomInt over 31 unambiguous characters
// (no 0/O/1/I/L), ~887M combinations per prefix; uniqueness is re-checked in
// the market before insert (retry on collision).
//
// GUARD (rule 4c) — double use / expired codes: redeemVoucher() marks a code
// used in ONE conditional UPDATE (used_at IS NULL AND not expired), so two
// cashiers can never both accept the same code. False trigger: an agent who
// wants to honour a code that just expired. Bypass: force=true with a
// mandatory note (dashboard "Tetap pakai"), recorded in used_by / used_note.
import { randomInt } from 'node:crypto';
import { db } from '../db/pool.js';

export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function cleanPrefix(p: string | null | undefined, fallback = ''): string {
  const x = String(p ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  if (x.length >= 2) return x;
  const f = String(fallback).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
  return f.length >= 2 ? f : 'VC';
}
export function generateCode(prefix: string, rand: (n: number) => number = randomInt): string {
  let s = '';
  for (let i = 0; i < 6; i++) s += CODE_ALPHABET[rand(CODE_ALPHABET.length)];
  return `${prefix}-${s}`;
}

type Conn = { query: <R = any>(sql: string, params?: unknown[]) => Promise<{ rows: R[]; rowCount: number }> };
/** Creates + binds a fresh code. Owner = a campaign claim or a points redemption. */
export async function issueAutoCode(o: {
  marketId: number; prefix: string; validDays: number; campaignId?: number | null; claimId?: number | null; prizeKey?: string | null;
  rewardId?: number | null; redemptionId?: number | null; conn?: Conn;
}): Promise<{ code: string; expiresAt: string }> {
  const conn = o.conn ?? (await db());
  const days = Math.min(3650, Math.max(1, Math.floor(o.validDays) || 30));
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = generateCode(o.prefix);
    const r = await conn.query<{ code: string; expires_at: string }>(
      `INSERT INTO campaign_vouchers (campaign_id, prize_key, code, claim_id, reward_id, redemption_id, market_id, auto, issued_at, expires_at)
       SELECT $1, $2, $3, $4, $5, $6, $7, TRUE, NOW(), NOW() + ($8 || ' days')::interval
        WHERE NOT EXISTS (SELECT 1 FROM campaign_vouchers WHERE market_id = $7 AND upper(code) = $3)
       ON CONFLICT DO NOTHING RETURNING code, expires_at`,
      [o.campaignId ?? null, o.prizeKey ?? null, code, o.claimId ?? null, o.rewardId ?? null, o.redemptionId ?? null, o.marketId, String(days)]);
    if (r.rows[0]) return { code: r.rows[0].code, expiresAt: new Date(r.rows[0].expires_at).toISOString() };
  }
  throw new Error('could not generate a unique voucher code');
}

export type VoucherState = 'aktif' | 'dipakai' | 'kedaluwarsa' | 'belum dibagikan';
export interface VoucherRow {
  id: number; code: string; state: VoucherState; source: string; prize: string | null; auto: boolean;
  campaignId: number | null; rewardId: number | null; customerKey: string | null; conversationId: number | null;
  issuedAt: string | null; expiresAt: string | null; usedAt: string | null; usedBy: string | null; usedNote: string | null;
}
const SELECT = `SELECT v.id, v.code, v.auto, v.campaign_id, v.reward_id, v.issued_at, v.expires_at, v.used_at, v.used_by, v.used_note, v.claim_id, v.redemption_id,
    COALESCE(k.name, 'Tukar poin') source, COALESCE(x.prize_label, r.name) prize, COALESCE(x.customer_key, d.customer_key) customer_key,
    COALESCE(x.conversation_id, d.conversation_id) conversation_id, COALESCE(x.created_at, d.created_at) given_at
  FROM campaign_vouchers v
  LEFT JOIN campaigns k ON k.id = v.campaign_id LEFT JOIN campaign_claims x ON x.id = v.claim_id
  LEFT JOIN point_rewards r ON r.id = v.reward_id LEFT JOIN point_redemptions d ON d.id = v.redemption_id`;
function toRow(r: any): VoucherRow {
  const given = !!(r.claim_id || r.redemption_id);
  const expired = r.expires_at && new Date(r.expires_at) <= new Date();
  const state: VoucherState = r.used_at ? 'dipakai' : !given ? 'belum dibagikan' : expired ? 'kedaluwarsa' : 'aktif';
  const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);
  return {
    id: r.id, code: r.code, state, source: r.source, prize: r.prize, auto: !!r.auto, campaignId: r.campaign_id, rewardId: r.reward_id,
    customerKey: r.customer_key, conversationId: r.conversation_id, issuedAt: iso(r.issued_at ?? r.given_at), expiresAt: iso(r.expires_at),
    usedAt: iso(r.used_at), usedBy: r.used_by, usedNote: r.used_note,
  };
}
async function marketIdOf(market: string): Promise<number | null> {
  return (await (await db()).query<{ id: number }>('SELECT id FROM markets WHERE upper(code) = upper($1)', [market])).rows[0]?.id ?? null;
}
export async function lookupVoucher(market: string, code: string): Promise<VoucherRow[]> {
  const mid = await marketIdOf(market);
  const c = String(code ?? '').trim().toUpperCase();
  if (mid == null || !c) return [];
  return (await (await db()).query(`${SELECT} WHERE v.market_id = $1 AND upper(v.code) = $2 ORDER BY v.id DESC LIMIT 20`, [mid, c])).rows.map(toRow);
}
/** Issued codes, newest first. state filter: aktif | dipakai | kedaluwarsa. */
export async function listVouchers(market: string, f: { campaignId?: number; state?: string; q?: string }): Promise<VoucherRow[]> {
  const mid = await marketIdOf(market);
  if (mid == null) return [];
  const st = f.state === 'dipakai' ? 'AND v.used_at IS NOT NULL'
    : f.state === 'kedaluwarsa' ? 'AND v.used_at IS NULL AND v.expires_at <= NOW()'
    : f.state === 'aktif' ? 'AND v.used_at IS NULL AND (v.expires_at IS NULL OR v.expires_at > NOW())' : '';
  return (await (await db()).query(
    `${SELECT} WHERE v.market_id = $1 AND (v.claim_id IS NOT NULL OR v.redemption_id IS NOT NULL) ${st}
       AND ($2::int IS NULL OR v.campaign_id = $2) AND ($3::text IS NULL OR v.code ILIKE '%' || $3 || '%' OR x.customer_key ILIKE '%' || $3 || '%' OR d.customer_key ILIKE '%' || $3 || '%')
     ORDER BY COALESCE(v.issued_at, x.created_at, d.created_at) DESC NULLS LAST, v.id DESC LIMIT 500`,
    [mid, f.campaignId ?? null, f.q?.trim() || null])).rows.map(toRow);
}
export function vouchersCsv(rows: VoucherRow[]): string {
  const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ['code', 'state', 'source', 'prize', 'customer', 'issued_at', 'expires_at', 'used_at', 'used_by', 'used_note'];
  return [head.join(','), ...rows.map((r) => [r.code, r.state, r.source, r.prize, r.customerKey, r.issuedAt, r.expiresAt, r.usedAt, r.usedBy, r.usedNote].map(esc).join(','))].join('\n');
}

/** Marks a code used. Refuses: unknown, never given out, already used, expired (unless force + note). */
export async function redeemVoucher(market: string, code: string, by: string, note: string | null, force = false): Promise<{ ok: true; voucher: VoucherRow } | { ok: false; reason: string; voucher?: VoucherRow }> {
  const mid = await marketIdOf(market);
  const c = String(code ?? '').trim().toUpperCase();
  if (mid == null || !c) return { ok: false, reason: 'Kode tidak ditemukan.' };
  const found = await lookupVoucher(market, c);
  const v = found.find((x) => x.state !== 'belum dibagikan') ?? found[0];
  if (!v) return { ok: false, reason: 'Kode tidak ditemukan.' };
  if (v.state === 'belum dibagikan') return { ok: false, reason: 'Kode ini belum pernah dibagikan ke pelanggan.', voucher: v };
  if (v.state === 'dipakai') return { ok: false, reason: `Kode sudah dipakai${v.usedAt ? ` pada ${new Date(v.usedAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}` : ''}${v.usedBy ? ` oleh ${v.usedBy}` : ''}.`, voucher: v };
  if (v.state === 'kedaluwarsa' && !force) return { ok: false, reason: 'Kode sudah kedaluwarsa.', voucher: v };
  if (v.state === 'kedaluwarsa' && !note?.trim()) return { ok: false, reason: 'Tulis alasan untuk memakai kode yang sudah kedaluwarsa.', voucher: v };
  const r = await (await db()).query(
    `UPDATE campaign_vouchers SET used_at = NOW(), used_by = $2, used_note = $3
      WHERE id = $1 AND used_at IS NULL AND ($4::boolean OR expires_at IS NULL OR expires_at > NOW())`,
    [v.id, by, note?.trim().slice(0, 300) || null, force]);
  if (!r.rowCount) return { ok: false, reason: 'Kode baru saja dipakai / kedaluwarsa — cek ulang.', voucher: (await lookupVoucher(market, c))[0] };
  // Paspor Stempel funnel: voucher_redeemed (passport.ts).
  const pp = (await (await db()).query<{ campaign_id: number; version: number; customer_key: string }>(
    'SELECT p.campaign_id, p.version, p.customer_key FROM campaign_passports p JOIN campaign_vouchers v ON v.claim_id = p.claim_id WHERE v.id = $1', [v.id])).rows[0];
  if (pp) { const { logEvent } = await import('./passport.js'); await logEvent(pp.campaign_id, pp.version, pp.customer_key, 'voucher_redeemed', { by }); }
  return { ok: true, voucher: (await lookupVoucher(market, c)).find((x) => x.id === v.id)! };
}

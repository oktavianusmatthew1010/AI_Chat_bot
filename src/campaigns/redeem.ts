// Points exchange "TUKAR POIN" (owner 2026-12-04). The admin keeps a catalog
// (point_rewards: name, cost, voucher-auto or manual, stock); the customer
// types TUKAR POIN → numbered list → number → "Balas YA" → points spent.
//
//   voucher → an auto-generated code (vouchers.ts) is issued at once;
//   manual  → a PENDING redemption: an agent credits it in BO / the shop and
//             approves it; rejecting refunds the points + stock.
// Nothing here moves money (CLAUDE.md): manual rewards are done by a human.
//
// GUARDS (rule 4c):
//   • Only "YA" spends points — a stray number never does (protects a customer
//     who typed a number for another reason). False trigger: a customer must
//     confirm twice in a hurry. Bypass: none needed.
//   • Risk / RG (riskBlocked): no exchange for a customer with a recent risk
//     escalation. Bypass: Campaign › Pemain → "Izinkan campaign".
//   • Points and stock are spent in ONE conditional statement, one exchange
//     at a time per market (single Node process), so a balance never goes
//     negative and stock never oversells. False trigger: none expected.
import { db } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { cleanPrefix, issueAutoCode } from './vouchers.js';
import type { Lang } from './texts.js';

export interface PointReward {
  id: number; marketId: number; companyId: number | null; name: string; description: string; cost: number; rewardMode: 'voucher' | 'manual';
  stock: number | null; voucherPrefix: string | null; voucherValidDays: number; active: boolean; sort: number;
}
const COLS = 'id, market_id, company_id, name, description, cost, reward_mode, stock, voucher_prefix, voucher_valid_days, active, sort';
const toReward = (r: any): PointReward => ({
  id: r.id, marketId: r.market_id, companyId: r.company_id, name: r.name, description: r.description ?? '', cost: r.cost, rewardMode: r.reward_mode,
  stock: r.stock, voucherPrefix: r.voucher_prefix, voucherValidDays: r.voucher_valid_days, active: !!r.active, sort: r.sort,
});

// ── catalog (admin) ──────────────────────────────────────────────────────────
async function marketId(market: string): Promise<number | null> {
  return (await (await db()).query<{ id: number }>('SELECT id FROM markets WHERE upper(code) = upper($1)', [market])).rows[0]?.id ?? null;
}
export async function listRewards(market: string): Promise<Array<PointReward & { redeemed: number; pending: number }>> {
  const mid = await marketId(market);
  if (mid == null) return [];
  return (await (await db()).query<any>(
    `SELECT ${COLS.split(', ').map((c) => `r.${c}`).join(', ')},
            (SELECT count(*)::int FROM point_redemptions d WHERE d.reward_id = r.id AND d.status <> 'rejected') redeemed,
            (SELECT count(*)::int FROM point_redemptions d WHERE d.reward_id = r.id AND d.status = 'pending') pending
       FROM point_rewards r WHERE r.market_id = $1 ORDER BY r.active DESC, r.sort, r.cost, r.id`, [mid])).rows
    .map((r) => ({ ...toReward(r), redeemed: r.redeemed, pending: r.pending }));
}
export async function saveReward(market: string, id: number | null, input: any, by: string | null): Promise<{ ok: true; reward: PointReward } | { ok: false; reason: string }> {
  const mid = await marketId(market);
  if (mid == null) return { ok: false, reason: 'unknown market' };
  const conn = await db();
  const name = String(input?.name ?? '').trim().slice(0, 80);
  if (!name) return { ok: false, reason: 'Nama hadiah wajib diisi.' };
  const cost = Math.floor(Number(input?.cost));
  if (!(cost >= 1 && cost <= 1_000_000)) return { ok: false, reason: 'Harga poin harus 1–1.000.000.' };
  const mode = input?.rewardMode === 'manual' ? 'manual' : 'voucher';
  const stock = input?.stock === '' || input?.stock == null ? null : Math.max(0, Math.floor(Number(input.stock)) || 0);
  let companyId: number | null = null;
  if (input?.companyId != null && input.companyId !== '') {
    companyId = Number(input.companyId);
    if (!(await conn.query('SELECT 1 FROM companies WHERE id = $1 AND market_id = $2', [companyId, mid])).rowCount) return { ok: false, reason: 'Perusahaan tidak ditemukan di market ini.' };
  }
  const vals = [mid, companyId, name, String(input?.description ?? '').trim().slice(0, 300), cost, mode, stock,
    input?.voucherPrefix ? cleanPrefix(input.voucherPrefix) : null, Math.min(3650, Math.max(1, Math.floor(Number(input?.voucherValidDays)) || 30)),
    input?.active !== false, Math.floor(Number(input?.sort)) || 0];
  const row = id == null
    ? (await conn.query(`INSERT INTO point_rewards (market_id, company_id, name, description, cost, reward_mode, stock, voucher_prefix, voucher_valid_days, active, sort, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING ${COLS}`, [...vals, by])).rows[0]
    : (await conn.query(`UPDATE point_rewards SET company_id=$2, name=$3, description=$4, cost=$5, reward_mode=$6, stock=$7, voucher_prefix=$8, voucher_valid_days=$9, active=$10, sort=$11
         WHERE id = $12 AND market_id = $1 RETURNING ${COLS}`, [...vals, id])).rows[0];
  if (!row) return { ok: false, reason: 'Hadiah tidak ditemukan.' };
  logger.info({ market, rewardId: row.id, by }, 'point reward saved');
  return { ok: true, reward: toReward(row) };
}
export async function deleteReward(market: string, id: number): Promise<{ ok: boolean; deactivated?: boolean }> {
  const mid = await marketId(market);
  const conn = await db();
  const used = (await conn.query('SELECT 1 FROM point_redemptions WHERE reward_id = $1 LIMIT 1', [id])).rowCount > 0;
  if (used) return { ok: (await conn.query('UPDATE point_rewards SET active = FALSE WHERE id = $1 AND market_id = $2', [id, mid])).rowCount > 0, deactivated: true };
  return { ok: (await conn.query('DELETE FROM point_rewards WHERE id = $1 AND market_id = $2', [id, mid])).rowCount > 0 };
}

export interface RedemptionRow { id: number; reward: string; rewardMode: string; customerKey: string; conversationId: number | null; cost: number; voucherCode: string | null; status: string; reviewedBy: string | null; reviewNote: string | null; createdAt: string }
export async function listRedemptions(market: string, status?: string): Promise<RedemptionRow[]> {
  const mid = await marketId(market);
  if (mid == null) return [];
  return (await (await db()).query<any>(
    `SELECT d.*, r.name reward, r.reward_mode FROM point_redemptions d JOIN point_rewards r ON r.id = d.reward_id
      WHERE d.market_id = $1 AND ($2::text IS NULL OR d.status = $2) ORDER BY (d.status = 'pending') DESC, d.id DESC LIMIT 500`, [mid, status || null])).rows
    .map((r) => ({ id: r.id, reward: r.reward, rewardMode: r.reward_mode, customerKey: r.customer_key, conversationId: r.conversation_id, cost: r.cost, voucherCode: r.voucher_code,
      status: r.status, reviewedBy: r.reviewed_by, reviewNote: r.review_note, createdAt: new Date(r.created_at).toISOString() }));
}
/** Manual redemption: approve, or reject = points + stock back. The customer is told in their chat. */
export async function reviewRedemption(market: string, id: number, approve: boolean, note: string | null, by: string): Promise<{ ok: boolean; reason?: string; notified?: boolean }> {
  const mid = await marketId(market);
  if (mid == null) return { ok: false, reason: 'unknown market' };
  const conn = await db();
  const r = (await conn.query<any>(
    `UPDATE point_redemptions d SET status = $3, reviewed_by = $4, review_note = $5, reviewed_at = NOW()
       FROM point_rewards w WHERE d.id = $1 AND d.market_id = $2 AND d.status = 'pending' AND w.id = d.reward_id
     RETURNING d.conversation_id, d.cost, d.customer_key, d.reward_id, w.name`,
    [id, mid, approve ? 'approved' : 'rejected', by, note?.slice(0, 300) || null])).rows[0];
  if (!r) return { ok: false, reason: 'Penukaran tidak ditemukan atau sudah diproses.' };
  if (!approve) {
    await conn.query('UPDATE campaign_players SET points = points + $3, updated_at = NOW() WHERE market_id = $1 AND customer_key = $2', [mid, r.customer_key, r.cost]);
    await conn.query('UPDATE point_rewards SET stock = stock + 1 WHERE id = $1 AND stock IS NOT NULL', [r.reward_id]);
  }
  let notified = false;
  if (r.conversation_id) {
    const lang: Lang = (await conn.query<{ l: string | null }>('SELECT reply_lang l FROM conversations WHERE id = $1', [r.conversation_id])).rows[0]?.l === 'en' ? 'en' : 'id';
    const n = note?.trim();
    const text = approve
      ? (lang === 'en' ? `✅ Your exchange **${r.name}** has been processed.${n ? `\n${n}` : ''}` : `✅ Penukaran **${r.name}** Anda sudah diproses.${n ? `\n${n}` : ''}`)
      : (lang === 'en' ? `Sorry, your exchange **${r.name}** could not be processed${n ? `: ${n}` : '.'} Your ${r.cost} points have been returned.` : `Maaf, penukaran **${r.name}** belum bisa diproses${n ? `: ${n}` : '.'} ${r.cost} poin Anda sudah dikembalikan.`);
    try {
      const { sendAgentReplyToConversation } = await import('../admin/conversation-reply.js');
      notified = (await sendAgentReplyToConversation(market, r.conversation_id, text, by)).ok;
    } catch (err) { logger.warn({ id, err: String(err) }, 'point redemption: customer notify failed'); }
  }
  return { ok: true, notified };
}

// ── chat flow ────────────────────────────────────────────────────────────────
const TTL_MS = 10 * 60_000;
type Pending = { step: 'choose'; ids: number[]; at: number } | { step: 'confirm'; rewardId: number; at: number };
const pending = new Map<number, Pending>();
export const _redeemState = pending;

/** "TUKAR POIN" / "TUKAR" / "TUKAR 2" / "REDEEM" / "REDEEM POINTS 2" → { n? }. */
export function parseRedeem(text: string): { n: number | null } | null {
  const m = /^(?:TUKAR(?: POIN| POINT)?|REDEEM(?: POINTS?)?)(?:\s+(\d{1,2}))?$/.exec(text);
  return m ? { n: m[1] ? Number(m[1]) : null } : null;
}
const YES = /^(YA|IYA|Y|YES|OK|OKE|SETUJU|LANJUT)$/;
const NO = /^(TIDAK|GAK|NGGAK|NO|BATAL|CANCEL|N)$/;

async function availableRewards(marketId: number, companyId: number | null): Promise<PointReward[]> {
  return (await (await db()).query<any>(
    `SELECT ${COLS} FROM point_rewards WHERE market_id = $1 AND active AND (company_id IS NULL OR company_id = $2) ORDER BY sort, cost, id LIMIT 9`,
    [marketId, companyId])).rows.map(toReward);
}
const fmtPts = (n: number) => n.toLocaleString('id-ID');

interface RCtx { marketId: number; companyId: number | null; convId: number; chatKey: string; account: string; lang: Lang; balance: number }
type Out = { text: string; kind: string } | null;

/** The exchange reply for this message, or null (not part of an exchange). `cmdText` = normalised command text. */
export async function redeemTurn(cmdText: string, x: RCtx, blocked: () => Promise<boolean>): Promise<Out> {
  const en = x.lang === 'en';
  const st = pending.get(x.convId);
  if (st && Date.now() - st.at > TTL_MS) pending.delete(x.convId);
  const cur = pending.get(x.convId);
  const cmd = parseRedeem(cmdText);

  if (cur?.step === 'confirm' && !cmd) {
    if (NO.test(cmdText)) { pending.delete(x.convId); return { text: en ? 'Okay, cancelled. Your points are unchanged.' : 'Oke, dibatalkan. Poin Anda tetap.', kind: 'redeem-cancel' }; }
    if (!YES.test(cmdText)) return null;
    pending.delete(x.convId);
    return execute(cur.rewardId, x, blocked);
  }
  let pick: number | null = null;
  if (cmd) pick = cmd.n;
  else if (cur?.step === 'choose' && /^\d{1,2}$/.test(cmdText)) pick = Number(cmdText);
  else return null;

  const list = await availableRewards(x.marketId, x.companyId);
  if (!list.length) return cmd ? { text: en ? 'There are no rewards to exchange points for right now.' : 'Belum ada hadiah yang bisa ditukar dengan poin saat ini.', kind: 'redeem-none' } : null;
  if (await blocked()) return { text: en ? 'Sorry, point exchange is not available for your account right now.' : 'Maaf, penukaran poin belum tersedia untuk akun Anda saat ini.', kind: 'rg-blocked' };
  if (pick == null) {
    pending.set(x.convId, { step: 'choose', ids: list.map((r) => r.id), at: Date.now() });
    const lines = list.map((r, i) => `${i + 1}. **${r.name}** — ${fmtPts(r.cost)} ${en ? 'points' : 'poin'}${r.stock === 0 ? (en ? ' (out of stock)' : ' (habis)') : ''}${r.description ? `\n   ${r.description}` : ''}`);
    return { text: en
      ? `🎁 Exchange your points (you have **${fmtPts(x.balance)}**):\n${lines.join('\n')}\n\nReply with the number of the reward you want.`
      : `🎁 Tukar poin Anda (saldo **${fmtPts(x.balance)}** poin):\n${lines.join('\n')}\n\nBalas dengan nomor hadiah yang Anda mau.`, kind: 'redeem-list' };
  }
  const ids = cur?.step === 'choose' ? cur.ids : list.map((r) => r.id);
  const r = list.find((y) => y.id === ids[pick! - 1]);
  if (!r) return { text: en ? `Please reply with a number from 1 to ${ids.length}.` : `Balas dengan nomor 1 sampai ${ids.length} ya.`, kind: 'redeem-bad' };
  if (r.stock === 0) return { text: en ? `Sorry, **${r.name}** is out of stock.` : `Maaf, **${r.name}** sedang habis.`, kind: 'redeem-out' };
  if (x.balance < r.cost) return { text: en ? `**${r.name}** costs ${fmtPts(r.cost)} points — you have ${fmtPts(x.balance)}, ${fmtPts(r.cost - x.balance)} more to go.` : `**${r.name}** butuh ${fmtPts(r.cost)} poin — poin Anda ${fmtPts(x.balance)}, kurang ${fmtPts(r.cost - x.balance)} lagi.`, kind: 'redeem-short' };
  pending.set(x.convId, { step: 'confirm', rewardId: r.id, at: Date.now() });
  return { text: en
    ? `Exchange **${fmtPts(r.cost)} points** for **${r.name}**? Reply **YES** to confirm or **CANCEL**.`
    : `Tukar **${fmtPts(r.cost)} poin** dengan **${r.name}**? Balas **YA** untuk lanjut atau **BATAL**.`, kind: 'redeem-confirm' };
}

const locks = new Map<string, Promise<unknown>>();
async function withAccountLock<R>(k: string, fn: () => Promise<R>): Promise<R> {
  const prev = locks.get(k) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  locks.set(k, next);
  try { return await next; } finally { if (locks.get(k) === next) locks.delete(k); }
}

async function execute(rewardId: number, x: RCtx, blocked: () => Promise<boolean>): Promise<Out> {
  const en = x.lang === 'en';
  if (await blocked()) return { text: en ? 'Sorry, point exchange is not available for your account right now.' : 'Maaf, penukaran poin belum tersedia untuk akun Anda saat ini.', kind: 'rg-blocked' };
  // One exchange at a time per market (low volume): balance AND stock can never race.
  return withAccountLock(String(x.marketId), async () => {
    const conn = await db();
    const r = (await conn.query<any>(`SELECT ${COLS} FROM point_rewards WHERE id = $1 AND market_id = $2 AND active`, [rewardId, x.marketId])).rows.map(toReward)[0];
    if (!r) return { text: en ? 'That reward is no longer available.' : 'Hadiah itu sudah tidak tersedia.', kind: 'redeem-gone' };
    // Points + stock in ONE statement: both or neither.
    const row = (await conn.query<{ id: number; left: number }>(
      `WITH p AS (UPDATE campaign_players SET points = points - $3, updated_at = NOW()
                   WHERE market_id = $1 AND customer_key = $2 AND points >= $3
                     AND EXISTS (SELECT 1 FROM point_rewards WHERE id = $4 AND (stock IS NULL OR stock > 0)) RETURNING points),
            s AS (UPDATE point_rewards SET stock = stock - 1 WHERE id = $4 AND stock IS NOT NULL AND EXISTS (SELECT 1 FROM p) RETURNING 1)
       INSERT INTO point_redemptions (reward_id, market_id, customer_key, chat_key, conversation_id, cost, status)
       SELECT $4, $1, $2, $5, $6, $3, $7 FROM p RETURNING id, (SELECT points FROM p) "left"`,
      [x.marketId, x.account, r.cost, r.id, x.chatKey, x.convId, r.rewardMode === 'voucher' ? 'issued' : 'pending'])).rows[0];
    if (!row) {
      const bal = (await conn.query<{ points: number }>('SELECT points FROM campaign_players WHERE market_id = $1 AND customer_key = $2', [x.marketId, x.account])).rows[0]?.points ?? 0;
      return bal < r.cost
        ? { text: en ? `Not enough points: ${fmtPts(r.cost)} needed, you have ${fmtPts(bal)}.` : `Poin belum cukup: butuh ${fmtPts(r.cost)}, poin Anda ${fmtPts(bal)}.`, kind: 'redeem-short' }
        : { text: en ? `Sorry, **${r.name}** just ran out.` : `Maaf, **${r.name}** baru saja habis.`, kind: 'redeem-out' };
    }
    if (r.rewardMode === 'manual') {
      return { text: en
        ? `✅ Exchanged ${fmtPts(r.cost)} points for **${r.name}**. Our team will process it and message you here. Points left: **${fmtPts(row.left)}**.`
        : `✅ ${fmtPts(r.cost)} poin ditukar dengan **${r.name}**. Tim kami akan memprosesnya dan mengabari Anda di chat ini. Sisa poin: **${fmtPts(row.left)}**.`, kind: 'redeem-pending' };
    }
    try {
      const v = await issueAutoCode({ marketId: x.marketId, prefix: cleanPrefix(r.voucherPrefix, r.name), validDays: r.voucherValidDays, rewardId: r.id, redemptionId: row.id });
      await conn.query('UPDATE point_redemptions SET voucher_code = $2 WHERE id = $1', [row.id, v.code]);
      const until = new Date(v.expiresAt).toLocaleDateString(en ? 'en-GB' : 'id-ID', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Jakarta' });
      return { text: en
        ? `🎉 Exchanged ${fmtPts(r.cost)} points for **${r.name}**!\nYour code: **${v.code}** (valid until ${until}).\nPoints left: **${fmtPts(row.left)}**.`
        : `🎉 ${fmtPts(r.cost)} poin berhasil ditukar dengan **${r.name}**!\nKode Anda: **${v.code}** (berlaku s/d ${until}).\nSisa poin: **${fmtPts(row.left)}**.`, kind: 'redeem-issued' };
    } catch (err) {
      // Code generation failed: keep the exchange as pending for an agent (points stay spent; reject refunds them).
      await conn.query("UPDATE point_redemptions SET status = 'pending' WHERE id = $1", [row.id]);
      logger.warn({ err: String(err), redemption: row.id }, 'point redemption: voucher code failed → pending');
      return { text: en ? `✅ Exchanged for **${r.name}** — our team will send your code here shortly.` : `✅ Ditukar dengan **${r.name}** — tim kami akan mengirim kodenya di chat ini segera.`, kind: 'redeem-pending' };
    }
  });
}

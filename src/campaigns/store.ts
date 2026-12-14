// Campaign › admin side (owner 2026-12-03): create / edit campaigns, upload
// voucher codes, review manual claims (the customer is told in their chat),
// leaderboard & players. Market-scoped like every /admin/api/markets/:market route.
import { db } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { CAMPAIGN_COLS, type Campaign, toCampaign, _clearCampaignCache } from './engine.js';
import { type CampaignType, levelOf, validKeyword, validateConfig } from './rules.js';
import { cleanPrefix } from './vouchers.js';
import { T } from './texts.js';

async function marketId(market: string): Promise<number | null> {
  return (await (await db()).query<{ id: number }>('SELECT id FROM markets WHERE upper(code) = upper($1)', [market])).rows[0]?.id ?? null;
}

export interface CampaignRow extends Campaign {
  company: string | null;
  claims: number; pending: number; vouchersFree: number; vouchersTotal: number; players: number;
}
export async function listCampaigns(market: string): Promise<CampaignRow[] | null> {
  const mid = await marketId(market);
  if (mid == null) return null;
  const rows = (await (await db()).query<any>(
    `SELECT ${CAMPAIGN_COLS.split(',').map((c) => `k.${c.trim()}`).join(', ')}, co.name company,
            (SELECT count(*)::int FROM campaign_claims x WHERE x.campaign_id = k.id AND x.status NOT IN ('rejected','lost')) claims,
            (SELECT count(*)::int FROM campaign_claims x WHERE x.campaign_id = k.id AND x.status = 'pending') pending,
            (SELECT count(DISTINCT customer_key)::int FROM campaign_claims x WHERE x.campaign_id = k.id) players,
            (SELECT count(*)::int FROM campaign_vouchers v WHERE v.campaign_id = k.id AND v.claim_id IS NULL) vfree,
            (SELECT count(*)::int FROM campaign_vouchers v WHERE v.campaign_id = k.id) vtotal
       FROM campaigns k LEFT JOIN companies co ON co.id = k.company_id
      WHERE k.market_id = $1 AND k.type <> 'passport' ORDER BY (k.status = 'active') DESC, k.id DESC`, [mid])).rows; // Paspor Stempel lives in the Gamification tab
  return rows.map((r) => ({ ...toCampaign(r), company: r.company, claims: r.claims, pending: r.pending, players: r.players, vouchersFree: r.vfree, vouchersTotal: r.vtotal }));
}

const TYPES: CampaignType[] = ['claim', 'spin', 'checkin', 'quiz', 'passport'];
const str = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);
const dateOrNull = (v: unknown): string | null => { if (!v) return null; const d = new Date(String(v)); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };

export async function saveCampaign(market: string, id: number | null, input: any, by: string | null): Promise<{ ok: true; campaign: Campaign } | { ok: false; reason: string }> {
  const mid = await marketId(market);
  if (mid == null) return { ok: false, reason: 'unknown market' };
  const conn = await db();
  const type = input?.type as CampaignType;
  if (!TYPES.includes(type)) return { ok: false, reason: 'Jenis campaign tidak valid.' };
  const name = str(input?.name, 80);
  if (!name) return { ok: false, reason: 'Nama campaign wajib diisi.' };
  const kwRaw = str(input?.keyword, 24).toUpperCase().replace(/\s+/g, '');
  const keyword = kwRaw || null;
  if (keyword && !validKeyword(keyword)) return { ok: false, reason: 'Keyword 3–24 huruf/angka (tanpa spasi) dan tidak boleh sama dengan perintah SPIN/CHECKIN/KUIS/POIN/EVENT/STOP.' };
  if (type === 'claim' && !keyword) return { ok: false, reason: 'Campaign klaim butuh keyword (mis. HOKI12).' };
  let companyId: number | null = null;
  if (input?.companyId != null && input.companyId !== '') {
    companyId = Number(input.companyId);
    const ok = (await conn.query('SELECT 1 FROM companies WHERE id = $1 AND market_id = $2', [companyId, mid])).rowCount > 0;
    if (!ok) return { ok: false, reason: 'Perusahaan tidak ditemukan di market ini.' };
  }
  const cfg = validateConfig(type, input?.config);
  if (!cfg.ok) return cfg;
  const rewardMode = ['voucher', 'manual', 'none'].includes(input?.rewardMode) ? input.rewardMode : 'manual';
  const limitPeriod = ['once', 'day', 'week'].includes(input?.limitPeriod) ? input.limitPeriod : 'once';
  const status = ['draft', 'active', 'paused', 'ended'].includes(input?.status) ? input.status : 'draft';
  const startsAt = dateOrNull(input?.startsAt);
  const endsAt = dateOrNull(input?.endsAt);
  if (startsAt && endsAt && endsAt <= startsAt) return { ok: false, reason: 'Tanggal selesai harus setelah tanggal mulai.' };
  const quota = input?.totalQuota === '' || input?.totalQuota == null ? null : Math.max(1, Math.floor(Number(input.totalQuota)) || 1);
  const vals = [
    mid, companyId, name, type, keyword, str(input?.description, 400), str(input?.terms, 800), startsAt, endsAt, status, rewardMode,
    str(input?.rewardLabel, 120), Math.max(1, Math.floor(Number(input?.perCustomerLimit)) || 1), limitPeriod, quota, !!input?.requireUsername,
    Math.max(0, Math.floor(Number(input?.points)) || 0), JSON.stringify(cfg.config), input?.offerInChat !== false, str(input?.timezone, 40) || 'Asia/Jakarta',
    !!input?.voucherAuto, input?.voucherPrefix ? cleanPrefix(input.voucherPrefix) : null, Math.min(3650, Math.max(1, Math.floor(Number(input?.voucherValidDays)) || 30)),
  ];
  try {
    let row: any;
    if (id == null) {
      row = (await conn.query(
        `INSERT INTO campaigns (market_id, company_id, name, type, keyword, description, terms, starts_at, ends_at, status, reward_mode, reward_label,
           per_customer_limit, limit_period, total_quota, require_username, points, config, offer_in_chat, timezone, voucher_auto, voucher_prefix, voucher_valid_days, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24) RETURNING ${CAMPAIGN_COLS}`, [...vals, by])).rows[0];
    } else {
      row = (await conn.query(
        `UPDATE campaigns SET company_id=$2, name=$3, type=$4, keyword=$5, description=$6, terms=$7, starts_at=$8, ends_at=$9, status=$10, reward_mode=$11,
           reward_label=$12, per_customer_limit=$13, limit_period=$14, total_quota=$15, require_username=$16, points=$17, config=$18, offer_in_chat=$19,
           timezone=$20, voucher_auto=$21, voucher_prefix=$22, voucher_valid_days=$23, updated_at=NOW()
         WHERE id = $24 AND market_id = $1 RETURNING ${CAMPAIGN_COLS}`, [...vals, id])).rows[0];
      if (!row) return { ok: false, reason: 'Campaign tidak ditemukan.' };
    }
    _clearCampaignCache();
    logger.info({ market, campaignId: row.id, status, by }, 'campaign saved');
    return { ok: true, campaign: toCampaign(row) };
  } catch (err) {
    if (/campaigns_keyword_idx/.test(String(err))) return { ok: false, reason: `Keyword ${keyword} sudah dipakai campaign lain di market ini.` };
    throw err;
  }
}

export async function setCampaignStatus(market: string, id: number, status: string): Promise<boolean> {
  const mid = await marketId(market);
  if (mid == null || !['draft', 'active', 'paused', 'ended'].includes(status)) return false;
  const r = await (await db()).query('UPDATE campaigns SET status = $3, updated_at = NOW() WHERE id = $1 AND market_id = $2', [id, mid, status]);
  _clearCampaignCache();
  return r.rowCount > 0;
}

/** A campaign without claims is deleted; one with claims is ended (its history stays). */
export async function deleteCampaign(market: string, id: number): Promise<{ ok: boolean; ended?: boolean }> {
  const mid = await marketId(market);
  if (mid == null) return { ok: false };
  const conn = await db();
  const n = (await conn.query<{ n: number }>('SELECT count(*)::int n FROM campaign_claims WHERE campaign_id = $1', [id])).rows[0]!.n;
  const r = n > 0
    ? await conn.query("UPDATE campaigns SET status = 'ended', updated_at = NOW() WHERE id = $1 AND market_id = $2", [id, mid])
    : await conn.query('DELETE FROM campaigns WHERE id = $1 AND market_id = $2', [id, mid]);
  _clearCampaignCache();
  return { ok: r.rowCount > 0, ended: n > 0 };
}

/** Codes pasted one per line (or comma / tab separated; a CSV's first column). */
export function parseVoucherCodes(text: string): string[] {
  const out = new Set<string>();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    for (const part of line.split(/[,;\t]/)) {
      const c = part.trim().replace(/^"|"$/g, '');
      if (/^[A-Za-z0-9][A-Za-z0-9_\-.]{2,63}$/.test(c) && !/^(code|kode|voucher)$/i.test(c)) out.add(c);
    }
  }
  return [...out];
}
export async function addVouchers(market: string, id: number, text: string, prizeKey: string | null): Promise<{ ok: true; added: number; duplicates: number } | { ok: false; reason: string }> {
  const mid = await marketId(market);
  const conn = await db();
  if (mid == null || !(await conn.query('SELECT 1 FROM campaigns WHERE id = $1 AND market_id = $2', [id, mid])).rowCount) return { ok: false, reason: 'Campaign tidak ditemukan.' };
  const codes = parseVoucherCodes(text).slice(0, 20_000);
  if (!codes.length) return { ok: false, reason: 'Tidak ada kode valid (3–64 huruf/angka per baris).' };
  const pk = prizeKey ? prizeKey.slice(0, 20) : null;
  const r = await conn.query(
    `INSERT INTO campaign_vouchers (campaign_id, prize_key, code, market_id) SELECT $1, $2, unnest($3::text[]), $4 ON CONFLICT (campaign_id, code) DO NOTHING`, [id, pk, codes, mid]);
  return { ok: true, added: r.rowCount, duplicates: codes.length - r.rowCount };
}

export interface ClaimRow {
  id: number; campaignId: number; campaign: string; conversationId: number | null; customerKey: string; channel: string | null; username: string | null;
  prizeLabel: string | null; voucherCode: string | null; points: number; status: string; reviewedBy: string | null; reviewNote: string | null; createdAt: string; reviewedAt: string | null;
}
export async function listClaims(market: string, f: { campaignId?: number; status?: string; q?: string }): Promise<ClaimRow[]> {
  const mid = await marketId(market);
  if (mid == null) return [];
  const rows = (await (await db()).query<any>(
    `SELECT x.*, k.name campaign FROM campaign_claims x JOIN campaigns k ON k.id = x.campaign_id
      WHERE k.market_id = $1 AND ($2::int IS NULL OR x.campaign_id = $2) AND ($3::text IS NULL OR x.status = $3)
        AND ($4::text IS NULL OR x.customer_key ILIKE '%' || $4 || '%' OR x.username ILIKE '%' || $4 || '%' OR x.voucher_code ILIKE '%' || $4 || '%')
      ORDER BY (x.status = 'pending') DESC, x.id DESC LIMIT 500`,
    [mid, f.campaignId ?? null, f.status || null, f.q?.trim() || null])).rows;
  return rows.map((r) => ({
    id: r.id, campaignId: r.campaign_id, campaign: r.campaign, conversationId: r.conversation_id, customerKey: r.customer_key, channel: r.channel,
    username: r.username, prizeLabel: r.prize_label, voucherCode: r.voucher_code, points: r.points, status: r.status, reviewedBy: r.reviewed_by,
    reviewNote: r.review_note, createdAt: new Date(r.created_at).toISOString(), reviewedAt: r.reviewed_at ? new Date(r.reviewed_at).toISOString() : null,
  }));
}
export function claimsCsv(rows: ClaimRow[]): string {
  const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ['id', 'campaign', 'status', 'customer', 'channel', 'username', 'prize', 'voucher_code', 'points', 'created_at', 'reviewed_by', 'review_note'];
  return [head.join(','), ...rows.map((r) => [r.id, r.campaign, r.status, r.customerKey, r.channel, r.username, r.prizeLabel, r.voucherCode, r.points, r.createdAt, r.reviewedBy, r.reviewNote].map(esc).join(','))].join('\n');
}

/** Approve / reject a pending claim; the customer is told in their own chat (any channel). */
export async function reviewClaim(market: string, claimId: number, approve: boolean, note: string | null, by: string): Promise<{ ok: boolean; reason?: string; notified?: boolean }> {
  const mid = await marketId(market);
  if (mid == null) return { ok: false, reason: 'unknown market' };
  const conn = await db();
  const r = (await conn.query<any>(
    `UPDATE campaign_claims x SET status = $3, reviewed_by = $4, review_note = $5, reviewed_at = NOW()
       FROM campaigns k WHERE x.id = $1 AND k.id = x.campaign_id AND k.market_id = $2 AND x.status = 'pending'
     RETURNING x.conversation_id, x.points, x.customer_key, x.prize_label, k.name, k.market_id`,
    [claimId, mid, approve ? 'approved' : 'rejected', by, note?.slice(0, 300) || null])).rows[0];
  if (!r) return { ok: false, reason: 'Klaim tidak ditemukan atau sudah diproses.' };
  // A rejected claim gives its points back.
  if (!approve && r.points > 0) await conn.query('UPDATE campaign_players SET points = GREATEST(0, points - $3), lifetime_points = GREATEST(0, lifetime_points - $3) WHERE market_id = $1 AND customer_key = $2', [r.market_id, r.customer_key, r.points]);
  let notified = false;
  if (r.conversation_id) {
    const lang = (await conn.query<{ l: string | null }>('SELECT reply_lang l FROM conversations WHERE id = $1', [r.conversation_id])).rows[0]?.l === 'en' ? 'en' : 'id';
    const label = r.prize_label && r.prize_label !== r.name ? `${r.name} — ${r.prize_label}` : r.name;
    const text = (approve ? T.reviewApproved : T.reviewRejected)[lang](label, note?.trim() || null);
    try {
      const { sendAgentReplyToConversation } = await import('../admin/conversation-reply.js');
      const res = await sendAgentReplyToConversation(market, r.conversation_id, text, by);
      notified = res.ok;
      if (!res.ok) logger.warn({ claimId, reason: res.reason }, 'campaign claim: customer notify failed');
    } catch (err) { logger.warn({ claimId, err: String(err) }, 'campaign claim: customer notify failed'); }
  }
  return { ok: true, notified };
}

export interface PlayerRow { customerKey: string; displayName: string | null; points: number; level: string; streak: number; bestStreak: number; lastCheckin: string | null; claims: number; optOut: boolean; rgOverride: boolean; conversationId: number | null }
export async function listPlayers(market: string, q?: string): Promise<PlayerRow[]> {
  const mid = await marketId(market);
  if (mid == null) return [];
  const rows = (await (await db()).query<any>(
    `SELECT p.*, p.last_checkin_date::text d,
            (SELECT count(*)::int FROM campaign_claims x JOIN campaigns k ON k.id = x.campaign_id WHERE k.market_id = p.market_id AND x.customer_key = p.customer_key) claims,
            (SELECT c.id FROM conversations c WHERE c.livechat_chat_id = p.last_chat_key) conv
       FROM campaign_players p WHERE p.market_id = $1
        AND ($2::text IS NULL OR p.customer_key ILIKE '%' || $2 || '%' OR p.display_name ILIKE '%' || $2 || '%')
      ORDER BY p.points DESC, p.updated_at DESC LIMIT 200`, [mid, q?.trim() || null])).rows;
  return rows.map((r) => ({
    customerKey: r.customer_key, displayName: r.display_name, points: r.points, level: levelOf(Math.max(r.lifetime_points ?? 0, r.points)).name, streak: r.streak, bestStreak: r.best_streak,
    lastCheckin: r.d, claims: r.claims, optOut: !!r.opt_out_broadcast, rgOverride: !!r.rg_override, conversationId: r.conv,
  }));
}
/**
 * Customer list (owner 2026-12-04): one row per customer who took part in a
 * campaign of this market — built from campaign_claims (every play / claim,
 * won or lost) joined with campaign_players (points, opt-out). With a campaign
 * filter the counts are for that campaign only ("peserta campaign X").
 */
export interface CustomerRow {
  customerKey: string; contact: string; channels: string[]; displayName: string | null; username: string | null;
  campaigns: string[]; plays: number; wins: number; pending: number; lost: number; prizes: string[];
  points: number; level: string; optOut: boolean; firstAt: string; lastAt: string; conversationId: number | null;
  /** Other chat identities saved into this account (SIMPAN POIN / agent merge). */
  links: Array<{ contact: string; method: string }>;
}
export type CustomerSort = 'recent' | 'plays' | 'wins' | 'points';
/** Readable contact: +628… for WhatsApp, the id for the rest. */
export function contactOf(customerKey: string): string {
  if (customerKey.startsWith('member:')) return `username ${customerKey.slice(7)}`;
  if (customerKey.startsWith('wa:')) { const id = customerKey.slice(3).replace(/@.*$/, ''); return /^\d{6,}$/.test(id) ? `+${id}` : id; }
  return customerKey.replace(/^(telegram|line):(\d+:)?/, '').replace(/^__sandbox__:/, 'widget ');
}
export async function listCustomers(market: string, f: { campaignId?: number; channel?: string; q?: string; result?: string; sort?: CustomerSort }): Promise<CustomerRow[]> {
  const mid = await marketId(market);
  if (mid == null) return [];
  const order = { recent: 'last_at DESC', plays: 'plays DESC, last_at DESC', wins: 'wins DESC, last_at DESC', points: 'points DESC, last_at DESC' }[f.sort ?? 'recent'] ?? 'last_at DESC';
  const having = f.result === 'won' ? 'HAVING count(*) FILTER (WHERE x.status IN (\'issued\',\'approved\',\'done\')) > 0'
    : f.result === 'pending' ? 'HAVING count(*) FILTER (WHERE x.status = \'pending\') > 0'
    : f.result === 'none' ? 'HAVING count(*) FILTER (WHERE x.status IN (\'issued\',\'approved\',\'done\',\'pending\')) = 0' : '';
  const rows = (await (await db()).query<any>(
    `SELECT x.customer_key,
            array_agg(DISTINCT x.channel) FILTER (WHERE x.channel IS NOT NULL) channels,
            (array_agg(x.username ORDER BY x.id DESC) FILTER (WHERE x.username IS NOT NULL))[1] username,
            array_agg(DISTINCT k.name) campaigns,
            count(*)::int plays,
            count(*) FILTER (WHERE x.status IN ('issued','approved','done'))::int wins,
            count(*) FILTER (WHERE x.status = 'pending')::int pending,
            count(*) FILTER (WHERE x.status = 'lost')::int lost,
            (array_agg(x.prize_label ORDER BY x.id DESC) FILTER (WHERE x.status IN ('issued','approved','done','pending') AND x.prize_label IS NOT NULL))[1:3] prizes,
            min(x.created_at) first_at, max(x.created_at) last_at,
            (array_agg(x.conversation_id ORDER BY x.id DESC) FILTER (WHERE x.conversation_id IS NOT NULL))[1] conv,
            (SELECT array_agg(l.from_key || '|' || l.method ORDER BY l.created_at) FROM campaign_player_links l WHERE l.market_id = $1 AND l.to_key = x.customer_key) links,
            max(p.display_name) display_name, COALESCE(max(p.points), 0)::int points, COALESCE(max(p.lifetime_points), 0)::int lifetime, COALESCE(bool_or(p.opt_out_broadcast), false) opt_out
       FROM campaign_claims x JOIN campaigns k ON k.id = x.campaign_id
       LEFT JOIN campaign_players p ON p.market_id = k.market_id AND p.customer_key = x.customer_key
      WHERE k.market_id = $1 AND ($2::int IS NULL OR x.campaign_id = $2) AND ($3::text IS NULL OR x.channel = $3)
        AND ($4::text IS NULL OR x.customer_key ILIKE '%' || $4 || '%' OR x.username ILIKE '%' || $4 || '%' OR p.display_name ILIKE '%' || $4 || '%')
      GROUP BY x.customer_key ${having}
      ORDER BY ${order} LIMIT 1000`,
    [mid, f.campaignId ?? null, f.channel || null, f.q?.trim() || null])).rows;
  return rows.map((r) => ({
    customerKey: r.customer_key, contact: contactOf(r.customer_key), channels: r.channels ?? [], displayName: r.display_name, username: r.username,
    campaigns: r.campaigns ?? [], plays: r.plays, wins: r.wins, pending: r.pending, lost: r.lost, prizes: r.prizes ?? [],
    points: r.points, level: levelOf(Math.max(r.lifetime, r.points)).name, optOut: !!r.opt_out,
    firstAt: new Date(r.first_at).toISOString(), lastAt: new Date(r.last_at).toISOString(), conversationId: r.conv ?? null,
    links: (r.links ?? []).map((x: string) => { const i = x.lastIndexOf('|'); return { contact: contactOf(x.slice(0, i)), method: x.slice(i + 1) }; }),
  }));
}
export function customersCsv(rows: CustomerRow[]): string {
  const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ['contact', 'name', 'username', 'channels', 'campaigns', 'plays', 'wins', 'pending', 'lost', 'recent_prizes', 'points', 'level', 'broadcast_opt_out', 'first_at', 'last_at'];
  return [head.join(','), ...rows.map((r) => [r.contact, r.displayName, r.username, r.channels.join(' '), r.campaigns.join(' | '), r.plays, r.wins, r.pending, r.lost,
    r.prizes.join(' | '), r.points, r.level, r.optOut ? 'yes' : 'no', r.firstAt, r.lastAt].map(esc).join(','))].join('\n');
}
/**
 * Agent merge (Pelanggan › Gabungkan): `to` may be a contact (+62…, as shown),
 * a raw key, or "username abc". Used after checking the customer's identity —
 * the bypass for the username guard in identity.ts.
 */
export function keyFromInput(v: string): string | null {
  const t = v.trim();
  if (!t) return null;
  const u = /^(?:username|member:)\s*([A-Za-z0-9._-]{3,32})$/i.exec(t);
  if (u) return `member:${u[1]!.toLowerCase()}`;
  const phone = t.replace(/[\s-]/g, '');
  if (/^\+?\d{8,15}$/.test(phone)) return `wa:${phone.replace(/^\+/, '')}@c.us`;
  if (/^(wa|telegram|line|__sandbox__):/.test(t)) return t;
  return null;
}
export async function mergeCustomers(market: string, from: string, to: string, by: string): Promise<{ ok: true; moved: number; total: number } | { ok: false; reason: string }> {
  const mid = await marketId(market);
  if (mid == null) return { ok: false, reason: 'unknown market' };
  const toKey = keyFromInput(to);
  if (!from || !toKey) return { ok: false, reason: 'Tujuan tidak valid. Isi nomor WhatsApp (+62…) atau "username abc".' };
  const { accountKey, mergeInto } = await import('./identity.js');
  const target = await accountKey(mid, toKey);
  const r = await mergeInto(mid, await accountKey(mid, from), target, 'admin', by);
  return r.ok ? r : { ok: false, reason: r.reason === 'cycle' || r.reason === 'same account' ? 'Kedua pelanggan sudah satu akun.' : r.reason };
}
export async function setPlayerFlags(market: string, customerKey: string, f: { rgOverride?: boolean; optOut?: boolean }): Promise<boolean> {
  const mid = await marketId(market);
  if (mid == null) return false;
  const r = await (await db()).query(
    `UPDATE campaign_players SET rg_override = COALESCE($3, rg_override), opt_out_broadcast = COALESCE($4, opt_out_broadcast), updated_at = NOW()
      WHERE market_id = $1 AND customer_key = $2`, [mid, customerKey, f.rgOverride ?? null, f.optOut ?? null]);
  return r.rowCount > 0;
}

/** Ready-to-share links per campaign: wa.me per linked WhatsApp number of the company (or of every company when market-wide). */
export async function shareLinks(market: string, id: number): Promise<{ trigger: string; whatsapp: Array<{ label: string; url: string }>; text: string } | null> {
  const mid = await marketId(market);
  if (mid == null) return null;
  const conn = await db();
  const c = (await conn.query<any>(`SELECT ${CAMPAIGN_COLS} FROM campaigns WHERE id = $1 AND market_id = $2`, [id, mid])).rows[0];
  if (!c) return null;
  const k = toCampaign(c);
  const { triggerOf } = await import('./texts.js');
  const trigger = triggerOf(k);
  const nums = (await conn.query<{ me: string | null; label: string | null; company: string }>(
    `SELECT w.me, w.label, co.name company FROM whatsapp_numbers w JOIN companies co ON co.id = w.company_id
      WHERE co.market_id = $1 AND ($2::int IS NULL OR co.id = $2) AND w.me IS NOT NULL ORDER BY w.id`, [mid, k.companyId])).rows;
  const whatsapp = nums.map((n) => {
    const digits = (n.me ?? '').split(' ')[0]!.replace(/\D/g, '');
    return { label: `${n.company}${n.label ? ` · ${n.label}` : ''} (+${digits})`, url: `https://wa.me/${digits}?text=${encodeURIComponent(trigger)}` };
  }).filter((x) => /wa\.me\/\d{6,}/.test(x.url));
  const text = `🎁 ${k.name}${k.description ? ` — ${k.description}` : ''}\nChat kami dan ketik *${trigger}* untuk ikut!${whatsapp[0] ? `\n👉 ${whatsapp[0].url}` : ''}${k.terms ? `\nS&K: ${k.terms}` : ''}`;
  return { trigger, whatsapp, text };
}

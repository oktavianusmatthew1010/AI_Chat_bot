// Paspor Stempel engine (owner 2026-12-13, scripts/AICS_Gamification.md §5–7):
// publish / restore versions, the daily stamp code, join, stamp, voucher on
// completion, the funnel events and the report. Rules live in
// passport-rules.ts (pure); vouchers reuse engine.ts award() (pool or auto
// code, atomic, alert on empty pool).
//
// Versions (spec §6): customers join the campaign's live_version and keep it
// — republishing changes the rules / look for NEW participants only.
import { randomBytes, randomInt } from 'node:crypto';
import { db } from '../db/pool.js';
import { type Campaign, type CampaignCtx, awardFor, withCampaignLock, CAMPAIGN_COLS, toCampaign, _clearCampaignCache } from './engine.js';
import { accountKey } from './identity.js';
import { localDate } from './rules.js';
import {
  type PassportConfig, type PassportState, type PassportScreen, STAMP_CODE_ALPHABET, WRONG_CODE_DAILY_LIMIT,
  assetIdsOf, fillVars, fmtDate, missionEnd, screenFor, stampDecision, validatePassportConfig,
} from './passport-rules.js';
import { assetsOwnedBy } from './asset-library.js';

type Lang = 'id' | 'en';
export type PassportEvent = 'welcome_viewed' | 'joined' | 'stamp_earned' | 'mission_completed' | 'voucher_issued' | 'voucher_redeemed';

export async function logEvent(campaignId: number, version: number | null, customerKey: string | null, event: PassportEvent, detail: Record<string, unknown> = {}): Promise<void> {
  await (await db()).query('INSERT INTO campaign_events (campaign_id, version, customer_key, event, detail) VALUES ($1, $2, $3, $4, $5)',
    [campaignId, version, customerKey, event, JSON.stringify(detail)]).catch(() => {});
}

// ── versions ─────────────────────────────────────────────────────────────────
export async function versionConfig(campaignId: number, version: number): Promise<PassportConfig | null> {
  const r = (await (await db()).query<{ config: unknown }>('SELECT config FROM campaign_versions WHERE campaign_id = $1 AND version = $2', [campaignId, version])).rows[0];
  if (!r) return null;
  const v = validatePassportConfig(r.config);
  return v.ok ? v.config : null;
}
export async function liveVersion(campaignId: number): Promise<number | null> {
  return (await (await db()).query<{ v: number | null }>('SELECT live_version v FROM campaigns WHERE id = $1', [campaignId])).rows[0]?.v ?? null;
}

/** Publish the draft as a new version (assets must belong to the market). */
export async function publish(marketId: number, campaignId: number, by: string | null, note = ''): Promise<{ ok: true; version: number } | { ok: false; reason: string }> {
  const conn = await db();
  const c = (await conn.query<any>(`SELECT ${CAMPAIGN_COLS} FROM campaigns WHERE id = $1 AND market_id = $2 AND type = 'passport'`, [campaignId, marketId])).rows[0];
  if (!c) return { ok: false, reason: 'Campaign tidak ditemukan.' };
  const v = validatePassportConfig(c.config);
  if (!v.ok) return v;
  const ids = assetIdsOf(v.config);
  const owned = await assetsOwnedBy(marketId, ids);
  const missing = ids.filter((i) => !owned.has(i));
  if (missing.length) return { ok: false, reason: `Aset #${missing.join(', #')} tidak ditemukan atau sudah diarsipkan. Ganti asetnya dulu.` };
  if (c.reward_mode === 'voucher' && !c.voucher_auto) {
    const free = (await conn.query<{ n: number }>('SELECT count(*)::int n FROM campaign_vouchers WHERE campaign_id = $1 AND claim_id IS NULL', [campaignId])).rows[0]!.n;
    if (!free) return { ok: false, reason: 'Belum ada kode voucher. Nyalakan "Kode otomatis" atau upload kode voucher dulu.' };
  }
  const version = (await conn.query<{ v: number }>('SELECT COALESCE(MAX(version), 0) + 1 v FROM campaign_versions WHERE campaign_id = $1', [campaignId])).rows[0]!.v;
  await conn.query('INSERT INTO campaign_versions (campaign_id, version, config, asset_ids, note, published_by) VALUES ($1, $2, $3, $4, $5, $6)',
    [campaignId, version, JSON.stringify(v.config), ids, note.slice(0, 200), by]);
  await conn.query('UPDATE campaigns SET live_version = $2, voucher_valid_days = $3, updated_at = NOW() WHERE id = $1', [campaignId, version, v.config.reward.validDays]);
  _clearCampaignCache();
  return { ok: true, version };
}

/** Copy a published version back into the draft (then publish again to make it live). */
export async function restoreVersion(marketId: number, campaignId: number, version: number): Promise<boolean> {
  const conn = await db();
  const r = await conn.query(
    `UPDATE campaigns c SET config = v.config, updated_at = NOW() FROM campaign_versions v
      WHERE c.id = $1 AND c.market_id = $2 AND v.campaign_id = c.id AND v.version = $3 RETURNING c.id`, [campaignId, marketId, version]);
  _clearCampaignCache();
  return r.rows.length > 0;
}

export async function listVersions(campaignId: number): Promise<Array<{ version: number; note: string; publishedBy: string | null; publishedAt: string; participants: number }>> {
  const r = await (await db()).query<any>(
    `SELECT v.version, v.note, v.published_by, v.published_at,
            (SELECT count(*)::int FROM campaign_passports p WHERE p.campaign_id = v.campaign_id AND p.version = v.version) n
       FROM campaign_versions v WHERE v.campaign_id = $1 ORDER BY v.version DESC`, [campaignId]);
  return r.rows.map((x) => ({ version: x.version, note: x.note, publishedBy: x.published_by, publishedAt: new Date(x.published_at).toISOString(), participants: x.n }));
}

// ── daily stamp code ─────────────────────────────────────────────────────────
function newCode(): string {
  for (;;) {
    const c = Array.from({ length: 5 }, () => STAMP_CODE_ALPHABET[randomInt(STAMP_CODE_ALPHABET.length)]).join('');
    if (/\d/.test(c) && /[A-Z]/.test(c)) return c;
  }
}
export async function stampCodeFor(campaignId: number, day: string): Promise<string> {
  const conn = await db();
  await conn.query('INSERT INTO campaign_stamp_codes (campaign_id, local_date, code) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [campaignId, day, newCode()]);
  return (await conn.query<{ code: string }>('SELECT code FROM campaign_stamp_codes WHERE campaign_id = $1 AND local_date = $2', [campaignId, day])).rows[0]!.code;
}

// ── passports ────────────────────────────────────────────────────────────────
interface PassportRow { id: number; version: number; joinedAt: string; state: PassportState; claimId: number | null; voucherCode: string | null }
export async function passportOf(campaignId: number, ck: string): Promise<PassportRow | null> {
  const conn = await db();
  const p = (await conn.query<any>(
    `SELECT p.id, p.version, p.joined_at, p.joined_date::text jd, p.expires_at, p.completed_at, p.claim_id, p.voucher_code, v.used_at
       FROM campaign_passports p LEFT JOIN campaign_vouchers v ON v.claim_id = p.claim_id AND p.claim_id IS NOT NULL
      WHERE p.campaign_id = $1 AND p.customer_key = $2`, [campaignId, ck])).rows[0];
  if (!p) return null;
  const dates = (await conn.query<{ d: string }>('SELECT local_date::text d FROM campaign_stamps WHERE passport_id = $1 ORDER BY local_date', [p.id])).rows.map((r) => r.d);
  return {
    id: p.id, version: p.version, joinedAt: new Date(p.joined_at).toISOString(), claimId: p.claim_id, voucherCode: p.voucher_code,
    state: { joinedDate: p.jd, expiresAt: new Date(p.expires_at).toISOString(), stampDates: dates, completedAt: p.completed_at ? new Date(p.completed_at).toISOString() : null, voucherUsedAt: p.used_at ? new Date(p.used_at).toISOString() : null },
  };
}

export type JoinResult = { ok: true; passport: PassportRow; created: boolean } | { ok: false; reason: 'not-published' | 'quota-full' };
export async function join(c: Campaign, ctx: CampaignCtx): Promise<JoinResult> {
  const ck = await accountKey(ctx.scope.marketId, ctx.chatKey);
  const have = await passportOf(c.id, ck);
  if (have) return { ok: true, passport: have, created: false };
  return withCampaignLock(c.id, async () => {
    const again = await passportOf(c.id, ck);
    if (again) return { ok: true as const, passport: again, created: false };
    const version = await liveVersion(c.id);
    if (!version) return { ok: false as const, reason: 'not-published' as const };
    const cfg = await versionConfig(c.id, version);
    if (!cfg) return { ok: false as const, reason: 'not-published' as const };
    const conn = await db();
    if (cfg.rules.participantLimit != null) {
      const n = (await conn.query<{ n: number }>('SELECT count(*)::int n FROM campaign_passports WHERE campaign_id = $1', [c.id])).rows[0]!.n;
      if (n >= cfg.rules.participantLimit) return { ok: false as const, reason: 'quota-full' as const };
    }
    const exp = missionEnd(ctx.now, cfg.rules.durationDays);
    await conn.query(
      `INSERT INTO campaign_passports (campaign_id, version, market_id, customer_key, chat_key, conversation_id, joined_at, joined_date, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (campaign_id, customer_key) DO NOTHING`,
      [c.id, version, c.marketId, ck, ctx.chatKey, ctx.convId, ctx.now, localDate(ctx.now, c.timezone), exp]);
    await logEvent(c.id, version, ck, 'joined');
    return { ok: true as const, passport: (await passportOf(c.id, ck))!, created: true };
  });
}

export type StampResult =
  | { ok: true; count: number; target: number; completed: boolean; voucher: { code: string | null; status: string; expiresAt: string | null } | null; passport: PassportRow }
  | { ok: false; reason: 'wrong-code' | 'too-many-wrong' | 'same-day' | 'expired' | 'completed' | 'not-joined' | 'not-published' | 'quota-full' };

/**
 * One stamp for today. `code` = what the customer typed (checked against
 * today's code); `admin` = granted from the dashboard (no code). `quietWrong`
 * = a bare code-looking message: a mismatch still counts as a wrong attempt
 * but the caller answers nothing (it may be a username).
 */
export async function stamp(c: Campaign, ctx: CampaignCtx, o: { code?: string; admin?: string | null; autoJoin?: boolean }): Promise<StampResult> {
  const ck = await accountKey(ctx.scope.marketId, ctx.chatKey);
  const today = localDate(ctx.now, c.timezone);
  const conn = await db();
  if (o.admin == null) {
    const att = (await conn.query<{ wrong: number }>('SELECT wrong FROM campaign_stamp_attempts WHERE campaign_id = $1 AND customer_key = $2 AND local_date = $3', [c.id, ck, today])).rows[0]?.wrong ?? 0;
    if (att >= WRONG_CODE_DAILY_LIMIT) return { ok: false, reason: 'too-many-wrong' };
    const good = (o.code ?? '').toUpperCase() === (await stampCodeFor(c.id, today));
    if (!good) {
      await conn.query(
        `INSERT INTO campaign_stamp_attempts (campaign_id, customer_key, local_date, wrong) VALUES ($1, $2, $3, 1)
         ON CONFLICT (campaign_id, customer_key, local_date) DO UPDATE SET wrong = campaign_stamp_attempts.wrong + 1`, [c.id, ck, today]);
      return { ok: false, reason: att + 1 >= WRONG_CODE_DAILY_LIMIT ? 'too-many-wrong' : 'wrong-code' };
    }
  }
  let p = await passportOf(c.id, ck);
  if (!p) {
    if (!o.autoJoin) return { ok: false, reason: 'not-joined' };
    const j = await join(c, ctx);
    if (!j.ok) return { ok: false, reason: j.reason };
    p = j.passport;
  }
  const cfg = await versionConfig(c.id, p.version);
  if (!cfg) return { ok: false, reason: 'not-published' };
  return withCampaignLock(c.id, async () => {
    const cur = (await passportOf(c.id, ck))!;
    const d = stampDecision(cur.state, today, ctx.now, cfg.rules.target);
    if (!d.ok) return { ok: false as const, reason: d.reason };
    const ins = await conn.query('INSERT INTO campaign_stamps (passport_id, local_date, source, granted_by) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING id',
      [cur.id, today, o.admin != null ? 'admin' : 'code', o.admin ?? null]);
    if (!ins.rows.length) return { ok: false as const, reason: 'same-day' as const };
    await logEvent(c.id, cur.version, ck, 'stamp_earned', { count: d.count, source: o.admin != null ? 'admin' : 'code' });
    let voucher: { code: string | null; status: string; expiresAt: string | null } | null = null;
    if (d.completed) {
      await conn.query('UPDATE campaign_passports SET completed_at = $2 WHERE id = $1', [cur.id, ctx.now]);
      await logEvent(c.id, cur.version, ck, 'mission_completed');
      const a = await awardFor({ ...c, voucherValidDays: cfg.reward.validDays }, ctx, { reward: c.rewardMode, prizeLabel: cfg.reward.title, prizeKey: 'passport', points: c.points, detail: { passport: cur.id, version: cur.version } });
      const claimId = (await conn.query<{ id: number }>("SELECT id FROM campaign_claims WHERE campaign_id = $1 AND customer_key = $2 AND detail->>'passport' = $3 ORDER BY id DESC LIMIT 1", [c.id, ck, String(cur.id)])).rows[0]?.id ?? null;
      await conn.query('UPDATE campaign_passports SET claim_id = $2, voucher_code = $3 WHERE id = $1', [cur.id, claimId, a.code]);
      if (a.status === 'issued') await logEvent(c.id, cur.version, ck, 'voucher_issued', { claim: claimId });
      voucher = { code: a.code, status: a.status, expiresAt: a.expiresAt ?? null };
    }
    return { ok: true as const, count: d.count, target: cfg.rules.target, completed: d.completed, voucher, passport: (await passportOf(c.id, ck))! };
  });
}

// ── chat texts ───────────────────────────────────────────────────────────────
export function varsFor(cfg: PassportConfig, p: PassportRow | null, tz: string, extra: Record<string, string | number> = {}): Record<string, string | number> {
  return {
    target: cfg.rules.target, durasi: cfg.rules.durationDays, hadiah: cfg.reward.title, syarat: cfg.rules.minimumNote,
    jumlah: p?.state.stampDates.length ?? 0, batas_misi: fmtDate(p?.state.expiresAt, tz),
    batas_voucher: p?.state.completedAt ? fmtDate(new Date(new Date(p.state.completedAt).getTime() + cfg.reward.validDays * 86_400_000).toISOString(), tz) : '-',
    waktu_tukar: fmtDate(p?.state.voucherUsedAt, tz), ...extra,
  };
}
const L = (lang: Lang, id: string, en: string) => (lang === 'en' ? en : id);
export function progressLine(cfg: PassportConfig, p: PassportRow, lang: Lang, tz: string): string {
  const marks = cfg.stamps.map((s, i) => `${i < p.state.stampDates.length ? '✅' : '⬜'} ${s.label}`).join('\n');
  return L(lang,
    `📒 Paspor kamu: ${p.state.stampDates.length} dari ${cfg.rules.target} stempel.\n${marks}\nBatas misi: ${fmtDate(p.state.expiresAt, tz)}.`,
    `📒 Your passport: ${p.state.stampDates.length} of ${cfg.rules.target} stamps.\n${marks}\nMission ends: ${fmtDate(p.state.expiresAt, tz)}.`);
}
export function stampReply(r: StampResult, cfg: PassportConfig | null, lang: Lang, tz: string, link: string | null): string {
  if (!r.ok) {
    const m: Record<typeof r.reason, [string, string]> = {
      'wrong-code': ['Kode stempel tidak cocok. Cek lagi kode hari ini dari kasir.', 'That stamp code does not match. Check today\'s code with the cashier.'],
      'too-many-wrong': ['Terlalu banyak kode salah hari ini. Coba lagi besok, atau minta bantuan kasir.', 'Too many wrong codes today. Try again tomorrow or ask the cashier.'],
      'same-day': ['Stempel hari ini sudah masuk. Kamu bisa lanjut besok. 🙂', 'Today\'s stamp is already in. Come back tomorrow. 🙂'],
      expired: ['Periode paspor kamu sudah selesai.', 'Your passport period has ended.'],
      completed: ['Paspor kamu sudah lengkap. Ketik HADIAH untuk melihat voucher.', 'Your passport is complete. Type HADIAH to see your voucher.'],
      'not-joined': ['Ketik MAIN untuk membuka paspor dulu.', 'Type MAIN to open your passport first.'],
      'not-published': ['Paspor ini belum dibuka. Coba lagi nanti.', 'This passport is not open yet. Please try later.'],
      'quota-full': ['Maaf, kuota peserta paspor ini sudah penuh.', 'Sorry, this passport is full.'],
    };
    return L(lang, ...m[r.reason]);
  }
  if (r.completed && cfg) {
    const v = r.voucher;
    const code = v?.code ? `\n🎟️ ${v.code}` : '';
    const wait = v && !v.code ? L(lang, '\nVoucher sedang disiapkan tim kami — kamu akan dikabari di chat ini.', '\nYour voucher is being prepared — we will message you here.') : '';
    return L(lang, `🎉 Stempel ke-${r.count} masuk — paspor lengkap! ${cfg.reward.title} sudah tersedia.${code}${wait}\n${cfg.reward.valueNote}`.trim(),
      `🎉 Stamp ${r.count} is in — passport complete! ${cfg.reward.title} is ready.${code}${wait}\n${cfg.reward.valueNote}`.trim());
  }
  const next = cfg?.stamps[r.count]?.label;
  return L(lang, `✅ Stempel ke-${r.count} dari ${r.target} masuk.${next ? ` Kembali di hari lain untuk ${next}.` : ''}${link ? `\nLihat paspor: ${link}` : ''}`,
    `✅ Stamp ${r.count} of ${r.target} is in.${next ? ` Come back another day for ${next}.` : ''}${link ? `\nSee your passport: ${link}` : ''}`);
}

// ── page tokens ──────────────────────────────────────────────────────────────
export async function createPageToken(c: Campaign, ctx: CampaignCtx): Promise<string> {
  const token = randomBytes(18).toString('base64url');
  const ck = await accountKey(ctx.scope.marketId, ctx.chatKey);
  await (await db()).query(
    `INSERT INTO campaign_page_tokens (token, campaign_id, market_id, customer_key, chat_key, conversation_id, expires_at) VALUES ($1, $2, $3, $4, $5, $6, NOW() + interval '24 hours')`,
    [token, c.id, c.marketId, ck, ctx.chatKey, ctx.convId]);
  return token;
}
export interface PageCtx { campaign: Campaign; customerKey: string; chatKey: string; convId: number | null; marketId: number; companyId: number | null }
export async function pageCtx(token: string): Promise<PageCtx | null> {
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(token)) return null;
  const conn = await db();
  const t = (await conn.query<any>('SELECT * FROM campaign_page_tokens WHERE token = $1 AND expires_at > NOW()', [token])).rows[0];
  if (!t) return null;
  const c = (await conn.query<any>(`SELECT ${CAMPAIGN_COLS} FROM campaigns WHERE id = $1`, [t.campaign_id])).rows[0];
  if (!c) return null;
  const camp = toCampaign(c);
  return { campaign: camp, customerKey: t.customer_key, chatKey: t.chat_key, convId: t.conversation_id, marketId: t.market_id, companyId: camp.companyId };
}

/** What the page shows for this customer now (the version they joined, else the live one). */
export async function pageState(pc: PageCtx, now = new Date()): Promise<{ cfg: PassportConfig; version: number; screen: PassportScreen; passport: PassportRow | null; vars: Record<string, string | number>; open: boolean; voucherCode: string | null } | null> {
  const p = await passportOf(pc.campaign.id, pc.customerKey);
  const version = p?.version ?? (await liveVersion(pc.campaign.id));
  if (!version) return null;
  const cfg = await versionConfig(pc.campaign.id, version);
  if (!cfg) return null;
  const c = pc.campaign;
  const open = c.status === 'active' && (!c.startsAt || new Date(c.startsAt) <= now) && (!c.endsAt || new Date(c.endsAt) > now);
  const screen = screenFor(p?.state ?? null, now, p ? { usedAt: p.state.voucherUsedAt } : null);
  return { cfg, version, screen: !p && !open ? 'ended' : screen, passport: p, vars: varsFor(cfg, p, c.timezone), open, voucherCode: p?.voucherCode ?? null };
}

// ── dashboard: report + participants ─────────────────────────────────────────
export async function report(campaignId: number): Promise<Record<string, unknown>> {
  const conn = await db();
  const ev = (await conn.query<{ version: number | null; event: string; n: number; u: number }>(
    'SELECT version, event, count(*)::int n, count(DISTINCT customer_key)::int u FROM campaign_events WHERE campaign_id = $1 GROUP BY 1, 2', [campaignId])).rows;
  const stamps = (await conn.query<{ version: number; k: number; n: number }>(
    `SELECT p.version, s.k, count(*)::int n FROM campaign_passports p
       CROSS JOIN LATERAL (SELECT count(*)::int k FROM campaign_stamps x WHERE x.passport_id = p.id) s
      WHERE p.campaign_id = $1 GROUP BY 1, 2`, [campaignId])).rows;
  const cohorts = (await conn.query<any>(
    `SELECT count(*) FILTER (WHERE expires_at < NOW())::int ended, count(*) FILTER (WHERE expires_at < NOW() AND completed_at IS NOT NULL)::int ended_done,
            count(*)::int joined, count(completed_at)::int done FROM campaign_passports WHERE campaign_id = $1`, [campaignId])).rows[0];
  const vouchers = (await conn.query<any>(
    `SELECT count(*)::int issued, count(v.used_at)::int used,
            count(*) FILTER (WHERE v.expires_at < NOW())::int window_closed, count(v.used_at) FILTER (WHERE v.expires_at < NOW())::int window_closed_used
       FROM campaign_passports p JOIN campaign_vouchers v ON v.claim_id = p.claim_id WHERE p.campaign_id = $1`, [campaignId])).rows[0];
  return { events: ev, stampsDistribution: stamps, cohorts, vouchers };
}

export async function participants(campaignId: number, q = ''): Promise<Array<Record<string, unknown>>> {
  const r = await (await db()).query<any>(
    `SELECT p.id, p.customer_key, p.chat_key, p.version, p.joined_at, p.expires_at, p.completed_at, p.voucher_code,
            (SELECT count(*)::int FROM campaign_stamps s WHERE s.passport_id = p.id) stamps, v.used_at
       FROM campaign_passports p LEFT JOIN campaign_vouchers v ON v.claim_id = p.claim_id AND p.claim_id IS NOT NULL
      WHERE p.campaign_id = $1 AND ($2 = '' OR p.customer_key ILIKE '%' || $2 || '%')
      ORDER BY p.joined_at DESC LIMIT 500`, [campaignId, q]);
  return r.rows.map((x) => ({ id: x.id, customerKey: x.customer_key, chatKey: x.chat_key, version: x.version, joinedAt: x.joined_at, expiresAt: x.expires_at, completedAt: x.completed_at, stamps: x.stamps, voucherCode: x.voucher_code, voucherUsedAt: x.used_at }));
}

/**
 * Is this whole message today's stamp code of a live passport for this
 * company? The pipeline asks this BEFORE its bare-username opener stage, which
 * would otherwise thank the customer for a "username" (e2e 2026-12-13).
 */
export async function isLiveStampCode(market: string, company: string | null | undefined, text: string | null | undefined): Promise<boolean> {
  const { normalizeCommand } = await import('./rules.js');
  const { stampCodeCandidate } = await import('./passport-rules.js');
  const cand = stampCodeCandidate(normalizeCommand(text));
  if (!cand) return false;
  const { scopeOf, liveCampaigns } = await import('./engine.js');
  const scope = await scopeOf(market, company);
  if (!scope) return false;
  const now = new Date();
  for (const c of (await liveCampaigns(scope, now)).filter((x) => x.type === 'passport')) {
    if (cand.explicit || (await stampCodeFor(c.id, localDate(now, c.timezone))) === cand.code) return true;
  }
  return false;
}

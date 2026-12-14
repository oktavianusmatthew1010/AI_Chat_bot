// Campaign engine (owner 2026-12-03): keyword claims, spin wheel, daily
// check-in streak, quiz, points & levels — all handled in chat on every
// channel (widget / WhatsApp / Telegram / LINE). Deterministic: prizes are
// drawn with crypto.randomInt, eligibility is code; the LLM is never asked.
//
// Rewards (CLAUDE.md "never move money / never invent BO endpoints"):
//   voucher → a unique code from the pool the admin uploaded, handed out here;
//             pool empty + "Kode otomatis" on → a generated code with an expiry
//             (vouchers.ts; checked / marked used in Campaign › Voucher);
//   manual  → a PENDING claim in Campaign › Klaim; an agent credits it in BO /
//             the shop and approves it, the customer is told in their chat;
//   none    → points only.
//
// GUARD (rule 4c) — responsible gaming / risk: a customer whose chats had a
// risk escalation (handoff_audit.risk_category: self-harm, RG, dispute,
// regulator…) in the last 30 days is never offered a campaign, never
// broadcast to, and a claim is answered "not available". Protects vulnerable
// customers from being pushed rewards. False trigger: a customer flagged by
// mistake. Bypass: Campaign › Pemain → "Izinkan campaign" (rg_override).
//
// GUARD (rule 4c) — claim abuse: total quota + per-customer limit per period,
// checked under a per-campaign lock (single Node process) and the voucher is
// taken in ONE atomic UPDATE … SKIP LOCKED, so two claims never get the same
// code. False trigger: one person on two channels counts as two customers
// (intended; require_username narrows it on iGaming). Bypass: the admin raises
// the limit / quota.
import { randomInt } from 'node:crypto';
import { db } from '../db/pool.js';
import {
  type CampaignConfig, type CampaignType, type GameStyle, type LimitPeriod, type RewardMode, type SpinPrize, STYLE_OF_COMMAND, styleOf,
  checkinReward, commandOf, customerKeyOf, cycleDay, channelOf, drawPrize, keywordCandidate, levelOf, localDate,
  nextStreak, normalizeCommand, parseQuizAnswer, parseSave, periodStart, quizPassed, type SaveCmd,
} from './rules.js';
import { T, type Lang } from './texts.js';
import { type CircuitPayload, pickCircuitLevel } from './circuit-levels.js';
import { accountKey } from './identity.js';
import { cleanPrefix, issueAutoCode } from './vouchers.js';

export interface Campaign {
  id: number; marketId: number; companyId: number | null; name: string; type: CampaignType; keyword: string | null;
  description: string; terms: string; startsAt: string | null; endsAt: string | null; status: string;
  rewardMode: RewardMode; rewardLabel: string; perCustomerLimit: number; limitPeriod: LimitPeriod; totalQuota: number | null;
  requireUsername: boolean; points: number; config: CampaignConfig; offerInChat: boolean; timezone: string;
  voucherAuto: boolean; voucherPrefix: string | null; voucherValidDays: number;
}
export const CAMPAIGN_COLS = `id, market_id, company_id, name, type, keyword, description, terms, starts_at, ends_at, status, reward_mode, reward_label,
  per_customer_limit, limit_period, total_quota, require_username, points, config, offer_in_chat, timezone, voucher_auto, voucher_prefix, voucher_valid_days`;
export function toCampaign(r: any): Campaign {
  return {
    id: r.id, marketId: r.market_id, companyId: r.company_id, name: r.name, type: r.type, keyword: r.keyword,
    description: r.description ?? '', terms: r.terms ?? '', startsAt: r.starts_at ? new Date(r.starts_at).toISOString() : null,
    endsAt: r.ends_at ? new Date(r.ends_at).toISOString() : null, status: r.status, rewardMode: r.reward_mode, rewardLabel: r.reward_label ?? '',
    perCustomerLimit: r.per_customer_limit, limitPeriod: r.limit_period, totalQuota: r.total_quota, requireUsername: !!r.require_username,
    points: r.points ?? 0, config: r.config ?? {}, offerInChat: !!r.offer_in_chat, timezone: r.timezone || 'Asia/Jakarta',
    voucherAuto: !!r.voucher_auto, voucherPrefix: r.voucher_prefix ?? null, voucherValidDays: r.voucher_valid_days ?? 30,
  };
}

// ── scope ────────────────────────────────────────────────────────────────────
export interface Scope { marketId: number; companyId: number | null }
/** The company's own market (a DEMO company is served by the PH instance). */
export async function scopeOf(market: string, company: string | null | undefined): Promise<Scope | null> {
  const conn = await db();
  if (company) {
    const r = (await conn.query<{ id: number; market_id: number }>(
      `SELECT c.id, c.market_id FROM companies c JOIN markets m ON m.id = c.market_id
        WHERE (upper(m.code) = upper($1) OR upper(COALESCE(m.ai_market, '')) = upper($1)) AND lower(c.name) = lower($2)
        ORDER BY (upper(m.code) = upper($1)) DESC LIMIT 1`, [market, company])).rows[0];
    if (r) return { marketId: r.market_id, companyId: r.id };
  }
  const m = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE upper(code) = upper($1)', [market])).rows[0];
  return m ? { marketId: m.id, companyId: null } : null;
}

const liveCache = new Map<string, { at: number; list: Campaign[] }>();
export function _clearCampaignCache(): void { liveCache.clear(); }
/** Active, in-window campaigns for this company (company-specific + market-wide). Cached 15 s. */
export async function liveCampaigns(s: Scope, now = new Date()): Promise<Campaign[]> {
  const k = `${s.marketId}:${s.companyId ?? '-'}`;
  const hit = liveCache.get(k);
  let list = hit && Date.now() - hit.at < 15_000 ? hit.list : null;
  if (!list) {
    list = (await (await db()).query(
      `SELECT ${CAMPAIGN_COLS} FROM campaigns WHERE market_id = $1 AND status = 'active' AND (company_id IS NULL OR company_id = $2) ORDER BY id DESC`,
      [s.marketId, s.companyId])).rows.map(toCampaign);
    liveCache.set(k, { at: Date.now(), list });
  }
  return list.filter((c) => (!c.startsAt || new Date(c.startsAt) <= now) && (!c.endsAt || new Date(c.endsAt) > now));
}

// ── RG / risk guard ──────────────────────────────────────────────────────────
const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export async function riskBlocked(marketId: number, chatKey: string): Promise<boolean> {
  const ck = customerKeyOf(chatKey);
  const conn = await db();
  const p = (await conn.query<{ rg_override: boolean }>('SELECT rg_override FROM campaign_players WHERE market_id = $1 AND customer_key = $2', [marketId, await accountKey(marketId, chatKey)])).rows[0];
  if (p?.rg_override) return false;
  const pattern = ck.startsWith('wa:') ? `^wa:\\d+:\\d+:(n\\d+:)?${reEsc(ck.slice(3))}$` : `^${reEsc(chatKey)}$`;
  const r = (await conn.query<{ n: number }>(
    `SELECT count(*)::int n FROM handoff_audit h JOIN conversations c ON c.id = h.conversation_id
      WHERE h.risk_category IS NOT NULL AND h.created_at > NOW() - interval '30 days' AND c.livechat_chat_id ~ $1`, [pattern])).rows[0];
  return (r?.n ?? 0) > 0;
}

// ── per-campaign lock (single process) ───────────────────────────────────────
const locks = new Map<number, Promise<unknown>>();
async function withLock<R>(campaignId: number, fn: () => Promise<R>): Promise<R> {
  const prev = locks.get(campaignId) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  locks.set(campaignId, next);
  try { return await next; } finally { if (locks.get(campaignId) === next) locks.delete(campaignId); }
}

// ── players ──────────────────────────────────────────────────────────────────
export interface Player { points: number; lifetime: number; streak: number; bestStreak: number; lastCheckin: string | null; optOut: boolean }
async function player(marketId: number, ck: string): Promise<Player | null> {
  const r = (await (await db()).query<any>('SELECT points, lifetime_points, streak, best_streak, last_checkin_date::text d, opt_out_broadcast FROM campaign_players WHERE market_id = $1 AND customer_key = $2', [marketId, ck])).rows[0];
  return r ? { points: r.points, lifetime: Math.max(r.lifetime_points ?? 0, r.points), streak: r.streak, bestStreak: r.best_streak, lastCheckin: r.d, optOut: !!r.opt_out_broadcast } : null;
}
async function addPoints(marketId: number, ck: string, chatKey: string, name: string | null, points: number): Promise<number> {
  const r = (await (await db()).query<{ points: number }>(
    `INSERT INTO campaign_players (market_id, customer_key, last_chat_key, display_name, points, lifetime_points) VALUES ($1, $2, $3, $4, $5, $5)
     ON CONFLICT (market_id, customer_key) DO UPDATE SET points = campaign_players.points + $5, lifetime_points = campaign_players.lifetime_points + $5, last_chat_key = $3,
       display_name = COALESCE($4, campaign_players.display_name), updated_at = NOW()
     RETURNING points`, [marketId, ck, chatKey, name, Math.max(0, points)])).rows[0];
  return r?.points ?? points;
}

// ── claims ───────────────────────────────────────────────────────────────────
interface Ctx { scope: Scope; convId: number; chatKey: string; lang: Lang; username: string | null; name: string | null; now: Date }
type Refusal = { refused: string };
async function eligibility(c: Campaign, ctx: Ctx): Promise<Refusal | null> {
  const ck = await accountKey(ctx.scope.marketId, ctx.chatKey);
  const conn = await db();
  if (!ctx.username) {
    ctx.username = (await conn.query<{ u: string | null }>('SELECT COALESCE(NULLIF(btrim(member_username), \'\'), NULLIF(btrim(stated_username), \'\')) u FROM conversations WHERE id = $1', [ctx.convId])).rows[0]?.u ?? null;
  }
  if (c.requireUsername && !ctx.username) return { refused: T.needUsername[ctx.lang](c.keyword ?? c.name) };
  if (c.totalQuota != null) {
    const n = (await conn.query<{ n: number }>("SELECT count(*)::int n FROM campaign_claims WHERE campaign_id = $1 AND status NOT IN ('rejected','lost')", [c.id])).rows[0]!.n;
    if (n >= c.totalQuota) return { refused: T.quotaFull[ctx.lang](c.name) };
  }
  if (c.type !== 'checkin') {
    const start = periodStart(c.limitPeriod, localDate(ctx.now, c.timezone));
    const n = (await conn.query<{ n: number }>(
      `SELECT count(*)::int n FROM campaign_claims WHERE campaign_id = $1 AND customer_key = $2 AND status <> 'rejected'
         AND ($3::date IS NULL OR (created_at AT TIME ZONE $4)::date >= $3::date)`, [c.id, ck, start, c.timezone])).rows[0]!.n;
    if (n >= c.perCustomerLimit) return { refused: T.limitReached[ctx.lang](c.name, c.limitPeriod) };
  }
  return null;
}

/** Takes one free voucher code (atomic). prizeKey-specific first, then campaign-wide codes. */
async function takeVoucher(campaignId: number, claimId: number, prizeKey: string | null): Promise<string | null> {
  const conn = await db();
  for (const pk of prizeKey ? [prizeKey, null] : [null]) {
    const r = (await conn.query<{ code: string }>(
      `UPDATE campaign_vouchers SET claim_id = $2 WHERE id = (
         SELECT id FROM campaign_vouchers WHERE campaign_id = $1 AND claim_id IS NULL AND prize_key IS NOT DISTINCT FROM $3 ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING code`, [campaignId, claimId, pk])).rows[0];
    if (r) return r.code;
  }
  return null;
}

interface Award { status: 'issued' | 'pending' | 'done' | 'lost'; code: string | null; expiresAt?: string | null; points: number; totalPoints: number }
/** Records the claim + reward + points. Caller holds the campaign lock. */
async function award(c: Campaign, ctx: Ctx, o: { reward: RewardMode; prizeLabel: string | null; prizeKey: string | null; points: number; lost?: boolean; detail?: Record<string, unknown> }): Promise<Award> {
  const conn = await db();
  const ck = await accountKey(ctx.scope.marketId, ctx.chatKey);
  const status0 = o.lost ? 'lost' : o.reward === 'none' ? 'done' : 'pending';
  const id = (await conn.query<{ id: number }>(
    `INSERT INTO campaign_claims (campaign_id, conversation_id, customer_key, chat_key, channel, username, prize_label, points, status, detail)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [c.id, ctx.convId, ck, ctx.chatKey, channelOf(ctx.chatKey), ctx.username, o.prizeLabel, o.points, status0, JSON.stringify({ ...(o.detail ?? {}), prize: o.prizeKey })])).rows[0]!.id;
  let status: Award['status'] = status0 as Award['status'];
  let code: string | null = null;
  let expiresAt: string | null = null;
  if (!o.lost && o.reward === 'voucher') {
    code = await takeVoucher(c.id, id, o.prizeKey);
    if (code) {
      await conn.query('UPDATE campaign_vouchers SET issued_at = NOW(), market_id = COALESCE(market_id, $3), expires_at = COALESCE(expires_at, CASE WHEN $4 THEN NOW() + ($5 || \' days\')::interval END) WHERE claim_id = $1 AND code = $2',
        [id, code, c.marketId, c.voucherAuto, String(c.voucherValidDays)]);
    } else if (c.voucherAuto) {
      // Pool empty (or never uploaded) and "Kode otomatis" on: generate one.
      try {
        const v = await issueAutoCode({ marketId: c.marketId, prefix: cleanPrefix(c.voucherPrefix, c.keyword ?? c.name), validDays: c.voucherValidDays, campaignId: c.id, claimId: id, prizeKey: o.prizeKey });
        code = v.code; expiresAt = v.expiresAt;
      } catch (err) { code = null; }
    }
    if (code) {
      status = 'issued';
      await conn.query("UPDATE campaign_claims SET status = 'issued', voucher_code = $2 WHERE id = $1", [id, code]);
      if (!expiresAt) expiresAt = (await conn.query<{ e: string | null }>('SELECT expires_at e FROM campaign_vouchers WHERE claim_id = $1', [id])).rows[0]?.e ?? null;
    } else {
      // GUARD: pool empty → the claim waits for an agent instead of failing.
      const { sendAlert } = await import('../lib/alerts.js');
      const mc = (await conn.query<{ code: string }>('SELECT code FROM markets WHERE id = $1', [c.marketId])).rows[0]?.code ?? 'PH';
      void sendAlert(mc, `🎁 [${mc}] Campaign "${c.name}": voucher codes habis — klaim #${id} menunggu di Campaign › Klaim. Upload kode baru.`, `campaign-vouchers:${c.id}`).catch(() => {});
    }
  }
  const totalPoints = await addPoints(c.marketId, ck, ctx.chatKey, ctx.name, o.points);
  return { status, code, expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null, points: o.points, totalPoints };
}

// ── quiz state ───────────────────────────────────────────────────────────────
const QUIZ_TTL_MS = 30 * 60_000;
const quizzes = new Map<number, { campaignId: number; idx: number; correct: number; at: number }>();
export function _quizState(convId: number) { return quizzes.get(convId); }

// ── the chat turn ────────────────────────────────────────────────────────────
export interface TurnInput {
  market: string; company: string | null | undefined; convId: number; chatKey: string; text: string; lang: Lang; username?: string | null; name?: string | null; now?: Date;
  /** WhatsApp / Telegram / LINE: no game card in the chat — SPIN answers with a one-time mini-game link (src/campaigns/play.ts). */
  playLinkBase?: string | null;
  /** Public base URL for the Paspor Stempel page (every channel, the widget included). */
  pageLinkBase?: string | null;
}
/**
 * The animated card the web widget shows with the reply (admin owner
 * 2026-12-03: "game animasi muncul di chat bot"). The result is decided HERE,
 * on the server — the card only animates towards it.
 */
export type GamePayload =
  | { kind: 'spin'; style: GameStyle; title: string; segments: string[]; win: number; won: boolean; level?: CircuitPayload }
  | { kind: 'scratch'; title: string; reveal: string; sub: string }
  | { kind: 'checkin'; title: string; days: number; day: number; streak: number; rewards: Array<{ day: number; label: string }>; today: boolean }
  | { kind: 'quiz'; title: string; question: string; options: string[]; idx: number; total: number };
export interface TurnResult { text: string; kind: string; game?: GamePayload }

/** The campaign's reply to this message, or null (not a campaign message → normal pipeline). */
export async function campaignTurn(i: TurnInput): Promise<TurnResult | null> {
  const text = (i.text ?? '').trim();
  if (!text || text.length > 80) return null;
  const scope = await scopeOf(i.market, i.company);
  if (!scope) return null;
  const ctx: Ctx = { scope, convId: i.convId, chatKey: i.chatKey, lang: i.lang, username: i.username ?? null, name: i.name ?? null, now: i.now ?? new Date() };
  const ck = await accountKey(scope.marketId, i.chatKey);

  // Saving points (SIMPAN POIN …) and the points exchange (TUKAR POIN): work
  // even with no campaign running (identity.ts, redeem.ts).
  const norm = normalizeCommand(text);
  const save = parseSave(norm);
  if (save) return saveTurn(save, scope, i, ck);
  {
    const p = await player(scope.marketId, ck);
    const { redeemTurn } = await import('./redeem.js');
    const r = await redeemTurn(norm, { marketId: scope.marketId, companyId: scope.companyId, convId: i.convId, chatKey: i.chatKey, account: ck, lang: i.lang, balance: p?.points ?? 0 },
      () => riskBlocked(scope.marketId, i.chatKey));
    if (r) return r;
  }

  // A running quiz: this message is the answer.
  const q = quizzes.get(i.convId);
  if (q && Date.now() - q.at > QUIZ_TTL_MS) quizzes.delete(i.convId);
  else if (q) {
    const c = (await liveCampaigns(scope, ctx.now)).find((x) => x.id === q.campaignId);
    const qs = c?.config.questions ?? [];
    const cur = qs[q.idx];
    if (!c || !cur) { quizzes.delete(i.convId); }
    else {
      const a = parseQuizAnswer(text, cur.options);
      if (a != null) return quizAnswer(c, ctx, q, a);
      if (commandOf(text) == null) return null; // not an answer → the normal pipeline answers it; the quiz waits
      quizzes.delete(i.convId);
    }
  }

  const cmd = commandOf(text);
  const conn = await db();
  if (cmd === 'stop' || cmd === 'resume') {
    // Only someone we broadcast to / who plays — a bare "STOP" otherwise goes to the pipeline.
    const known = await player(scope.marketId, ck);
    const gotBroadcast = (await conn.query<{ n: number }>("SELECT count(*)::int n FROM campaign_broadcast_recipients WHERE customer_key = ANY($1) AND status = 'sent'", [[ck, customerKeyOf(i.chatKey)]])).rows[0]!.n > 0;
    if (!known && !gotBroadcast) return null;
    await conn.query(
      `INSERT INTO campaign_players (market_id, customer_key, last_chat_key, opt_out_broadcast) VALUES ($1, $2, $3, $4)
       ON CONFLICT (market_id, customer_key) DO UPDATE SET opt_out_broadcast = $4, updated_at = NOW()`, [scope.marketId, ck, i.chatKey, cmd === 'stop']);
    return { text: cmd === 'stop' ? T.optedOut[i.lang] : T.optedIn[i.lang], kind: cmd };
  }

  const live = await liveCampaigns(scope, ctx.now);
  // Paspor Stempel (passport.ts): MAIN / PROGRES / a stamp code.
  const pass = live.filter((x) => x.type === 'passport');
  if (pass.length) {
    const r = await passportTurn(norm, pass, ctx, i);
    if (r) return r;
  }
  if (cmd === 'points') {
    const p = await player(scope.marketId, ck);
    if (!p && !live.length) return null;
    const rank = p ? (await conn.query<{ n: number }>('SELECT count(*)::int + 1 n FROM campaign_players WHERE market_id = $1 AND points > $2', [scope.marketId, p.points])).rows[0]!.n : null;
    const extras = { canRedeem: (await conn.query('SELECT 1 FROM point_rewards WHERE market_id = $1 AND active AND (company_id IS NULL OR company_id = $2) LIMIT 1', [scope.marketId, scope.companyId])).rowCount > 0,
      saved: !/^__sandbox__:|^telegram:|^line:/.test(ck) };
    return { text: T.points[i.lang](p?.points ?? 0, levelOf(p?.lifetime ?? p?.points ?? 0), p?.streak ?? 0, rank, live, extras), kind: 'points' };
  }
  if (cmd === 'events') {
    const mine = await passportVouchers(scope.marketId, ck, i.lang);
    if (!live.length && !mine) return null;
    return { text: [live.length ? T.eventList[i.lang](live) : '', mine].filter(Boolean).join('\n\n'), kind: 'events' };
  }

  let c: Campaign | undefined;
  const style = cmd ? STYLE_OF_COMMAND[cmd] : undefined;
  if (style) {
    // SPIN prefers a wheel; a lone instant-win game of another style still answers SPIN.
    const games = live.filter((x) => x.type === 'spin');
    c = games.find((x) => styleOf(x) === style) ?? (cmd === 'spin' && games.length === 1 ? games[0] : undefined);
    // A game word with other games running (e.g. SPIN while only JACKPOT / KOTAK
    // run): list them. Falling through let the LLM invent a "spin" result (QA 2026-12-03).
    if (!c && games.length) return { text: T.eventList[i.lang](games), kind: 'events' };
  } else if (cmd === 'checkin' || cmd === 'quiz') c = live.find((x) => x.type === cmd);
  else {
    const kw = keywordCandidate(text);
    if (kw) c = live.find((x) => x.keyword && x.keyword.toUpperCase() === kw);
  }
  if (!c) return null;

  if (await riskBlocked(scope.marketId, i.chatKey)) return { text: T.notAvailable[i.lang], kind: 'rg-blocked' };

  if (c.type === 'quiz') {
    const ref = await eligibility(c, ctx);
    if (ref) return { text: ref.refused, kind: 'refused' };
    const qs = c.config.questions ?? [];
    if (!qs.length) return null;
    quizzes.set(i.convId, { campaignId: c.id, idx: 0, correct: 0, at: Date.now() });
    return { text: `${T.quizIntro[i.lang](c, qs.length)}\n\n${T.question[i.lang](1, qs.length, qs[0]!)}`, kind: 'quiz-start', game: quizGame(c, 0) };
  }
  if (c.type === 'checkin') return withLock(c.id, () => checkin(c!, ctx));
  return withLock(c.id, async () => {
    const ref = await eligibility(c!, ctx);
    if (ref) return { text: ref.refused, kind: 'refused' };
    if (c!.type === 'spin') {
      // Text channels: a one-time link to the animated wheel; the draw happens when they spin there.
      if (i.playLinkBase) {
        const { createPlayToken } = await import('./play.js');
        const token = await createPlayToken(c!, ctx);
        return { text: T.spinLink[i.lang](c!.name, `${i.playLinkBase.replace(/\/+$/, '')}/play/${token}`, styleOf(c!)), kind: 'spin-link' };
      }
      return spin(c!, ctx);
    }
    const a = await award(c!, ctx, { reward: c!.rewardMode, prizeLabel: c!.rewardLabel || c!.name, prizeKey: null, points: c!.points });
    const reveal = a.code ?? (c!.rewardLabel || null);
    return { text: T.claimed[i.lang](c!, a), kind: `claim-${a.status}`, ...(reveal ? { game: { kind: 'scratch' as const, title: c!.name, reveal, sub: a.code ? (c!.rewardLabel || '') : (i.lang === 'en' ? 'waiting for verification' : 'menunggu verifikasi') } } : {}) };
  });
}

// ── Paspor Stempel in chat (passport.ts) ─────────────────────────────────────
// GUARD (rule 4c): a BARE code-looking message (5 characters, e.g. "K7Q2M")
// counts only when it IS today's code of a live passport — otherwise it is
// left to the normal pipeline untouched (it may be a username) and never
// counted as a wrong attempt. "STEMPEL <kode>" is explicit: a mismatch is
// answered and counted (max 5 a day). False trigger: a username that happens
// to equal today's 5-character code. Bypass: none needed (1 in ~28 million).
async function passportTurn(norm: string, pass: Campaign[], ctx: Ctx, i: TurnInput): Promise<TurnResult | null> {
  const P = await import('./passport.js');
  const { isPlayCommand, isProgressCommand, stampCodeCandidate } = await import('./passport-rules.js');
  const play = isPlayCommand(norm), progress = isProgressCommand(norm);
  const cand = !play && !progress ? stampCodeCandidate(norm) : null;
  if (!play && !progress && !cand) return null;
  const base = (i.pageLinkBase ?? i.playLinkBase ?? '').replace(/\/+$/, '');
  let c = pass[0]!;
  if (cand && !cand.explicit) {
    const today = localDate(ctx.now, c.timezone);
    const hit = await (async () => { for (const x of pass) if ((await P.stampCodeFor(x.id, today)) === cand.code) return x; return null; })();
    if (!hit) return null;
    c = hit;
  }
  if (await riskBlocked(ctx.scope.marketId, ctx.chatKey)) return { text: T.notAvailable[i.lang], kind: 'rg-blocked' };
  const ck = await accountKey(ctx.scope.marketId, ctx.chatKey);
  const link = async () => (base ? `${base}/g/${await P.createPageToken(c, ctx)}` : null);
  const tz = c.timezone;
  if (cand) {
    if (cand.explicit && pass.length > 1) {
      const today = localDate(ctx.now, tz);
      for (const x of pass) if ((await P.stampCodeFor(x.id, today)) === cand.code) { c = x; break; }
    }
    const r = await P.stamp(c, ctx, { code: cand.code, autoJoin: true });
    const p = r.ok ? r.passport : await P.passportOf(c.id, ck);
    const cfg = p ? await P.versionConfig(c.id, p.version) : null;
    return { text: P.stampReply(r, cfg, i.lang, tz, r.ok && !r.completed ? await link() : null), kind: r.ok ? (r.completed ? 'passport-complete' : 'passport-stamp') : `passport-${r.reason}` };
  }
  const p = await P.passportOf(c.id, ck);
  if (progress) {
    if (!p) return { text: i.lang === 'en' ? 'You have no passport yet. Type MAIN to start.' : 'Kamu belum punya paspor. Ketik MAIN untuk mulai.', kind: 'passport-progress-none' };
    const cfg = await P.versionConfig(c.id, p.version);
    if (!cfg) return null;
    return { text: P.progressLine(cfg, p, i.lang, tz), kind: 'passport-progress' };
  }
  // MAIN: the passport page link (joining happens on the page, after the terms).
  const url = await link();
  if (!url) return null;
  const v = p?.version ?? (await P.liveVersion(c.id));
  if (!v) return null;
  const cfg = await P.versionConfig(c.id, v);
  if (!cfg) return null;
  const head = p ? P.progressLine(cfg, p, i.lang, tz) : (i.lang === 'en' ? `📒 ${c.name}: collect ${cfg.rules.target} stamps for ${cfg.reward.title}.` : `📒 ${c.name}: kumpulkan ${cfg.rules.target} stempel untuk ${cfg.reward.title}.`);
  return { text: `${head}\n${i.lang === 'en' ? 'Open your passport' : 'Buka paspor kamu'}: ${url}\n${i.lang === 'en' ? 'Got a stamp code from the cashier? Type it here.' : 'Punya kode stempel dari kasir? Ketik di sini.'}`, kind: p ? 'passport-link' : 'passport-invite' };
}
async function passportVouchers(marketId: number, ck: string, lang: Lang): Promise<string | null> {
  const r = (await (await db()).query<{ name: string; code: string; exp: string | null; used: string | null }>(
    `SELECT c.name, p.voucher_code code, v.expires_at exp, v.used_at used FROM campaign_passports p JOIN campaigns c ON c.id = p.campaign_id
       LEFT JOIN campaign_vouchers v ON v.claim_id = p.claim_id
      WHERE p.market_id = $1 AND p.customer_key = $2 AND p.voucher_code IS NOT NULL ORDER BY p.completed_at DESC LIMIT 5`, [marketId, ck])).rows;
  if (!r.length) return null;
  const fmt = (d: string | null) => (d ? new Date(d).toISOString().slice(0, 10) : '-');
  return (lang === 'en' ? '🎟️ Your vouchers:\n' : '🎟️ Voucher kamu:\n') + r.map((x) => `• ${x.name}: ${x.code} — ${x.used ? (lang === 'en' ? 'used' : 'sudah dipakai') : `${lang === 'en' ? 'valid until' : 'berlaku s/d'} ${fmt(x.exp)}`}`).join('\n');
}

// ── saving points: SIMPAN POIN (identity.ts) ─────────────────────────────────
async function saveTurn(cmd: SaveCmd, scope: Scope, i: TurnInput, account: string): Promise<TurnResult> {
  const { createLinkCode, consumeLinkCode, mergeInto, memberKey, usernameOwner, validUsername, whatsappNumberFor } = await import('./identity.js');
  const conn = await db();
  const pts = async (k: string) => (await conn.query<{ points: number }>('SELECT points FROM campaign_players WHERE market_id = $1 AND customer_key = $2', [scope.marketId, k])).rows[0]?.points ?? 0;
  const onWa = i.chatKey.startsWith('wa:');
  if (cmd.kind === 'code') {
    // Sent from WhatsApp: the phone proves ownership → merge the asking chat into this number.
    if (!onWa) return { text: T.saveCodeOnlyWa[i.lang], kind: 'save-wrong-channel' };
    const r = await consumeLinkCode(scope.marketId, cmd.code);
    if ('error' in r) return { text: T.saveCodeBad[i.lang](r.error), kind: `save-code-${r.error}` };
    const fromAccount = await accountKey(scope.marketId, r.fromKey);
    if (fromAccount === account) return { text: T.saveAlready[i.lang](await pts(account)), kind: 'save-same' };
    const m = await mergeInto(scope.marketId, fromAccount, account, 'whatsapp', null);
    if (!m.ok) return { text: T.saveAlready[i.lang](await pts(account)), kind: 'save-same' };
    return { text: T.savedToWa[i.lang](m.moved, m.total), kind: 'save-wa' };
  }
  if (cmd.kind === 'username') {
    if (!validUsername(cmd.username)) return { text: T.saveUsernameBad[i.lang], kind: 'save-username-bad' };
    const target = memberKey(cmd.username);
    if (account === target) return { text: T.saveAlready[i.lang](await pts(account)), kind: 'save-same' };
    const owner = await usernameOwner(scope.marketId, cmd.username);
    if (owner && (await accountKey(scope.marketId, owner)) !== account) return { text: T.saveUsernameTaken[i.lang], kind: 'save-username-taken' };
    const m = await mergeInto(scope.marketId, account, target, 'username', null);
    if (!m.ok) return { text: T.saveAlready[i.lang](await pts(account)), kind: 'save-same' };
    return { text: T.savedToUsername[i.lang](cmd.username.trim(), m.total), kind: 'save-username' };
  }
  // "SIMPAN POIN": how to keep them.
  if (onWa || account.startsWith('wa:')) return { text: T.saveOnWa[i.lang](await pts(account)), kind: 'save-info' };
  if (account.startsWith('member:')) return { text: T.saveAlready[i.lang](await pts(account)), kind: 'save-same' };
  const number = await whatsappNumberFor(scope.marketId, scope.companyId);
  if (!number) return { text: T.saveUsernameOnly[i.lang](await pts(account)), kind: 'save-info' };
  const code = await createLinkCode(scope.marketId, account);
  const url = `https://wa.me/${number}?text=${encodeURIComponent(`SIMPAN ${code}`)}`;
  return { text: T.saveHowTo[i.lang](await pts(account), code, url), kind: 'save-code' };
}

function quizGame(c: Campaign, idx: number): GamePayload | undefined {
  const qs = c.config.questions ?? [];
  const q = qs[idx];
  return q ? { kind: 'quiz', title: c.name, question: q.q, options: q.options, idx, total: qs.length } : undefined;
}

/** The spin for a customer — the chat turn (widget) or the mini-game page (text channels). Caller holds the lock + checked eligibility. */
export async function spinFor(c: Campaign, ctx: Ctx): Promise<TurnResult> { return spin(c, ctx); }
export type { Ctx as CampaignCtx };
export { eligibility as campaignEligibility, withLock as withCampaignLock, award as awardFor };

async function spin(c: Campaign, ctx: Ctx): Promise<TurnResult> {
  const prizes: SpinPrize[] = c.config.prizes ?? [];
  const issued: Record<string, number> = {};
  for (const r of (await (await db()).query<{ k: string; n: number }>(
    "SELECT detail->>'prize' k, count(*)::int n FROM campaign_claims WHERE campaign_id = $1 AND status <> 'rejected' GROUP BY 1", [c.id])).rows) if (r.k) issued[r.k] = r.n;
  const p = drawPrize(prizes, issued, (n) => randomInt(n));
  if (!p) return { text: T.quotaFull[ctx.lang](c.name), kind: 'refused' };
  const lost = p.reward === 'none' && p.points === 0;
  const a = await award(c, ctx, { reward: p.reward, prizeLabel: p.label, prizeKey: p.key, points: p.points, lost });
  const segments = prizes.map((x) => x.label);
  return { text: T.spinResult[ctx.lang](c, p, a), kind: lost ? 'spin-lost' : `spin-${a.status}`, game: { kind: 'spin', style: styleOf(c), title: c.name, segments, win: Math.max(0, prizes.findIndex((x) => x.key === p.key)), won: !lost, ...(styleOf(c) === 'circuit' ? { level: pickCircuitLevel(c.config.difficulty) } : {}) } };
}

async function checkin(c: Campaign, ctx: Ctx): Promise<TurnResult> {
  const ck = await accountKey(ctx.scope.marketId, ctx.chatKey);
  const today = localDate(ctx.now, c.timezone);
  const p = await player(ctx.scope.marketId, ck);
  const st = nextStreak({ streak: p?.streak ?? 0, lastDate: p?.lastCheckin ?? null }, today);
  const calendar = (day: number, streak: number, today: boolean): GamePayload => ({
    kind: 'checkin', title: c.name, days: c.config.streakDays ?? 7, day, streak, today,
    rewards: (c.config.days ?? []).filter((d) => d.label).map((d) => ({ day: d.day, label: d.label })),
  });
  if (st.kind === 'same') { const dd = cycleDay(st.streak, c.config.streakDays ?? 7); return { text: T.alreadyCheckedIn[ctx.lang](st.streak, dd, c.config.streakDays ?? 7), kind: 'checkin-same', game: calendar(dd, st.streak, false) }; }
  const ref = c.totalQuota != null ? await eligibility({ ...c, type: 'checkin' }, ctx) : null;
  if (ref) return { text: ref.refused, kind: 'refused' };
  const days = c.config.streakDays ?? 7;
  const day = cycleDay(st.streak, days);
  const rw = checkinReward(c.config, day, c.points);
  await (await db()).query(
    `INSERT INTO campaign_players (market_id, customer_key, last_chat_key, streak, best_streak, last_checkin_date) VALUES ($1, $2, $3, $4, $4, $5)
     ON CONFLICT (market_id, customer_key) DO UPDATE SET streak = $4, best_streak = GREATEST(campaign_players.best_streak, $4), last_checkin_date = $5, last_chat_key = $3, updated_at = NOW()`,
    [ctx.scope.marketId, ck, ctx.chatKey, st.streak, today]);
  const a = await award(c, ctx, { reward: rw.reward, prizeLabel: rw.label || null, prizeKey: `day${day}`, points: rw.points, detail: { day, streak: st.streak } });
  const nextRw = c.config.days?.filter((d) => d.day > day && (d.label || d.reward !== 'none')).sort((x, y) => x.day - y.day)[0] ?? null;
  return { text: T.checkedIn[ctx.lang](st, day, days, rw, a, nextRw), kind: `checkin-${st.kind}`, game: calendar(day, st.streak, true) };
}

async function quizAnswer(c: Campaign, ctx: Ctx, q: { campaignId: number; idx: number; correct: number; at: number }, a: number): Promise<TurnResult> {
  const qs = c.config.questions ?? [];
  const cur = qs[q.idx]!;
  const ok = a === cur.answer;
  const correct = q.correct + (ok ? 1 : 0);
  const feedback = T.answerFeedback[ctx.lang](ok, cur.options[cur.answer]!);
  if (q.idx + 1 < qs.length) {
    quizzes.set(ctx.convId, { ...q, idx: q.idx + 1, correct, at: Date.now() });
    return { text: `${feedback}\n\n${T.question[ctx.lang](q.idx + 2, qs.length, qs[q.idx + 1]!)}`, kind: 'quiz-next', game: quizGame(c, q.idx + 1) };
  }
  quizzes.delete(ctx.convId);
  const passed = quizPassed(correct, qs.length, c.config.passScore);
  const pts = correct * (c.config.pointsPerCorrect ?? 10) + (passed ? c.points : 0);
  return withLock(c.id, async () => {
    const reward: RewardMode = passed ? c.rewardMode : 'none';
    const aw = await award(c, ctx, { reward, prizeLabel: passed ? (c.rewardLabel || null) : null, prizeKey: null, points: pts, detail: { correct, total: qs.length } });
    return { text: `${feedback}\n\n${T.quizDone[ctx.lang](c, correct, qs.length, passed, aw)}`, kind: passed ? 'quiz-passed' : 'quiz-failed' };
  });
}

// ── widget game card for this turn (read by pipeline/simulate.ts) ────────────
const gameTurns = new Map<number, GamePayload>();
export function markGameTurn(convId: number, g: GamePayload): void { gameTurns.set(convId, g); if (gameTurns.size > 5000) gameTurns.delete(gameTurns.keys().next().value!); }
export function takeGameTurn(convId: number): GamePayload | null { const g = gameTurns.get(convId) ?? null; gameTurns.delete(convId); return g; }

// ── "bot offers it" ──────────────────────────────────────────────────────────
// GUARD (rule 4c): at most ONE offer per conversation (process memory), never
// to a risk-blocked customer (riskBlocked), only campaigns with offer_in_chat.
// Protects customers from a sales pitch on every reply. False trigger: after a
// restart the same chat may get one more offer. Bypass: none needed.
const offered = new Set<number>();
interface OfferCtx { market: string; company: string | null | undefined; chatKey: string; lang: Lang }
const afterReply = new Map<number, OfferCtx>();
/** A general promo question: offer the campaigns right after the normal answer goes out. */
export function offerAfterReply(convId: number, ctx: OfferCtx): void { if (!offered.has(convId)) afterReply.set(convId, ctx); }
export function takeOfferAfterReply(convId: number): OfferCtx | null { const c = afterReply.get(convId) ?? null; afterReply.delete(convId); return c; }
export async function campaignOffer(market: string, company: string | null | undefined, convId: number, chatKey: string, lang: Lang): Promise<string | null> {
  if (offered.has(convId)) return null;
  const scope = await scopeOf(market, company);
  if (!scope) return null;
  const list = (await liveCampaigns(scope)).filter((c) => c.offerInChat && (c.keyword || c.type !== 'claim'));
  if (!list.length) return null;
  if (await riskBlocked(scope.marketId, chatKey)) return null;
  offered.add(convId);
  if (offered.size > 20_000) offered.delete(offered.values().next().value!);
  return T.offer[lang](list.slice(0, 3));
}
export const _test = { offered, afterReply, quizzes };

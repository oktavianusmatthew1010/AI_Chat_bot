// AI CS Review lanes — ReqAI TKT-0623 phase 1 (owner approved 2026-11-04).
//
// Each closed AI chat is described in a fixed format (no LLM), embedded with
// the same model as the knowledge base, and compared with chats leaders have
// already judged in AI CS Review (ai_reviews). It then lands in one lane:
//   likely_fine  — its nearest same-route judged chats are all "Not an error"
//   known_error  — it sits close to a confirmed error (category pre-filled)
//   new          — nothing judged is close to it
//   normal       — none of the above
//   guarded      — would be likely_fine, but is on the never-auto-cleared list
//
// PHASE 1 IS SHADOW: lanes are stored (ai_review_lanes) and compared with the
// leaders' verdicts; nothing is shown to leaders or marked automatically.
//
// Guard context (global rule 4c): the never-auto-cleared list protects against
// a real problem being bulk-confirmed because it looks like a fine chat — risk
// escalation, pipeline error, KYC / OTP, complaint, low CSAT. False trigger: a
// harmless chat whose member once typed a complaint word stays out of
// likely_fine (it is just reviewed normally — the cost is review time, never a
// missed error). Bypass: none needed in shadow mode; thresholds live in PARAMS.
import { db } from '../db/pool.js';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { AI_CONV_SQL, REAL_CHAT_SQL } from './ai-review.js';
import { reportTz } from '../lib/report-tz.js';
import { reportToday } from '../lib/report-tz.js';

type DB = Awaited<ReturnType<typeof db>>;

export type Lane = 'likely_fine' | 'known_error' | 'new' | 'normal' | 'guarded';

export interface LaneParams {
  /** Neighbours read per chat. */
  k: number;
  /** likely_fine: a same-route judged chat at least this similar counts as a match. */
  fineSim: number;
  /** likely_fine: at least this many matches, all "Not an error". */
  fineMin: number;
  /** known_error: a confirmed error at least this similar. */
  errSim: number;
  /** new: the nearest judged chat is less similar than this. */
  newSim: number;
}
/** Tuned on the time-ordered backtest over every past review (see scripts/review-lanes-backtest.ts). */
export const PARAMS: LaneParams = { k: 30, fineSim: 0.9, fineMin: 5, errSim: 0.93, newSim: 0.75 };

const SKIP_INTENTS = new Set(['greeting', 'thanks', 'other', 'conversation_recall']);
const GUARD_INTENTS: Record<string, string> = { kyc_verification: 'kyc', otp_not_received: 'otp', complaint: 'complaint' };

/** Sorted, distinct customer intents (minus fillers) + handoff reasons. Two
 *  chats only count as the same scenario when this matches. */
export function routeSignature(intents: Array<string | null>, handoffReasons: Array<string | null>): string {
  const i = [...new Set(intents.filter((x): x is string => !!x && !SKIP_INTENTS.has(x)))].sort();
  const h = [...new Set(handoffReasons.filter((x): x is string => !!x))].sort();
  return `i:${i.join(',') || '-'}|h:${h.join(',') || '-'}`;
}

/** Why a chat may never be "likely fine", or null. */
export function guardOf(c: { riskFlag: boolean; riskCategory: boolean; handoffReasons: Array<string | null>; intents: Array<string | null>; csat: number | null }): string | null {
  if (c.riskFlag || c.riskCategory) return 'risk';
  if (c.handoffReasons.includes('pipeline-error')) return 'pipeline_error';
  for (const i of c.intents) if (i && GUARD_INTENTS[i]) return GUARD_INTENTS[i]!;
  if (c.handoffReasons.some((r) => !!r && /^(?:otp|kyc)\b|angry-member/.test(r))) return /angry/.test(c.handoffReasons.join(' ')) ? 'complaint' : 'otp';
  if (c.csat != null && c.csat <= 2) return 'low_csat';
  return null;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** The standard description that is embedded. */
export function buildSummary(p: { routeSig: string; customer: string[]; bot: string[] }): string {
  const cust = p.customer.filter((t) => t.trim()).slice(0, 4).map((t) => `- ${clip(t.replace(/\s+/g, ' ').trim(), 220)}`);
  const bot = p.bot.filter((t) => t.trim()).slice(0, 4).map((t) => `- ${clip(t.replace(/\s+/g, ' ').trim(), 220)}`);
  return [`Route: ${p.routeSig}`, 'Member:', ...cust, 'AI:', ...bot].join('\n').slice(0, 2400);
}

export interface Neighbour { id: number; sim: number; verdict: 'error' | 'not_error'; category: string | null; sameRoute: boolean }

/** The lane for a chat from its nearest judged chats (most similar first). */
export function decideLane(nb: Neighbour[], guard: string | null, p: LaneParams = PARAMS): { lane: Lane; category: string | null; topSim: number | null } {
  const topSim = nb[0]?.sim ?? null;
  const err = nb.find((n) => n.verdict === 'error' && n.sim >= p.errSim);
  if (err) return { lane: 'known_error', category: err.category, topSim };
  if (topSim == null || topSim < p.newSim) return { lane: 'new', category: null, topSim };
  const close = nb.filter((n) => n.sim >= p.fineSim);
  const matches = close.filter((n) => n.sameRoute);
  if (matches.length >= p.fineMin && close.every((n) => n.verdict === 'not_error')) {
    return { lane: guard ? 'guarded' : 'likely_fine', category: null, topSim };
  }
  return { lane: 'normal', category: null, topSim };
}

// ── DB side ──────────────────────────────────────────────────────────────────

export interface ChatDescription { routeSig: string; guard: string | null; summary: string; marketId: number }

export async function describeChat(conn: DB, convId: number): Promise<ChatDescription | null> {
  const c = (await conn.query<{ market_id: number; csat: number | null }>(
    'SELECT market_id, csat_score csat FROM conversations WHERE id = $1', [convId])).rows[0];
  if (!c) return null;
  const msgs = (await conn.query<{ role: string; text: string | null; intent: string | null; risk: boolean }>(
    `SELECT role, text, intent, (risk_flags IS NOT NULL AND jsonb_typeof(risk_flags) = 'object' AND risk_flags ? 'category') risk
       FROM messages WHERE conversation_id = $1 AND role IN ('customer', 'bot') ORDER BY created_at, id`, [convId])).rows;
  const ho = (await conn.query<{ reason: string | null; risk: string | null }>(
    'SELECT reason, risk_category risk FROM handoff_audit WHERE conversation_id = $1 ORDER BY created_at', [convId])).rows;
  const intents = msgs.filter((m) => m.role === 'customer').map((m) => m.intent);
  const reasons = ho.map((h) => h.reason);
  const routeSig = routeSignature(intents, reasons);
  const guard = guardOf({ riskFlag: msgs.some((m) => m.risk), riskCategory: ho.some((h) => !!h.risk), handoffReasons: reasons, intents, csat: c.csat });
  const summary = buildSummary({ routeSig, customer: msgs.filter((m) => m.role === 'customer').map((m) => m.text ?? ''), bot: msgs.filter((m) => m.role === 'bot').map((m) => m.text ?? '') });
  return { routeSig, guard, summary, marketId: c.market_id };
}

const vecLit = (v: number[]) => `[${v.join(',')}]`;

/** Describe + embed these chats (skips ones already stored). Returns how many were stored. */
export async function embedChats(ids: number[]): Promise<number> {
  if (!ids.length) return 0;
  const conn = await db();
  const have = new Set((await conn.query<{ id: number }>('SELECT conversation_id id FROM ai_review_vectors WHERE conversation_id = ANY($1)', [ids])).rows.map((r) => r.id));
  const todo: Array<{ id: number; d: ChatDescription }> = [];
  for (const id of ids) {
    if (have.has(id)) continue;
    const d = await describeChat(conn, id);
    if (d) todo.push({ id, d });
  }
  const { embedOpenAI } = await import('../llm/anthropic.js');
  const model = env().OPENAI_EMBED_MODEL;
  let stored = 0;
  for (let i = 0; i < todo.length; i += 64) {
    const batch = todo.slice(i, i + 64);
    const { vectors } = await embedOpenAI(batch.map((b) => b.d.summary));
    for (let j = 0; j < batch.length; j++) {
      const v = vectors[j];
      // L1 self-check: never store a hole or a wrong-size vector.
      if (!v || v.length !== 1536 || v.some((x) => !Number.isFinite(x))) { logger.warn({ id: batch[j]!.id, len: v?.length }, 'review-lanes: bad embedding skipped'); continue; }
      const b = batch[j]!;
      await conn.query(
        `INSERT INTO ai_review_vectors (conversation_id, market_id, route_sig, guard, summary, embedding, embed_model)
         VALUES ($1, $2, $3, $4, $5, $6::vector, $7) ON CONFLICT (conversation_id) DO NOTHING`,
        [b.id, b.d.marketId, b.d.routeSig, b.d.guard, b.d.summary, vecLit(v), model]);
      stored++;
    }
  }
  return stored;
}

/** Nearest judged chats. `asOf`: only reviews made before it (backtest). */
export async function neighbours(conn: DB, convId: number, p: LaneParams = PARAMS, asOf?: string): Promise<Neighbour[]> {
  const rows = (await conn.query<{ id: number; sim: number; verdict: 'error' | 'not_error'; category: string | null; same: boolean }>(
    `WITH me AS (SELECT embedding, route_sig, market_id FROM ai_review_vectors WHERE conversation_id = $1)
     SELECT v.conversation_id id, 1 - (v.embedding <=> me.embedding) sim, r.verdict, r.category, v.route_sig = me.route_sig same
       FROM me, ai_review_vectors v JOIN ai_reviews r ON r.conversation_id = v.conversation_id
      WHERE v.market_id = me.market_id AND v.conversation_id <> $1 ${asOf ? 'AND r.created_at < $3' : ''}
      ORDER BY v.embedding <=> me.embedding LIMIT $2`,
    asOf ? [convId, p.k, asOf] : [convId, p.k])).rows;
  return rows.map((r) => ({ id: r.id, sim: Number(r.sim), verdict: r.verdict, category: r.category, sameRoute: r.same }));
}

/** Compute and store the lane for a chat that has a vector. */
export async function computeLane(convId: number, p: LaneParams = PARAMS): Promise<Lane | null> {
  const conn = await db();
  const v = (await conn.query<{ guard: string | null; market_id: number }>('SELECT guard, market_id FROM ai_review_vectors WHERE conversation_id = $1', [convId])).rows[0];
  if (!v) return null;
  const nb = await neighbours(conn, convId, p);
  const d = decideLane(nb, v.guard, p);
  const judged = (await conn.query<{ n: number }>('SELECT count(*)::int n FROM ai_reviews WHERE market_id = $1', [v.market_id])).rows[0]?.n ?? 0;
  await conn.query(
    `INSERT INTO ai_review_lanes (conversation_id, market_id, lane, category, top_sim, neighbours, judged_count, params)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (conversation_id) DO UPDATE SET lane = EXCLUDED.lane, category = EXCLUDED.category, top_sim = EXCLUDED.top_sim,
       neighbours = EXCLUDED.neighbours, judged_count = EXCLUDED.judged_count, params = EXCLUDED.params, computed_at = now()`,
    [convId, v.market_id, d.lane, d.category, d.topSim, JSON.stringify(nb.slice(0, 10)), judged, JSON.stringify(p)]);
  return d.lane;
}

// The same chat filters AI CS Review uses (ai-review.ts): real chats the AI answered.
const REAL_AI_CHAT_SQL = `c.closed_at IS NOT NULL AND ${AI_CONV_SQL} AND ${REAL_CHAT_SQL}`;

/** Sweep: closed AI chats of the last 2 days without a lane — embed, then
 *  compute the lane BEFORE a leader reviews it (that is the shadow prediction;
 *  a chat already reviewed when first seen is embedded but gets no lane). */
export async function runReviewLaneSweep(market: string, limit = 200): Promise<{ embedded: number; lanes: number }> {
  const conn = await db();
  const ids = (await conn.query<{ id: number }>(
    `SELECT c.id FROM conversations c
      WHERE c.market_id = (SELECT id FROM markets WHERE code = $1) AND c.closed_at > now() - interval '2 days'
        AND ${REAL_AI_CHAT_SQL}
        AND NOT EXISTS (SELECT 1 FROM ai_review_lanes l WHERE l.conversation_id = c.id)
        AND NOT EXISTS (SELECT 1 FROM ai_review_vectors v WHERE v.conversation_id = c.id)
      ORDER BY c.closed_at LIMIT $2`, [market.toUpperCase(), limit])).rows.map((r) => r.id);
  if (!ids.length) return { embedded: 0, lanes: 0 };
  const embedded = await embedChats(ids);
  const unreviewed = new Set((await conn.query<{ id: number }>(
    'SELECT id FROM unnest($1::int[]) id WHERE NOT EXISTS (SELECT 1 FROM ai_reviews r WHERE r.conversation_id = id)', [ids])).rows.map((r) => r.id));
  let lanes = 0;
  for (const id of ids) if (unreviewed.has(id) && await computeLane(id)) lanes++;
  return { embedded, lanes };
}

// ── Shadow report (go-live check) ────────────────────────────────────────────

export interface ShadowLaneRow { lane: Lane; chats: number; reviewed: number; errors: number; errorPct: number | null }
export interface ShadowReport {
  from: string; to: string; rows: ShadowLaneRow[];
  /** "Likely fine" suggestions that leaders marked as errors — the go-live bar is < 1 %. */
  likelyFineErrorPct: number | null;
  likelyFineSharePct: number | null;
  goLive: { ready: boolean; reason: string };
  knownErrorCategoryMatchPct: number | null;
  /** L1/L2 checks: every lane row is a real chat; counts add up. */
  checks: Array<{ name: string; ok: boolean; detail: string }>;
}
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);

export async function shadowReport(market: string, raw: { from?: string; to?: string }): Promise<ShadowReport> {
  const ISO = /^\d{4}-\d{2}-\d{2}$/;
  const today = reportToday();
  const to = raw.to && ISO.test(raw.to) ? raw.to : today;
  const from = raw.from && ISO.test(raw.from) ? raw.from : new Date(Date.parse(to) - 6 * 864e5).toISOString().slice(0, 10);
  const conn = await db();
  const rows = (await conn.query<{ lane: Lane; chats: number; reviewed: number; errors: number; cat_match: number; cat_n: number }>(
    `SELECT l.lane, count(*)::int chats, count(r.conversation_id)::int reviewed,
            count(*) FILTER (WHERE r.verdict = 'error')::int errors,
            count(*) FILTER (WHERE l.lane = 'known_error' AND r.verdict = 'error' AND r.category = l.category)::int cat_match,
            count(*) FILTER (WHERE l.lane = 'known_error' AND r.verdict = 'error')::int cat_n
       FROM ai_review_lanes l JOIN conversations c ON c.id = l.conversation_id
       LEFT JOIN ai_reviews r ON r.conversation_id = l.conversation_id
      WHERE l.market_id = (SELECT id FROM markets WHERE code = $1)
        AND c.created_at >= ($2::date)::timestamp AT TIME ZONE '${reportTz()}' AND c.created_at < ($3::date + 1)::timestamp AT TIME ZONE '${reportTz()}'
      GROUP BY l.lane ORDER BY l.lane`, [market.toUpperCase(), from, to])).rows;
  const out: ShadowLaneRow[] = rows.map((r) => ({ lane: r.lane, chats: r.chats, reviewed: r.reviewed, errors: r.errors, errorPct: pct(r.errors, r.reviewed) }));
  const fine = out.find((r) => r.lane === 'likely_fine');
  const totalReviewed = out.reduce((a, r) => a + r.reviewed, 0);
  const ke = rows.find((r) => r.lane === 'known_error');
  const fineErr = fine ? pct(fine.errors, fine.reviewed) : null;
  const checks = [
    { name: 'L1 lanes are known values', ok: out.every((r) => ['likely_fine', 'known_error', 'new', 'normal', 'guarded'].includes(r.lane)), detail: out.map((r) => r.lane).join(', ') || 'no rows' },
    { name: 'L1 reviewed ≤ chats per lane', ok: out.every((r) => r.reviewed <= r.chats && r.errors <= r.reviewed), detail: '' },
    { name: 'L2 enough reviewed likely_fine chats to judge (≥ 300)', ok: (fine?.reviewed ?? 0) >= 300, detail: `${fine?.reviewed ?? 0} reviewed` },
  ];
  const ready = checks.every((c) => c.ok) && fineErr != null && fineErr < 1;
  return {
    from, to, rows: out, likelyFineErrorPct: fineErr, likelyFineSharePct: fine ? pct(fine.reviewed, totalReviewed) : null,
    knownErrorCategoryMatchPct: ke ? pct(ke.cat_match, ke.cat_n) : null, checks,
    goLive: { ready, reason: ready ? `likely_fine error rate ${fineErr}% < 1% on ${fine!.reviewed} reviewed chats` : fineErr == null ? 'no reviewed likely_fine chats yet' : !checks[2]!.ok ? `only ${fine?.reviewed ?? 0} reviewed likely_fine chats (need ≥ 300)` : `likely_fine error rate ${fineErr}% (bar < 1%)` },
  };
}

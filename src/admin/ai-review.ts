// AI CS error review (owner request 2026-10-23). Leader-and-above agents and
// owner/manager logins mark a chat's AI handling as an error or not — with a
// category and a note — to measure the AI's error rate (Overview, Reports →
// AI errors, the Archive filter). An error is also posted to ReqAI, the
// owner's ingest, so the AI can be improved from it. Table: ai_reviews (092).
import { db, type DB } from '../db/pool.js';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { reportTz } from '../lib/report-tz.js';
import { reportToday } from '../lib/report-tz.js';

export type AiVerdict = 'error' | 'not_error';
export const AI_ERROR_CATEGORIES = {
  wrong_answer: 'Wrong / inaccurate answer',
  misread: 'Misread the request',
  wrong_flow: 'Wrong handling / flow',
  missed_handoff: 'Should have gone to a human',
  language: 'Wrong language',
  tone: 'Tone / wording',
  other: 'Other',
} as const;
export type AiErrorCategory = keyof typeof AI_ERROR_CATEGORIES;
export const MAX_REVIEW_NOTE = 1000;

/** Who may mark: owner / manager logins, and agents at Leader level or above. */
const REVIEW_LEVELS = new Set(['leader', 'spv', 'manager', 'admin']);
export function canReviewAi(role: string | undefined, agent: { level?: string | null } | null): boolean {
  if (role === 'owner' || role === 'manager') return true;
  return role === 'agent' && !!agent?.level && REVIEW_LEVELS.has(agent.level);
}

/** The ReqAI report text (owner format 2026-10-23) — also what "📋 Copy"
 *  puts on the clipboard (admin/lib/api.ts reqAiReportText, same layout). */
export function reqAiReportText(r: { conversationId: number; brand: string | null; category: string | null; issue: string | null; improvement: string | null; note: string | null }): string {
  const issue = r.issue || (r.category ? AI_ERROR_CATEGORIES[r.category as AiErrorCategory] ?? r.category : '');
  const expected = (r.note ?? '').trim();
  const quoted = !expected || /^["“].*["”]$/s.test(expected) ? expected : `"${expected}"`;
  return [
    `Chat ID: #${r.conversationId}`,
    `Brand: ${(r.brand ?? 'no brand').toUpperCase()}`,
    '',
    'Issue Identified:',
    issue || '—',
    ...(r.improvement ? ['', 'Requested Improvement:', r.improvement] : []),
    '',
    'Expected Result (English):',
    '',
    quoted || '—',
  ].join('\n');
}

export interface AiReview {
  verdict: AiVerdict; category: AiErrorCategory | null; note: string | null; issue: string | null; improvement: string | null;
  markedBy: string; atIso: string; reqaiStatus: 'sent' | 'failed' | 'off' | null;
  /** TKT-1023: the ReqAI ticket created from this mark (null until one exists). */
  reqaiTicket: { status: 'created' | 'failed' | 'off'; code: string | null; url: string | null; error: string | null } | null;
}
export async function getAiReview(conn: DB, conversationId: number): Promise<AiReview | null> {
  const r = (await conn.query<{ verdict: AiVerdict; category: AiErrorCategory | null; note: string | null; issue: string | null; improvement: string | null; marked_by: string; at: string; reqai_status: AiReview['reqaiStatus']; t_status: 'created' | 'failed' | 'off' | null; t_code: string | null; t_url: string | null; t_error: string | null }>(
    `SELECT verdict, category, note, issue, improvement, marked_by, to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') at, reqai_status,
            reqai_ticket_status t_status, reqai_ticket_code t_code, reqai_ticket_url t_url, reqai_ticket_error t_error
       FROM ai_reviews WHERE conversation_id = $1`, [conversationId])).rows[0];
  return r ? { verdict: r.verdict, category: r.category, note: r.note, issue: r.issue, improvement: r.improvement, markedBy: r.marked_by, atIso: r.at, reqaiStatus: r.reqai_status,
    reqaiTicket: r.t_status ? { status: r.t_status, code: r.t_code, url: r.t_url, error: r.t_error } : null } : null;
}

/** Save the mark (replaces an earlier one). An error goes to ReqAI. */
export async function setAiReview(
  market: string, conversationId: number,
  v: { verdict: AiVerdict; category?: string | null; note?: string | null; issue?: string | null; improvement?: string | null },
  by: { userId: number | null; name: string }, chatLink: string | null,
): Promise<AiReview | null> {
  const conn = await db();
  const conv = (await conn.query<{ market_id: number }>(
    'SELECT market_id FROM conversations WHERE id = $1 AND market_id = (SELECT id FROM markets WHERE code = $2)', [conversationId, market.toUpperCase()])).rows[0];
  if (!conv) return null;
  const category = v.verdict === 'error' && v.category && v.category in AI_ERROR_CATEGORIES ? v.category : null;
  const clean = (x: string | null | undefined) => (x ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, MAX_REVIEW_NOTE) || null;
  const note = clean(v.note);
  const issue = v.verdict === 'error' ? clean(v.issue) : null;
  const improvement = v.verdict === 'error' ? clean(v.improvement) : null;
  await conn.query(
    `INSERT INTO ai_reviews (conversation_id, market_id, verdict, category, note, issue, improvement, marked_by_user_id, marked_by, reqai_status, reqai_at)
     VALUES ($1, $2, $3, $4, $5, $8, $9, $6, $7, NULL, NULL)
     ON CONFLICT (conversation_id) DO UPDATE SET verdict = EXCLUDED.verdict, category = EXCLUDED.category, note = EXCLUDED.note,
       issue = EXCLUDED.issue, improvement = EXCLUDED.improvement,
       marked_by_user_id = EXCLUDED.marked_by_user_id, marked_by = EXCLUDED.marked_by, reqai_status = NULL, reqai_at = NULL, updated_at = now()`,
    [conversationId, conv.market_id, v.verdict, category, note, by.userId, by.name, issue, improvement],
  );
  if (v.verdict === 'error') {
    const status = await reportToReqAi(conn, market, conversationId, { category, note, issue, improvement, by: by.name, chatLink });
    await conn.query('UPDATE ai_reviews SET reqai_status = $2, reqai_at = now() WHERE conversation_id = $1', [conversationId, status]);
    await createReqAiTicketFor(conn, market, conversationId, { category, note, issue, improvement, by: by.name, chatLink });
  }
  return getAiReview(conn, conversationId);
}

// ── ReqAI ticket from "Mark AI error" (ReqAI TKT-1023, owner 2026-11-12) ────
// With the setting ai_error_reqai_ticket Active, saving an AI-error mark
// creates a ReqAI ticket in the Chat Bot AI CS Platform program, in the same
// format the leaders write by hand (title "#<chat id>", Chat ID / Brand /
// Issue Identified / Requested Improvement / Expected Result), so the auto-fix
// loop picks it up. Guard context:
// - One ticket per chat: a ticket already created is never created again on a
//   re-save (and ReqAI's externalId dedup backs that up).
// - 'off' when the setting is Not active (default) or ReqAI isn't configured
//   (staging) — nothing leaves the server. 'failed' keeps the mark; saving
//   again retries. False trigger: none known.
// Bypass: set "Create ReqAI ticket from Mark AI error" to Not active.
export async function createReqAiTicketFor(conn: DB, market: string, conversationId: number,
  e: { category: string | null; note: string | null; issue: string | null; improvement: string | null; by: string; chatLink: string | null },
  create?: typeof import('../connectors/reqai/client.js').createExternalTicket): Promise<'created' | 'failed' | 'off' | 'exists'> {
  const cur = (await conn.query<{ id: string | null }>('SELECT reqai_ticket_id id FROM ai_reviews WHERE conversation_id = $1', [conversationId])).rows[0];
  if (cur?.id) return 'exists';
  const { getConfig } = await import('../config/store.js');
  const on = (await getConfig<boolean>(market, 'ai_error_reqai_ticket').catch(() => null)) === true;
  const setStatus = (st: string, err: string | null, t?: { id: string; code: string | null; url: string | null }) => conn.query(
    'UPDATE ai_reviews SET reqai_ticket_status = $2, reqai_ticket_error = $3, reqai_ticket_id = COALESCE($4, reqai_ticket_id), reqai_ticket_code = COALESCE($5, reqai_ticket_code), reqai_ticket_url = COALESCE($6, reqai_ticket_url) WHERE conversation_id = $1',
    [conversationId, st, err, t?.id ?? null, t?.code ?? null, t?.url ?? null]);
  if (!on) { await setStatus('off', null); return 'off'; }
  const brand = (await conn.query<{ b: string | null }>('SELECT conv_brand(c.brand_id, c.livechat_chat_id) b FROM conversations c WHERE c.id = $1', [conversationId])).rows[0]?.b ?? null;
  const description = [
    reqAiReportText({ conversationId, brand, category: e.category, issue: e.issue, improvement: e.improvement, note: e.note }),
    '',
    `Reported from the AI CS console (Mark AI error) by ${e.by}${e.category ? ` · category: ${AI_ERROR_CATEGORIES[e.category as AiErrorCategory] ?? e.category}` : ''}.`,
    ...(e.chatLink ? [`Chat: ${e.chatLink}`] : []),
  ].join('\n');
  const fn = create ?? (await import('../connectors/reqai/client.js')).createExternalTicket;
  const r = await fn({ title: `#${conversationId}`, description, externalId: `aics-ai-error-${market.toUpperCase()}-${conversationId}`, type: 'improvement', priority: 'medium' });
  if (!r.ok) {
    const st = r.status === 0 ? 'off' : 'failed';
    if (st === 'failed') logger.warn({ conversationId, status: r.status, err: r.error.slice(0, 200) }, 'ReqAI ticket from AI error mark not created');
    await setStatus(st, st === 'failed' ? r.error.slice(0, 300) : null);
    return st;
  }
  await setStatus('created', null, r.data);
  logger.info({ conversationId, ticket: r.data.code ?? r.data.id, duplicate: r.data.duplicate }, 'ReqAI ticket created from AI error mark');
  return 'created';
}

export async function clearAiReview(conversationId: number): Promise<void> {
  await (await db()).query('DELETE FROM ai_reviews WHERE conversation_id = $1', [conversationId]);
}

/** Post the error to ReqAI with the AI reply it was about. 'off' when no
 *  ReqAI URL is configured (staging). The URL carries a token — never logged. */
async function reportToReqAi(conn: DB, market: string, conversationId: number, e: { category: string | null; note: string | null; issue: string | null; improvement: string | null; by: string; chatLink: string | null }): Promise<'sent' | 'failed' | 'off'> {
  const url = env().DEPLOY_NOTIFY_URL;
  if (!url) return 'off';
  const ctx = (await conn.query<{ brand: string | null; ai: string | null; asked: string | null }>(
    `SELECT conv_brand(c.brand_id, c.livechat_chat_id) brand,
            (SELECT left(b.text, 400) FROM messages b WHERE b.conversation_id = c.id AND b.role = 'bot' AND COALESCE(b.text, '') <> '' ORDER BY b.id DESC LIMIT 1) ai,
            (SELECT left(q.text, 300) FROM messages q WHERE q.conversation_id = c.id AND q.role = 'customer' AND COALESCE(q.text, '') <> ''
               AND q.id < COALESCE((SELECT max(b.id) FROM messages b WHERE b.conversation_id = c.id AND b.role = 'bot'), 2147483647) ORDER BY q.id DESC LIMIT 1) asked
       FROM conversations c WHERE c.id = $1`, [conversationId])).rows[0];
  const cat = e.category ? AI_ERROR_CATEGORIES[e.category as AiErrorCategory] : 'Not categorised';
  // The owner's report format first, then the context for whoever picks it up.
  const message = [
    reqAiReportText({ conversationId, brand: ctx?.brand ?? null, category: e.category, issue: e.issue, improvement: e.improvement, note: e.note }),
    '',
    '—',
    `Market: ${market.toUpperCase()} · marked by ${e.by} · category: ${cat}`,
    ctx?.asked ? `Member asked: ${ctx.asked}` : null,
    ctx?.ai ? `Last AI reply: ${ctx.ai}` : null,
    e.chatLink ? `Chat: ${e.chatLink}` : null,
  ].filter((x) => x !== null).join('\n');
  try {
    const res = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, level: 'error', source: 'AI CS error report' }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) { logger.warn({ conversationId, status: res.status }, 'ReqAI error report rejected'); return 'failed'; }
    return 'sent';
  } catch (err) {
    logger.warn({ conversationId, err: String(err).slice(0, 200) }, 'ReqAI error report failed');
    return 'failed';
  }
}

// ── Error rate (Overview) and the AI errors report ──────────────────────────
// AI conversation = a chat the AI replied in (a bot message), created in the
// period; scripted test chats excluded — same rule as the daily summary.
export const REAL_CHAT_SQL = `((c.livechat_chat_id NOT LIKE '__sandbox__:%'
     OR c.livechat_chat_id ~* '^__sandbox__:[A-Z]+:[^:]+:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
   AND c.livechat_chat_id !~ ':(999000111|9990001)')`;
export const AI_CONV_SQL = `EXISTS (SELECT 1 FROM messages b WHERE b.conversation_id = c.id AND b.role = 'bot')`;

// ── Sample review (ReqAI TKT-0623, owner decision 2026-11-04) ───────────────
// The phase 1 backtest (8,090 past reviews) showed chat similarity can't
// predict a leader's verdict, so instead of a "likely fine" lane leaders
// review: EVERY must-review chat + a fixed random share of the rest
// (config ai_review_sample_pct, default 30). On past reviews the must-review
// set is 46% of chats and holds 59% of the errors; the rest has 3.2% errors.
// Guard context: protects against a risky / long / error-prone chat being left
// out of the sample. False trigger: a harmless chat with a complaint word or a
// low rating is always reviewed (costs review time only). Bypass: set
// ai_review_sample_pct to 100 → every chat is reviewed again (the old rule).
export const DEFAULT_REVIEW_SAMPLE_PCT = 30;
export async function reviewSamplePct(market: string): Promise<number> {
  const { getConfig } = await import('../config/store.js');
  const v = await getConfig<number>(market, 'ai_review_sample_pct').catch(() => null);
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 ? Math.round(v) : DEFAULT_REVIEW_SAMPLE_PCT;
}
/** Always reviewed: risk, pipeline error, KYC / OTP, complaint, low CSAT, a
 *  long chat (5+ AI replies), withdrawal-delay / rejected and Secret Code chats. */
export const MUST_REVIEW_SQL = `(EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role = 'customer'
        AND m.intent IN ('kyc_verification', 'otp_not_received', 'complaint', 'withdrawal_delayed', 'withdrawal_rejected', 'secret_code_redemption'))
   OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND jsonb_typeof(m.risk_flags) = 'object' AND m.risk_flags ? 'category')
   OR EXISTS (SELECT 1 FROM handoff_audit h WHERE h.conversation_id = c.id
        AND (h.risk_category IS NOT NULL OR h.reason IN ('pipeline-error', 'angry-member') OR h.reason ~ '^(otp|kyc)'))
   OR COALESCE(c.csat_score, 5) <= 2
   OR (SELECT count(*) FROM messages b WHERE b.conversation_id = c.id AND b.role = 'bot') >= 5)`;
/** Stable sample: the same chat is always in or out for a given percentage. */
export const SAMPLED_SQL = (pctParam: string) => `((abs(hashtext('aisample:' || c.id::text)) % 100) < ${pctParam})`;
export const IN_REVIEW_SQL = (pctParam: string) => `(${MUST_REVIEW_SQL} OR ${SAMPLED_SQL(pctParam)})`;

/** Estimated error rate (%) of ALL AI chats from reviewed ones, per stratum
 *  (must-review / the rest): each stratum's reviewed error share × its size. */
export function estimatedErrorRatePct(s: { mustTotal: number; mustReviewed: number; mustErrors: number; restTotal: number; restReviewed: number; restErrors: number }): number | null {
  const total = s.mustTotal + s.restTotal;
  if (!total || (!s.mustReviewed && !s.restReviewed)) return null;
  const m = s.mustReviewed ? (s.mustErrors / s.mustReviewed) * s.mustTotal : 0;
  const r = s.restReviewed ? (s.restErrors / s.restReviewed) * s.restTotal : 0;
  return Math.round(((m + r) / total) * 1000) / 10;
}
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export interface AiErrorTotals {
  aiConversations: number; reviewed: number; errors: number; notErrors: number; errorRatePct: number; reviewedPct: number;
  /** TKT-0623 sample review: chats selected for review, the sample %, and the
   *  estimated error rate of ALL AI chats (null until something is reviewed). */
  inReview: number; samplePct: number; estErrorRatePct: number | null;
}

/** Window: `range` (24h / 7d / 30d, rolling — the Overview buttons) or whole Manila days from/to. */
function windowSql(w: { range?: string; from?: string; to?: string }, p: (v: unknown) => string): string {
  if (w.range) {
    const iv = w.range === '24h' ? '24 hours' : w.range === '30d' ? '30 days' : '7 days';
    return `c.created_at >= NOW() - ${p(iv)}::interval`;
  }
  const out: string[] = [];
  if (w.from && ISO.test(w.from)) out.push(`c.created_at >= (${p(w.from)}::date)::timestamp AT TIME ZONE '${reportTz()}'`);
  if (w.to && ISO.test(w.to)) out.push(`c.created_at < (${p(w.to)}::date + 1)::timestamp AT TIME ZONE '${reportTz()}'`);
  return out.length ? out.join(' AND ') : 'TRUE';
}

export async function aiErrorTotals(market: string, w: { range?: string; from?: string; to?: string; company?: string }): Promise<AiErrorTotals> {
  const vals: unknown[] = [market.toUpperCase()];
  const p = (v: unknown) => { vals.push(v); return `$${vals.length}`; };
  const where = windowSql(w, p);
  const brand = w.company ? `AND lower(conv_brand(c.brand_id, c.livechat_chat_id)) = lower(${p(w.company)})` : '';
  const samplePct = await reviewSamplePct(market);
  const sp = p(samplePct);
  const r = (await (await db()).query<{ total: number; reviewed: number; errors: number; not_errors: number; in_review: number; reviewed_in: number; m_total: number; m_rev: number; m_err: number; r_rev: number; r_err: number }>(
    `SELECT count(*)::int total, count(x.rid)::int reviewed,
            count(*) FILTER (WHERE x.verdict = 'error')::int errors, count(*) FILTER (WHERE x.verdict = 'not_error')::int not_errors,
            -- the review queue only holds CLOSED chats (TKT-0899), so the selected set does too
            count(*) FILTER (WHERE (x.must OR x.sampled) AND x.closed)::int in_review,
            count(x.rid) FILTER (WHERE (x.must OR x.sampled) AND x.closed)::int reviewed_in,
            count(*) FILTER (WHERE x.must)::int m_total, count(x.rid) FILTER (WHERE x.must)::int m_rev, count(*) FILTER (WHERE x.must AND x.verdict = 'error')::int m_err,
            count(x.rid) FILTER (WHERE NOT x.must)::int r_rev, count(*) FILTER (WHERE NOT x.must AND x.verdict = 'error')::int r_err
       FROM (SELECT r.conversation_id rid, r.verdict, ${MUST_REVIEW_SQL} must, ${SAMPLED_SQL(sp)} sampled, c.closed_at IS NOT NULL closed
               FROM conversations c LEFT JOIN ai_reviews r ON r.conversation_id = c.id
              WHERE c.market_id = (SELECT id FROM markets WHERE code = $1) AND ${where} ${brand}
                AND ${AI_CONV_SQL} AND ${REAL_CHAT_SQL}) x`, vals)).rows[0];
  const total = r?.total ?? 0;
  return {
    aiConversations: total, reviewed: r?.reviewed ?? 0, errors: r?.errors ?? 0, notErrors: r?.not_errors ?? 0, errorRatePct: pct(r?.errors ?? 0, total),
    // With sample review on, "Reviewed" is the share of the chats SELECTED for
    // review (ReqAI TKT-0899: 97.7 % of all chats while every selected chat was
    // reviewed — the AI CS Review page said 100 %). 100 % sampling = all chats.
    reviewedPct: samplePct < 100 ? pct(r?.reviewed_in ?? 0, r?.in_review ?? 0) : pct(r?.reviewed ?? 0, total),
    inReview: r?.in_review ?? 0, samplePct,
    estErrorRatePct: estimatedErrorRatePct({ mustTotal: r?.m_total ?? 0, mustReviewed: r?.m_rev ?? 0, mustErrors: r?.m_err ?? 0, restTotal: total - (r?.m_total ?? 0), restReviewed: r?.r_rev ?? 0, restErrors: r?.r_err ?? 0 }),
  };
}

export interface AiErrorRow {
  conversationId: number; brand: string | null; customer: string; startedAt: string; verdict: AiVerdict;
  category: string | null; note: string | null; issue: string | null; improvement: string | null; markedBy: string; markedAt: string; reqaiStatus: string | null;
}
export interface AiErrorReport {
  from: string; to: string; totals: AiErrorTotals;
  byCategory: Array<{ category: string; label: string; count: number }>;
  byBrand: Array<{ brand: string; aiConversations: number; errors: number; errorRatePct: number }>;
  /** One entry per report-timezone day in [from, to] (ReqAI TKT-1086), same
   *  chats as `totals`: AI conversations started that day and the confirmed
   *  errors among them. `partial` = today (the day is not over yet). */
  byDay: Array<{ date: string; aiConversations: number; errors: number; errorRatePct: number; partial: boolean;
    /** Error rate minus the previous calendar day's, in percentage points (null if either day had no AI chats). */
    changePp: number | null }>;
  /** Top topics (TKT-1086 follow-up): each AI conversation counted once under
   *  its primary topic (mtd-report pickTopicKey — the same topic as the MTD
   *  report / Summary), ranked by confirmed errors. The top topics with errors
   *  get a row; the rest are "Other topics", so the rows add up to `totals`. */
  byTopic: Array<{ topic: string; label: string; aiConversations: number; errors: number; errorRatePct: number;
    chats: Array<{ conversationId: number; brand: string | null; startedAt: string; category: string | null; issue: string | null }> }>;
  rows: AiErrorRow[];
}

export async function aiErrorReport(market: string, raw: { from?: string; to?: string; company?: string; verdict?: string }): Promise<AiErrorReport> {
  const today = reportToday();
  let to = raw.to && ISO.test(raw.to) ? raw.to : today;
  let from = raw.from && ISO.test(raw.from) ? raw.from : `${to.slice(0, 7)}-01`;
  if (from > to) [from, to] = [to, from];
  const totals = await aiErrorTotals(market, { from, to, company: raw.company });
  const conn = await db();
  const vals: unknown[] = [market.toUpperCase()];
  const p = (v: unknown) => { vals.push(v); return `$${vals.length}`; };
  const where = windowSql({ from, to }, p);
  const brand = raw.company ? `AND lower(conv_brand(c.brand_id, c.livechat_chat_id)) = lower(${p(raw.company)})` : '';
  const rows = (await conn.query<{ id: number; brand: string | null; customer: string; started: string; verdict: AiVerdict; category: string | null; note: string | null; issue: string | null; improvement: string | null; marked_by: string; marked_at: string; reqai_status: string | null }>(
    `SELECT c.id, conv_brand(c.brand_id, c.livechat_chat_id) brand,
            conv_customer_name(c.member_username, c.stated_username, conv_brand(c.brand_id, c.livechat_chat_id)) customer,
            to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') started, r.verdict, r.category, r.note, r.issue, r.improvement, r.marked_by,
            to_char(r.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') marked_at, r.reqai_status
       FROM ai_reviews r JOIN conversations c ON c.id = r.conversation_id
      WHERE c.market_id = (SELECT id FROM markets WHERE code = $1) AND ${where} ${brand}
        ${raw.verdict === 'error' || raw.verdict === 'not_error' ? `AND r.verdict = ${p(raw.verdict)}` : ''}
      ORDER BY r.updated_at DESC LIMIT 500`, vals)).rows;
  const vals2: unknown[] = [market.toUpperCase()];
  const p2 = (v: unknown) => { vals2.push(v); return `$${vals2.length}`; };
  const where2 = windowSql({ from, to }, p2);
  const brand2 = raw.company ? `AND lower(conv_brand(c.brand_id, c.livechat_chat_id)) = lower(${p2(raw.company)})` : '';
  const byBrand = (await conn.query<{ brand: string | null; total: number; errors: number }>(
    `SELECT upper(COALESCE(conv_brand(c.brand_id, c.livechat_chat_id), 'Unassigned')) brand, count(*)::int total,
            count(*) FILTER (WHERE r.verdict = 'error')::int errors
       FROM conversations c LEFT JOIN ai_reviews r ON r.conversation_id = c.id
      WHERE c.market_id = (SELECT id FROM markets WHERE code = $1) AND ${where2} ${brand2} AND ${AI_CONV_SQL} AND ${REAL_CHAT_SQL}
      GROUP BY 1 ORDER BY errors DESC, total DESC`, vals2)).rows;
  // Daily series (TKT-1086): every day of the range, empty days as 0.
  // Starts one day early so the first day also gets its change vs the day before.
  const dayBefore = new Date(Date.parse(`${from}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const vals3: unknown[] = [market.toUpperCase()];
  const p3 = (v: unknown) => { vals3.push(v); return `$${vals3.length}`; };
  const where3 = windowSql({ from: dayBefore, to }, p3);
  const brand3 = raw.company ? `AND lower(conv_brand(c.brand_id, c.livechat_chat_id)) = lower(${p3(raw.company)})` : '';
  const fromP = p3(dayBefore); const toP = p3(to);
  const byDay = (await conn.query<{ d: string; total: number; errors: number }>(
    `SELECT to_char(g.d, 'YYYY-MM-DD') d, COALESCE(x.total, 0)::int total, COALESCE(x.errors, 0)::int errors
       FROM generate_series(${fromP}::date, ${toP}::date, interval '1 day') g(d)
       LEFT JOIN (SELECT (c.created_at AT TIME ZONE '${reportTz()}')::date d, count(*) total, count(*) FILTER (WHERE r.verdict = 'error') errors
                    FROM conversations c LEFT JOIN ai_reviews r ON r.conversation_id = c.id
                   WHERE c.market_id = (SELECT id FROM markets WHERE code = $1) AND ${where3} ${brand3} AND ${AI_CONV_SQL} AND ${REAL_CHAT_SQL}
                   GROUP BY 1) x ON x.d = g.d::date
      ORDER BY g.d`, vals3)).rows;
  // Top topics: every AI conversation of the window once, under its primary topic.
  const vals4: unknown[] = [market.toUpperCase()];
  const p4 = (v: unknown) => { vals4.push(v); return `$${vals4.length}`; };
  const where4 = windowSql({ from, to }, p4);
  const brand4 = raw.company ? `AND lower(conv_brand(c.brand_id, c.livechat_chat_id)) = lower(${p4(raw.company)})` : '';
  const convs = (await conn.query<{ id: number; brand: string | null; started: string; verdict: AiVerdict | null; category: string | null; issue: string | null; intents: string[] | null; txt: string | null }>(
    `SELECT c.id, conv_brand(c.brand_id, c.livechat_chat_id) brand,
            to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') started, r.verdict, r.category, r.issue,
            (SELECT array_agg(m.intent ORDER BY m.id) FILTER (WHERE m.intent IS NOT NULL) FROM messages m WHERE m.conversation_id = c.id AND m.role = 'customer') intents,
            (SELECT left(string_agg(COALESCE(m.text, ''), ' ' ORDER BY m.id), 800) FROM messages m WHERE m.conversation_id = c.id AND m.role = 'customer') txt
       FROM conversations c LEFT JOIN ai_reviews r ON r.conversation_id = c.id
      WHERE c.market_id = (SELECT id FROM markets WHERE code = $1) AND ${where4} ${brand4} AND ${AI_CONV_SQL} AND ${REAL_CHAT_SQL}`, vals4)).rows;
  const { pickTopicKey, topicLabel } = await import('./mtd-report.js');
  type TopicRow = AiErrorReport['byTopic'][number];
  const topics = new Map<string, TopicRow>();
  for (const c of convs) {
    const key = pickTopicKey(c.intents, c.txt);
    const t = topics.get(key) ?? { topic: key, label: key === 'other' ? 'Other' : topicLabel(key), aiConversations: 0, errors: 0, errorRatePct: 0, chats: [] };
    t.aiConversations++;
    if (c.verdict === 'error') {
      t.errors++;
      t.chats.push({ conversationId: c.id, brand: c.brand, startedAt: c.started, category: c.category, issue: c.issue });
    }
    topics.set(key, t);
  }
  const TOP_TOPICS = 7;
  const ranked = [...topics.values()].filter((t) => t.topic !== 'other' && t.errors > 0).sort((a, b) => b.errors - a.errors || b.aiConversations - a.aiConversations);
  const shown = ranked.slice(0, TOP_TOPICS);
  const rest: TopicRow = { topic: 'other_topics', label: 'Other topics', aiConversations: 0, errors: 0, errorRatePct: 0, chats: [] };
  for (const t of topics.values()) {
    if (shown.includes(t)) continue;
    rest.aiConversations += t.aiConversations; rest.errors += t.errors; rest.chats.push(...t.chats);
  }
  const byTopic = [...shown, ...(rest.aiConversations ? [rest] : [])].map((t) => ({
    ...t, errorRatePct: pct(t.errors, t.aiConversations),
    chats: t.chats.sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 50),
  }));
  const cats = new Map<string, number>();
  for (const r of rows) if (r.verdict === 'error') cats.set(r.category ?? 'none', (cats.get(r.category ?? 'none') ?? 0) + 1);
  return {
    from, to, totals,
    byCategory: [...cats.entries()].sort((a, b) => b[1] - a[1]).map(([category, count]) => ({ category, label: AI_ERROR_CATEGORIES[category as AiErrorCategory] ?? 'Not categorised', count })),
    byBrand: byBrand.map((b) => ({ brand: b.brand ?? 'Unassigned', aiConversations: b.total, errors: b.errors, errorRatePct: pct(b.errors, b.total) })),
    byDay: byDay.slice(1).map((d, i) => {
      const prev = byDay[i]!; // the day before (byDay[0] is the day before `from`)
      const rate = pct(d.errors, d.total);
      return { date: d.d, aiConversations: d.total, errors: d.errors, errorRatePct: rate, partial: d.d === today,
        changePp: d.total && prev.total ? Math.round((rate - pct(prev.errors, prev.total)) * 10) / 10 : null };
    }),
    byTopic,
    rows: rows.map((r) => ({ conversationId: r.id, brand: r.brand, customer: r.customer, startedAt: r.started, verdict: r.verdict, category: r.category, note: r.note, issue: r.issue, improvement: r.improvement, markedBy: r.marked_by, markedAt: r.marked_at, reqaiStatus: r.reqai_status })),
  };
}

// AI CS Review page (ReqAI TKT-0555): AI-handled closed chats STARTED in a
// Manila date range (by start date since TKT-0661: #102988, 23:55 Nov 1 →
// 00:04 Nov 2, belongs to Nov 1 — same as Sentry and the AI errors report) that nobody has reviewed yet — the count, and the oldest one to open
// next. A reviewed chat (ai_reviews row) leaves the queue; closing the popup
// without a decision leaves it in.
// Daily review progress (Auren 2026-10-31, TKT-0555 follow-up): per start
// date in the range, the same AI chats as the queue — how many, reviewed
// (error / not an error), still pending, and who reviewed them.
export interface AiReviewDay { date: string; total: number; inReview: number; /** reviewed chats that are in review */ reviewedIn: number; reviewed: number; errors: number; notErrors: number; pending: number; reviewedPct: number; reviewers: string[] }
export interface AiReviewQueue { from: string; to: string; samplePct: number; pending: number; next: { conversationId: number; brand: string | null; customer: string; closedAt: string } | null; daily: AiReviewDay[] }
export async function aiReviewQueue(market: string, raw: { from?: string; to?: string; after?: number }): Promise<AiReviewQueue> {
  const today = reportToday();
  const to = raw.to && ISO.test(raw.to) ? raw.to : today;
  const from = raw.from && ISO.test(raw.from) ? raw.from : to;
  const samplePct = await reviewSamplePct(market);
  const vals: unknown[] = [market.toUpperCase(), from, to, samplePct];
  // Only chats selected for review (TKT-0623 sample review: must-review + the sample).
  const base = `FROM conversations c LEFT JOIN ai_reviews r ON r.conversation_id = c.id
      WHERE c.market_id = (SELECT id FROM markets WHERE code = $1) AND r.conversation_id IS NULL
        AND c.closed_at IS NOT NULL
        AND c.created_at >= ($2::date)::timestamp AT TIME ZONE '${reportTz()}' AND c.created_at < ($3::date + 1)::timestamp AT TIME ZONE '${reportTz()}'
        AND ${AI_CONV_SQL} AND ${REAL_CHAT_SQL} AND ${IN_REVIEW_SQL('$4')}`;
  const conn = await db();
  const pending = (await conn.query<{ n: number }>(`SELECT count(*)::int n ${base}`, vals)).rows[0]?.n ?? 0;
  // "after": the chat just skipped / left open, so Start Review moves on instead of reopening it.
  const skip = raw.after && Number.isInteger(raw.after) ? `AND c.id <> ${Number(raw.after)}` : '';
  const n = (await conn.query<{ id: number; brand: string | null; customer: string; closed: string }>(
    `SELECT c.id, conv_brand(c.brand_id, c.livechat_chat_id) brand, COALESCE(c.member_username, c.stated_username, '') customer,
            to_char(c.closed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') closed
       ${base} ${skip} ORDER BY c.created_at ASC, c.id ASC LIMIT 1`, vals)).rows[0];
  const days = (await conn.query<{ d: string; total: number; in_review: number; reviewed_in: number; reviewed: number; errors: number; not_errors: number; reviewers: string[] | null }>(
    `SELECT to_char((c.created_at AT TIME ZONE '${reportTz()}')::date, 'YYYY-MM-DD') d, count(*)::int total,
            count(*) FILTER (WHERE ${IN_REVIEW_SQL('$4')})::int in_review,
            count(r.conversation_id) FILTER (WHERE ${IN_REVIEW_SQL('$4')})::int reviewed_in,
            count(r.conversation_id)::int reviewed,
            count(*) FILTER (WHERE r.verdict = 'error')::int errors,
            count(*) FILTER (WHERE r.verdict = 'not_error')::int not_errors,
            array_remove(array_agg(DISTINCT r.marked_by), NULL) reviewers
       FROM conversations c LEFT JOIN ai_reviews r ON r.conversation_id = c.id
      WHERE c.market_id = (SELECT id FROM markets WHERE code = $1) AND c.closed_at IS NOT NULL
        AND c.created_at >= ($2::date)::timestamp AT TIME ZONE '${reportTz()}' AND c.created_at < ($3::date + 1)::timestamp AT TIME ZONE '${reportTz()}'
        AND ${AI_CONV_SQL} AND ${REAL_CHAT_SQL}
      GROUP BY 1 ORDER BY 1 DESC`, vals)).rows;
  // pending / reviewed % are of the chats selected for review; reviewed also counts extra (unselected) chats a leader opened.
  const daily = days.map((r) => ({ date: r.d, total: r.total, inReview: r.in_review, reviewedIn: r.reviewed_in, reviewed: r.reviewed, errors: r.errors, notErrors: r.not_errors, pending: r.in_review - r.reviewed_in, reviewedPct: Math.min(100, pct(r.reviewed_in, r.in_review)), reviewers: (r.reviewers ?? []).sort() }));
  return { from, to, samplePct, pending, next: n ? { conversationId: n.id, brand: n.brand, customer: n.customer, closedAt: n.closed } : null, daily };
}

import { videoMimeFromBytes } from '../lib/video.js';
// Analytics aggregates for the dashboard, computed from existing tables.
import { chatEndLine, END_COLS, idleMinutes, type EndRow } from './chat-end.js';
import { clientLabel, type ClientInfo } from '../lib/user-agent.js';
import { db } from '../db/pool.js';
import { env } from '../config/env.js';
import type { DB } from '../db/pool.js';
import { getSlaTargets, getSessionGapMinutes, getAgentFrtTargets } from '../config/store.js';
import { logger } from '../lib/logger.js';
import { waIdOf, waPhone, isWaChat } from '../connectors/whatsapp/normalize.js';
import { reportTz } from '../lib/report-tz.js';

export type Range = '24h' | '7d' | '30d' | 'custom';

function pctile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)));
  return sorted[i] ?? 0;
}

// Sweep-line over AI processing intervals [customer message → bot reply] to find
// the true peak number of chats the AI handled simultaneously, and the response
// times of the chats that were in-flight at that exact peak moment (so we can
// tell whether performance degraded under peak load).
export interface ConcurrencyProfile {
  peakConcurrent: number;
  peakWhenIso: string | null;
  respSecsAtPeak: number[]; // durations of the chats active at the peak instant
}
// Bounded so memory stays flat at scale: the sweep loads at most SWEEP_CAP of
// the MOST RECENT reply intervals. Peak concurrency is an operational signal
// about recent busy moments, so capping to recent data is the right tradeoff.
const SWEEP_CAP = 40_000;
export async function aiConcurrencyProfile(conn: DB, mid: number, sinceSql: string, untilSql = 'NOW()', extraConvFilter = ''): Promise<ConcurrencyProfile> {
  const rows = (await conn.query<{ s: number | null; e: number }>(
    `SELECT EXTRACT(EPOCH FROM b.created_at)::float e,
            (SELECT EXTRACT(EPOCH FROM MAX(cm.created_at))::float
               FROM messages cm
              WHERE cm.conversation_id=b.conversation_id AND cm.role='customer' AND cm.created_at<=b.created_at) s
       FROM messages b JOIN conversations c ON c.id=b.conversation_id
      WHERE b.role='bot' AND c.market_id=$1${extraConvFilter} AND b.created_at>=${sinceSql} AND b.created_at<${untilSql}
      ORDER BY b.created_at DESC LIMIT ${SWEEP_CAP}`, [mid])).rows;

  const ivals = rows
    .filter((r) => r.s != null && r.e >= (r.s as number))
    .map((r) => ({ s: r.s as number, e: r.e }));
  if (ivals.length === 0) return { peakConcurrent: 0, peakWhenIso: null, respSecsAtPeak: [] };

  const evs: Array<{ t: number; d: number; iv: { s: number; e: number } }> = [];
  for (const iv of ivals) { evs.push({ t: iv.s, d: 1, iv }); evs.push({ t: iv.e, d: -1, iv }); }
  // Ends (-1) before starts (+1) at equal timestamps so a chat that finishes
  // exactly as another starts is not counted as overlapping.
  evs.sort((a, b) => a.t - b.t || a.d - b.d);

  let run = 0, peak = 0, peakT: number | null = null;
  const active = new Set<{ s: number; e: number }>();
  let peakActive: Array<{ s: number; e: number }> = [];
  for (const ev of evs) {
    if (ev.d > 0) {
      active.add(ev.iv); run++;
      if (run > peak) { peak = run; peakT = ev.t; peakActive = [...active]; }
    } else { active.delete(ev.iv); run--; }
  }
  return {
    peakConcurrent: peak,
    peakWhenIso: peakT != null ? new Date(peakT * 1000).toISOString() : null,
    respSecsAtPeak: peakActive.map((iv) => iv.e - iv.s),
  };
}

function rangeClause(range: Range): { interval: string; bucket: 'hour' | 'day' } {
  switch (range) {
    case '24h': return { interval: '24 hours', bucket: 'hour' };
    case '30d': return { interval: '30 days', bucket: 'day' };
    case '7d':
    default: return { interval: '7 days', bucket: 'day' };
  }
}

// ── Conversation Volume card (Overview) ─────────────────────────────────
// Self-contained: its own query + cache, independent of buildReport/
// computeReport above, so the existing SLA/CSAT/cost queries there don't
// need an upper time bound threaded through them. "AI Replies" = bot
// messages with auto_sent=true; "System/Handoff Replies" = auto_sent=false
// bot messages (risk-gate scripts, KYC prompts, handoff acknowledgment —
// deterministic system text, NOT human-agent-typed replies; this system has
// no reliable way to distinguish a real human LiveChat agent's reply from a
// customer message today).
const CUSTOM_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface ConversationVolumeData {
  bucket: 'hour' | 'day';
  series: Array<{ t: string; inbound: number; aiReplies: number; systemReplies: number }>;
  todayVsYesterday: { today: number; yesterday: number; pctChange: number | null };
}

function resolveVolumeWindow(range: Range, from?: string, to?: string): { sinceSql: string; untilSql: string; bucket: 'hour' | 'day' } {
  if (range === 'custom') {
    if (!from || !to || !CUSTOM_DATE_RE.test(from) || !CUSTOM_DATE_RE.test(to)) {
      throw new Error('custom range requires from/to as YYYY-MM-DD');
    }
    const spanMs = new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime();
    const bucket: 'hour' | 'day' = spanMs <= 2 * 86_400_000 ? 'hour' : 'day';
    return { sinceSql: `'${from} 00:00:00'::timestamptz`, untilSql: `'${to} 23:59:59'::timestamptz`, bucket };
  }
  const { interval, bucket } = rangeClause(range);
  return { sinceSql: `NOW() - INTERVAL '${interval}'`, untilSql: 'NOW()', bucket };
}

const volumeCache = new Map<string, { at: number; data: ConversationVolumeData }>();
const VOLUME_TTL_MS = 30_000;

export async function buildConversationVolume(market: string, range: Range, from?: string, to?: string): Promise<ConversationVolumeData> {
  const cacheKey = `${market.toUpperCase()}:${range}:${from ?? ''}:${to ?? ''}`;
  const cached = volumeCache.get(cacheKey);
  if (cached && Date.now() - cached.at < VOLUME_TTL_MS) return cached.data;
  const data = await computeConversationVolume(market, range, from, to);
  volumeCache.set(cacheKey, { at: Date.now(), data });
  return data;
}

async function computeConversationVolume(market: string, range: Range, from?: string, to?: string): Promise<ConversationVolumeData> {
  const empty: ConversationVolumeData = { bucket: 'day', series: [], todayVsYesterday: { today: 0, yesterday: 0, pctChange: null } };
  const conn = await db();
  const mid = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0]?.id;
  if (mid == null) return empty;

  const { sinceSql, untilSql, bucket } = resolveVolumeWindow(range, from, to);

  const series = (await conn.query<{ t: string; inbound: number; ai_replies: number; system_replies: number }>(
    `SELECT to_char(date_trunc('${bucket}', m.created_at), 'YYYY-MM-DD HH24:00') t,
            count(*) FILTER (WHERE m.role='customer')::int inbound,
            count(*) FILTER (WHERE m.role='bot' AND m.auto_sent=true)::int ai_replies,
            count(*) FILTER (WHERE m.role='bot' AND m.auto_sent=false)::int system_replies
       FROM messages m JOIN conversations c ON c.id=m.conversation_id
      WHERE c.market_id=$1 AND m.created_at>=${sinceSql} AND m.created_at<=${untilSql}
      GROUP BY 1 ORDER BY 1`, [mid])).rows.map((r) => ({ t: r.t, inbound: r.inbound, aiReplies: r.ai_replies, systemReplies: r.system_replies }));

  const cmp = (await conn.query<{ today: number; yesterday: number }>(
    `SELECT count(*) FILTER (WHERE m.created_at >= date_trunc('day', NOW()))::int today,
            count(*) FILTER (WHERE m.created_at >= date_trunc('day', NOW()) - INTERVAL '1 day'
                               AND m.created_at < date_trunc('day', NOW()))::int yesterday
       FROM messages m JOIN conversations c ON c.id=m.conversation_id
      WHERE c.market_id=$1 AND m.role='customer'`, [mid])).rows[0];
  const today = cmp?.today ?? 0, yesterday = cmp?.yesterday ?? 0;
  const pctChange = yesterday > 0 ? Math.round(((today - yesterday) / yesterday) * 1000) / 10 : null;

  return { bucket, series, todayVsYesterday: { today, yesterday, pctChange } };
}

export interface ReportData {
  range: Range;
  totals: {
    inbound: number; autoSent: number; handoffs: number; escalations: number; deflectionPct: number; escalationPct: number;
    /** Same definitions as the Overview daily summary (owner 2026-10-23: the
     *  two pages must agree): chats = conversations with a member message that
     *  Manila day (summed per day over the range), test chats excluded;
     *  toHuman = of those, handed to a human that day; aiSettled = the rest. */
    chats: number; toHuman: number; aiSettled: number; toHumanPct: number; aiSettledPct: number;
    conversations: number; avgMessagesPerConversation: number;
  };
  volume: Array<{ t: string; inbound: number; autoSent: number }>;
  conversationsPerDay: Array<{ t: string; count: number }>;
  handoffReasons: Array<{ reason: string; count: number }>;
  intents: Array<{ intent: string; count: number }>;
  topIntents: Array<{ intent: string; conversations: number; resolutionPct: number }>;
  languages: Array<{ lang: string; count: number }>;
  riskCategories: Array<{ category: string; count: number }>;
  costByDay: Array<{ t: string; usd: number }>;
  costByModel: Array<{ model: string; usd: number; calls: number }>;
  latency: { p50: number; p95: number; max: number };
  topHandoffIntents: Array<{ intent: string; count: number }>;
  // Response-time SLA: FRT = first response time, ART = average response time.
  sla: {
    frtTargetSec: number; artTargetSec: number;
    frt: { avg: number; p95: number; max: number; withinPct: number; samples: number };
    art: { avg: number; p95: number; max: number; withinPct: number; samples: number };
  };
  // Slowest individual AI replies — click through to the exact chat.
  slowest: Array<{ conversationId: number; chatId: string | null; question: string; reply: string; secs: number; whenIso: string | null }>;
  // Load vs performance over time (per bucket).
  loadCurve: Array<{ t: string; chats: number; frtP95: number; breach: boolean }>;
  // Peak simultaneous chats the AI handled, and whether the SLA held there.
  peak: { concurrent: number; whenIso: string | null; respP95DuringPeak: number; slaHeld: boolean };
  // CSAT: AI-judged CX score + passive satisfaction from customer reactions.
  // Sentiment counts use the 5-category taxonomy (😊positive/😐neutral/
  // 😞frustrated/😡angry/🚨critical). Legacy 'negative' rows (pre this
  // taxonomy) are folded into 'frustrated'.
  csat: {
    cxAvg: number; cxScored: number;               // AI quality score (1-5)
    positive: number; neutral: number; frustrated: number; angry: number; critical: number;
    satisfactionPct: number;                       // positive / (positive + frustrated+angry+critical)
  };
  // Active 1–5 star rating the customer gave at chat close (with optional comment).
  stars: {
    avg: number; count: number;                    // average stars + how many rated
    dist: Array<{ star: number; n: number }>;      // 1..5 distribution
    comments: Array<{ score: number; comment: string; whenIso: string | null; conversationId: number; chatId: string | null }>;
  };
  // Sentiment of customer messages over time (5-category taxonomy, see csat).
  sentimentTrend: Array<{ t: string; positive: number; neutral: number; frustrated: number; angry: number; critical: number }>;
  // "Bad reviews": chats where the customer reacted negatively OR the AI reply
  // scored low (CX<=2). Click through to the exact chat.
  badReviewCount: number;
  badReviews: Array<{ conversationId: number; chatId: string | null; reason: string; snippet: string; whenIso: string | null }>;
}

// Short cache so multiple viewers / rapid range-switches don't recompute the
// (heavier) aggregation every time. 30s is fresh enough for an ops dashboard.
const reportCache = new Map<string, { at: number; data: ReportData }>();
const REPORT_TTL_MS = 30_000;

// Filters (owner request 2026-10-03): range '24h' | '7d' | '30d' (rolling), or
// 'custom' with from/to (YYYY-MM-DD, whole Asia/Manila days); brand = one
// company (canonical brands.name — the API validates it; matched with
// conv_brand(), migration 059, so widget/Telegram chats count too).
export interface ReportFilter { from?: string; to?: string; brand?: string | null }

// Top User Intents: one row per chat in the range, with its intents in order
// and whether it went to a human in the range; test chats left out. The card's
// counts (computeReport) and its chat list (intentChats) both read this, so a
// list always matches its count.
async function topicChats(conn: DB, mid: number, since: string, until: string, brandSql: string): Promise<Array<{ id: number; intents: string[] | null; escalated: boolean; txt: string | null }>> {
  return (await conn.query<{ id: number; intents: string[] | null; escalated: boolean; txt: string | null }>(
    `SELECT c.id, array_agg(m.intent ORDER BY m.created_at) FILTER (WHERE m.intent IS NOT NULL) intents,
            left(string_agg(COALESCE(m.text, ''), ' ' ORDER BY m.created_at), 800) txt,
            EXISTS (SELECT 1 FROM handoff_audit h WHERE h.conversation_id=c.id AND h.created_at>=${since} AND h.created_at<${until}) escalated
       FROM messages m JOIN conversations c ON c.id=m.conversation_id
      WHERE m.role='customer' AND c.market_id=$1${brandSql} AND m.created_at>=${since} AND m.created_at<${until}
        AND (c.livechat_chat_id NOT LIKE '__sandbox__:%'
             OR c.livechat_chat_id ~* '^__sandbox__:[A-Z]+:[^:]+:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
        AND c.livechat_chat_id !~ ':(999000111|9990001)'
      GROUP BY c.id`, [mid])).rows;
}

// The chats behind one Top User Intents row (owner 2026-10-29: "add the link
// url, so i can view the detail report"), newest first.
export interface IntentChat { conversationId: number; firstAt: string; customer: string; brand: string | null; escalated: boolean; reason: string | null; agent: string | null; lastText: string | null }
export async function intentChats(market: string, range: Exclude<Range, 'custom'>, intent: string): Promise<{ range: string; intent: string; chats: IntentChat[] }> {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0]?.id;
  if (mid == null) return { range, intent, chats: [] };
  const since = `NOW() - INTERVAL '${rangeClause(range).interval}'`, until = `NOW() + INTERVAL '1 minute'`;
  const { pickTopicKey } = await import('./mtd-report.js');
  const rows = (await topicChats(conn, mid, since, until, '')).filter((r) => pickTopicKey(r.intents, r.txt) === intent);
  if (!rows.length) return { range, intent, chats: [] };
  const escalated = new Map(rows.map((r) => [r.id, r.escalated]));
  const { rows: detail } = await conn.query<{ id: number; first_at: Date; customer: string; brand: string | null; reason: string | null; agent: string | null; last_text: string | null }>(
    `SELECT c.id,
            (SELECT min(m.created_at) FROM messages m WHERE m.conversation_id=c.id AND m.role='customer' AND m.created_at>=${since}) first_at,
            conv_customer_name(c.member_username, c.stated_username, conv_brand(c.brand_id, c.livechat_chat_id)) customer,
            conv_brand(c.brand_id, c.livechat_chat_id) brand,
            (SELECT h.reason FROM handoff_audit h WHERE h.conversation_id=c.id AND h.created_at>=${since} AND h.created_at<${until} ORDER BY h.created_at DESC LIMIT 1) reason,
            COALESCE(c.customer_agent_name, (SELECT ta.name FROM team_agents ta WHERE ta.id=c.assigned_agent_id)) agent,
            (SELECT left(lm.text, 160) FROM messages lm WHERE lm.conversation_id=c.id ORDER BY lm.created_at DESC, lm.id DESC LIMIT 1) last_text
       FROM conversations c WHERE c.id = ANY($1::int[])
      ORDER BY first_at DESC`, [rows.map((r) => r.id)]);
  return { range, intent, chats: detail.map((r) => ({ conversationId: r.id, firstAt: new Date(r.first_at).toISOString(), customer: r.customer, brand: r.brand, escalated: escalated.get(r.id) ?? false, reason: r.reason, agent: r.agent, lastText: r.last_text })) };
}

export async function buildReport(market: string, range: Range, filter: ReportFilter = {}): Promise<ReportData> {
  const cacheKey = `${market.toUpperCase()}:${range}:${filter.from ?? ''}:${filter.to ?? ''}:${filter.brand ?? ''}`;
  const cached = reportCache.get(cacheKey);
  if (cached && Date.now() - cached.at < REPORT_TTL_MS) return cached.data;
  const data = await computeReport(market, range, filter);
  reportCache.set(cacheKey, { at: Date.now(), data });
  return data;
}

async function computeReport(market: string, range: Range, filter: ReportFilter = {}): Promise<ReportData> {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0]?.id;
  const empty: ReportData = {
    range,
    totals: { inbound: 0, autoSent: 0, handoffs: 0, escalations: 0, deflectionPct: 0, escalationPct: 0, chats: 0, toHuman: 0, aiSettled: 0, toHumanPct: 0, aiSettledPct: 0, conversations: 0, avgMessagesPerConversation: 0 },
    volume: [], conversationsPerDay: [], handoffReasons: [], intents: [], topIntents: [], languages: [], riskCategories: [],
    costByDay: [], costByModel: [], latency: { p50: 0, p95: 0, max: 0 }, topHandoffIntents: [],
    sla: {
      frtTargetSec: 12, artTargetSec: 15,
      frt: { avg: 0, p95: 0, max: 0, withinPct: 0, samples: 0 },
      art: { avg: 0, p95: 0, max: 0, withinPct: 0, samples: 0 },
    },
    slowest: [],
    loadCurve: [], peak: { concurrent: 0, whenIso: null, respP95DuringPeak: 0, slaHeld: true },
    csat: { cxAvg: 0, cxScored: 0, positive: 0, neutral: 0, frustrated: 0, angry: 0, critical: 0, satisfactionPct: 0 },
    stars: { avg: 0, count: 0, dist: [], comments: [] },
    sentimentTrend: [],
    badReviewCount: 0, badReviews: [],
  };
  if (mid == null) return empty;
  let since: string, until: string, bucket: 'hour' | 'day';
  if (range === 'custom') {
    if (!filter.from || !filter.to || !CUSTOM_DATE_RE.test(filter.from) || !CUSTOM_DATE_RE.test(filter.to)) throw new Error('custom range requires from/to as YYYY-MM-DD');
    // Validated YYYY-MM-DD → safe to inline. Whole Manila days, end exclusive.
    since = `(('${filter.from}'::date)::timestamp AT TIME ZONE '${reportTz()}')`;
    until = `((('${filter.to}'::date) + 1)::timestamp AT TIME ZONE '${reportTz()}')`;
    bucket = new Date(`${filter.to}T00:00:00Z`).getTime() - new Date(`${filter.from}T00:00:00Z`).getTime() <= 86_400_000 ? 'hour' : 'day';
  } else {
    const rc = rangeClause(range);
    since = `NOW() - INTERVAL '${rc.interval}'`;
    until = `NOW() + INTERVAL '1 minute'`;
    bucket = rc.bucket;
  }
  // Company filter: conversation ids of that brand (one hashed semi-join per query).
  const brandLit = filter.brand ? `'${filter.brand.replace(/'/g, "''")}'` : null;
  const inBrand = (alias: string): string => brandLit
    ? ` AND ${alias}.id IN (SELECT bc.id FROM conversations bc WHERE bc.market_id=$1 AND lower(conv_brand(bc.brand_id, bc.livechat_chat_id)) = lower(${brandLit}))`
    : '';

  const num = async (sql: string): Promise<number> =>
    (await conn.query<{ n: number }>(sql, [mid])).rows[0]?.n ?? 0;

  const inbound = await num(`SELECT count(*)::int n FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.role='customer' AND c.market_id=$1${inBrand('c')} AND m.created_at>=${since} AND m.created_at<${until}`);
  const autoSent = await num(`SELECT count(*)::int n FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.role='bot' AND m.auto_sent=true AND c.market_id=$1${inBrand('c')} AND m.created_at>=${since} AND m.created_at<${until}`);
  const handoffs = await num(`SELECT count(*)::int n FROM handoff_audit h JOIN conversations c ON c.id=h.conversation_id WHERE c.market_id=$1${inBrand('c')} AND h.created_at>=${since} AND h.created_at<${until}`);
  const escalations = await num(`SELECT count(*)::int n FROM handoff_audit h JOIN conversations c ON c.id=h.conversation_id WHERE h.risk_category IS NOT NULL AND c.market_id=$1${inBrand('c')} AND h.created_at>=${since} AND h.created_at<${until}`);
  // Chats / to human / settled by AI — the Overview daily summary's rules.
  const chatRow = (await conn.query<{ chats: number; to_human: number }>(
    `WITH cd AS (
       SELECT m.conversation_id, (m.created_at AT TIME ZONE '${reportTz()}')::date d
         FROM messages m JOIN conversations c ON c.id=m.conversation_id
        WHERE m.role='customer' AND c.market_id=$1${inBrand('c')} AND m.created_at>=${since} AND m.created_at<${until}
          AND (c.livechat_chat_id NOT LIKE '__sandbox__:%'
               OR c.livechat_chat_id ~* '^__sandbox__:[A-Z]+:[^:]+:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
          AND c.livechat_chat_id !~ ':(999000111|9990001)'
        GROUP BY 1, 2)
     SELECT count(*)::int chats,
            count(*) FILTER (WHERE EXISTS (SELECT 1 FROM handoff_audit h WHERE h.conversation_id = cd.conversation_id
                                            AND (h.created_at AT TIME ZONE '${reportTz()}')::date = cd.d))::int to_human
       FROM cd`, [mid])).rows[0] ?? { chats: 0, to_human: 0 };
  const pct1 = (n: number, of: number) => (of ? Math.round((n / of) * 1000) / 10 : 0);

  const volume = (await conn.query<{ t: string; inbound: number; autosent: number }>(
    `SELECT to_char(date_trunc('${bucket}', m.created_at), 'YYYY-MM-DD HH24:00') t,
            count(*) FILTER (WHERE m.role='customer')::int inbound,
            count(*) FILTER (WHERE m.role='bot' AND m.auto_sent=true)::int autosent
       FROM messages m JOIN conversations c ON c.id=m.conversation_id
      WHERE c.market_id=$1${inBrand('c')} AND m.created_at>=${since} AND m.created_at<${until}
      GROUP BY 1 ORDER BY 1`, [mid])).rows.map((r) => ({ t: r.t, inbound: r.inbound, autoSent: r.autosent }));

  const conversations = await num(`SELECT count(DISTINCT m.conversation_id)::int n FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.market_id=$1${inBrand('c')} AND m.created_at>=${since} AND m.created_at<${until}`);
  const totalMessages = await num(`SELECT count(*)::int n FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.market_id=$1${inBrand('c')} AND m.created_at>=${since} AND m.created_at<${until}`);
  const avgMessagesPerConversation = conversations > 0 ? Math.round((totalMessages / conversations) * 10) / 10 : 0;

  const conversationsPerDay = (await conn.query<{ t: string; count: number }>(
    `SELECT to_char(date_trunc('${bucket}', m.created_at), 'YYYY-MM-DD HH24:00') t,
            count(DISTINCT m.conversation_id)::int count
       FROM messages m JOIN conversations c ON c.id=m.conversation_id
      WHERE c.market_id=$1${inBrand('c')} AND m.created_at>=${since} AND m.created_at<${until}
      GROUP BY 1 ORDER BY 1`, [mid])).rows;

  const handoffReasons = (await conn.query<{ reason: string; count: number }>(
    `SELECT h.reason, count(*)::int count FROM handoff_audit h JOIN conversations c ON c.id=h.conversation_id
      WHERE c.market_id=$1${inBrand('c')} AND h.created_at>=${since} AND h.created_at<${until} GROUP BY 1 ORDER BY 2 DESC`, [mid])).rows;

  const intents = (await conn.query<{ intent: string; count: number }>(
    `SELECT COALESCE(m.intent,'unknown') intent, count(*)::int count FROM messages m JOIN conversations c ON c.id=m.conversation_id
      WHERE m.role='customer' AND c.market_id=$1${inBrand('c')} AND m.created_at>=${since} AND m.created_at<${until} GROUP BY 1 ORDER BY 2 DESC LIMIT 12`, [mid])).rows;

  // Top User Intents — counted the same way as the MTD report's Top topics
  // (owner 2026-10-28: the two disagreed): one topic per chat (its most
  // specific intent — pickTopicKey), test chats left out, and "AI resolution"
  // = chats with no handoff in the range ÷ chats. It used to count a chat under
  // every intent it touched, include tests, and divide auto-sent REPLY events
  // by handoff events — flows that answer without an "auto_sent" event (OTP
  // codes, deposit checks) showed 0–11%.
  const { pickTopicKey } = await import('./mtd-report.js');
  const chatTopics = await topicChats(conn, mid, since, until, inBrand('c'));
  const byTopic = new Map<string, { chats: number; ai: number }>();
  for (const r of chatTopics) {
    const k = pickTopicKey(r.intents, r.txt); const g = byTopic.get(k) ?? { chats: 0, ai: 0 };
    g.chats++; if (!r.escalated) g.ai++; byTopic.set(k, g);
  }
  const topIntents = [...byTopic.entries()].sort((a, b) => b[1].chats - a[1].chats).slice(0, 10)
    .map(([intent, g]) => ({ intent, conversations: g.chats, resolutionPct: g.chats ? Math.round((g.ai / g.chats) * 1000) / 10 : 0 }));

  const languages = (await conn.query<{ lang: string; count: number }>(
    `SELECT COALESCE(m.lang_detected,'?') lang, count(*)::int count FROM messages m JOIN conversations c ON c.id=m.conversation_id
      WHERE m.role='customer' AND c.market_id=$1${inBrand('c')} AND m.created_at>=${since} AND m.created_at<${until} GROUP BY 1 ORDER BY 2 DESC`, [mid])).rows;

  const riskCategories = (await conn.query<{ category: string; count: number }>(
    `SELECT h.risk_category category, count(*)::int count FROM handoff_audit h JOIN conversations c ON c.id=h.conversation_id
      WHERE h.risk_category IS NOT NULL AND c.market_id=$1${inBrand('c')} AND h.created_at>=${since} AND h.created_at<${until} GROUP BY 1 ORDER BY 2 DESC`, [mid])).rows;

  const costByDay = (await conn.query<{ t: string; usd: number }>(
    `SELECT to_char(date_trunc('${bucket}', l.created_at),'YYYY-MM-DD HH24:00') t, ROUND(SUM(l.cost_usd)::numeric,4)::float usd
       FROM llm_calls l JOIN conversations c ON c.id=l.conversation_id
      WHERE c.market_id=$1${inBrand('c')} AND l.created_at>=${since} AND l.created_at<${until} GROUP BY 1 ORDER BY 1`, [mid])).rows;

  const costByModel = (await conn.query<{ model: string; usd: number; calls: number }>(
    `SELECT l.model, ROUND(SUM(l.cost_usd)::numeric,4)::float usd, count(*)::int calls
       FROM llm_calls l JOIN conversations c ON c.id=l.conversation_id
      WHERE c.market_id=$1${inBrand('c')} AND l.created_at>=${since} AND l.created_at<${until} GROUP BY 1 ORDER BY 2 DESC`, [mid])).rows;

  // "Latency" = the AI's reply time, per reply — the same samples as ART
  // below (owner 2026-10-23: it was chat start → the AI's LAST reply, i.e. how
  // long a chat lasted, e.g. 362 s p95 next to an ART p95 of 9 s).

  const topHandoffIntents = (await conn.query<{ intent: string; count: number }>(
    `SELECT COALESCE(m.intent,'unknown') intent, count(*)::int count
       FROM handoff_audit h JOIN conversations c ON c.id=h.conversation_id
       JOIN messages m ON m.conversation_id=c.id AND m.role='customer'
      WHERE c.market_id=$1${inBrand('c')} AND h.created_at>=${since} AND h.created_at<${until} GROUP BY 1 ORDER BY 2 DESC LIMIT 8`, [mid])).rows;

  const { frtSec, artSec } = await getSlaTargets(market);

  // ── FRT: aggregated in SQL (avg/p95/max/within) — no row pull to Node ──
  // $2 = artSec, $3 = frtSec.
  const frtRow = (await conn.query<{ samples: number; avg: number; p95: number; mx: number; wn: number }>(
    `WITH firsts AS (
       SELECT MIN(m.created_at) FILTER (WHERE m.role='customer') fc,
              MIN(m.created_at) FILTER (WHERE m.role='bot') fb
         FROM conversations c JOIN messages m ON m.conversation_id=c.id
        WHERE c.market_id=$1${inBrand('c')} AND c.created_at>=${since} AND c.created_at<${until} GROUP BY c.id),
     s AS (SELECT EXTRACT(EPOCH FROM (fb-fc))::float secs FROM firsts
            WHERE fb IS NOT NULL AND fc IS NOT NULL AND fb>=fc AND EXTRACT(EPOCH FROM (fb-fc)) BETWEEN 0 AND 600)
     SELECT count(*)::int samples,
            COALESCE(avg(secs),0)::float avg,
            COALESCE(percentile_cont(0.95) WITHIN GROUP (ORDER BY secs),0)::float p95,
            COALESCE(max(secs),0)::float mx,
            count(*) FILTER (WHERE secs<=$2::float)::int wn
       FROM s`, [mid, frtSec])).rows[0];
  const frt = {
    avg: round1(frtRow?.avg), p95: round1(frtRow?.p95), max: round1(frtRow?.mx),
    withinPct: frtRow && frtRow.samples > 0 ? Math.round((frtRow.wn / frtRow.samples) * 100) : 0,
    samples: frtRow?.samples ?? 0,
  };

  // ── ART: aggregated in SQL ──
  const artRow = (await conn.query<{ samples: number; avg: number; p50: number; p95: number; mx: number; wn: number }>(
    `WITH a AS (
       SELECT EXTRACT(EPOCH FROM (b.created_at - cm.created_at))::float secs
         FROM messages b
         JOIN conversations c ON c.id=b.conversation_id
         JOIN LATERAL (SELECT created_at FROM messages x
                        WHERE x.conversation_id=b.conversation_id AND x.role='customer' AND x.created_at<=b.created_at
                        ORDER BY x.created_at DESC LIMIT 1) cm ON true
        WHERE b.role='bot' AND c.market_id=$1${inBrand('c')} AND b.created_at>=${since} AND b.created_at<${until}),
     v AS (SELECT secs FROM a WHERE secs BETWEEN 0 AND 600)
     SELECT count(*)::int samples,
            COALESCE(avg(secs),0)::float avg,
            COALESCE(percentile_cont(0.5) WITHIN GROUP (ORDER BY secs),0)::float p50,
            COALESCE(percentile_cont(0.95) WITHIN GROUP (ORDER BY secs),0)::float p95,
            COALESCE(max(secs),0)::float mx,
            count(*) FILTER (WHERE secs<=$2::float)::int wn
       FROM v`, [mid, artSec])).rows[0];
  const art = {
    avg: round1(artRow?.avg), p95: round1(artRow?.p95), max: round1(artRow?.mx),
    withinPct: artRow && artRow.samples > 0 ? Math.round((artRow.wn / artRow.samples) * 100) : 0,
    samples: artRow?.samples ?? 0,
  };

  // Slowest individual replies (top 10) — ORDER BY + LIMIT in SQL.
  const slowest = (await conn.query<{ conversation_id: number; chat_id: string | null; reply: string; question: string | null; secs: number; created_at: string }>(
    `SELECT b.conversation_id, c.livechat_chat_id chat_id, b.text reply, cm.text question,
            EXTRACT(EPOCH FROM (b.created_at - cm.created_at))::float secs,
            to_char(b.created_at,'YYYY-MM-DD"T"HH24:MI:SSZ') created_at
       FROM messages b
       JOIN conversations c ON c.id=b.conversation_id
       JOIN LATERAL (SELECT text, created_at FROM messages x
                      WHERE x.conversation_id=b.conversation_id AND x.role='customer' AND x.created_at<=b.created_at
                      ORDER BY x.created_at DESC LIMIT 1) cm ON true
      WHERE b.role='bot' AND c.market_id=$1${inBrand('c')} AND b.created_at>=${since} AND b.created_at<${until}
        AND EXTRACT(EPOCH FROM (b.created_at - cm.created_at)) BETWEEN 0 AND 600
      ORDER BY secs DESC LIMIT 10`, [mid])).rows.map((r) => ({
        conversationId: r.conversation_id, chatId: r.chat_id,
        question: (r.question ?? '').slice(0, 160), reply: (r.reply ?? '').slice(0, 200),
        secs: round1(r.secs), whenIso: r.created_at,
      }));

  // Load curve: per bucket, # chats answered + FRT p95 — aggregated in SQL.
  const loadCurve = (await conn.query<{ t: string; chats: number; p95: number }>(
    `WITH firsts AS (
       SELECT MIN(m.created_at) FILTER (WHERE m.role='customer') fc,
              MIN(m.created_at) FILTER (WHERE m.role='bot') fb
         FROM conversations c JOIN messages m ON m.conversation_id=c.id
        WHERE c.market_id=$1${inBrand('c')} AND c.created_at>=${since} AND c.created_at<${until} GROUP BY c.id),
     s AS (SELECT EXTRACT(EPOCH FROM (fb-fc))::float secs, fb FROM firsts WHERE fb IS NOT NULL AND fc IS NOT NULL AND fb>=fc AND EXTRACT(EPOCH FROM (fb-fc)) BETWEEN 0 AND 600)
     SELECT to_char(date_trunc('${bucket}', fb),'YYYY-MM-DD HH24:00') t, count(*)::int chats,
            COALESCE(percentile_cont(0.95) WITHIN GROUP (ORDER BY secs),0)::float p95
       FROM s GROUP BY 1 ORDER BY 1`, [mid])).rows.map((r) => ({
        t: r.t, chats: r.chats, frtP95: round1(r.p95), breach: round1(r.p95) > frtSec,
      }));

  // ── CSAT: AI CX score (on bot replies) + passive sentiment (customer msgs) ──
  const cx = (await conn.query<{ avg: number; n: number }>(
    `SELECT COALESCE(AVG(m.cx_score),0)::float avg, count(m.cx_score)::int n
       FROM messages m JOIN conversations c ON c.id=m.conversation_id
      WHERE m.role='bot' AND m.cx_score IS NOT NULL AND c.market_id=$1${inBrand('c')} AND m.created_at>=${since} AND m.created_at<${until}`, [mid])).rows[0];
  const sent = (await conn.query<{ positive: number; neutral: number; frustrated: number; angry: number; critical: number }>(
    `SELECT count(*) FILTER (WHERE m.sentiment_label='positive')::int positive,
            count(*) FILTER (WHERE m.sentiment_label='neutral')::int neutral,
            count(*) FILTER (WHERE m.sentiment_label IN ('frustrated','negative'))::int frustrated,
            count(*) FILTER (WHERE m.sentiment_label='angry')::int angry,
            count(*) FILTER (WHERE m.sentiment_label='critical')::int critical
       FROM messages m JOIN conversations c ON c.id=m.conversation_id
      WHERE m.role='customer' AND m.sentiment_label IS NOT NULL AND c.market_id=$1${inBrand('c')} AND m.created_at>=${since} AND m.created_at<${until}`, [mid])).rows[0];
  const pos = sent?.positive ?? 0, neu = sent?.neutral ?? 0, fru = sent?.frustrated ?? 0, ang = sent?.angry ?? 0, crit = sent?.critical ?? 0;
  const negTotal = fru + ang + crit;
  const csat = {
    cxAvg: round1(cx?.avg), cxScored: cx?.n ?? 0,
    positive: pos, neutral: neu, frustrated: fru, angry: ang, critical: crit,
    satisfactionPct: pos + negTotal > 0 ? Math.round((pos / (pos + negTotal)) * 100) : 0,
  };

  // ── Active 1–5 star rating given by customers at chat close ──
  const starAgg = (await conn.query<{ avg: number; n: number }>(
    `SELECT COALESCE(AVG(csat_score),0)::float avg, count(csat_score)::int n
       FROM conversations WHERE market_id=$1${inBrand('conversations')} AND csat_score IS NOT NULL AND csat_rated_at>=${since} AND csat_rated_at<${until}`, [mid])).rows[0];
  const starDistRows = (await conn.query<{ star: number; n: number }>(
    `SELECT csat_score star, count(*)::int n FROM conversations
      WHERE market_id=$1${inBrand('conversations')} AND csat_score IS NOT NULL AND csat_rated_at>=${since} AND csat_rated_at<${until} GROUP BY csat_score`, [mid])).rows;
  const dist = [1, 2, 3, 4, 5].map((s) => ({ star: s, n: starDistRows.find((r) => r.star === s)?.n ?? 0 }));
  const comments = (await conn.query<{ score: number; comment: string; whenIso: string | null; conversationId: number; chatId: string | null }>(
    `SELECT csat_score score, csat_comment comment, to_char(csat_rated_at,'YYYY-MM-DD HH24:MI') "whenIso",
            id "conversationId", livechat_chat_id "chatId"
       FROM conversations
      WHERE market_id=$1${inBrand('conversations')} AND csat_comment IS NOT NULL AND csat_comment <> '' AND csat_rated_at>=${since} AND csat_rated_at<${until}
      ORDER BY csat_rated_at DESC LIMIT 20`, [mid])).rows;
  const stars = { avg: round1(starAgg?.avg), count: starAgg?.n ?? 0, dist, comments };

  const sentimentTrend = (await conn.query<{ t: string; positive: number; neutral: number; frustrated: number; angry: number; critical: number }>(
    `SELECT to_char(date_trunc('${bucket}', m.created_at),'YYYY-MM-DD HH24:00') t,
            count(*) FILTER (WHERE m.sentiment_label='positive')::int positive,
            count(*) FILTER (WHERE m.sentiment_label='neutral')::int neutral,
            count(*) FILTER (WHERE m.sentiment_label IN ('frustrated','negative'))::int frustrated,
            count(*) FILTER (WHERE m.sentiment_label='angry')::int angry,
            count(*) FILTER (WHERE m.sentiment_label='critical')::int critical
       FROM messages m JOIN conversations c ON c.id=m.conversation_id
      WHERE m.role='customer' AND m.sentiment_label IS NOT NULL AND c.market_id=$1${inBrand('c')} AND m.created_at>=${since} AND m.created_at<${until}
      GROUP BY 1 ORDER BY 1`, [mid])).rows;

  // ── Bad reviews: chats where the customer reacted negatively OR the AI
  //    reply scored low (CX<=2). One row per conversation, most recent signal. ──
  const badReviewCount = await num(
    `SELECT count(DISTINCT cid)::int n FROM (
       SELECT m.conversation_id cid FROM messages m JOIN conversations c ON c.id=m.conversation_id
        WHERE m.role='customer' AND m.sentiment_label IN ('negative','frustrated','angry','critical') AND c.market_id=$1${inBrand('c')} AND m.created_at>=${since} AND m.created_at<${until}
       UNION
       SELECT b.conversation_id FROM messages b JOIN conversations c ON c.id=b.conversation_id
        WHERE b.role='bot' AND b.cx_score<=2 AND c.market_id=$1${inBrand('c')} AND b.created_at>=${since} AND b.created_at<${until}
     ) z`);
  const badReviews = (await conn.query<{ conversation_id: number; chat: string | null; reason: string; snippet: string | null; created_at: string }>(
    `SELECT * FROM (
       SELECT DISTINCT ON (bad.cid) bad.cid conversation_id, bad.chat, bad.reason, bad.snippet,
              to_char(bad.ts,'YYYY-MM-DD"T"HH24:MI:SSZ') created_at, bad.ts
         FROM (
           SELECT m.conversation_id cid, c.livechat_chat_id chat,
                  CASE m.sentiment_label WHEN 'critical' THEN 'Critical reaction' WHEN 'angry' THEN 'Angry reaction' ELSE 'Negative reaction' END reason,
                  m.text snippet, m.created_at ts
             FROM messages m JOIN conversations c ON c.id=m.conversation_id
            WHERE m.role='customer' AND m.sentiment_label IN ('negative','frustrated','angry','critical') AND c.market_id=$1${inBrand('c')} AND m.created_at>=${since} AND m.created_at<${until}
           UNION ALL
           SELECT b.conversation_id, c.livechat_chat_id, 'Low AI quality (CX '||b.cx_score||'/5)',
                  (SELECT text FROM messages q WHERE q.conversation_id=b.conversation_id AND q.role='customer' AND q.created_at<=b.created_at ORDER BY q.created_at DESC LIMIT 1),
                  b.created_at
             FROM messages b JOIN conversations c ON c.id=b.conversation_id
            WHERE b.role='bot' AND b.cx_score<=2 AND c.market_id=$1${inBrand('c')} AND b.created_at>=${since} AND b.created_at<${until}
         ) bad
        ORDER BY bad.cid, bad.ts DESC
     ) sub ORDER BY ts DESC LIMIT 20`, [mid])).rows.map((r) => ({
       conversationId: r.conversation_id, chatId: r.chat, reason: r.reason,
       snippet: (r.snippet ?? '').slice(0, 160), whenIso: r.created_at,
     }));

  // Peak concurrency over the range + whether SLA held at that instant.
  const cp = await aiConcurrencyProfile(conn, mid, since, until, inBrand('c'));
  const peakResp = [...cp.respSecsAtPeak].sort((a, b) => a - b);
  const respP95DuringPeak = round1(pctile(peakResp, 0.95));
  const peak = {
    concurrent: cp.peakConcurrent, whenIso: cp.peakWhenIso,
    respP95DuringPeak,
    slaHeld: cp.respSecsAtPeak.length === 0 ? true : respP95DuringPeak <= artSec,
  };

  return {
    range,
    totals: {
      inbound, autoSent, handoffs, escalations,
      deflectionPct: inbound > 0 ? Math.round((autoSent / inbound) * 100) : 0,
      escalationPct: inbound > 0 ? Math.round((escalations / inbound) * 100) : 0,
      chats: chatRow.chats, toHuman: chatRow.to_human, aiSettled: chatRow.chats - chatRow.to_human,
      toHumanPct: pct1(chatRow.to_human, chatRow.chats), aiSettledPct: pct1(chatRow.chats - chatRow.to_human, chatRow.chats),
      conversations, avgMessagesPerConversation,
    },
    volume, conversationsPerDay, handoffReasons, intents, topIntents, languages, riskCategories, costByDay, costByModel,
    latency: { p50: round1(artRow?.p50), p95: art.p95, max: art.max },
    topHandoffIntents,
    sla: { frtTargetSec: frtSec, artTargetSec: artSec, frt, art },
    slowest,
    loadCurve, peak, csat, stars, sentimentTrend,
    badReviewCount, badReviews,
  };
}

function round1(n: number | undefined): number {
  return Math.round((n ?? 0) * 10) / 10;
}

// Full transcript of one conversation, for the slowest-reply drill-down.
export interface ConversationDetail {
  id: number;
  chatId: string | null;
  /** Name the customer sees for agent replies, pinned at the first take-over. */
  customerAgentName?: string | null;
  takenOverBy?: string | null;
  takenOverFrom?: string | null;
  memberUsername?: string | null;
  brand?: string | null;
  /** "BAYPH Customer" or the member's username (migration 059). */
  customerName?: string;
  statedUsername?: string | null;
  /** JavaFX QA ADMWA-016: the customer's WhatsApp number ("+62…"); null off WhatsApp
   *  or when WhatsApp only gives a hidden id (@lid — then waId carries it). */
  phone?: string | null;
  waId?: string | null;
  /** What the customer gave (pre-chat form, or asked by the AI on WhatsApp — ADMWA-011). */
  visitor?: { name?: string; email?: string; accountNo?: string | null; phone?: string } | null;
  channel: string;
  /** Web chat only: "Mobile · Android · Chrome" (src/lib/user-agent.ts); null when unknown. */
  device: string | null;
  closed: boolean;
  aiPaused: boolean;
  assignedAgentId: number | null;
  identityStatus: string | null;
  openIssues: Array<{ id: string; text: string; accountSpecific: boolean; createdAt: number }>;
  /** Why and when the chat ended — the grey line under the last message. */
  ended: ReturnType<typeof chatEndLine>;
  /** Agent FRT target and silent-gap threshold for the chat view's FRT badge / gap markers. */
  frtTargetSec: number;
  silentGapSec: number;
  messages: Array<{ id: number; role: string; text: string; whenIso: string; cxScore: number | null; sentiment: string | null; autoSent: boolean | null; sessionIndex: number; attachments: Array<{ type: string; url: string; filename?: string }> | null }>;
  /** Missed-chat handovers: toName null = back to the queue (owner 2026-10-21). */
  reassignments: Array<{ atIso: string; fromName: string | null; toName: string | null; afterSec: number; connectionLost?: boolean }>;
  /** Every chat with this customer, oldest first, this one included (owner
   *  2026-10-23, "previous chat with this customer"): same chat key (Telegram
   *  account / LiveChat chat / web session) or same username in the same brand. */
  customerChats: Array<{ id: number; startedAt: string; brand: string | null; channel: string }>;
  /** AI CS error review (owner 2026-10-23, ai-review.ts). */
  aiReview: import('./ai-review.js').AiReview | null;
  /** The member's 👍/👎 from the web chat (owner 2026-10-23), latest only. */
  rating: { atIso: string; rating: 'like' | 'dislike'; comment: string | null; chatStatus: 'chatbot' | 'human'; agentName: string | null } | null;
  handoffs: Array<{ reason: string; summary: string | null; createdAt: string; memberTier: string | null; priority: string | null; nextStep: string | null; openIssues: string[]; draft: string | null }>;
}
// Attachment URLs as the agent console may see them. Public http(s) links
// (LiveChat's CDN) pass through. Inline data: images and kb-media: refs (the
// AI's own screenshots) are served by the authenticated attachment route
// instead of being inlined — the chat window re-fetches every 3s. A Telegram
// file link is NEVER passed through: it embeds the bot token.
export function consoleAttachments(
  market: string, convId: number, messageId: number,
  meta: Array<{ type: string; url: string; filename?: string }> | null,
): Array<{ type: string; url: string; filename?: string }> | null {
  if (!Array.isArray(meta) || !meta.length) return null;
  return meta.map((a, i) => {
    const url = typeof a?.url === 'string' ? a.url : '';
    const proxied = url.startsWith('data:') || url.startsWith('kb-media:');
    const safe = proxied
      ? `/admin/api/markets/${market}/conversation/${convId}/attachment/${messageId}/${i}`
      : /^https?:\/\//.test(url) && !url.includes('api.telegram.org/') ? url : '';
    return { type: a?.type || 'application/octet-stream', url: safe, ...(a?.filename ? { filename: a.filename } : {}) };
    // The "video over 10 MB, not received" marker has no file but is shown to the agent.
  }).filter((a) => a.url || a.type === 'video/too-large' || a.type === 'media/unavailable');
}

// Whether the attachment route may serve a file inline. Only images and real
// PDFs do (so an agent can read a customer's PDF in the browser's viewer);
// anything else downloads as octet-stream, so an uploaded HTML/SVG file can
// never run script in the dashboard's origin. GUARD: a PDF counts only if its
// bytes start with %PDF-. False trigger: a PDF with junk before the header
// (some scanners do this) — it downloads instead, and still opens locally.
export function attachmentRendersInline(mime: string, bytes: Buffer): boolean {
  if (/^image\/(png|jpe?g|gif|webp)$/i.test(mime)) return true;
  // A member video plays inline only when its own bytes are MP4 / MOV / WebM (owner 2026-11-04).
  if (/^video\/(mp4|quicktime|webm)$/i.test(mime)) return videoMimeFromBytes(bytes) != null;
  // Voice notes play in the console (ADMWA-014) — audio can't run script.
  if (/^audio\/(ogg|mpeg|mp4|aac|webm|wav|x-m4a|amr)$/i.test(mime)) return true;
  return /^application\/pdf$/i.test(mime) && bytes.subarray(0, 5).toString('latin1') === '%PDF-';
}

// Raw bytes for one proxied attachment (see consoleAttachments). Scoped to the
// conversation so a message id from another conversation can't be read.
export async function attachmentBytes(convId: number, messageId: number, index: number): Promise<{ mime: string; bytes: Buffer } | null> {
  const conn = await db();
  const row = (await conn.query<{ attachment_meta: Array<{ type: string; url: string }> | null }>(
    `SELECT attachment_meta FROM messages WHERE id=$1 AND conversation_id=$2`, [messageId, convId],
  )).rows[0];
  const a = Array.isArray(row?.attachment_meta) ? row!.attachment_meta[index] : undefined;
  if (!a?.url) return null;
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(a.url);
  if (m) return { mime: m[1] || 'application/octet-stream', bytes: m[2] ? Buffer.from(m[3]!, 'base64') : Buffer.from(decodeURIComponent(m[3]!)) };
  const kb = /^kb-media:(\d+)$/.exec(a.url);
  if (kb) {
    const { getMediaBytes } = await import('../retrieval/media.js');
    return getMediaBytes(Number(kb[1]));
  }
  return null;
}

export { chatEndLine } from './chat-end.js';

// The same customer across chats (owner 2026-10-23, #59439: a returning
// Telegram member's earlier chats were not visible to CS at the handoff).
// Same chat key — a Telegram account ("telegram:<brand>:<user>") keeps one key
// for every chat; a web chat keeps it for its browser session — or the same
// username (member_username, else stated_username) in the same brand, which
// links web chats from different sessions. The shared test-console key (no
// session part) never links. Capped at the latest 50.
async function customerChats(conn: Awaited<ReturnType<typeof db>>, market: string, conv: { id: number; chat: string | null; member_username: string | null; stated_username: string | null; brand: string | null }): Promise<ConversationDetail['customerChats']> {
  const key = conv.chat && !/^__sandbox__:[^:]+:[^:]+$/.test(conv.chat) ? conv.chat : null;
  const user = (conv.member_username ?? conv.stated_username)?.trim().toLowerCase() || null;
  if (!key && !user) return [];
  const rows = (await conn.query<{ id: number; started: string; brand: string | null; channel: string }>(
    `SELECT * FROM (
       SELECT c.id, to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') started, conv_brand(c.brand_id, c.livechat_chat_id) brand,
              CASE WHEN c.livechat_chat_id LIKE '__sandbox__:%' THEN 'web chat' ELSE COALESCE(c.channel, 'livechat') END channel, c.created_at
         FROM conversations c
        WHERE c.market_id = (SELECT id FROM markets WHERE code = $1)
          AND (c.id = $2 OR c.livechat_chat_id = $3
               OR ($4::text IS NOT NULL AND lower(COALESCE(c.member_username, c.stated_username)) = $4
                   AND conv_brand(c.brand_id, c.livechat_chat_id) IS NOT DISTINCT FROM $5))
        ORDER BY c.created_at DESC, c.id DESC LIMIT 50) x
      ORDER BY created_at, id`,
    [market.toUpperCase(), conv.id, key, user, conv.brand])).rows;
  return rows.length > 1 ? rows.map((r) => ({ id: r.id, startedAt: r.started, brand: r.brand, channel: r.channel })) : [];
}

/** Phone / WhatsApp id of a WhatsApp chat key (ADMWA-016). @lid ids are not phone numbers. */
export function waContact(chatKey: string | null): { phone: string | null; waId: string | null } {
  if (!chatKey || !isWaChat(chatKey)) return { phone: null, waId: null };
  const id = waIdOf(chatKey);
  return /@lid$/.test(id) ? { phone: null, waId: id } : { phone: waPhone(id), waId: id };
}

export async function conversationDetail(market: string, id: number): Promise<ConversationDetail | null> {
  const conn = await db();
  const conv = (await conn.query<{ id: number; chat: string | null; channel: string; state: string; ai_paused: boolean; assigned_agent_id: number | null; identity_status: string | null; client_info: ClientInfo | null; open_issues: ConversationDetail['openIssues']; customer_agent_name: string | null; taken_over_by: string | null; taken_over_from: string | null; member_username: string | null; stated_username: string | null; brand: string | null; customer_name: string; visitor: ConversationDetail['visitor'] } & EndRow>(
    `SELECT c.id, c.livechat_chat_id chat, c.channel, c.state, c.ai_paused, c.assigned_agent_id, c.identity_status, c.client_info, c.open_issues, c.visitor_info visitor,
            c.customer_agent_name, c.taken_over_by, c.taken_over_from, c.member_username, c.stated_username,
            ${END_COLS},
            conv_brand(c.brand_id, c.livechat_chat_id) brand, conv_customer_name(c.member_username, c.stated_username, conv_brand(c.brand_id, c.livechat_chat_id)) customer_name
       FROM conversations c JOIN markets m ON m.id=c.market_id
      WHERE c.id=$1 AND m.code=$2`, [id, market.toUpperCase()])).rows[0];
  if (!conv) return null;
  // author_name holds the LOGIN that sent an agent reply ("Marian"); show the
  // agent profile's name ("Maria") when one is linked (owner request 2026-10-01).
  const messages = (await conn.query<{ id: number; role: string; text: string; created_at: string; cx_score: number | null; sentiment_label: string | null; auto_sent: boolean | null; attachment_meta: Array<{ type: string; url: string; filename?: string }> | null; author: string | null }>(
    `SELECT m.id, m.role, m.text, to_char(m.created_at,'YYYY-MM-DD"T"HH24:MI:SS.MSZ') created_at, m.cx_score, m.sentiment_label, m.auto_sent, m.attachment_meta,
            COALESCE((SELECT ta.name FROM admin_users u JOIN team_agents ta ON ta.admin_user_id = u.id WHERE u.username = m.author_name LIMIT 1), m.author_name) AS author
       FROM messages m WHERE m.conversation_id=$1 ORDER BY m.created_at ASC, m.id ASC`, [id])).rows;
  const handoffs = (await conn.query<{ reason: string; summary: string | null; created_at: string; member_tier: string | null; priority: string | null; payload: Record<string, unknown> | null }>(
    `SELECT reason, summary, to_char(created_at,'YYYY-MM-DD"T"HH24:MI:SS.MSZ') created_at, member_tier, priority, payload FROM handoff_audit WHERE conversation_id=$1 ORDER BY created_at ASC`, [id])).rows;
  // Missed-chat handovers (owner 2026-10-21): a status line in the chat, and
  // the FRT clock restarts for the agent it went to.
  // connection_lost: the agent who missed it dropped offline around the miss
  // (dashboard connection lost — the presence sweep logs 'offline' a little
  // late, hence the window) → the line names that reason (ReqAI TKT-0766).
  // False trigger: an agent who closed the dashboard on purpose right then —
  // the line still says the connection was lost.
  const missedChat = (await conn.query<{ at: string; from_name: string | null; to_name: string | null; after_ms: number | null; connection_lost: boolean }>(
    `SELECT to_char(l.at,'YYYY-MM-DD"T"HH24:MI:SS.MSZ') at, fa.name from_name, ta.name to_name, l.after_ms,
            EXISTS (SELECT 1 FROM agent_activity_log a WHERE a.agent_id = l.agent_id AND a.event = 'offline'
                     AND a.at BETWEEN l.at - interval '90 seconds' AND l.at + interval '120 seconds') connection_lost
       FROM agent_missed_log l LEFT JOIN team_agents fa ON fa.id = l.agent_id LEFT JOIN team_agents ta ON ta.id = l.reassigned_to
      WHERE l.conversation_id = $1 ORDER BY l.at`, [id])).rows;
  const missedAfterSec = Math.round(env().MISSED_CHAT_MS / 1000);
  // Same idle-gap boundary the pipeline uses to decide "new session" for AI
  // memory (getSessionGapMinutes) — reused here so the admin view's session
  // split always matches what the AI itself treated as a fresh session.
  const gapMs = (await getSessionGapMinutes(market)) * 60_000;
  let sessionIndex = 1;
  let prevMs: number | null = null;
  const withSession = messages.map((m) => {
    const tMs = new Date(m.created_at).getTime();
    if (prevMs !== null && tMs - prevMs > gapMs) sessionIndex += 1;
    prevMs = tMs;
    return { id: m.id, role: m.role, text: m.text, whenIso: m.created_at, cxScore: m.cx_score, sentiment: m.sentiment_label, autoSent: m.auto_sent, sessionIndex, authorName: m.author, attachments: consoleAttachments(market, id, m.id, m.attachment_meta) };
  });
  return {
    id: conv.id, chatId: conv.chat, channel: conv.chat?.startsWith('__sandbox__:') ? 'web chat' : conv.channel, device: clientLabel(conv.client_info), closed: conv.state === 'closed', aiPaused: conv.ai_paused, assignedAgentId: conv.assigned_agent_id, identityStatus: conv.identity_status,
    customerAgentName: conv.customer_agent_name, takenOverBy: conv.taken_over_by, takenOverFrom: conv.taken_over_from,
    memberUsername: conv.member_username, statedUsername: conv.stated_username,
    ...(() => { const w = waContact(conv.chat); return { ...w, phone: w.phone ?? conv.visitor?.phone ?? null }; })(),
    visitor: conv.visitor ?? null,
    brand: conv.brand, customerName: conv.customer_name,
    openIssues: conv.open_issues ?? [],
    ended: chatEndLine({ ...conv, closed: conv.state === 'closed' }, await idleMinutes(market)),
    ...(await getAgentFrtTargets(market)),
    messages: withSession,
    reassignments: missedChat.map((r) => ({ atIso: r.at, fromName: r.from_name, toName: r.to_name, afterSec: r.after_ms != null ? Math.round(r.after_ms / 1000) : missedAfterSec, connectionLost: !!r.connection_lost })),
    aiReview: await (await import('./ai-review.js')).getAiReview(conn, conv.id),
    customerChats: await customerChats(conn, market, conv),
    rating: await (async () => { const { currentRating } = await import('./chat-ratings.js'); const r = await currentRating(conn, conv.id); return r ? { atIso: r.at, rating: r.rating, comment: r.comment, chatStatus: r.chatStatus, agentName: r.agentName } : null; })(),
    handoffs: handoffs.map((h) => ({
      reason: h.reason, summary: h.summary, createdAt: h.created_at, memberTier: h.member_tier, priority: h.priority,
      nextStep: typeof h.payload?.nextStep === 'string' ? h.payload.nextStep : null,
      openIssues: Array.isArray(h.payload?.openIssues) ? (h.payload!.openIssues as unknown[]).filter((x): x is string => typeof x === 'string') : [],
      draft: typeof h.payload?.draft === 'string' ? h.payload.draft : null,
    })),
  };
}

// Manual close from the Conversations menu — the operator confirms the chat
// session already ended (customer said thanks/bye or went silent) and the
// conversation should move to the "Closed" tab immediately, instead of
// waiting on the idle-sweep auto-close timer. Scoped to `market` so an
// operator can't close a conversation belonging to a different market.
export async function closeConversation(market: string, id: number, closedBy?: string): Promise<boolean> {
  const conn = await db();
  const { rows } = await conn.query<{ assigned_agent_id: number | null; livechat_chat_id: string | null }>(
    `UPDATE conversations c SET state = 'closed', close_reason = 'console_closed', close_by = $3
       FROM markets m
      WHERE c.id = $1 AND c.market_id = m.id AND m.code = $2 AND c.state <> 'closed'
      RETURNING c.assigned_agent_id, c.livechat_chat_id`,
    [id, market.toUpperCase(), closedBy ?? null],
  );
  // Also end the chat on LiveChat's side — this used to update our DB only,
  // leaving the chat open in LiveChat (agent feedback 2026-09-24: two
  // platforms out of sync). Telegram / sandbox chats have no LiveChat chat to
  // end. Best-effort: a chat LiveChat already closed (customer left) errors
  // harmlessly, and our own close has already happened either way.
  const chatId = rows[0]?.livechat_chat_id;
  if (chatId && !chatId.startsWith('telegram:') && !chatId.startsWith('line:') && !chatId.startsWith('__sandbox__:')) {
    const { liveChatClient } = await import('../connectors/livechat/client.js');
    await liveChatClient().deactivateChat(chatId).catch((err) => logger.warn({ err: String(err), id }, 'deactivate_chat on manual close failed'));
  }
  // Closing this chat may have freed up the agent who owned it — drain the
  // next waiting conversation(s) into them right away rather than waiting on
  // their status to flip (the only other trigger for claimWaitingConversations
  // today). Dynamic import avoids a reports.ts <-> pipeline/index.ts cycle.
  const agentId = rows[0]?.assigned_agent_id;
  if (agentId != null) {
    const { runQueueDrainForAgent } = await import('../pipeline/index.js');
    await runQueueDrainForAgent(agentId).catch((err) => logger.warn({ err: String(err) }, 'queue drain after manual close failed'));
  }
  return rows.length > 0;
}

// Operator explicitly hands a conversation back to the AI. Clears both the
// pause flag (pipeline/index.ts's runPipeline early-return guard) and the
// agent assignment, so the next inbound message runs the normal pipeline
// again instead of continuing to wait on this agent. Scoped to `market` like
// closeConversation, for the same reason.
export async function resumeBot(market: string, id: number): Promise<boolean> {
  const conn = await db();
  const { rowCount } = await conn.query(
    `UPDATE conversations c SET ai_paused = FALSE, assigned_agent_id = NULL, assigned_at = NULL,
           identity_status = CASE WHEN m.code IN ('JAVA', 'JAVAFX') AND c.identity_status = 'awaiting_human'
             THEN 'none' ELSE c.identity_status END
       FROM markets m
      WHERE c.id = $1 AND c.market_id = m.id AND m.code = $2 AND c.state = 'open' AND c.ai_paused`,
    [id, market.toUpperCase()],
  );
  return (rowCount ?? 0) > 0;
}

// Conversations handed off from the AI to a human, for the "Conversations"
// menu — the operator's queue of chats to work, separate from the
// analytics-oriented drill-downs in Reports. awaitingReply is true when no
// human agent (role 'agent') has replied yet AND the chat is still open — a
// closed chat can never actually be replied to, so it is never "awaiting"
// anything actionable regardless of message order. This deliberately treats
// the AI's own handoff-ack ('bot' role) as still awaiting: that ack is
// routinely the newest message the instant a handoff lands, and gating on
// "customer spoke last" hid every fresh handoff from this queue until the
// customer happened to send a follow-up message.
//
// A "Test the AI" sandbox conversation (livechat_chat_id starts with
// `__sandbox__:`) is deliberately included here once it has actually been
// handed off — that's the point of the sandbox surfacing a real handoff:
// an admin should be able to pick it up and practice the reply exactly like
// a live one. isSandbox lets the UI badge it so nobody mistakes it for a
// real customer. Sandbox rows that never escalated still never appear,
// because the LATERAL join below requires an existing handoff_audit row.
export interface HandoffRow {
  id: number;
  customerName: string;
  brand: string | null;
  channel: string;
  chatId: string | null;
  reason: string;
  handoffAt: string;
  lastRole: string;
  lastText: string;
  lastAt: string;
  closed: boolean;
  awaitingReply: boolean;
  isSandbox: boolean;
  // Nobody has taken it yet (agent view: a waiting chat of the agent's team).
  unassigned: boolean;
}
const HANDOFF_LIST_CAP = 100;
// assignedAgentId + agentGroupId (agent view): the agent's own chats PLUS
// their team's open, still-unassigned handed-off chats — the same scope
// agentOwnsConversation (team.ts) allows them to act on. Owner decision
// 2026-09-24: an agent who logs in must see the chats waiting for their team.
export async function listHandoffs(market: string, assignedAgentId?: number, agentGroupId?: number | null): Promise<HandoffRow[]> {
  const conn = await db();
  const rows = (await conn.query<{
    id: number; channel: string; chat: string | null; state: string; reason: string;
    handoff_at: string; last_role: string; last_text: string; last_at: string; unassigned: boolean; brand: string | null; customer_name: string;
  }>(
    `SELECT c.id, conv_brand(c.brand_id, c.livechat_chat_id) brand,
            conv_customer_name(c.member_username, c.stated_username, conv_brand(c.brand_id, c.livechat_chat_id)) customer_name, c.channel, c.livechat_chat_id chat, c.state, h.reason, (c.assigned_agent_id IS NULL) unassigned,
            to_char(h.created_at,'YYYY-MM-DD"T"HH24:MI:SSZ') handoff_at,
            lm.role last_role, lm.text last_text,
            to_char(lm.created_at,'YYYY-MM-DD"T"HH24:MI:SSZ') last_at
       FROM conversations c
       JOIN markets m ON m.id = c.market_id
       JOIN LATERAL (
         SELECT reason, created_at FROM handoff_audit
          WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1
       ) h ON true
       JOIN LATERAL (
         SELECT role, text, created_at FROM messages
          WHERE conversation_id = c.id ORDER BY created_at DESC LIMIT 1
       ) lm ON true
       LEFT JOIN brands b ON b.id = c.brand_id
      WHERE m.code = $1 AND (
        $2::int IS NULL OR c.assigned_agent_id=$2
        OR ($3::int IS NOT NULL AND c.assigned_agent_id IS NULL AND c.state='open' AND b.assigned_team_group_id IN (SELECT tag.group_id FROM team_agent_groups tag WHERE tag.agent_id=$2))
      )
      ORDER BY lm.created_at DESC
      LIMIT ${HANDOFF_LIST_CAP}`,
    [market.toUpperCase(), assignedAgentId ?? null, agentGroupId ?? null],
  )).rows;
  return rows.map((r) => ({
    id: r.id, customerName: r.customer_name, brand: r.brand, channel: r.channel, chatId: r.chat, reason: r.reason,
    handoffAt: r.handoff_at, lastRole: r.last_role, lastText: r.last_text, lastAt: r.last_at,
    closed: r.state === 'closed',
    // "Awaiting reply" means no human agent has responded yet — NOT "the
    // customer spoke last". A fresh handoff's last message is the AI's own
    // ack ("connecting you with a teammate...", role 'bot'), not the
    // customer's, so gating on last_role === 'customer' hid every handoff
    // from this queue until the customer sent another message.
    awaitingReply: r.last_role !== 'agent' && r.state !== 'closed',
    isSandbox: !!r.chat?.startsWith('__sandbox__:'),
    unassigned: r.unassigned,
  }));
}

// ---------------------------------------------------------------------------
// Daily summary (owner request 2026-10-01): for one calendar day (Asia/Manila),
// how many chats there were, how many were escalated to a human, and how many
// the AI settled on its own — overall, per brand and per channel.
//   chats       conversations with at least one customer message that day
//   escalated   …of which handed to a human that day (any handoff_audit row)
//   aiSettled   chats - escalated (answered by the AI with no handoff)
// Test traffic is excluded unless includeTests: web-widget visitors always get
// a UUID session id, so __sandbox__ chats WITHOUT one (the shared console, QA
// scripts "qa-…", probe scripts) are tests; so are the Telegram probe chats
// used in verification. Real customers on /chatbot-:company ARE counted.
// ---------------------------------------------------------------------------
export interface DailySummaryRow { key: string; chats: number; escalated: number; aiSettled: number }
export interface DailySummary {
  date: string; timezone: string; includeTests: boolean;
  chats: number; escalated: number; aiSettled: number; aiSettledPct: number; escalatedPct: number;
  byBrand: DailySummaryRow[]; byChannel: DailySummaryRow[];
  /** The chats behind every number (owner request 2026-10-06: click a number → its list). */
  list: DailySummaryChat[];
  /** WD DELAY tickets the AI raised that day (owner request 2026-10-07). */
  ticketsRaised: number;
}
export interface DailySummaryChat {
  conversationId: number; customer: string; brand: string; channel: string; escalated: boolean;
  firstAt: string; reason: string | null; agent: string | null; lastText: string | null;
}

export async function dailySummary(market: string, date?: string, includeTests = false): Promise<DailySummary> {
  const tz = reportTz();
  const conn = await db();
  const mid = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0]?.id;
  const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date)
    ? date
    : (await conn.query<{ d: string }>(`SELECT to_char(NOW() AT TIME ZONE $1, 'YYYY-MM-DD') d`, [tz])).rows[0]!.d;
  const empty: DailySummary = { date: day, timezone: tz, includeTests, chats: 0, escalated: 0, aiSettled: 0, aiSettledPct: 0, escalatedPct: 0, byBrand: [], byChannel: [], list: [], ticketsRaised: 0 };
  if (mid == null) return empty;
  const { rows } = await conn.query<{ id: number; customer: string; first_at: Date; reason: string | null; agent: string | null; last_text: string | null; brand: string; channel: string; escalated: boolean }>(
    `WITH bounds AS (
       SELECT ($2::date)::timestamp AT TIME ZONE $3 AS start_at, ($2::date + 1)::timestamp AT TIME ZONE $3 AS end_at
     ), day_convs AS (
       SELECT m.conversation_id, min(m.created_at) first_at FROM messages m, bounds
        WHERE m.role = 'customer' AND m.created_at >= bounds.start_at AND m.created_at < bounds.end_at
        GROUP BY m.conversation_id
     )
     SELECT c.id, d.first_at,
            conv_customer_name(c.member_username, c.stated_username, conv_brand(c.brand_id, c.livechat_chat_id)) customer,
            (SELECT h.reason FROM handoff_audit h, bounds WHERE h.conversation_id = c.id AND h.created_at >= bounds.start_at AND h.created_at < bounds.end_at ORDER BY h.created_at DESC LIMIT 1) reason,
            COALESCE(c.customer_agent_name, (SELECT ta.name FROM team_agents ta WHERE ta.id = c.assigned_agent_id)) agent,
            (SELECT left(lm.text, 160) FROM messages lm WHERE lm.conversation_id = c.id ORDER BY lm.created_at DESC, lm.id DESC LIMIT 1) last_text,
            COALESCE(b.name,
              CASE WHEN c.livechat_chat_id LIKE '__sandbox__:%' AND split_part(c.livechat_chat_id, ':', 3) <> 'all'
                   THEN split_part(c.livechat_chat_id, ':', 3) END, 'Unassigned') AS brand,
            -- Web chat split by the visitor's device (+ in-app browser, e.g. Telegram),
            -- from conversations.client_info (migration 061, src/lib/user-agent.ts).
            -- Chats with no device recorded (before 2026-10-03, or no User-Agent) count as
            -- Desktop — owner decision 2026-10-03, they may include some phones.
            CASE WHEN c.livechat_chat_id LIKE '__sandbox__:%'
                 THEN 'web chat · ' || COALESCE(initcap(c.client_info->>'device') || COALESCE(' · in ' || (c.client_info->>'app'), ''), 'Desktop')
                 WHEN c.channel = 'telegram' THEN 'Telegram bot'
                 WHEN c.channel = 'line' THEN 'LINE'
                 WHEN c.channel = 'whatsapp' THEN 'WhatsApp'
                 ELSE COALESCE(c.channel, 'livechat') END AS channel,
            EXISTS (SELECT 1 FROM handoff_audit h, bounds
                     WHERE h.conversation_id = c.id AND h.created_at >= bounds.start_at AND h.created_at < bounds.end_at) AS escalated
       FROM day_convs d JOIN conversations c ON c.id = d.conversation_id
       LEFT JOIN brands b ON b.id = c.brand_id
      WHERE c.market_id = $1
        -- Web-widget visitors always get a crypto.randomUUID() session id;
        -- scripted tests (qa-…, probes, the shared console) never do.
        AND ($4::boolean OR (
              (c.livechat_chat_id NOT LIKE '__sandbox__:%'
               OR c.livechat_chat_id ~* '^__sandbox__:[A-Z]+:[^:]+:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
          AND c.livechat_chat_id !~ ':(999000111|9990001)'))`,
    [mid, day, tz, includeTests],
  );
  const group = (key: (r: { brand: string; channel: string }) => string): DailySummaryRow[] => {
    const m = new Map<string, DailySummaryRow>();
    for (const r of rows) {
      const k = key(r);
      const g = m.get(k) ?? { key: k, chats: 0, escalated: 0, aiSettled: 0 };
      g.chats += 1; if (r.escalated) g.escalated += 1; else g.aiSettled += 1;
      m.set(k, g);
    }
    return [...m.values()].sort((a, b) => b.chats - a.chats);
  };
  const chats = rows.length;
  const escalated = rows.filter((r) => r.escalated).length;
  const ticketsRaised = (await conn.query<{ n: number }>(
    `SELECT count(*)::int n FROM wd_tickets t LEFT JOIN conversations c ON c.id = t.conversation_id
      WHERE t.ticket_ref NOT LIKE 'TKMOCK%' AND (c.market_id IS NULL OR c.market_id = $1)
        AND t.created_at >= ($2::date)::timestamp AT TIME ZONE $3 AND t.created_at < ($2::date + 1)::timestamp AT TIME ZONE $3`,
    [mid, day, tz],
  )).rows[0]?.n ?? 0;
  const pct = (n: number) => (chats ? Math.round((n / chats) * 1000) / 10 : 0);
  return {
    date: day, timezone: tz, includeTests,
    chats, escalated, aiSettled: chats - escalated, aiSettledPct: pct(chats - escalated), escalatedPct: pct(escalated), ticketsRaised,
    byBrand: group((r) => r.brand), byChannel: group((r) => r.channel),
    list: [...rows].sort((a, b) => new Date(b.first_at).getTime() - new Date(a.first_at).getTime()).slice(0, 3000).map((r) => ({
      conversationId: r.id, customer: r.customer, brand: r.brand, channel: r.channel, escalated: r.escalated,
      firstAt: new Date(r.first_at).toISOString(), reason: r.reason, agent: r.agent, lastText: r.last_text,
    })),
  };
}

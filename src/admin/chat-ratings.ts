// Like / Dislike on the web chat (owner request 2026-10-23). The member taps
// 👍 or 👎 in the chat header while the chat is active — "On chatbot" or "With
// human", the same states as Traffic — and may add a comment. One rating per
// chat (a later tap or comment replaces it); stored in chat_ratings (migration
// 091) and shown in Reports → "Likes & dislikes".
import { db, type DB } from '../db/pool.js';
import { reportTz } from '../lib/report-tz.js';
import { reportToday } from '../lib/report-tz.js';

export type RateableState = 'chatbot' | 'human' | 'waiting';
export type Rating = 'like' | 'dislike';
export const MAX_RATING_COMMENT = 1000;

/** Traffic's status for an open chat: not handed off → chatbot; handed off and
 *  an agent has written since → human; handed off, no agent reply yet → waiting. */
export async function chatState(conn: DB, conversationId: number): Promise<RateableState | null> {
  const r = (await conn.query<{ state: string; recently_closed: boolean; handed_off: boolean; human_engaged: boolean }>(
    `SELECT c.state, (c.state <> 'open' AND c.closed_at > NOW() - interval '2 hours') AS recently_closed, COALESCE(c.ai_paused, FALSE) handed_off,
            EXISTS (SELECT 1 FROM messages am WHERE am.conversation_id = c.id AND am.role = 'agent'
                      AND am.created_at >= COALESCE((SELECT MAX(h.created_at) FROM handoff_audit h WHERE h.conversation_id = c.id), c.created_at)) human_engaged
       FROM conversations c WHERE c.id = $1`, [conversationId])).rows[0];
  // A chat that just ended (customer closed it, idle timeout, agent closed it)
  // can still be rated for 2 hours — the rating card is shown at that moment
  // (UAT QA-CLI-027/028, 2026-12-02: a rating after the 30-min idle close was lost).
  if (!r || (r.state !== 'open' && !r.recently_closed)) return null;
  return !r.handed_off ? 'chatbot' : r.human_engaged ? 'human' : 'waiting';
}

export async function currentRating(conn: DB, conversationId: number): Promise<{ rating: Rating; comment: string | null; at: string; chatStatus: 'chatbot' | 'human'; agentName: string | null } | null> {
  const r = (await conn.query<{ rating: Rating; comment: string | null; at: string; chatStatus: 'chatbot' | 'human'; agentName: string | null }>(
    `SELECT rating, comment, to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') at, chat_status "chatStatus", agent_name "agentName"
       FROM chat_ratings WHERE conversation_id = $1`, [conversationId])).rows[0];
  return r ?? null;
}

/** Save the member's rating. `comment` undefined = keep the saved comment; a
 *  string (also '') replaces it. Refused unless the chat is On chatbot / With human. */
export async function saveChatRating(conversationId: number, rating: Rating, comment?: string): Promise<{ ok: boolean; reason?: string }> {
  const conn = await db();
  const state = await chatState(conn, conversationId);
  if (state !== 'chatbot' && state !== 'human') return { ok: false, reason: 'chat-not-active' };
  const clean = comment === undefined ? null : comment.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, MAX_RATING_COMMENT);
  await conn.query(
    `INSERT INTO chat_ratings (conversation_id, market_id, rating, comment, chat_status, agent_id, agent_name)
     SELECT c.id, c.market_id, $2, NULLIF($3, ''), $4, CASE WHEN $4 = 'human' THEN c.assigned_agent_id END,
            CASE WHEN $4 = 'human' THEN ta.name END
       FROM conversations c LEFT JOIN team_agents ta ON ta.id = c.assigned_agent_id WHERE c.id = $1
     ON CONFLICT (conversation_id) DO UPDATE SET
       -- One choice per chat (UAT QA-CLI-027): a later tap keeps the first
       -- rating; only the comment can still be added / changed.
       rating = chat_ratings.rating,
       comment = CASE WHEN $5::boolean THEN EXCLUDED.comment ELSE chat_ratings.comment END,
       chat_status = EXCLUDED.chat_status, agent_id = EXCLUDED.agent_id, agent_name = EXCLUDED.agent_name,
       updated_at = now()`,
    [conversationId, rating, clean ?? '', state, comment !== undefined],
  );
  return { ok: true };
}

export interface ChatRatingsFilters { from: string; to: string; company?: string; rating?: 'all' | Rating; handled?: 'all' | 'chatbot' | 'human'; includeTests?: boolean }
export interface ChatRatingRow {
  conversationId: number; chatId: string; at: string; brand: string; customer: string | null; username: string | null;
  rating: Rating; comment: string | null; handledBy: 'chatbot' | 'human'; agentName: string | null;
}
export interface ChatRatingsReport {
  from: string; to: string; timezone: string;
  totals: { ratings: number; likes: number; dislikes: number; likePct: number; withComment: number; chats: number; ratedPct: number };
  byBrand: Array<{ brand: string; likes: number; dislikes: number; likePct: number }>;
  byHandled: Array<{ handledBy: 'chatbot' | 'human'; likes: number; dislikes: number; likePct: number }>;
  byAgent: Array<{ agent: string; likes: number; dislikes: number; likePct: number }>;
  daily: Array<{ date: string; likes: number; dislikes: number }>;
  rows: ChatRatingRow[];
  brands: string[];
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);
// Same test-traffic rule as the daily summary / MTD report: scripted sandbox
// keys (non-UUID session) and the QA test numbers are left out.
const REAL_CHAT_SQL = `((c.livechat_chat_id NOT LIKE '__sandbox__:%'
     OR c.livechat_chat_id ~* '^__sandbox__:[A-Z]+:[^:]+:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
   AND c.livechat_chat_id !~ ':(999000111|9990001)')`;
const BRAND_SQL = `upper(COALESCE(conv_brand(c.brand_id, c.livechat_chat_id), 'Unassigned'))`;

export async function chatRatingsReport(market: string, raw: Partial<ChatRatingsFilters>, agentId?: number): Promise<ChatRatingsReport> {
  const today = reportToday();
  let to = raw.to && ISO.test(raw.to) ? raw.to : today;
  let from = raw.from && ISO.test(raw.from) ? raw.from : `${to.slice(0, 7)}-01`;
  if (from > to) [from, to] = [to, from];
  const includeTests = !!raw.includeTests;
  const conn = await db();
  const mid = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code = $1', [market.toUpperCase()])).rows[0]?.id;
  const empty: ChatRatingsReport = { from, to, timezone: reportTz(), totals: { ratings: 0, likes: 0, dislikes: 0, likePct: 0, withComment: 0, chats: 0, ratedPct: 0 }, byBrand: [], byHandled: [], byAgent: [], daily: [], rows: [], brands: [] };
  if (mid == null) return empty;

  const all = (await conn.query<{ conversation_id: number; chat_id: string; at: string; d: string; brand: string; customer: string | null; username: string | null; rating: Rating; comment: string | null; chat_status: 'chatbot' | 'human'; agent_name: string | null }>(
    `SELECT r.conversation_id, c.livechat_chat_id chat_id, to_char(r.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') at,
            to_char(r.updated_at AT TIME ZONE $4, 'YYYY-MM-DD') d, ${BRAND_SQL} brand,
            conv_customer_name(c.member_username, c.stated_username, conv_brand(c.brand_id, c.livechat_chat_id)) customer, COALESCE(c.member_username, c.stated_username) username,
            r.rating, r.comment, r.chat_status, r.agent_name
       FROM chat_ratings r JOIN conversations c ON c.id = r.conversation_id
      WHERE r.market_id = $1 AND (r.updated_at AT TIME ZONE $4)::date BETWEEN $2::date AND $3::date
        AND ($5::boolean OR ${REAL_CHAT_SQL}) AND ($6::int IS NULL OR r.agent_id = $6)
      ORDER BY r.updated_at DESC`, [mid, from, to, reportTz(), includeTests, agentId ?? null])).rows;
  const brands = [...new Set(all.map((r) => r.brand))].sort();
  const rows = all.filter((r) => (!raw.company || r.brand === raw.company.toUpperCase())
    && (!raw.rating || raw.rating === 'all' || r.rating === raw.rating)
    && (!raw.handled || raw.handled === 'all' || r.chat_status === raw.handled));

  // Web chats in the range (the ones that could be rated), for "rated %".
  const chats = (await conn.query<{ n: number }>(
    `SELECT count(*)::int n FROM conversations c
      WHERE c.market_id = $1 AND c.livechat_chat_id LIKE '__sandbox__:%'
        AND (c.created_at AT TIME ZONE $4)::date BETWEEN $2::date AND $3::date
        AND ($5::boolean OR ${REAL_CHAT_SQL})
        AND ($6::text IS NULL OR ${BRAND_SQL} = upper($6))
        AND ($7::int IS NULL OR c.assigned_agent_id = $7 OR EXISTS (SELECT 1 FROM chat_ratings r WHERE r.conversation_id = c.id AND r.agent_id = $7))
        AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role = 'customer')`,
    [mid, from, to, reportTz(), includeTests, raw.company || null, agentId ?? null])).rows[0]?.n ?? 0;

  const tally = <K extends string>(key: (r: typeof rows[number]) => K | null) => {
    const m = new Map<K, { likes: number; dislikes: number }>();
    for (const r of rows) { const k = key(r); if (k == null) continue; const t = m.get(k) ?? { likes: 0, dislikes: 0 }; if (r.rating === 'like') t.likes++; else t.dislikes++; m.set(k, t); }
    return [...m.entries()].map(([k, t]) => ({ k, ...t, likePct: pct(t.likes, t.likes + t.dislikes) })).sort((a, b) => (b.likes + b.dislikes) - (a.likes + a.dislikes));
  };
  const likes = rows.filter((r) => r.rating === 'like').length;
  const days: string[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`) && days.length < 400; d.setUTCDate(d.getUTCDate() + 1)) days.push(d.toISOString().slice(0, 10));
  return {
    from, to, timezone: reportTz(), brands,
    totals: { ratings: rows.length, likes, dislikes: rows.length - likes, likePct: pct(likes, rows.length), withComment: rows.filter((r) => r.comment).length, chats, ratedPct: pct(rows.length, chats) },
    byBrand: tally((r) => r.brand).map(({ k, ...t }) => ({ brand: k, ...t })),
    byHandled: tally((r) => r.chat_status).map(({ k, ...t }) => ({ handledBy: k, ...t })),
    byAgent: tally((r) => (r.chat_status === 'human' ? r.agent_name ?? 'Unknown agent' : null)).map(({ k, ...t }) => ({ agent: k, ...t })),
    daily: days.map((date) => ({ date, likes: rows.filter((r) => r.d === date && r.rating === 'like').length, dislikes: rows.filter((r) => r.d === date && r.rating === 'dislike').length })),
    rows: rows.slice(0, 500).map((r) => ({ conversationId: r.conversation_id, chatId: r.chat_id, at: r.at, brand: r.brand, customer: r.customer, username: r.username, rating: r.rating, comment: r.comment, handledBy: r.chat_status, agentName: r.agent_name })),
  };
}

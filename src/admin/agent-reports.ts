// Agent / workload reports (owner request 2026-10-02), all in Asia/Manila time:
//  - responseTimes: first + average response time per day, current period vs
//    the previous period of equal length (agent and AI series).
//  - concurrency: per agent, the max number of chats held at once in every
//    hour vs the agent's configured cap (from agent_chat_log).
//  - agentActivity: per agent, accepting / not accepting / logged out
//    segments for one day (from agent_status_log).
//  - chatsHeatmap: new chats per day × hour, with peak / non-peak hours.
import { db } from '../db/pool.js';
import { CAP_SQL } from './team.js';
import { getAgentFrtTargets } from '../config/store.js';
import { reportTz, reportOffsetIso } from '../lib/report-tz.js';

const DAY = 86_400_000;
const addDays = (d: string, n: number) => new Date(new Date(`${d}T00:00:00Z`).getTime() + n * DAY).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / DAY) + 1;
/** Manila-midnight instant of a YYYY-MM-DD day, in ms. */
const manilaStart = (d: string) => new Date(`${d}T00:00:00${reportOffsetIso()}`).getTime();

// ─── Response times ─────────────────────────────────────────
export interface ResponseDay { date: string; firstSec: number | null; avgSec: number | null; samples: number }
export interface ResponseSeries { current: ResponseDay[]; previous: ResponseDay[]; currentTotal: { firstSec: number | null; avgSec: number | null }; previousTotal: { firstSec: number | null; avgSec: number | null } }

// Every response in the period: a reply that answers one or more waiting
// customer messages; time = reply − the earliest unanswered customer message.
// Agent: only waits after the chat was handed to a human count (customer
// messages the AI was handling are the AI's). One ordered pass per chat
// (owner 2026-10-23: the old per-wait subquery took ~100 s for 7 days, so the
// report often failed to load): keep each wait's first customer message and
// every reply; a wait's reply is the row right after it. A new wait only
// starts after a reply, so that row is always this wait's first reply.
// $1 market, $2 from, $3 to (Manila days), $4 reportTz(), $5 'agent' | 'bot'.
function responseRowsSql(): string {
  return `WITH bounds AS (SELECT ($2::date)::timestamp AT TIME ZONE $4 s, ($3::date + 1)::timestamp AT TIME ZONE $4 e),
     handoff AS (SELECT conversation_id, min(created_at) at FROM handoff_audit, bounds WHERE created_at < bounds.e GROUP BY 1),
     msgs AS (
       SELECT m.id, m.conversation_id, m.role, m.created_at, h.at handoff_at,
              lag(m.role) OVER (PARTITION BY m.conversation_id ORDER BY m.created_at, m.id) prev_role
         FROM messages m JOIN conversations c ON c.id = m.conversation_id JOIN markets mk ON mk.id = c.market_id
         LEFT JOIN handoff h ON h.conversation_id = m.conversation_id, bounds
        WHERE mk.code = $1 AND m.role IN ('customer', $5) AND m.created_at >= bounds.s - interval '1 day' AND m.created_at < bounds.e
          AND ($5 = 'bot' OR (h.at IS NOT NULL AND m.created_at >= h.at))
     ),
     marks AS (
       SELECT conversation_id, role, created_at, handoff_at,
              lead(role) OVER p next_role, lead(created_at) OVER p next_at
         FROM msgs WHERE role = $5 OR prev_role IS DISTINCT FROM 'customer'
       WINDOW p AS (PARTITION BY conversation_id ORDER BY created_at, id)
     ),
     ok AS (
       SELECT conversation_id, created_at wait_at, next_at reply_at, handoff_at
         FROM marks, bounds
        WHERE role = 'customer' AND next_role = $5 AND next_at >= bounds.s AND next_at < bounds.e
          AND next_at - created_at < interval '6 hours'
     ),
     -- First response. AI: the first wait's reply. Human agent: handoff → the
     -- agent's FIRST message, whatever the member sent — same as the chat
     -- view's FRT (admin/lib/frt.ts agentFrt). Owner 2026-10-23, #57583: the
     -- agent's greeting answered no post-handoff member message, so it was
     -- skipped and the report showed 44 s against the chat view's 16 s. A
     -- missed-chat handover before that message restarts the clock for the new
     -- agent (agent_missed_log, as in the chat view); same-second stamps count.
     firsts AS (
       (SELECT DISTINCT ON (conversation_id) conversation_id, reply_at, EXTRACT(EPOCH FROM reply_at - wait_at) sec
          FROM ok WHERE $5 = 'bot' ORDER BY conversation_id, reply_at)
       UNION ALL
       (SELECT h.conversation_id, fa.at reply_at,
               -- Millisecond timestamps, like the chat view, so both round the same.
               GREATEST(0, EXTRACT(EPOCH FROM date_trunc('milliseconds', fa.at) - date_trunc('milliseconds', GREATEST(h.at, COALESCE(
                 (SELECT max(l.at) FROM agent_missed_log l WHERE l.conversation_id = h.conversation_id AND l.at >= h.at AND l.at <= fa.at + interval '999 milliseconds'),
                 h.at))))) sec
          FROM handoff h
          JOIN conversations c ON c.id = h.conversation_id JOIN markets mk ON mk.id = c.market_id AND mk.code = $1
          CROSS JOIN bounds
          JOIN LATERAL (SELECT min(m.created_at) at FROM messages m
                         WHERE m.conversation_id = h.conversation_id AND m.role = 'agent' AND m.created_at >= h.at - interval '999 milliseconds') fa ON fa.at IS NOT NULL
         WHERE $5 = 'agent' AND h.at >= bounds.s - interval '1 day' AND fa.at >= bounds.s AND fa.at < bounds.e
           AND fa.at - h.at < interval '6 hours')
     )`;
}

async function responseDays(market: string, from: string, to: string, responder: 'agent' | 'bot'): Promise<{ days: ResponseDay[]; total: { firstSec: number | null; avgSec: number | null } }> {
  const { rows } = await (await db()).query<{ d: string; first_sec: number | null; avg_sec: number | null; n: number }>(
    `${responseRowsSql()},
     fd AS (SELECT to_char(reply_at AT TIME ZONE $4, 'YYYY-MM-DD') d, round(avg(sec))::int first_sec FROM firsts GROUP BY 1),
     ad AS (SELECT to_char(reply_at AT TIME ZONE $4, 'YYYY-MM-DD') d, round(avg(EXTRACT(EPOCH FROM reply_at - wait_at)))::int avg_sec, count(*)::int n FROM ok GROUP BY 1)
     SELECT ad.d, fd.first_sec, ad.avg_sec, ad.n FROM ad LEFT JOIN fd ON fd.d = ad.d ORDER BY 1`,
    [market.toUpperCase(), from, to, reportTz(), responder],
  );
  const byDay = new Map(rows.map((r) => [r.d, r]));
  const days: ResponseDay[] = [];
  for (let i = 0; i < daysBetween(from, to); i++) {
    const d = addDays(from, i); const r = byDay.get(d);
    days.push({ date: d, firstSec: r?.first_sec ?? null, avgSec: r?.avg_sec ?? null, samples: r?.n ?? 0 });
  }
  const wavg = (k: 'firstSec' | 'avgSec') => {
    const xs = days.filter((x) => x[k] != null && x.samples);
    const n = xs.reduce((a, x) => a + x.samples, 0);
    return n ? Math.round(xs.reduce((a, x) => a + (x[k] as number) * x.samples, 0) / n) : null;
  };
  return { days, total: { firstSec: wavg('firstSec'), avgSec: wavg('avgSec') } };
}

// Chats with a response over the target (owner 2026-10-23: "show the chats
// where chats exceed 10 secs"). Same responses as the report above; a chat is
// listed when its first response or any later one took longer than overSec.
export interface SlowChat {
  conversationId: number; brand: string | null; customer: string; agentName: string | null;
  firstSec: number | null; maxSec: number; slowReplies: number; replies: number; lastSlowAt: string;
}
export async function slowResponseChats(market: string, from: string, to: string, responder: 'agent' | 'bot', overSec: number, onlyAgent?: string): Promise<{ overSec: number; total: number; chats: SlowChat[] }> {
  const { rows } = await (await db()).query<{ id: number; brand: string | null; customer: string; agent_name: string | null; first_sec: number | null; max_sec: number; slow: number; n: number; last_slow: string }>(
    `${responseRowsSql()},
     per AS (
       SELECT o.conversation_id, count(*)::int n,
              count(*) FILTER (WHERE EXTRACT(EPOCH FROM o.reply_at - o.wait_at) > $6)::int slow,
              max(EXTRACT(EPOCH FROM o.reply_at - o.wait_at)) max_sec,
              max(o.reply_at) FILTER (WHERE EXTRACT(EPOCH FROM o.reply_at - o.wait_at) > $6) last_slow
         FROM ok o GROUP BY 1
     )
     SELECT c.id, conv_brand(c.brand_id, c.livechat_chat_id) brand,
            conv_customer_name(c.member_username, c.stated_username, conv_brand(c.brand_id, c.livechat_chat_id)) customer,
            COALESCE(ta.name, (SELECT am.author_name FROM messages am WHERE am.conversation_id = c.id AND am.role = 'agent' AND am.author_name IS NOT NULL ORDER BY am.id DESC LIMIT 1)) agent_name,
            round(f.sec)::int first_sec, round(GREATEST(COALESCE(p.max_sec, 0), COALESCE(f.sec, 0)))::int max_sec,
            COALESCE(p.slow, 0) + CASE WHEN f.sec > $6 AND COALESCE(p.slow, 0) = 0 THEN 1 ELSE 0 END slow,
            COALESCE(p.n, 0) + CASE WHEN p.conversation_id IS NULL THEN 1 ELSE 0 END n,
            to_char(COALESCE(p.last_slow, f.reply_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') last_slow
       FROM (SELECT conversation_id FROM per UNION SELECT conversation_id FROM firsts) x
       JOIN conversations c ON c.id = x.conversation_id
       LEFT JOIN per p ON p.conversation_id = x.conversation_id
       LEFT JOIN firsts f ON f.conversation_id = x.conversation_id
       LEFT JOIN team_agents ta ON ta.id = c.assigned_agent_id
      WHERE COALESCE(p.slow, 0) > 0 OR f.sec > $6
      ORDER BY GREATEST(COALESCE(p.max_sec, 0), COALESCE(f.sec, 0)) DESC`,
    [market.toUpperCase(), from, to, reportTz(), responder, overSec],
  );
  // One agent's own list (My response times): filter before the 500 cap.
  if (onlyAgent) rows.splice(0, rows.length, ...rows.filter((r) => r.agent_name === onlyAgent));
  return {
    overSec, total: rows.length,
    chats: rows.slice(0, 500).map((r) => ({ conversationId: r.id, brand: r.brand, customer: r.customer, agentName: responder === 'agent' ? r.agent_name : null, firstSec: r.first_sec, maxSec: r.max_sec, slowReplies: r.slow, replies: r.n, lastSlowAt: r.last_slow })),
  };
}

export async function responseTimes(market: string, from: string, to: string): Promise<{ from: string; to: string; prevFrom: string; prevTo: string; agent: ResponseSeries; ai: ResponseSeries }> {
  const len = daysBetween(from, to);
  const prevTo = addDays(from, -1); const prevFrom = addDays(prevTo, -(len - 1));
  const series = async (who: 'agent' | 'bot'): Promise<ResponseSeries> => {
    const [c, p] = await Promise.all([responseDays(market, from, to, who), responseDays(market, prevFrom, prevTo, who)]);
    return { current: c.days, previous: p.days, currentTotal: c.total, previousTotal: p.total };
  };
  const [agent, ai] = await Promise.all([series('agent'), series('bot')]);
  return { from, to, prevFrom, prevTo, agent, ai };
}

// ─── Chats per hour (owner 2026-10-26) ─────────────────────
// Hour of day 00–23, Philippine time, summed over the period, for the Chat
// response times report (Leader level and above):
//  - all:    chats started in that hour (test chats left out);
//  - frt:    chats whose first agent reply after the handoff took longer than
//            the market's FRT target (agent_frt_target_sec) — or never came
//            while the chat stayed open past it — at the hour of the handoff;
//  - missed: chats an assigned agent missed (agent_missed_log), at the hour
//            of the chat's first miss.
export type HourlyFilter = 'all' | 'frt' | 'missed';
/** The hover card for one hour (owner 2026-10-26): every count for that hour,
 *  whatever the selected view, with the agents behind the FRT breaches and
 *  missed chats. */
export interface HourDetail { all: number; frt: number; missed: number; frtAgents: Array<{ name: string; n: number }>; missedAgents: Array<{ name: string; n: number }> }
export interface HourlyChats { from: string; to: string; filter: HourlyFilter; hours: number[]; total: number; days: number; avgPerHour: number; busiestHour: number | null; frtTargetSec: number; detail: HourDetail[] }
const REAL_CHAT_SQL = `((c.livechat_chat_id NOT LIKE '__sandbox__:%'
     OR c.livechat_chat_id ~* '^__sandbox__:[A-Z]+:[^:]+:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
   AND c.livechat_chat_id !~ ':(999000111|9990001)')`;
// A reply is signed with the profile name or the login name (Angel's are
// "Aniya") — shown as the profile name.
const AGENT_NAME_SQL = (author: string) => `COALESCE((SELECT ta.name FROM team_agents ta JOIN admin_users u ON u.id = ta.admin_user_id WHERE u.username = ${author} LIMIT 1), ${author})`;

// One row per chat behind the FRT / missed counts — the hourly card groups
// these and the card's chat list (hourChatList) filters them, so a list can
// never disagree with its count. $1 market, $2/$3 from/to, $4 reportTz(), $5 FRT target.
const HOUR_RANGE = (col: string) => `${col} >= ($2::date)::timestamp AT TIME ZONE $4 AND ${col} < ($3::date + 1)::timestamp AT TIME ZONE $4`;
// The breach belongs to the agent whose own turn went over the target — each
// agent's clock starts when the chat reached them (the handoff, or the miss
// of the agent before: agent_missed_log, as in the chat view's FRT). Owner
// 2026-10-29, #79843: Bea held the chat 26 s, missed it, Alina replied 5 s
// later — the 31 s breach was Alina's because she sent the first reply. In
// order: the first agent who missed it after going over; else the agent who
// replied (or holds it, with no reply) if their own turn went over; else the
// first agent who missed it (the miss pushed the total over).
const FRT_CHATS_SQL = `WITH ho AS (SELECT h.conversation_id, min(h.created_at) at FROM handoff_audit h GROUP BY 1)
  SELECT c.id conversation_id, EXTRACT(HOUR FROM ho.at AT TIME ZONE $4)::int h, ho.at,
         COALESCE(mi.over_agent,
                  CASE WHEN (EXTRACT(EPOCH FROM date_trunc('second', COALESCE(fr.at, c.closed_at, now()))) - EXTRACT(EPOCH FROM date_trunc('second', COALESCE(mi.last_at, ho.at)))) > $5
                       THEN COALESCE(${AGENT_NAME_SQL('fr.author')}, (SELECT ta.name FROM team_agents ta WHERE ta.id = c.assigned_agent_id)) END,
                  mi.first_agent,
                  ${AGENT_NAME_SQL('fr.author')}, (SELECT ta.name FROM team_agents ta WHERE ta.id = c.assigned_agent_id), 'No agent') agent,
         (EXTRACT(EPOCH FROM date_trunc('second', COALESCE(fr.at, c.closed_at, now()))) - EXTRACT(EPOCH FROM date_trunc('second', ho.at)))::int frt_sec, (fr.at IS NULL) no_reply
    FROM ho JOIN conversations c ON c.id = ho.conversation_id JOIN markets mk ON mk.id = c.market_id
    -- The Auto FRT welcome (sent in the agent's name) is the first response too (ReqAI TKT-1032).
    LEFT JOIN LATERAL (SELECT m.created_at at, m.author_name author FROM messages m WHERE m.conversation_id = c.id AND m.role = 'agent' AND m.created_at >= ho.at ORDER BY m.created_at, m.id LIMIT 1) fr ON true
    LEFT JOIN LATERAL (
      SELECT (array_agg(s.name ORDER BY s.at, s.id) FILTER (WHERE s.turn_sec > $5))[1] over_agent,
             (array_agg(s.name ORDER BY s.at, s.id))[1] first_agent, max(s.at) last_at
        FROM (SELECT l.id, l.at, COALESCE(ta.name, 'Unknown agent') name,
                     (EXTRACT(EPOCH FROM date_trunc('second', l.at)) - EXTRACT(EPOCH FROM date_trunc('second', COALESCE(lag(l.at) OVER (ORDER BY l.at, l.id), ho.at)))) turn_sec
                FROM agent_missed_log l LEFT JOIN team_agents ta ON ta.id = l.agent_id
               WHERE l.conversation_id = c.id AND l.at >= ho.at
                 AND (fr.at IS NULL OR l.at <= fr.at + interval '999 milliseconds')) s) mi ON true
   WHERE mk.code = $1 AND ${HOUR_RANGE('ho.at')} AND ${REAL_CHAT_SQL}
     AND (EXTRACT(EPOCH FROM date_trunc('second', COALESCE(fr.at, c.closed_at, now()))) - EXTRACT(EPOCH FROM date_trunc('second', ho.at))) > $5`; // whole clock seconds, as the times show: 10 s is not a breach, 11 s is (ReqAI TKT-0657 / TKT-0660)
// The agent of the chat's first miss.
const MISSED_CHATS_SQL = `WITH ms AS (SELECT DISTINCT ON (l.conversation_id) l.conversation_id, l.at, l.agent_id FROM agent_missed_log l WHERE l.conversation_id IS NOT NULL ORDER BY l.conversation_id, l.at)
  SELECT c.id conversation_id, EXTRACT(HOUR FROM ms.at AT TIME ZONE $4)::int h, ms.at, COALESCE(ta.name, 'Unknown agent') agent, NULL::int frt_sec, false no_reply
    FROM ms JOIN conversations c ON c.id = ms.conversation_id JOIN markets mk ON mk.id = c.market_id
    LEFT JOIN team_agents ta ON ta.id = ms.agent_id
   WHERE mk.code = $1 AND ${HOUR_RANGE('ms.at')} AND ${REAL_CHAT_SQL}`;

// Every chat started in the hour (the card's "total chats"), with its agent
// (assigned, else the last one who replied), else "AI only".
const ALL_CHATS_SQL = `SELECT c.id conversation_id, EXTRACT(HOUR FROM c.created_at AT TIME ZONE $4)::int h, c.created_at at,
         COALESCE((SELECT ta.name FROM team_agents ta WHERE ta.id = c.assigned_agent_id),
                  ${AGENT_NAME_SQL("(SELECT am.author_name FROM messages am WHERE am.conversation_id = c.id AND am.role = 'agent' AND am.author_name IS NOT NULL ORDER BY am.id DESC LIMIT 1)")}, 'AI only') agent,
         NULL::int frt_sec, false no_reply
    FROM conversations c JOIN markets mk ON mk.id = c.market_id
   WHERE mk.code = $1 AND ${HOUR_RANGE('c.created_at')} AND ${REAL_CHAT_SQL}
     AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role = 'customer')`;

export async function hourlyChats(market: string, from: string, to: string, filter: HourlyFilter): Promise<HourlyChats> {
  const { frtTargetSec } = await getAgentFrtTargets(market);
  const conn = await db();
  const base = [market.toUpperCase(), from, to, reportTz()];
  const [allRows, frtRows, missedRows] = await Promise.all([
    conn.query<{ h: number; n: number }>(
      `SELECT EXTRACT(HOUR FROM c.created_at AT TIME ZONE $4)::int h, count(*)::int n
         FROM conversations c JOIN markets mk ON mk.id = c.market_id
        WHERE mk.code = $1 AND ${HOUR_RANGE('c.created_at')} AND ${REAL_CHAT_SQL}
          AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role = 'customer')
        GROUP BY 1`, base),
    conn.query<{ h: number; agent: string; n: number }>(`SELECT h, agent, count(*)::int n FROM (${FRT_CHATS_SQL}) x GROUP BY 1, 2`, [...base, frtTargetSec]),
    conn.query<{ h: number; agent: string; n: number }>(`SELECT h, agent, count(*)::int n FROM (${MISSED_CHATS_SQL}) x GROUP BY 1, 2`, base),
  ]);
  const detail: HourDetail[] = Array.from({ length: 24 }, () => ({ all: 0, frt: 0, missed: 0, frtAgents: [], missedAgents: [] }));
  for (const r of allRows.rows) detail[r.h]!.all = r.n;
  for (const r of frtRows.rows) { detail[r.h]!.frt += r.n; detail[r.h]!.frtAgents.push({ name: r.agent, n: r.n }); }
  for (const r of missedRows.rows) { detail[r.h]!.missed += r.n; detail[r.h]!.missedAgents.push({ name: r.agent, n: r.n }); }
  for (const d of detail) { d.frtAgents.sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)); d.missedAgents.sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)); }
  const hours = detail.map((d) => d[filter]);
  const total = hours.reduce((p, q) => p + q, 0);
  const days = daysBetween(from, to);
  const busiest = total ? hours.indexOf(Math.max(...hours)) : null;
  return { from, to, filter, hours, total, days, avgPerHour: Math.round((total / (days * 24)) * 100) / 100, busiestHour: busiest, frtTargetSec, detail };
}

// The chats behind one hour's FRT breaches / missed chats in the hover card
// (owner 2026-10-27: "can click and view the detail chat"), optionally one
// agent's. Same rows the card counts (FRT_CHATS_SQL / MISSED_CHATS_SQL).
export interface HourChat { conversationId: number; brand: string | null; customer: string; agent: string; at: string; frtSec: number | null; noReply: boolean }
// hour null = the whole period: the "by CS" tables' counts (ReqAI TKT-0481
// follow-up, 2026-11-03: "can the number be clickable and pop up the chats").
export async function hourChatList(market: string, from: string, to: string, hour: number | null, issue: 'all' | 'frt' | 'missed', agent?: string | null): Promise<{ hour: number | null; issue: 'all' | 'frt' | 'missed'; agent: string | null; chats: HourChat[] }> {
  const { frtTargetSec } = await getAgentFrtTargets(market);
  const params: unknown[] = [market.toUpperCase(), from, to, reportTz(), frtTargetSec, hour];
  const inner = issue === 'frt' ? FRT_CHATS_SQL : issue === 'missed' ? MISSED_CHATS_SQL : ALL_CHATS_SQL;
  let where = '($6::int IS NULL OR x.h = $6)';
  if (agent) { params.push(agent); where += ' AND x.agent = $7'; }
  const { rows } = await (await db()).query<{ id: number; brand: string | null; customer: string; agent: string; at: string; frt_sec: number | null; no_reply: boolean }>(
    `SELECT c.id, conv_brand(c.brand_id, c.livechat_chat_id) brand,
            conv_customer_name(c.member_username, c.stated_username, conv_brand(c.brand_id, c.livechat_chat_id)) customer,
            x.agent, x.at, x.frt_sec, x.no_reply
       FROM (${inner}) x JOIN conversations c ON c.id = x.conversation_id
      WHERE ${where} AND $5::int IS NOT NULL -- types $5 (only the FRT rows use it)
      ORDER BY x.at DESC LIMIT ${hour == null ? 2000 : 300}`, params);
  return { hour, issue, agent: agent ?? null, chats: rows.map((r) => ({ conversationId: r.id, brand: r.brand, customer: r.customer, agent: r.agent, at: r.at, frtSec: r.frt_sec, noReply: r.no_reply })) };
}

// ─── Hourly concurrency ─────────────────────────────────────
export interface ConcurrencyAgent { agentId: number; name: string; cap: number; peak: number; hoursAtCap: number; activeHours: number; avgPeak: number; utilizationPct: number; hours: Array<{ t: string; max: number }> }
export interface ConcurrencyReport { from: string; to: string; hourKeys: string[]; agents: ConcurrencyAgent[]; team: Array<{ t: string; maxChats: number; agentsWithChats: number; capacity: number }>; backfilledBefore: string | null }

export async function concurrency(market: string, from: string, to: string): Promise<ConcurrencyReport> {
  const conn = await db();
  const s = manilaStart(from); const e = manilaStart(addDays(to, 1));
  const agents = (await conn.query<{ id: number; name: string; cap: number }>(
    `SELECT a.id, a.name, ${CAP_SQL}::int cap FROM team_agents a JOIN markets mk ON mk.id = a.market_id WHERE mk.code = $1 ORDER BY lower(a.name)`,
    [market.toUpperCase()],
  )).rows;
  const iv = (await conn.query<{ agent_id: number; s: string; e: string | null }>(
    `SELECT l.agent_id, l.start_at s, COALESCE(l.end_at, NOW()) e FROM agent_chat_log l
      WHERE l.agent_id = ANY($1::int[]) AND l.start_at < to_timestamp($3 / 1000.0) AND COALESCE(l.end_at, NOW()) > to_timestamp($2 / 1000.0)`,
    [agents.map((a) => a.id), s, e],
  )).rows;
  const bf = (await conn.query<{ m: string | null }>(`SELECT max(start_at) m FROM agent_chat_log WHERE backfilled`)).rows[0]?.m ?? null;
  const H = 3_600_000;
  const nHours = Math.round((e - s) / H);
  const hourKeys = Array.from({ length: nHours }, (_, i) => new Date(s + i * H + 8 * H).toISOString().slice(0, 13).replace('T', ' ') + ':00');
  // Sweep: per agent, the max overlap inside each hour bucket.
  const out: ConcurrencyAgent[] = [];
  const teamMax = new Array<number>(nHours).fill(0);
  const teamAgents = new Array<number>(nHours).fill(0);
  for (const a of agents) {
    const evs: Array<[number, number]> = [];
    for (const x of iv) if (x.agent_id === a.id) { evs.push([Math.max(new Date(x.s).getTime(), s), 1]); evs.push([Math.min(new Date(x.e ?? Date.now()).getTime(), e), -1]); }
    evs.sort((p, q) => p[0] - q[0] || p[1] - q[1]); // ends before starts at the same instant
    const max = new Array<number>(nHours).fill(0);
    let cur = 0; let k = 0;
    for (let h = 0; h < nHours; h++) {
      const he = s + (h + 1) * H;
      let m = cur;
      while (k < evs.length && evs[k]![0] < he) { cur += evs[k]![1]; m = Math.max(m, cur); k++; }
      max[h] = m;
    }
    const active = max.filter((x) => x > 0);
    out.push({
      agentId: a.id, name: a.name, cap: a.cap,
      peak: Math.max(0, ...max), hoursAtCap: max.filter((x) => x >= a.cap).length, activeHours: active.length,
      avgPeak: active.length ? Math.round((active.reduce((p, q) => p + q, 0) / active.length) * 10) / 10 : 0,
      utilizationPct: active.length ? Math.round((active.reduce((p, q) => p + q, 0) / active.length / a.cap) * 100) : 0,
      hours: hourKeys.map((t, i) => ({ t, max: max[i]! })),
    });
    for (let h = 0; h < nHours; h++) if (max[h]! > 0) { teamAgents[h]!++; }
  }
  // Team total: max chats held by all agents together in the hour (sweep on all intervals).
  {
    const evs: Array<[number, number]> = [];
    for (const x of iv) { evs.push([Math.max(new Date(x.s).getTime(), s), 1]); evs.push([Math.min(new Date(x.e ?? Date.now()).getTime(), e), -1]); }
    evs.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    let cur = 0; let k = 0;
    for (let h = 0; h < nHours; h++) {
      const he = s + (h + 1) * H; let m = cur;
      while (k < evs.length && evs[k]![0] < he) { cur += evs[k]![1]; m = Math.max(m, cur); k++; }
      teamMax[h] = m;
    }
  }
  const capByAgent = new Map(out.map((a) => [a.agentId, a.cap]));
  const team = hourKeys.map((t, h) => ({
    t, maxChats: teamMax[h]!, agentsWithChats: teamAgents[h]!,
    capacity: out.filter((a) => a.hours[h]!.max > 0).reduce((p, a) => p + (capByAgent.get(a.agentId) ?? 0), 0),
  }));
  // agents who held chats first
  out.sort((p, q) => Number(q.activeHours > 0) - Number(p.activeHours > 0));
  return { from, to, hourKeys, agents: out, team, backfilledBefore: bf };
}

// ─── Agent activity timeline ────────────────────────────────
export type ActivityStatus = 'accepting' | 'not_accepting' | 'off_duty';
export interface ActivityAgent {
  agentId: number; name: string; login: string | null; avatarUrl: string | null;
  /** reason: why not accepting (TKT-0764 follow-up) — personal_break / scheduled_break / meeting / missed_chat / logged_in, null = none given. */
  segments: Array<{ status: ActivityStatus; reason: string | null; start: string; end: string }>;
  totals: Record<ActivityStatus, number>;
  /** Not-accepting seconds per reason; key 'other' = no reason / system-set. */
  notAcceptingByReason: Record<string, number>;
  unknownSec: number;
}
/** The reasons an agent picks; anything else (none, login, missed chat) counts as "other" — same split as Reports → Agents. */
const PICKED_REASONS = new Set(['personal_break', 'scheduled_break', 'meeting']);

export async function agentActivity(market: string, date: string): Promise<{ date: string; logStartedAt: string | null; agents: ActivityAgent[] }> {
  const conn = await db();
  const s = manilaStart(date); const e = Math.min(manilaStart(addDays(date, 1)), Date.now());
  const agents = (await conn.query<{ id: number; name: string; login: string | null; avatar_url: string | null }>(
    `SELECT a.id, a.name, u.username login, a.avatar_url FROM team_agents a JOIN markets mk ON mk.id = a.market_id
       LEFT JOIN admin_users u ON u.id = a.admin_user_id WHERE mk.code = $1 ORDER BY lower(a.name)`,
    [market.toUpperCase()],
  )).rows;
  const logs = (await conn.query<{ agent_id: number; status: ActivityStatus; reason: string | null; at: string }>(
    // the last change before the day (its starting state) + every change in it
    `SELECT agent_id, status, reason, at FROM (
       SELECT DISTINCT ON (agent_id) agent_id, status, reason, at FROM agent_status_log
        WHERE agent_id = ANY($1::int[]) AND at < to_timestamp($2 / 1000.0) ORDER BY agent_id, at DESC) b
     UNION ALL
     SELECT agent_id, status, reason, at FROM agent_status_log WHERE agent_id = ANY($1::int[]) AND at >= to_timestamp($2 / 1000.0) AND at < to_timestamp($3 / 1000.0)
     ORDER BY agent_id, at`,
    [agents.map((a) => a.id), s, e],
  )).rows;
  const first = (await conn.query<{ m: string | null }>(`SELECT min(at) m FROM agent_status_log`)).rows[0]?.m ?? null;
  const result: ActivityAgent[] = agents.map((a) => {
    const mine = logs.filter((l) => l.agent_id === a.id);
    const segments: ActivityAgent['segments'] = [];
    const totals: Record<ActivityStatus, number> = { accepting: 0, not_accepting: 0, off_duty: 0 };
    const notAcceptingByReason: Record<string, number> = {};
    let unknownSec = 0;
    for (let i = 0; i < mine.length; i++) {
      const st = Math.max(new Date(mine[i]!.at).getTime(), s);
      const en = i + 1 < mine.length ? new Date(mine[i + 1]!.at).getTime() : e;
      if (en <= st || st >= e) continue;
      const reason = mine[i]!.status === 'not_accepting' ? (mine[i]!.reason ?? null) : null;
      segments.push({ status: mine[i]!.status, reason, start: new Date(st).toISOString(), end: new Date(en).toISOString() });
      const sec = Math.round((en - st) / 1000);
      totals[mine[i]!.status] += sec;
      if (mine[i]!.status === 'not_accepting') { const k = reason && PICKED_REASONS.has(reason) ? reason : 'other'; notAcceptingByReason[k] = (notAcceptingByReason[k] ?? 0) + sec; }
    }
    const covered = segments.length ? new Date(segments[0]!.start).getTime() - s : e - s;
    unknownSec = Math.max(0, Math.round(covered / 1000));
    return { agentId: a.id, name: a.name, login: a.login, avatarUrl: a.avatar_url, segments, totals, notAcceptingByReason, unknownSec };
  });
  return { date, logStartedAt: first, agents: result };
}

// ─── Total chats heatmap ────────────────────────────────────
export async function chatsHeatmap(market: string, from: string, to: string): Promise<{ from: string; to: string; days: string[]; cells: number[][]; hourAvg: number[]; peakHours: number[]; quietHours: number[]; max: number }> {
  const { rows } = await (await db()).query<{ d: string; h: number; n: number }>(
    `SELECT to_char(c.created_at AT TIME ZONE $4, 'YYYY-MM-DD') d, EXTRACT(HOUR FROM c.created_at AT TIME ZONE $4)::int h, count(*)::int n
       FROM conversations c JOIN markets mk ON mk.id = c.market_id
      WHERE mk.code = $1 AND c.created_at >= ($2::date)::timestamp AT TIME ZONE $4 AND c.created_at < ($3::date + 1)::timestamp AT TIME ZONE $4
        AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role = 'customer')
      GROUP BY 1, 2`,
    [market.toUpperCase(), from, to, reportTz()],
  );
  const days = Array.from({ length: daysBetween(from, to) }, (_, i) => addDays(from, i));
  const idx = new Map(days.map((d, i) => [d, i]));
  const cells = days.map(() => new Array<number>(24).fill(0));
  for (const r of rows) { const i = idx.get(r.d); if (i != null) cells[i]![r.h] = r.n; }
  // Average per hour of day over the days that have started (today counts only hours already passed).
  const nowManila = new Date(Date.now() + 8 * 3_600_000);
  const today = nowManila.toISOString().slice(0, 10); const curHour = nowManila.getUTCHours();
  const hourAvg = Array.from({ length: 24 }, (_, h) => {
    const ds = days.filter((d) => d < today || (d === today && h <= curHour));
    return ds.length ? Math.round((ds.reduce((p, d) => p + cells[idx.get(d)!]![h]!, 0) / ds.length) * 10) / 10 : 0;
  });
  // Peak = the busiest quarter of hours, quiet = the calmest quarter.
  const order = hourAvg.map((v, h) => [v, h] as const).sort((p, q) => q[0] - p[0]);
  const peakHours = order.slice(0, 6).map((x) => x[1]).sort((p, q) => p - q);
  const quietHours = order.slice(-6).map((x) => x[1]).sort((p, q) => p - q);
  return { from, to, days, cells, hourAvg, peakHours, quietHours, max: Math.max(0, ...cells.flat()) };
}

// ─── Agent performance (Reports → Agents, owner request 2026-10-03) ─────────
// One row per agent (and per staff login without an agent profile who replied,
// e.g. "admin"). Replies are attributed by messages.author_name = the login
// username → team_agents via admin_users.
//  - chatsHandled: chats the person replied in during the range
//  - firstResponseSec: per chat, their first reply − max(latest handoff before
//    it, their own assignment start) — the wait THEY caused
//  - avgResponseSec: every reply that answered a waiting member (first unanswered
//    customer message since the last reply; after handoff only agent replies
//    count as replies, as in the Traffic timer)
//  - frtSec / frtOver (owner KPI 2026-10-15): per handoff, the bot's handoff →
//    the CS agent's first message, in seconds (the same rule as the chat
//    view's FRT badge, admin/lib/frt.ts); frtOver = how many were over the
//    target (agent_frt_target_sec, default 10 s)
//  - missed: agent_missed_log (exact from 2026-10-03; latest miss seeded)
//  - status time: agent_status_log (from 2026-10-02)
export interface AgentPerfRow {
  key: string; agentId: number | null; name: string; login: string | null; cap: number | null;
  chatsHandled: number; chatsAssigned: number; messages: number;
  firstResponseSec: number | null; firstResponseN: number; avgResponseSec: number | null; responseN: number;
  frtSec: number | null; frtN: number; frtOver: number;
  missed: number; csatAvg: number | null; csatN: number;
  acceptingSec: number; notAcceptingSec: number; personalBreakSec: number; scheduledBreakSec: number; meetingSec: number; otherNotAcceptingSec: number; offDutySec: number; peakConcurrent: number | null;
}

export async function agentPerformance(market: string, from: string, to: string, onlyAgentId?: number): Promise<{ from: string; to: string; frtTargetSec: number; rows: AgentPerfRow[]; team: Omit<AgentPerfRow, 'key' | 'agentId' | 'name' | 'login' | 'cap' | 'peakConcurrent'>; statusLogFrom: string | null; missedLogFrom: string | null }> {
  const conn = await db();
  const mkt = market.toUpperCase();
  const s = manilaStart(from); const e = Math.min(manilaStart(addDays(to, 1)), Date.now());
  const sIso = new Date(s).toISOString(); const eIso = new Date(manilaStart(addDays(to, 1))).toISOString();
  const agents = (await conn.query<{ id: number; name: string; login: string | null; cap: number }>(
    `SELECT a.id, a.name, u.username login, ${CAP_SQL}::int cap FROM team_agents a JOIN markets mk ON mk.id = a.market_id
       LEFT JOIN admin_users u ON u.id = a.admin_user_id WHERE mk.code = $1 ORDER BY lower(a.name)`, [mkt],
  )).rows;
  const byLogin = new Map(agents.filter((a) => a.login).map((a) => [a.login!.toLowerCase(), a]));
  // Conversations with an agent reply in range, and every message of them up to the range end.
  const msgs = (await conn.query<{ conversation_id: number; role: string; author: string | null; at: Date }>(
    `WITH convs AS (
       SELECT DISTINCT m.conversation_id FROM messages m JOIN conversations c ON c.id = m.conversation_id JOIN markets mk ON mk.id = c.market_id
        WHERE mk.code = $1 AND m.role = 'agent' AND m.created_at >= $2 AND m.created_at < $3)
     SELECT m.conversation_id, m.role, m.author_name author, m.created_at at FROM messages m
      WHERE m.conversation_id IN (SELECT conversation_id FROM convs) AND m.role IN ('customer','bot','agent') AND m.created_at < $3
      ORDER BY m.conversation_id, m.created_at, m.id`, [mkt, sIso, eIso],
  )).rows;
  const convIds = [...new Set(msgs.map((m) => m.conversation_id))];
  const handoffs = (await conn.query<{ conversation_id: number; at: Date }>(
    `SELECT conversation_id, created_at at FROM handoff_audit WHERE conversation_id = ANY($1::int[]) ORDER BY created_at`, [convIds],
  )).rows;
  // Missed-chat handovers restart the FRT for the agent it went to (owner 2026-10-21).
  const resets = (await conn.query<{ conversation_id: number; at: Date }>(
    `SELECT conversation_id, at FROM agent_missed_log WHERE conversation_id = ANY($1::int[]) ORDER BY at`, [convIds],
  )).rows;
  const assigns = (await conn.query<{ conversation_id: number; agent_id: number; start_at: Date; end_at: Date | null }>(
    `SELECT conversation_id, agent_id, start_at, end_at FROM agent_chat_log WHERE agent_id = ANY($1::int[]) AND start_at < $3 AND COALESCE(end_at, NOW()) >= $2`,
    [agents.map((a) => a.id), sIso, eIso],
  )).rows;
  const csat = (await conn.query<{ id: number; csat_score: number }>(
    `SELECT id, csat_score FROM conversations WHERE id = ANY($1::int[]) AND csat_score IS NOT NULL`, [convIds],
  )).rows;
  const missed = (await conn.query<{ agent_id: number; n: number }>(
    `SELECT agent_id, count(*)::int n FROM agent_missed_log WHERE at >= $1 AND at < $2 GROUP BY 1`, [sIso, eIso],
  )).rows;
  const logFrom = async (t: string) => (await conn.query<{ m: Date | null }>(`SELECT min(at) m FROM ${t}`)).rows[0]?.m ?? null;

  const { frtTargetSec } = await getAgentFrtTargets(market);
  type Acc = AgentPerfRow & { convs: Set<number>; fr: number[]; rs: number[]; fh: number[] };
  const rows = new Map<string, Acc>();
  const blank = (key: string, agentId: number | null, name: string, login: string | null, cap: number | null): Acc => ({
    key, agentId, name, login, cap, chatsHandled: 0, chatsAssigned: 0, messages: 0, firstResponseSec: null, firstResponseN: 0,
    avgResponseSec: null, responseN: 0, frtSec: null, frtN: 0, frtOver: 0, missed: 0, csatAvg: null, csatN: 0, acceptingSec: 0, notAcceptingSec: 0, personalBreakSec: 0, scheduledBreakSec: 0, meetingSec: 0, otherNotAcceptingSec: 0, offDutySec: 0, peakConcurrent: null,
    convs: new Set(), fr: [], rs: [], fh: [] });
  // Every agent gets a row (even with no activity); other staff logins only when they replied.
  for (const a of agents) rows.set(`a${a.id}`, blank(`a${a.id}`, a.id, a.name, a.login, a.cap));
  const rowFor = (author: string | null): Acc => {
    const login = (author || '').trim();
    const a = byLogin.get(login.toLowerCase());
    if (a) return rows.get(`a${a.id}`)!;
    const key = `u${login.toLowerCase() || '?'}`;
    if (!rows.has(key)) rows.set(key, blank(key, null, login || 'Unattributed (no login recorded)', login || null, null));
    return rows.get(key)!;
  };

  const SIX_H = 6 * 3600;
  const inRange = (t: number) => t >= s && t < e;
  let i = 0;
  while (i < msgs.length) {
    const cid = msgs[i]!.conversation_id;
    let j = i; while (j < msgs.length && msgs[j]!.conversation_id === cid) j++;
    const conv = msgs.slice(i, j); i = j;
    const hs = handoffs.filter((h) => h.conversation_id === cid).map((h) => new Date(h.at).getTime());
    const firstHandoff = hs.length ? hs[0]! : Infinity;
    const rsDesc = resets.filter((x) => x.conversation_id === cid).map((x) => new Date(x.at).getTime()).sort((a, b) => b - a);
    let waitStart: number | null = null;
    let lastAgentAt = -Infinity;
    const seen = new Set<string>();
    for (const m of conv) {
      const t = new Date(m.at).getTime();
      if (m.role === 'customer') { if (waitStart == null) waitStart = t; continue; }
      if (m.role === 'bot') { if (t < firstHandoff) waitStart = null; continue; }
      // agent reply
      const r = rowFor(m.author);
      // Owner FRT: the earliest handoff since the last agent message → this one.
      const frtFirst = hs.find((h) => h > lastAgentAt && h <= t + 999);
      const frtReset = rsDesc.find((x) => x > lastAgentAt && x <= t + 999);
      const frtStart = frtFirst != null && frtReset != null ? Math.max(frtFirst, frtReset) : frtFirst;
      lastAgentAt = t;
      if (inRange(t) && frtStart != null && (t - frtStart) / 1000 < SIX_H) {
        const v = Math.max(0, Math.floor(t / 1000) - Math.floor(frtStart / 1000)); // whole clock seconds (TKT-0660)
        r.fh.push(v); if (v > frtTargetSec) r.frtOver++;
      }
      if (inRange(t)) {
        r.messages++; r.convs.add(cid);
        if (waitStart != null && waitStart >= firstHandoff - 1000 && (t - waitStart) / 1000 < SIX_H) r.rs.push((t - waitStart) / 1000);
        if (!seen.has(r.key)) {
          const handoffAnchor = Math.max(-Infinity, ...hs.filter((h) => h <= t));
          // Their own assignment counts as the start only if it came BEFORE the reply —
          // replying to an unassigned chat assigns it in the same instant
          // (claimConversationForAgent), and then the member's wait ran from the handoff.
          const own = r.agentId != null ? assigns.filter((x) => x.agent_id === r.agentId && x.conversation_id === cid && new Date(x.start_at).getTime() <= t - 5000).map((x) => new Date(x.start_at).getTime()) : [];
          const anchor = Math.max(handoffAnchor, ...own);
          if (Number.isFinite(anchor) && (t - anchor) / 1000 < SIX_H) r.fr.push(Math.max(0, (t - anchor) / 1000));
        }
      }
      seen.add(r.key);
      waitStart = null;
    }
  }
  const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((p, q) => p + q, 0) / xs.length) : null);
  // Status time per agent (accepting / not accepting) clipped to the range.
  // …and, since TKT-0764, the reason of each "not accepting" stretch.
  const statusRows = (await conn.query<{ agent_id: number; status: string; at: Date; reason: string | null }>(
    `SELECT agent_id, status, at, reason FROM (
       SELECT DISTINCT ON (agent_id) agent_id, status, at, reason FROM agent_status_log WHERE at < $1 ORDER BY agent_id, at DESC) b
     UNION ALL SELECT agent_id, status, at, reason FROM agent_status_log WHERE at >= $1 AND at < $2
     ORDER BY agent_id, at`, [sIso, new Date(e).toISOString()],
  )).rows;
  let conc: Map<number, number> | null = null;
  if (daysBetween(from, to) <= 31) {
    const c = await concurrency(market, from, to);
    conc = new Map(c.agents.map((x) => [x.agentId, x.peak]));
  }
  for (const r of rows.values()) {
    r.chatsHandled = r.convs.size;
    r.firstResponseSec = avg(r.fr); r.firstResponseN = r.fr.length;
    r.avgResponseSec = avg(r.rs); r.responseN = r.rs.length;
    r.frtSec = avg(r.fh); r.frtN = r.fh.length;
    const cs = csat.filter((x) => r.convs.has(x.id));
    r.csatN = cs.length; r.csatAvg = cs.length ? Math.round((cs.reduce((p, q) => p + q.csat_score, 0) / cs.length) * 10) / 10 : null;
    if (r.agentId != null) {
      r.chatsAssigned = new Set(assigns.filter((x) => x.agent_id === r.agentId && inRange(new Date(x.start_at).getTime())).map((x) => x.conversation_id)).size;
      r.missed = missed.find((x) => x.agent_id === r.agentId)?.n ?? 0;
      const st = statusRows.filter((x) => x.agent_id === r.agentId);
      for (let k = 0; k < st.length; k++) {
        const a0 = Math.max(new Date(st[k]!.at).getTime(), s); const a1 = k + 1 < st.length ? new Date(st[k + 1]!.at).getTime() : e;
        if (a1 <= a0) continue;
        const sec = Math.round((a1 - a0) / 1000);
        if (st[k]!.status === 'accepting') r.acceptingSec += sec;
        else if (st[k]!.status === 'not_accepting') {
          r.notAcceptingSec += sec;
          // Per reason (TKT-0764); before it existed, or set by the system (login / missed chat) → "other".
          const why = st[k]!.reason;
          if (why === 'personal_break') r.personalBreakSec += sec;
          else if (why === 'scheduled_break') r.scheduledBreakSec += sec;
          else if (why === 'meeting') r.meetingSec += sec;
          else r.otherNotAcceptingSec += sec;
        } else if (st[k]!.status === 'off_duty') r.offDutySec += sec;
      }
      r.peakConcurrent = conc?.get(r.agentId) ?? null;
    }
  }
  const out = [...rows.values()].map(({ convs: _c, fr: _f, rs: _r, fh: _h, ...x }) => x)
    .sort((p, q) => q.chatsHandled - p.chatsHandled || q.messages - p.messages || p.name.localeCompare(q.name));
  const allFr = [...rows.values()].flatMap((r) => r.fr); const allRs = [...rows.values()].flatMap((r) => r.rs);
  const allFh = [...rows.values()].flatMap((r) => r.fh);
  const csAll = csat.filter((x) => convIds.includes(x.id));
  const team = {
    chatsHandled: convIds.filter((id) => msgs.some((m) => m.conversation_id === id && m.role === 'agent' && inRange(new Date(m.at).getTime()))).length,
    chatsAssigned: new Set(assigns.filter((x) => inRange(new Date(x.start_at).getTime())).map((x) => x.conversation_id)).size,
    messages: out.reduce((p, r) => p + r.messages, 0),
    firstResponseSec: avg(allFr), firstResponseN: allFr.length, avgResponseSec: avg(allRs), responseN: allRs.length,
    frtSec: avg(allFh), frtN: allFh.length, frtOver: out.reduce((p, r) => p + r.frtOver, 0),
    missed: out.reduce((p, r) => p + r.missed, 0),
    csatAvg: csAll.length ? Math.round((csAll.reduce((p, q) => p + q.csat_score, 0) / csAll.length) * 10) / 10 : null, csatN: csAll.length,
    acceptingSec: out.reduce((p, r) => p + r.acceptingSec, 0), notAcceptingSec: out.reduce((p, r) => p + r.notAcceptingSec, 0),
    personalBreakSec: out.reduce((p, r) => p + r.personalBreakSec, 0), scheduledBreakSec: out.reduce((p, r) => p + r.scheduledBreakSec, 0),
    meetingSec: out.reduce((p, r) => p + r.meetingSec, 0), otherNotAcceptingSec: out.reduce((p, r) => p + r.otherNotAcceptingSec, 0),
    offDutySec: out.reduce((p, r) => p + r.offDutySec, 0),
  };
  const [sl, ml] = await Promise.all([logFrom('agent_status_log'), logFrom('agent_missed_log')]);
  if (onlyAgentId != null) {
    const own = rows.get(`a${onlyAgentId}`);
    const { key, agentId, name, login, cap, peakConcurrent, convs, fr, rs, fh, ...totals } = own ?? blank('', null, '', null, null);
    return { from, to, frtTargetSec, rows: out.filter((agent) => agent.agentId === onlyAgentId), team: totals, statusLogFrom: null, missedLogFrom: null };
  }
  return { from, to, frtTargetSec, rows: out, team, statusLogFrom: sl ? new Date(sl).toISOString() : null, missedLogFrom: ml ? new Date(ml).toISOString() : null };
}


// ─── My response times (ReqAI TKT-0913, owner/requester 2026-11-07) ─────────
// A CS / Senior agent sees ONLY their own numbers — FRT, chat response time,
// missed chats — and the chats behind each breach, so they are reminded of a
// violation themselves. No team average or other agents (requester: "to avoid
// comparison to each other"). Same calculations as the Leader reports.
export interface MyResponseTimes {
  from: string; to: string; agentName: string; frtTargetSec: number; slowOverSec: number;
  chatsHandled: number; firstResponseSec: number | null; avgResponseSec: number | null;
  frtBreaches: number; missed: number; slowReplies: number;
  frtChats: HourChat[]; missedChats: HourChat[]; slowChats: SlowChat[];
}
export async function myResponseTimes(market: string, agent: { id: number; name: string }, from: string, to: string, slowOverSec = 10): Promise<MyResponseTimes> {
  const [perf, frt, missed, slow] = await Promise.all([
    agentPerformance(market, from, to),
    hourChatList(market, from, to, null, 'frt', agent.name),
    hourChatList(market, from, to, null, 'missed', agent.name),
    slowResponseChats(market, from, to, 'agent', slowOverSec, agent.name),
  ]);
  const row = perf.rows.find((r) => r.agentId === agent.id);
  const mySlow = slow.chats;
  return {
    from, to, agentName: agent.name, frtTargetSec: perf.frtTargetSec, slowOverSec,
    chatsHandled: row?.chatsHandled ?? 0, firstResponseSec: row?.firstResponseSec ?? null, avgResponseSec: row?.avgResponseSec ?? null,
    frtBreaches: frt.chats.length, missed: missed.chats.length, slowReplies: mySlow.reduce((a, c) => a + c.slowReplies, 0),
    frtChats: frt.chats.slice(0, 200), missedChats: missed.chats.slice(0, 200), slowChats: mySlow.slice(0, 200),
  };
}

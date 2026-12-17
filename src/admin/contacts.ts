// Search + CRM username + Contact List (owner request 2026-10-02).
import { db } from '../db/pool.js';
import { reportTz } from '../lib/report-tz.js';

/** SQL condition: conversation c matches search text $n (username, chat id, customer id, message text). */
export function searchSql(param: string): string {
  return `(
    c.member_username ILIKE ${param} OR c.stated_username ILIKE ${param} OR c.customer_id ILIKE ${param}
    OR c.livechat_chat_id ILIKE ${param} OR c.id::text = trim(both '%' from ${param})
    -- Pre-chat form name / email / account no. (JavaFX UAT QA-ADM-007: part of a name or email found nothing)
    OR c.visitor_info->>'name' ILIKE ${param} OR c.visitor_info->>'email' ILIKE ${param} OR c.visitor_info->>'accountNo' ILIKE ${param}
    OR EXISTS (SELECT 1 FROM messages sm WHERE sm.conversation_id = c.id AND sm.text ILIKE ${param})
    OR EXISTS (SELECT 1 FROM wd_tickets wt WHERE wt.conversation_id = c.id AND wt.ticket_ref ILIKE ${param})
  )`;
}
export const likeParam = (q: string): string => `%${q.trim().replace(/[\\%_]/g, (m) => '\\' + m)}%`;

export async function setMemberUsername(market: string, conversationId: number, username: string | null): Promise<boolean> {
  const v = username?.trim() || null;
  const r = await (await db()).query(
    `UPDATE conversations c SET member_username = $3 FROM markets m WHERE c.id = $1 AND m.id = c.market_id AND m.code = $2`,
    [conversationId, market.toUpperCase(), v],
  );
  return (r.rowCount ?? 0) > 0;
}

/** Name / Email / Account no. corrected by CS on a chat (JAVA QA ADMWA-026); an empty value clears the field. */
export async function setVisitorDetails(market: string, conversationId: number, d: { name: string; email: string; accountNo: string }): Promise<boolean> {
  const r = await (await db()).query(
    `UPDATE conversations c SET visitor_info = (COALESCE(c.visitor_info, '{}'::jsonb) - ARRAY['name','email','accountNo']) || $3::jsonb
       FROM markets m WHERE c.id = $1 AND m.id = c.market_id AND m.code = $2`,
    [conversationId, market.toUpperCase(), JSON.stringify(Object.fromEntries(Object.entries(d).filter(([, v]) => v)))]);
  return (r.rowCount ?? 0) > 0;
}

export interface ContactRow { username: string; brands: string[]; chats: number; lastAt: string; lastConversationId: number; recorded: boolean }

/** One row per member username (CS-recorded, else the one the customer stated). */
export async function listContacts(market: string, q?: string, limit = 200): Promise<ContactRow[]> {
  const params: unknown[] = [market.toUpperCase()];
  let where = '';
  if (q?.trim()) { params.push(likeParam(q)); where = `AND COALESCE(c.member_username, c.stated_username) ILIKE $2`; }
  const { rows } = await (await db()).query<{ username: string; brands: string[] | null; chats: number; last_at: string; last_id: number; recorded: boolean }>(
    `SELECT lower(COALESCE(c.member_username, c.stated_username)) AS username,
            array_remove(array_agg(DISTINCT COALESCE(b.name, NULLIF(split_part(c.livechat_chat_id, ':', 3), ''))), NULL) AS brands,
            count(*)::int AS chats,
            to_char(max(c.created_at), 'YYYY-MM-DD"T"HH24:MI:SSZ') AS last_at,
            (array_agg(c.id ORDER BY c.created_at DESC))[1] AS last_id,
            bool_or(c.member_username IS NOT NULL) AS recorded
       FROM conversations c JOIN markets m ON m.id = c.market_id
       LEFT JOIN brands b ON b.id = c.brand_id
      WHERE m.code = $1 AND COALESCE(c.member_username, c.stated_username) IS NOT NULL ${where}
      GROUP BY 1 ORDER BY max(c.created_at) DESC LIMIT ${Math.min(Math.max(limit, 1), 500)}`,
    params,
  );
  return rows.map((r) => ({ username: r.username, brands: r.brands ?? [], chats: r.chats, lastAt: r.last_at, lastConversationId: r.last_id, recorded: r.recorded }));
}

export interface ContactChat { conversationId: number; brand: string | null; channel: string; startedAt: string; closed: boolean; lastText: string | null; agentName: string | null }

/** Every chat of one member username, newest first. */
export async function contactChats(market: string, username: string): Promise<ContactChat[]> {
  const { rows } = await (await db()).query<{ id: number; brand: string | null; channel: string; started_at: string; state: string; last_text: string | null; agent_name: string | null }>(
    `SELECT c.id, COALESCE(b.name, NULLIF(split_part(c.livechat_chat_id, ':', 3), '')) brand,
            CASE WHEN c.livechat_chat_id LIKE '__sandbox__:%' THEN 'web chat' ELSE COALESCE(c.channel, 'livechat') END channel,
            to_char(c.created_at, 'YYYY-MM-DD"T"HH24:MI:SSZ') started_at, c.state,
            (SELECT m2.text FROM messages m2 WHERE m2.conversation_id = c.id ORDER BY m2.id DESC LIMIT 1) last_text,
            ta.name agent_name
       FROM conversations c JOIN markets m ON m.id = c.market_id
       LEFT JOIN brands b ON b.id = c.brand_id
       LEFT JOIN team_agents ta ON ta.id = c.assigned_agent_id
      WHERE m.code = $1 AND lower(COALESCE(c.member_username, c.stated_username)) = lower($2)
      ORDER BY c.created_at DESC LIMIT 200`,
    [market.toUpperCase(), username],
  );
  return rows.map((r) => ({ conversationId: r.id, brand: r.brand, channel: r.channel, startedAt: r.started_at, closed: r.state === 'closed', lastText: r.last_text, agentName: r.agent_name }));
}

// Reports → Chats with a date range and a keyword search.
export interface ChatsReport {
  from: string; to: string; q: string;
  totals: { chats: number; inbound: number; autoSent: number; escalated: number; riskEscalated: number; deflectionPct: number; escalationPct: number };
  volume: Array<{ t: string; inbound: number; autoSent: number }>;
  chats: Array<{ conversationId: number; username: string | null; brand: string | null; startedAt: string; escalated: boolean; lastText: string | null }>;
}
export async function chatsReport(market: string, from: string, to: string, q = ''): Promise<ChatsReport> {
  const conn = await db();
  const tz = reportTz();
  const params: unknown[] = [market.toUpperCase(), from, to, tz];
  const searchClause = q.trim() ? (params.push(likeParam(q)), `AND ${searchSql('$5')}`) : '';
  const base = `
    WITH bounds AS (SELECT ($2::date)::timestamp AT TIME ZONE $4 AS s, ($3::date + 1)::timestamp AT TIME ZONE $4 AS e),
    convs AS (
      SELECT DISTINCT c.id FROM conversations c JOIN markets mk ON mk.id = c.market_id
        JOIN messages m ON m.conversation_id = c.id AND m.role = 'customer', bounds
       WHERE mk.code = $1 AND m.created_at >= bounds.s AND m.created_at < bounds.e ${searchClause}
    )`;
  const t = (await conn.query<{ chats: number; inbound: number; auto_sent: number; escalated: number; risk: number }>(
    `${base}
     SELECT (SELECT count(*)::int FROM convs) chats,
            (SELECT count(*)::int FROM messages m, bounds WHERE m.conversation_id IN (SELECT id FROM convs) AND m.role='customer' AND m.created_at >= bounds.s AND m.created_at < bounds.e) inbound,
            (SELECT count(*)::int FROM messages m, bounds WHERE m.conversation_id IN (SELECT id FROM convs) AND m.role='bot' AND m.auto_sent AND m.created_at >= bounds.s AND m.created_at < bounds.e) auto_sent,
            (SELECT count(DISTINCT h.conversation_id)::int FROM handoff_audit h WHERE h.conversation_id IN (SELECT id FROM convs)) escalated,
            (SELECT count(DISTINCT h.conversation_id)::int FROM handoff_audit h WHERE h.conversation_id IN (SELECT id FROM convs) AND h.risk_category IS NOT NULL) risk`, params,
  )).rows[0]!;
  const days = (new Date(to).getTime() - new Date(from).getTime()) / 86_400_000;
  const unit = days <= 1 ? 'hour' : 'day';
  const volume = (await conn.query<{ t: string; inbound: number; auto_sent: number }>(
    `${base}
     SELECT to_char(date_trunc('${unit}', m.created_at AT TIME ZONE $4), 'YYYY-MM-DD"T"HH24:MI') t,
            count(*) FILTER (WHERE m.role='customer')::int inbound,
            count(*) FILTER (WHERE m.role='bot' AND m.auto_sent)::int auto_sent
       FROM messages m, bounds
      WHERE m.conversation_id IN (SELECT id FROM convs) AND m.created_at >= bounds.s AND m.created_at < bounds.e
      GROUP BY 1 ORDER BY 1`, params,
  )).rows;
  const chats = (await conn.query<{ id: number; username: string | null; brand: string | null; started_at: string; escalated: boolean; last_text: string | null }>(
    `${base}
     SELECT c.id, COALESCE(c.member_username, c.stated_username) username,
            COALESCE(b.name, NULLIF(split_part(c.livechat_chat_id, ':', 3), '')) brand,
            to_char(c.created_at, 'YYYY-MM-DD"T"HH24:MI:SSZ') started_at,
            EXISTS (SELECT 1 FROM handoff_audit h WHERE h.conversation_id = c.id) escalated,
            (SELECT m2.text FROM messages m2 WHERE m2.conversation_id = c.id ORDER BY m2.id DESC LIMIT 1) last_text
       FROM conversations c LEFT JOIN brands b ON b.id = c.brand_id
      WHERE c.id IN (SELECT id FROM convs) ORDER BY c.created_at DESC LIMIT 200`, params,
  )).rows;
  const pct = (n: number) => (t.chats ? Math.round((n / t.chats) * 1000) / 10 : 0);
  return {
    from, to, q,
    totals: { chats: t.chats, inbound: t.inbound, autoSent: t.auto_sent, escalated: t.escalated, riskEscalated: t.risk, deflectionPct: pct(t.chats - t.escalated), escalationPct: pct(t.escalated) },
    volume: volume.map((v) => ({ t: v.t, inbound: v.inbound, autoSent: v.auto_sent })),
    chats: chats.map((c) => ({ conversationId: c.id, username: c.username, brand: c.brand, startedAt: c.started_at, escalated: c.escalated, lastText: c.last_text })),
  };
}

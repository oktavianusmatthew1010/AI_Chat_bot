// LINE Chat menu (owner 2026-11-13, staging): every LINE user of the market's
// Official Accounts in one list — LINE name + picture, brand, their latest
// chat (status, agent, last message) — so nobody who used LINE is missed,
// including people who only added the OA as a friend. Shown only for markets
// with LINE set up (today THB).
import { db } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import type { LineBotClient } from '../connectors/line/client.js';

const PROFILE_TTL_MS = 24 * 3600_000;

/**
 * Records a LINE user seen by the webhook (message / postback / follow /
 * unfollow) and refreshes their LINE profile at most once a day. Never throws;
 * the webhook calls it without await so LINE still gets a fast 200.
 */
export async function noteLineContact(o: { chatKey: string; marketId: number; companyId: number | null; userId: string; event: string; client: Pick<LineBotClient, 'profile'> }): Promise<void> {
  try {
    const conn = await db();
    const following = o.event !== 'unfollow';
    const r = (await conn.query<{ profile_at: Date | null }>(
      `INSERT INTO line_contacts (chat_key, market_id, company_id, line_user_id, following, last_event)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (chat_key) DO UPDATE SET last_seen_at = NOW(), last_event = EXCLUDED.last_event,
         following = CASE WHEN EXCLUDED.last_event = 'unfollow' THEN FALSE WHEN EXCLUDED.last_event = 'follow' THEN TRUE ELSE line_contacts.following END
       RETURNING profile_at`, [o.chatKey, o.marketId, o.companyId, o.userId, following, o.event])).rows[0];
    if (!following || (r?.profile_at && Date.now() - new Date(r.profile_at).getTime() < PROFILE_TTL_MS)) return;
    const p = await o.client.profile(o.userId);
    if (!p) return;
    await conn.query(
      `UPDATE line_contacts SET display_name = COALESCE($2, display_name), picture_url = COALESCE($3, picture_url), profile_at = NOW() WHERE chat_key = $1`,
      [o.chatKey, p.displayName, p.pictureUrl]);
  } catch (err) {
    logger.warn({ err: String(err) }, 'line: recording the contact failed');
  }
}

/** Whether the LINE Chat menu applies to this market (a brand with LINE set up, or LINE users on file). */
export async function marketHasLine(market: string): Promise<boolean> {
  const r = (await (await db()).query<{ ok: boolean }>(
    `SELECT (EXISTS (SELECT 1 FROM companies c WHERE c.market_id = m.id AND (c.line_enabled OR c.line_channel_token IS NOT NULL))
          OR m.line_enabled OR m.line_channel_token IS NOT NULL
          OR EXISTS (SELECT 1 FROM line_contacts l WHERE l.market_id = m.id)) AS ok
       FROM markets m WHERE upper(m.code) = upper($1)`, [market])).rows[0];
  return !!r?.ok;
}

export type LineChatStatus = 'ai' | 'waiting' | 'agent' | 'closed' | 'none';
export interface LineChatRow {
  chatKey: string;
  name: string;
  pictureUrl: string | null;
  brand: string | null;
  following: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
  conversationId: number | null;
  chats: number;
  /** ai = the AI is handling; waiting = handed off, no agent yet; agent = with an agent; closed; none = never wrote (friend only). */
  status: LineChatStatus;
  agentName: string | null;
  username: string | null;
  lastText: string | null;
  lastAt: string | null;
  lastRole: string | null;
}

const STATUS_SQL = `CASE WHEN lc.id IS NULL THEN 'none'
                         WHEN lc.state = 'closed' OR lc.archived_at IS NOT NULL THEN 'closed'
                         WHEN lc.assigned_agent_id IS NOT NULL THEN 'agent'
                         WHEN EXISTS (SELECT 1 FROM handoff_audit h WHERE h.conversation_id = lc.id) THEN 'waiting'
                         ELSE 'ai' END`;

export async function listLineChats(market: string, f: { q?: string; company?: string; status?: string; agentId?: number | null; limit?: number }): Promise<{ rows: LineChatRow[]; total: number; companies: string[] } | null> {
  const conn = await db();
  const m = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE upper(code) = upper($1)', [market])).rows[0];
  if (!m) return null;
  const params: unknown[] = [m.id];
  const where: string[] = ['l.market_id = $1'];
  const q = (f.q ?? '').trim().slice(0, 100);
  if (q) {
    params.push(`%${q.replace(/[\\%_]/g, (x) => `\\${x}`)}%`);
    const like = params.length;
    params.push(q.replace(/^#/, ''));
    const exact = params.length;
    where.push(`(l.display_name ILIKE $${like} OR l.line_user_id ILIKE $${like} OR lc.member_username ILIKE $${like} OR lc.stated_username ILIKE $${like} OR lc.id::text = $${exact})`);
  }
  if (f.company) { params.push(f.company); where.push(`lower(co.name) = lower($${params.length})`); }
  if (f.agentId) { params.push(f.agentId); where.push(`lc.assigned_agent_id = $${params.length}`); }
  if (f.status && ['ai', 'waiting', 'agent', 'closed', 'none'].includes(f.status)) { params.push(f.status); where.push(`(${STATUS_SQL}) = $${params.length}`); }
  const limit = Math.min(Math.max(f.limit ?? 200, 1), 500);
  const rows = (await conn.query<{ chat_key: string; name: string; picture_url: string | null; brand: string | null; following: boolean; first_seen: string; last_seen: string; conv_id: number | null; chats: string; status: LineChatStatus; agent_name: string | null; username: string | null; last_text: string | null; last_role: string | null; last_at: string | null; total: string }>(`
    SELECT l.chat_key, COALESCE(l.display_name, lc.member_username, lc.stated_username, 'LINE user ' || right(l.line_user_id, 6)) AS name,
           l.picture_url, co.name AS brand, l.following,
           to_char(l.first_seen_at, 'YYYY-MM-DD"T"HH24:MI:SSZ') AS first_seen,
           to_char(GREATEST(l.last_seen_at, COALESCE(lm.created_at, l.last_seen_at)), 'YYYY-MM-DD"T"HH24:MI:SSZ') AS last_seen,
           lc.id AS conv_id, (SELECT count(*) FROM conversations x WHERE x.livechat_chat_id = l.chat_key) AS chats,
           ${STATUS_SQL} AS status, ta.name AS agent_name, lc.member_username AS username,
           lm.text AS last_text, lm.role AS last_role, to_char(lm.created_at, 'YYYY-MM-DD"T"HH24:MI:SSZ') AS last_at,
           count(*) OVER () AS total
      FROM line_contacts l
      LEFT JOIN companies co ON co.id = l.company_id
      LEFT JOIN LATERAL (SELECT c.* FROM conversations c WHERE c.livechat_chat_id = l.chat_key ORDER BY c.id DESC LIMIT 1) lc ON TRUE
      LEFT JOIN team_agents ta ON ta.id = lc.assigned_agent_id
      LEFT JOIN LATERAL (SELECT mm.text, mm.role, mm.created_at FROM messages mm
                          WHERE mm.conversation_id = lc.id AND mm.role IN ('customer', 'bot', 'agent') ORDER BY mm.id DESC LIMIT 1) lm ON TRUE
     WHERE ${where.join(' AND ')}
     ORDER BY GREATEST(l.last_seen_at, COALESCE(lm.created_at, l.last_seen_at)) DESC
     LIMIT ${limit}`, params)).rows;
  const companies = (await conn.query<{ name: string }>(
    `SELECT DISTINCT co.name FROM line_contacts l JOIN companies co ON co.id = l.company_id WHERE l.market_id = $1 ORDER BY 1`, [m.id])).rows.map((r) => r.name);
  return {
    total: Number(rows[0]?.total ?? 0),
    companies,
    rows: rows.map((r) => ({
      chatKey: r.chat_key, name: r.name, pictureUrl: r.picture_url, brand: r.brand, following: r.following,
      firstSeenAt: r.first_seen, lastSeenAt: r.last_seen, conversationId: r.conv_id, chats: Number(r.chats), status: r.status,
      agentName: r.agent_name, username: r.username, lastText: r.last_text?.slice(0, 160) ?? null, lastAt: r.last_at, lastRole: r.last_role,
    })),
  };
}

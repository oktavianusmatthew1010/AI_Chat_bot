// Supervise + internal notes (owner request 2026-10-01). See migration 053:
// notes are kept out of `messages` so neither the customer nor the AI can
// ever see one.
import { db } from '../db/pool.js';

export interface ConversationNote { id: number; authorName: string; text: string; whenIso: string }

/** Display name for a login: its linked agent profile's name, else the login. */
async function displayName(userId: number, username: string): Promise<string> {
  const r = (await (await db()).query<{ name: string }>('SELECT name FROM team_agents WHERE admin_user_id=$1 LIMIT 1', [userId])).rows[0];
  return r?.name ?? username;
}

export async function startSupervise(conversationId: number, userId: number, username: string): Promise<void> {
  await (await db()).query(
    `INSERT INTO conversation_supervisors (conversation_id, admin_user_id, username) VALUES ($1, $2, $3)
     ON CONFLICT (conversation_id, admin_user_id) DO NOTHING`,
    [conversationId, userId, await displayName(userId, username)],
  );
}

export async function stopSupervise(conversationId: number, userId: number): Promise<void> {
  await (await db()).query('DELETE FROM conversation_supervisors WHERE conversation_id=$1 AND admin_user_id=$2', [conversationId, userId]);
}

export async function isSupervising(conversationId: number, userId: number): Promise<boolean> {
  // rows, not rowCount: pglite (tests) reports rowCount 0 for a SELECT.
  return (await (await db()).query('SELECT 1 FROM conversation_supervisors WHERE conversation_id=$1 AND admin_user_id=$2', [conversationId, userId])).rows.length > 0;
}

export async function supervisorsOf(conversationId: number): Promise<Array<{ userId: number; name: string }>> {
  return (await (await db()).query<{ admin_user_id: number; username: string }>(
    'SELECT admin_user_id, username FROM conversation_supervisors WHERE conversation_id=$1 ORDER BY started_at', [conversationId],
  )).rows.map((r) => ({ userId: r.admin_user_id, name: r.username }));
}

export async function addNote(conversationId: number, userId: number, username: string, text: string): Promise<ConversationNote> {
  const r = (await (await db()).query<{ id: number; author_name: string; text: string; created_at: string }>(
    `INSERT INTO conversation_notes (conversation_id, author_user_id, author_name, text) VALUES ($1, $2, $3, $4)
     RETURNING id, author_name, text, to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MSZ') created_at`,
    [conversationId, userId, await displayName(userId, username), text],
  )).rows[0]!;
  return { id: r.id, authorName: r.author_name, text: r.text, whenIso: r.created_at };
}

export async function notesOf(conversationId: number): Promise<ConversationNote[]> {
  return (await (await db()).query<{ id: number; author_name: string; text: string; created_at: string }>(
    `SELECT id, author_name, text, to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MSZ') created_at
       FROM conversation_notes WHERE conversation_id=$1 ORDER BY created_at, id`, [conversationId],
  )).rows.map((r) => ({ id: r.id, authorName: r.author_name, text: r.text, whenIso: r.created_at }));
}

/** May this AGENT supervise the chat? Only an open chat handled by a teammate (same team group). */
export async function agentMaySupervise(adminUserId: number, market: string, conversationId: number): Promise<boolean> {
  const r = (await (await db()).query(
    `SELECT 1 FROM conversations c
       JOIN markets m ON m.id = c.market_id
       JOIN team_agents handler ON handler.id = c.assigned_agent_id
       JOIN team_agents viewer ON viewer.admin_user_id = $3 AND viewer.market_id = m.id
      WHERE c.id = $1 AND m.code = $2 AND c.state = 'open'
        AND handler.id <> viewer.id
        AND EXISTS (SELECT 1 FROM team_agent_groups x JOIN team_agent_groups y ON y.group_id = x.group_id WHERE x.agent_id = handler.id AND y.agent_id = viewer.id)`,
    [conversationId, market.toUpperCase(), adminUserId],
  )).rows.length;
  return r > 0;
}

/** May this login TAKE OVER the chat? Owner/manager: any open chat a human
 *  is handling. Agent: one they supervise or may supervise (a teammate's). */
// The agent who MISSED this chat (it was reassigned after the reply window)
// can't take it back either — same rule as reply / "Take this chat"
// (missedAndReassigned, 10-26). Owner 2026-10-29, #56169: the missed agent's
// greeting went out under their name after the chat had moved; on staging the
// missed agent could still press "Take over" and reply again. Guard context:
// protects the reassigned agent's chat. False trigger: a team leader who missed
// a chat as an agent can't take it over either — an owner / manager can, or
// hand it over to them.
export async function mayTakeOver(role: string, userId: number, market: string, conversationId: number): Promise<boolean> {
  if (role === 'owner' || role === 'manager') return true;
  if (role !== 'agent') return false;
  const me = (await (await db()).query<{ id: number }>(
    'SELECT ta.id FROM team_agents ta JOIN markets m ON m.id = ta.market_id WHERE ta.admin_user_id = $1 AND m.code = $2 LIMIT 1', [userId, market])).rows[0];
  if (me) {
    const { missedAndReassigned } = await import('./team.js');
    if ((await missedAndReassigned(me.id, conversationId)) != null) return false;
  }
  return (await isSupervising(conversationId, userId)) || (await agentMaySupervise(userId, market, conversationId))
    || (await agentMayTakeAiChat(userId, market, conversationId));
}

/**
 * JavaFX QA ADM-033 (2026-12-08): a chat the AI is still handling had no
 * "Take over" — only "+ Lead" / "End Chat". An agent may take over an open,
 * AI-handled chat (no agent on it) of a brand their team owns; a brand with no
 * team set is open to every agent of the market (same as the queue).
 */
export async function agentMayTakeAiChat(adminUserId: number, market: string, conversationId: number): Promise<boolean> {
  return (await (await db()).query(
    `SELECT 1 FROM conversations c
       JOIN markets m ON m.id = c.market_id
       JOIN team_agents viewer ON viewer.admin_user_id = $3 AND viewer.market_id = m.id
       LEFT JOIN brands b ON b.id = c.brand_id
      WHERE c.id = $1 AND m.code = $2 AND c.state = 'open' AND c.assigned_agent_id IS NULL
        AND (b.assigned_team_group_id IS NULL
             OR EXISTS (SELECT 1 FROM team_agent_groups g WHERE g.agent_id = viewer.id AND g.group_id = b.assigned_team_group_id))`,
    [conversationId, market.toUpperCase(), adminUserId],
  )).rows.length > 0;
}

// Take over (owner request 2026-10-01). The taker becomes the handler (their
// agent profile, if they have one; else the chat is held for them outside
// the queue). The customer-facing agent name is pinned to the agent who had
// the chat first, so the customer never sees a name change.
// Which agent name the customer sees after a take-over / hand-over.
//   'first'   (default, owner 2026-10-01): pinned to the agent who had the chat
//             first, so the customer never sees a name change.
//   'current' (JavaFX QA ADM-017, 2026-12-08): the agent handling it now
//             ("CS Java" → "CS Java 2" after a hand-over).
// Per market: config customer_agent_name_mode (Settings).
export async function nameFollowsHandler(conversationId: number): Promise<boolean> {
  const code = (await (await db()).query<{ code: string }>('SELECT m.code FROM conversations c JOIN markets m ON m.id = c.market_id WHERE c.id = $1', [conversationId])).rows[0]?.code;
  if (!code) return false;
  const { getConfig } = await import('../config/store.js');
  return (await getConfig<string>(code, 'customer_agent_name_mode')) === 'current';
}

// GUARD (rule 4c) — one take-over at a time (QA 2026-12-08: "pembatasan take
// over satu chat oleh dua CS bersamaan belum berjalan"). Two CS pressing
// "Take over" on the same chat both succeeded; the last write silently won
// and the first CS believed they held the chat.
//   Protects: two agents answering one customer at once.
//   Rule: a chat someone ELSE has taken over (still current: taken over after
//   its last handoff, AI paused — the Traffic page's rule) is refused with
//   their name; the write itself is compare-and-set on taken_over_at, so of
//   two simultaneous clicks exactly one wins.
//   False trigger: the earlier taker has walked away from the chat. Bypass:
//   an owner / manager confirms and passes force (or hands it over).
export type TakeOverResult =
  | { previous: string | null; taker: string; previousAgentId: number | null }
  | { alreadyTakenBy: string };
export async function takeOver(conversationId: number, userId: number, username: string, force = false): Promise<TakeOverResult | null> {
  const conn = await db();
  const cur = (await conn.query<{ assigned_agent_id: number | null; prev_name: string | null; state: string; taken_over_by: string | null; taken_over_at: string | null; active: boolean }>(
    `SELECT c.assigned_agent_id, c.state, c.taken_over_by, c.taken_over_at::text taken_over_at, -- text: keeps the microseconds a JS Date drops (compare-and-set below)
            (c.taken_over_by IS NOT NULL AND c.ai_paused
              AND c.taken_over_at >= COALESCE((SELECT MAX(h.created_at) FROM handoff_audit h WHERE h.conversation_id = c.id), c.created_at)) active,
            COALESCE(c.customer_agent_name, ta.name,
              (SELECT COALESCE((SELECT x.name FROM admin_users u JOIN team_agents x ON x.admin_user_id=u.id WHERE u.username=m.author_name LIMIT 1), m.author_name)
                 FROM messages m WHERE m.conversation_id=c.id AND m.role='agent' AND m.author_name IS NOT NULL ORDER BY m.id LIMIT 1)) prev_name
       FROM conversations c LEFT JOIN team_agents ta ON ta.id=c.assigned_agent_id WHERE c.id=$1`, [conversationId],
  )).rows[0];
  if (!cur || cur.state !== 'open') return null;
  const me = (await conn.query<{ id: number; name: string }>('SELECT id, name FROM team_agents WHERE admin_user_id=$1 LIMIT 1', [userId])).rows[0];
  const taker = me?.name ?? username;
  if (cur.active && cur.taken_over_by && cur.taken_over_by !== taker && !force) return { alreadyTakenBy: cur.taken_over_by };
  const follow = await nameFollowsHandler(conversationId);
  const won = (await conn.query(
    `UPDATE conversations
        SET assigned_agent_id = $2, assigned_at = NULL, ai_paused = TRUE,
            customer_agent_name = CASE WHEN $6::boolean THEN $4 ELSE COALESCE(customer_agent_name, $3) END,
            taken_over_by = $4, taken_over_from = COALESCE($3, taken_over_from), taken_over_at = clock_timestamp()
      WHERE id = $1 AND state = 'open' AND taken_over_at IS NOT DISTINCT FROM $5::timestamptz`,
    [conversationId, me?.id ?? null, cur.prev_name, taker, cur.taken_over_at, follow],
  )).rowCount;
  if (!won) {
    // Someone else's take-over landed between our read and our write.
    const now = (await conn.query<{ by: string | null; state: string }>('SELECT taken_over_by by, state FROM conversations WHERE id=$1', [conversationId])).rows[0];
    if (!now || now.state !== 'open') return null;
    return { alreadyTakenBy: now.by ?? 'another agent' };
  }
  await conn.query('DELETE FROM conversation_supervisors WHERE conversation_id=$1 AND admin_user_id=$2', [conversationId, userId]);
  return { previous: cur.prev_name, taker, previousAgentId: cur.assigned_agent_id };
}

/** Agents a chat can be handed over to: everyone in the market except the
 *  current handler, brand team first, with status and load. */
export async function transferTargets(conversationId: number): Promise<Array<{ id: number; name: string; status: string; openChats: number; cap: number; sameTeam: boolean }>> {
  const { rows } = await (await db()).query<{ id: number; name: string; status: string; open_chats: number; cap: number; same_team: boolean }>(
    `SELECT a.id, a.name, a.status,
            (SELECT count(*)::int FROM conversations x WHERE x.assigned_agent_id=a.id AND x.state='open') open_chats,
            GREATEST(COALESCE(a.max_concurrent_chats, 3), 3) cap,
            COALESCE(b.assigned_team_group_id IN (SELECT tag.group_id FROM team_agent_groups tag WHERE tag.agent_id = a.id), false) same_team
       FROM conversations c
       JOIN team_agents a ON a.market_id = c.market_id
       JOIN markets mk ON mk.id = c.market_id
       LEFT JOIN brands b ON b.id = c.brand_id
      WHERE c.id = $1 AND (c.assigned_agent_id IS NULL OR a.id <> c.assigned_agent_id)
        AND a.status <> 'off_duty'
        AND (mk.code NOT IN ('JAVA', 'JAVAFX') OR a.status = 'accepting')
      ORDER BY same_team DESC, (a.status = 'accepting') DESC, a.name`, [conversationId],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, status: r.status, openChats: r.open_chats, cap: r.cap, sameTeam: r.same_team }));
}

// Hand a chat over to another agent (supervisor/manager). Same naming rule as
// a take-over: the customer keeps seeing the first agent's name.
// JavaFX QA ADM-046: handovers require an accepting agent on JAVA.
export async function handOver(conversationId: number, toAgentId: number): Promise<{ previous: string | null; to: string; chatId: string } | { unavailable: string } | null> {
  const conn = await db();
  const cur = (await conn.query<{ state: string; prev_name: string | null; chat: string; market_id: number; market_code: string }>(
    `SELECT c.state, c.livechat_chat_id chat, c.market_id, mk.code market_code, COALESCE(c.customer_agent_name, ta.name) prev_name
       FROM conversations c JOIN markets mk ON mk.id=c.market_id LEFT JOIN team_agents ta ON ta.id=c.assigned_agent_id WHERE c.id=$1`, [conversationId],
  )).rows[0];
  if (!cur || cur.state !== 'open') return null;
  const target = (await conn.query<{ id: number; name: string; status: string }>('SELECT id, name, status FROM team_agents WHERE id=$1 AND market_id=$2', [toAgentId, cur.market_id])).rows[0];
  if (!target) return null;
  const requiresAccepting = ['JAVA', 'JAVAFX'].includes(cur.market_code);
  if (target.status === 'off_duty' || (requiresAccepting && target.status !== 'accepting')) return { unavailable: target.name };
  const from = (await conn.query<{ name: string | null }>('SELECT ta.name FROM conversations c LEFT JOIN team_agents ta ON ta.id=c.assigned_agent_id WHERE c.id=$1', [conversationId])).rows[0]?.name ?? null;
  const { rowCount } = await conn.query(
    `UPDATE conversations
        SET assigned_agent_id = $2, assigned_at = NULL, ai_paused = TRUE,
            customer_agent_name = CASE WHEN $6::boolean THEN $4 ELSE COALESCE(customer_agent_name, $3) END,
            taken_over_by = $4, taken_over_from = COALESCE($5, taken_over_from), taken_over_at = NOW()
      WHERE id = $1 AND state = 'open' AND EXISTS (
        SELECT 1 FROM team_agents a WHERE a.id = $2 AND a.market_id = conversations.market_id
          AND a.status <> 'off_duty' AND (NOT $7::boolean OR a.status = 'accepting')
      )`,
    [conversationId, target.id, cur.prev_name, target.name, from, await nameFollowsHandler(conversationId), requiresAccepting],
  );
  if (!rowCount) return null;
  return { previous: from, to: target.name, chatId: cur.chat };
}

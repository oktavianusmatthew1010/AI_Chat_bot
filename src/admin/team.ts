// Team roster: local admin-side bookkeeping for CS agents and brand-based
// groups (Team > Agents / Groups pages). NOT synced with real LiveChat agent
// or group state — see migration 032_team_agents_groups.sql for why.
import { db } from '../db/pool.js';

export type AgentStatus = 'accepting' | 'not_accepting' | 'off_duty';
/** Why an agent is not accepting chats (ReqAI TKT-0764): chosen by the agent, or set by the system. */
export const AGENT_STATUS_REASONS = ['personal_break', 'scheduled_break', 'meeting'] as const;
export type AgentStatusReason = (typeof AGENT_STATUS_REASONS)[number] | 'missed_chat' | 'logged_in';

export interface TeamGroup {
  id: number;
  name: string;
  brandIds: number[];
  createdAt: string;
}

/** Agent level (owner 2026-10-20), highest first — a tracking label only;
 *  permissions come from the login's role. */
export const AGENT_LEVELS = ['admin', 'manager', 'spv', 'leader', 'senior', 'cs'] as const;
export type AgentLevel = (typeof AGENT_LEVELS)[number];

export interface TeamAgent {
  id: number;
  name: string;
  level: AgentLevel;
  adminUserId: number | null;
  groupId: number | null;
  status: AgentStatus;
  /** Why not accepting (null while accepting / off duty). */
  statusReason?: string | null;
  maxConcurrentChats: number | null;
  avatarUrl: string | null;
  createdAt: string;
  updatedAt: string;
  /** Every team group the agent belongs to (team_agent_groups). */
  groupIds?: number[];
}

// Attach each agent's group memberships (team_agent_groups).
async function withGroupIds(agents: TeamAgent[]): Promise<TeamAgent[]> {
  if (!agents.length) return agents;
  const { rows } = await (await db()).query<{ agent_id: number; group_id: number }>(
    'SELECT agent_id, group_id FROM team_agent_groups WHERE agent_id = ANY($1::int[]) ORDER BY group_id', [agents.map((a) => a.id)],
  );
  return agents.map((a) => ({ ...a, groupIds: rows.filter((r) => r.agent_id === a.id).map((r) => r.group_id) }));
}

// Replace an agent's memberships; team_agents.group_id mirrors the first one.
async function setAgentGroups(agentId: number, groupIds: number[]): Promise<void> {
  const conn = await db();
  const ids = [...new Set(groupIds.filter((g) => Number.isInteger(g) && g > 0))];
  await conn.query('DELETE FROM team_agent_groups WHERE agent_id=$1', [agentId]);
  for (const g of ids) await conn.query('INSERT INTO team_agent_groups (agent_id, group_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [agentId, g]);
  await conn.query('UPDATE team_agents SET group_id=$2 WHERE id=$1', [agentId, ids[0] ?? null]);
}

async function marketId(market: string): Promise<number | null> {
  const conn = await db();
  const row = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0];
  return row?.id ?? null;
}

// ── Groups ──
export async function listGroups(market: string): Promise<TeamGroup[]> {
  const mid = await marketId(market);
  if (mid == null) return [];
  const conn = await db();
  const { rows } = await conn.query<{ id: number; name: string; created_at: string; brand_ids: number[] | null }>(
    `SELECT g.id, g.name, to_char(g.created_at,'YYYY-MM-DD"T"HH24:MI:SSZ') created_at,
            array_remove(array_agg(gb.brand_id), NULL) brand_ids
       FROM team_groups g
       LEFT JOIN team_group_brands gb ON gb.group_id = g.id
      WHERE g.market_id = $1
      GROUP BY g.id
      ORDER BY g.name ASC`,
    [mid],
  );
  return rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.created_at, brandIds: r.brand_ids ?? [] }));
}

export async function createGroup(market: string, name: string, brandIds: number[] = []): Promise<TeamGroup> {
  const mid = await marketId(market);
  if (mid == null) throw new Error(`market ${market} not found`);
  const trimmed = name.trim();
  if (!trimmed) throw new Error('name is required');
  const conn = await db();
  const row = (await conn.query<{ id: number; name: string; created_at: string }>(
    `INSERT INTO team_groups (market_id, name) VALUES ($1,$2)
     RETURNING id, name, to_char(created_at,'YYYY-MM-DD"T"HH24:MI:SSZ') created_at`,
    [mid, trimmed],
  )).rows[0]!;
  await setGroupBrands(row.id, brandIds);
  return { id: row.id, name: row.name, createdAt: row.created_at, brandIds };
}

// A brand ticked on a group (Team > Groups) is ALSO routed to that group
// (owner 2026-11-13, staging PK): routing, the waiting queue and "Take this
// chat" read brands.assigned_team_group_id (Team > Chatbots → Assigned group),
// so a group with brands ticked but no Chatbots assignment could never take a
// chat ("not your team's chat"). A brand routes to ONE group: ticking it on
// another group moves it there. Unticking clears it only if it still pointed
// here. Bypass: Team > Chatbots → Assigned group still sets it directly.
async function setGroupBrands(groupId: number, brandIds: number[]): Promise<void> {
  const conn = await db();
  await conn.query('DELETE FROM team_group_brands WHERE group_id=$1', [groupId]);
  for (const brandId of brandIds) {
    await conn.query('INSERT INTO team_group_brands (group_id, brand_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [groupId, brandId]);
  }
  await conn.query(
    `UPDATE brands SET assigned_team_group_id = NULL
      WHERE assigned_team_group_id = $1 AND NOT (id = ANY($2::int[]))`, [groupId, brandIds]);
  if (brandIds.length) {
    await conn.query(
      `UPDATE brands b SET assigned_team_group_id = $1
        FROM team_groups g WHERE g.id = $1 AND b.market_id = g.market_id AND b.id = ANY($2::int[])`, [groupId, brandIds]);
  }
}

export async function updateGroup(market: string, id: number, patch: { name?: string; brandIds?: number[] }): Promise<TeamGroup | null> {
  const mid = await marketId(market);
  if (mid == null) return null;
  const conn = await db();
  if (patch.name !== undefined) {
    const trimmed = patch.name.trim();
    if (!trimmed) throw new Error('name is required');
    await conn.query('UPDATE team_groups SET name=$1 WHERE id=$2 AND market_id=$3', [trimmed, id, mid]);
  }
  if (patch.brandIds !== undefined) await setGroupBrands(id, patch.brandIds);
  const groups = await listGroups(market);
  return groups.find((g) => g.id === id) ?? null;
}

export async function deleteGroup(market: string, id: number): Promise<boolean> {
  const mid = await marketId(market);
  if (mid == null) return false;
  const conn = await db();
  const { rowCount } = await conn.query('DELETE FROM team_groups WHERE id=$1 AND market_id=$2', [id, mid]);
  return (rowCount ?? 0) > 0;
}

// ── Agents ──
function toAgent(r: {
  id: number; name: string; admin_user_id: number | null; group_id: number | null;
  status: AgentStatus; max_concurrent_chats: number | null; avatar_url: string | null; created_at: string; updated_at: string;
  level?: string | null; status_reason?: string | null;
}): TeamAgent {
  return {
    id: r.id, name: r.name, level: (AGENT_LEVELS as readonly string[]).includes(r.level ?? '') ? r.level as AgentLevel : 'cs',
    adminUserId: r.admin_user_id, groupId: r.group_id,
    status: r.status, statusReason: r.status_reason ?? null, maxConcurrentChats: r.max_concurrent_chats, avatarUrl: r.avatar_url, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

export async function listAgents(market: string): Promise<TeamAgent[]> {
  const mid = await marketId(market);
  if (mid == null) return [];
  const conn = await db();
  const { rows } = await conn.query<{
    id: number; name: string; admin_user_id: number | null; group_id: number | null;
    status: AgentStatus; max_concurrent_chats: number | null; avatar_url: string | null; created_at: string; updated_at: string;
  }>(
    `SELECT id, name, admin_user_id, group_id, status, status_reason, max_concurrent_chats, level, avatar_url,
            to_char(created_at,'YYYY-MM-DD"T"HH24:MI:SSZ') created_at,
            to_char(updated_at,'YYYY-MM-DD"T"HH24:MI:SSZ') updated_at
       FROM team_agents WHERE market_id=$1 ORDER BY name ASC`,
    [mid],
  );
  return withGroupIds(rows.map(toAgent));
}

export interface TeamAgentInput {
  name: string;
  adminUserId?: number | null;
  groupId?: number | null;
  /** Several team groups (replaces the memberships; groupId alone = one group). */
  groupIds?: number[];
  status?: AgentStatus;
  /** Only kept with status 'not_accepting'; cleared otherwise. */
  statusReason?: AgentStatusReason | null;
  maxConcurrentChats?: number | null;
  avatarUrl?: string | null;
  level?: AgentLevel;
}

export async function createAgent(market: string, input: TeamAgentInput): Promise<TeamAgent> {
  const mid = await marketId(market);
  if (mid == null) throw new Error(`market ${market} not found`);
  const name = input.name.trim();
  if (!name) throw new Error('name is required');
  const conn = await db();
  const row = (await conn.query<{
    id: number; name: string; admin_user_id: number | null; group_id: number | null;
    status: AgentStatus; max_concurrent_chats: number | null; avatar_url: string | null; created_at: string; updated_at: string;
  }>(
    `INSERT INTO team_agents (market_id, name, admin_user_id, group_id, status, max_concurrent_chats, avatar_url, level)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     RETURNING id, name, admin_user_id, group_id, status, max_concurrent_chats, level, avatar_url,
               to_char(created_at,'YYYY-MM-DD"T"HH24:MI:SSZ') created_at,
               to_char(updated_at,'YYYY-MM-DD"T"HH24:MI:SSZ') updated_at`,
    [mid, name, input.adminUserId ?? null, input.groupIds?.[0] ?? input.groupId ?? null, input.status ?? 'off_duty', input.maxConcurrentChats ?? null, input.avatarUrl ?? null, input.level ?? 'cs'],
  )).rows[0]!;
  const groups = input.groupIds ?? (input.groupId ? [input.groupId] : []);
  if (groups.length) await setAgentGroups(row.id, groups);
  return (await withGroupIds([toAgent(row)]))[0]!;
}

export async function updateAgent(market: string, id: number, patch: Partial<TeamAgentInput>): Promise<TeamAgent | null> {
  const mid = await marketId(market);
  if (mid == null) return null;
  const conn = await db();
  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.name !== undefined) { params.push(patch.name.trim()); sets.push(`name = $${params.length}`); }
  if (patch.adminUserId !== undefined) { params.push(patch.adminUserId); sets.push(`admin_user_id = $${params.length}`); }
  // Groups: groupIds (several) wins; a legacy single groupId still works.
  const groupPatch = patch.groupIds !== undefined ? patch.groupIds : patch.groupId !== undefined ? (patch.groupId ? [patch.groupId] : []) : undefined;
  if (patch.status !== undefined) {
    params.push(patch.status); sets.push(`status = $${params.length}`);
    // The reason belongs to "not accepting" only (TKT-0764).
    params.push(patch.status === 'not_accepting' ? (patch.statusReason ?? null) : null); sets.push(`status_reason = $${params.length}`);
  } else if (patch.statusReason !== undefined) { params.push(patch.statusReason); sets.push(`status_reason = $${params.length}`); }
  if (patch.maxConcurrentChats !== undefined) { params.push(patch.maxConcurrentChats); sets.push(`max_concurrent_chats = $${params.length}`); }
  // Switching accepting back on ends a missed-chat switch-off (banner + sound).
  if (patch.status === 'accepting') sets.push('missed_at = NULL, missed_conversation_id = NULL');
  if (patch.avatarUrl !== undefined) { params.push(patch.avatarUrl?.trim() || null); sets.push(`avatar_url = $${params.length}`); }
  if (patch.level !== undefined) { params.push(patch.level); sets.push(`level = $${params.length}`); }
  if (!sets.length && groupPatch === undefined) return null;
  // Only an agent of THIS market may have its groups replaced.
  if (groupPatch !== undefined && (await conn.query('SELECT 1 FROM team_agents WHERE id=$1 AND market_id=$2', [id, mid])).rowCount) {
    await setAgentGroups(id, groupPatch);
  }
  sets.push('updated_at = NOW()');
  params.push(id, mid);
  const row = (await conn.query<{
    id: number; name: string; admin_user_id: number | null; group_id: number | null;
    status: AgentStatus; max_concurrent_chats: number | null; avatar_url: string | null; created_at: string; updated_at: string;
  }>(
    `UPDATE team_agents SET ${sets.join(', ')}
      WHERE id = $${params.length - 1} AND market_id = $${params.length}
      RETURNING id, name, admin_user_id, group_id, status, max_concurrent_chats, level, avatar_url,
                to_char(created_at,'YYYY-MM-DD"T"HH24:MI:SSZ') created_at,
                to_char(updated_at,'YYYY-MM-DD"T"HH24:MI:SSZ') updated_at`,
    params,
  )).rows[0];
  return row ? (await withGroupIds([toAgent(row)]))[0]! : null;
}

/** Bulk "Max concurrent chats" (Team → Agents, owner request 2026-10-15): one
 *  value for many agents of THIS market at once. Returns how many changed.
 *  The caller validates the value (same minimum as the single-agent edit). */
export async function setAgentsMaxConcurrentChats(market: string, ids: number[], max: number): Promise<number> {
  const mid = await marketId(market);
  if (mid == null || !ids.length) return 0;
  const r = await (await db()).query(
    'UPDATE team_agents SET max_concurrent_chats = $1, updated_at = NOW() WHERE id = ANY($2::int[]) AND market_id = $3',
    [max, ids, mid],
  );
  return r.rowCount ?? 0;
}

export async function agentForUser(adminUserId: number, market?: string): Promise<TeamAgent | null> {
  const conn = await db();
  const params: unknown[] = [adminUserId];
  const marketClause = market ? (params.push(market.toUpperCase()), ` AND m.code=$${params.length}`) : '';
  const row = (await conn.query<{
    id: number; name: string; admin_user_id: number | null; group_id: number | null; status: AgentStatus;
    max_concurrent_chats: number | null; avatar_url: string | null; created_at: string; updated_at: string;
  }>(`SELECT a.id, a.name, a.admin_user_id, a.group_id, a.status, a.status_reason, a.max_concurrent_chats, a.level, a.avatar_url,
             to_char(a.created_at,'YYYY-MM-DD"T"HH24:MI:SSZ') created_at,
             to_char(a.updated_at,'YYYY-MM-DD"T"HH24:MI:SSZ') updated_at
        FROM team_agents a JOIN markets m ON m.id=a.market_id
       WHERE a.admin_user_id=$1${marketClause}`, params)).rows[0];
  return row ? toAgent(row) : null;
}

// Markets this login is an agent in (oldest first). The console opens on one
// of them after login: an agent created under THB / MXN / PK must land on that
// market, not on PH, or every agent-scoped call (agentForUser(user, market))
// finds no agent and the queue is empty (owner 2026-11-13, staging).
export async function agentMarketsForUser(adminUserId: number): Promise<string[]> {
  const { rows } = await (await db()).query<{ code: string }>(
    `SELECT m.code FROM team_agents a JOIN markets m ON m.id=a.market_id WHERE a.admin_user_id=$1 ORDER BY a.id`, [adminUserId]);
  return rows.map((r) => r.code.toUpperCase());
}

// Concurrent-chat limit per agent: max_concurrent_chats, at least
// MIN_CONCURRENT_CHATS; unset → MIN_CONCURRENT_CHATS (owner 2026-10-01: an
// agent can receive a minimum of 3 chats at once).
export const MIN_CONCURRENT_CHATS = 3;
export const CAP_SQL = `GREATEST(COALESCE(a.max_concurrent_chats, ${MIN_CONCURRENT_CHATS}), ${MIN_CONCURRENT_CHATS})`;

// Agents eligible for auto-assignment right now: accepting AND online (their
// dashboard is open — see agent-events.ts presence).
export async function onlineAcceptingIds(): Promise<number[]> {
  const { onlineAgentIds } = await import('./agent-events.js');
  const ids = (await (await db()).query<{ id: number }>(`SELECT id FROM team_agents WHERE status='accepting'`)).rows.map((r) => r.id);
  return onlineAgentIds(ids);
}

// The same member's other OPEN chats with a human agent (ReqAI TKT-0625:
// #111400 / #111414 — one member, two tabs, two agents). Same market and
// brand, matched on the member username (CS-recorded, else the one the member
// typed). Only chats already with an agent; most recent first.
const MEMBER_KEY_SQL = (c: string) => `lower(btrim(COALESCE(NULLIF(btrim(${c}.member_username), ''), NULLIF(btrim(${c}.stated_username), ''))))`;
export async function sameMemberOpenChats(conversationId: number): Promise<Array<{ id: number; agentId: number; agentName: string; status: string }>> {
  const rows = (await (await db()).query<{ id: number; agent_id: number; agent_name: string; status: string }>(
    `WITH me AS (SELECT id, market_id, brand_id, ${MEMBER_KEY_SQL('c0')} u FROM conversations c0 WHERE c0.id = $1)
     SELECT c.id, c.assigned_agent_id agent_id, ta.name agent_name, ta.status
       FROM me JOIN conversations c ON c.market_id = me.market_id AND c.brand_id IS NOT DISTINCT FROM me.brand_id AND c.id <> me.id
       JOIN team_agents ta ON ta.id = c.assigned_agent_id
      WHERE me.u IS NOT NULL AND me.u <> '' AND c.state = 'open' AND c.archived_at IS NULL AND ${MEMBER_KEY_SQL('c')} = me.u
      ORDER BY c.id DESC LIMIT 5`, [conversationId])).rows;
  return rows.map((r) => ({ id: r.id, agentId: r.agent_id, agentName: r.agent_name, status: r.status }));
}

/** The agent of the member's most recent other open chat who is online and accepting, else null. */
export function pickSameMemberAgent(chats: Array<{ agentId: number; status: string }>, online: number[]): number | null {
  return chats.find((x) => x.status === 'accepting' && online.includes(x.agentId))?.agentId ?? null;
}

/** The first name in "agent beverly" / "kay beverly" / "si beverly po" from the
 *  member's last messages (exported for tests). */
export function requestedAgentName(texts: string[]): string | null {
  // Every candidate, not just the first: in "kay agent beverly" the first is "agent".
  const SKIP = /^(?:po|na|ko|mo|ako|you|me|the|agent|human|live|teammate|tao|lang|naman|ulit|please|pls|plss|now|asap|support|team|cs|sa|ng|ang)$/i;
  for (const t of texts) {
    if (!/\b(?:connect|connectt|konek|kausap|makausap|agent|ibalik|balik|transfer|si|kay)\b/i.test(t || '')) continue;
    // The name in a lookahead, so "kay agent beverly" tries "agent" and then "beverly".
    for (const m of (t || '').matchAll(/\b(?:agent|cs|kay|si|with|to)\s+(?=([A-Za-z][a-z]{2,14})\b)/gi)) {
      if (!SKIP.test(m[1]!)) return m[1]!.toLowerCase();
    }
  }
  return null;
}
async function namedAgentRequested(conversationId: number, online: number[]): Promise<number | null> {
  const texts = (await (await db()).query<{ text: string }>(
    `SELECT text FROM messages WHERE conversation_id = $1 AND role = 'customer' AND text IS NOT NULL ORDER BY id DESC LIMIT 3`, [conversationId])).rows.map((r) => r.text);
  const name = requestedAgentName(texts);
  if (!name) return null;
  const hits = (await (await db()).query<{ id: number }>(
    `WITH target AS (SELECT brand_id FROM conversations WHERE id = $1)
     SELECT DISTINCT a.id FROM team_agents a
       JOIN brands b ON b.assigned_team_group_id IN (SELECT tag.group_id FROM team_agent_groups tag WHERE tag.agent_id = a.id), target
      WHERE b.id = target.brand_id AND a.status = 'accepting' AND a.id = ANY($2::int[])
        AND lower(split_part(btrim(a.name), ' ', 1)) = $3`, [conversationId, online, name])).rows;
  return hits.length === 1 ? hits[0]!.id : null;
}

/** A member's chat assigned BEFORE they said who they are, while their other
 *  open chat is already with another agent (TKT-0625 follow-up, #123162 /
 *  #123201: the username came after the second chat was assigned) → the newer
 *  chat moves to the agent of the older one. Guard context: protects against
 *  two agents answering one member. Only while no agent has replied in the
 *  newer chat and the older chat's agent is online + accepting; a taken-over
 *  chat is never moved. False trigger: two people sharing one username — the
 *  agent sees both and can hand one over. Returns what moved. */
export async function consolidateSameMemberChats(online: number[]): Promise<Array<{ conversationId: number; from: number; to: number; toName: string; fromName: string }>> {
  if (!online.length) return [];
  const rows = (await (await db()).query<{ id: number; from_agent: number; to_agent: number; from_name: string; to_name: string }>(
    `SELECT DISTINCT ON (n.id) n.id, n.assigned_agent_id from_agent, o.assigned_agent_id to_agent, fa.name from_name, ta.name to_name
       FROM conversations n
       JOIN conversations o ON o.market_id = n.market_id AND o.brand_id IS NOT DISTINCT FROM n.brand_id AND o.id <> n.id
        AND o.state = 'open' AND o.archived_at IS NULL AND o.assigned_agent_id IS NOT NULL
        AND o.assigned_agent_id <> n.assigned_agent_id AND o.assigned_at < n.assigned_at
        AND ${MEMBER_KEY_SQL('o')} = ${MEMBER_KEY_SQL('n')}
       JOIN team_agents ta ON ta.id = o.assigned_agent_id AND ta.status = 'accepting' AND ta.id = ANY($1::int[])
       JOIN team_agents fa ON fa.id = n.assigned_agent_id
      WHERE n.state = 'open' AND n.archived_at IS NULL AND n.assigned_agent_id IS NOT NULL AND n.taken_over_by IS NULL
        AND ${MEMBER_KEY_SQL('n')} IS NOT NULL AND ${MEMBER_KEY_SQL('n')} <> ''
        AND n.assigned_at > NOW() - interval '2 hours'
        -- Any agent message, the standard greeting too, keeps the chat where it
        -- is (ReqAI TKT-0886 / #131285: greeted chats were pulled back to the
        -- first agent, who never saw them, and bounced 8 times).
        AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = n.id AND m.role = 'agent' AND m.created_at >= n.assigned_at)
        -- Never back to an agent who already missed this chat (the loop above).
        AND NOT EXISTS (SELECT 1 FROM agent_missed_log l WHERE l.conversation_id = n.id AND l.agent_id = o.assigned_agent_id)
      ORDER BY n.id, o.assigned_at`, [online])).rows;
  const moved: Array<{ conversationId: number; from: number; to: number; toName: string; fromName: string }> = [];
  for (const r of rows) {
    const ok = (await (await db()).query(
      `UPDATE conversations SET assigned_agent_id = $2, assigned_at = NOW() WHERE id = $1 AND assigned_agent_id = $3 AND taken_over_by IS NULL
         AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = $1 AND m.role = 'agent' AND m.created_at >= conversations.assigned_at)
         AND NOT EXISTS (SELECT 1 FROM agent_missed_log l WHERE l.conversation_id = $1 AND l.agent_id = $2)`,
      [r.id, r.to_agent, r.from_agent])).rowCount;
    if (ok) moved.push({ conversationId: r.id, from: r.from_agent, to: r.to_agent, toName: r.to_name, fromName: r.from_name });
  }
  return moved;
}

export async function assignAvailableAgent(conversationId: number): Promise<number | null> {
  const conn = await db();
  const online = await onlineAcceptingIds();
  if (!online.length) return null;
  // The member already has an open chat with an agent who is online and
  // accepting → that agent, over the load order and the chat cap (TKT-0625):
  // one member, one agent. Guard context: protects against two agents
  // answering the same member at once. False trigger: two people sharing one
  // username — the agent sees both chats and can hand one over. Bypass: the
  // agent is offline / not accepting → the normal pick below.
  const same = pickSameMemberAgent(await sameMemberOpenChats(conversationId), online);
  if (same) {
    const r = (await conn.query<{ id: number }>(
      `UPDATE conversations SET assigned_agent_id = $2, assigned_at = NOW()
        WHERE id = $1 AND assigned_agent_id IS NULL AND taken_over_by IS NULL RETURNING $2::int id`, [conversationId, same])).rows[0];
    if (r) return r.id;
  }
  // The member asked for an agent by name ("Paki connect ako kay agent beverly",
  // TKT-0625 follow-up #123201 — they had lost their chat with Beverly) → that
  // agent when online, accepting and on this brand's team. Guard context: one
  // member, the agent they were with. False trigger: a name shared by two
  // agents → neither (ambiguous), the normal pick runs. Bypass: offline / not accepting.
  const named = await namedAgentRequested(conversationId, online);
  if (named) {
    const r = (await conn.query<{ id: number }>(
      `UPDATE conversations SET assigned_agent_id = $2, assigned_at = NOW()
        WHERE id = $1 AND assigned_agent_id IS NULL AND taken_over_by IS NULL RETURNING $2::int id`, [conversationId, named])).rows[0];
    if (r) return r.id;
  }
  const row = (await conn.query<{ id: number }>(
    `WITH target AS (SELECT brand_id FROM conversations WHERE id=$1), pick AS (
         SELECT a.id
           FROM team_agents a
           JOIN brands b ON b.assigned_team_group_id IN (SELECT tag.group_id FROM team_agent_groups tag WHERE tag.agent_id=a.id), target
          WHERE b.id=target.brand_id AND a.status='accepting' AND a.id = ANY($2::int[])
            AND (SELECT count(*) FROM conversations x WHERE x.assigned_agent_id=a.id AND x.state='open') < ${CAP_SQL}
          -- Fewest open chats first; on a tie, whoever has waited longest since
          -- their last assigned chat (round-robin). Was "lowest agent id" — with
          -- everyone at 0 open chats most of the day, the oldest profiles took
          -- nearly every chat and newer ones got none (owner 2026-10-22: 4 of 14
          -- day-shift CS had 0 chats by 2 PM).
          ORDER BY (SELECT count(*) FROM conversations x WHERE x.assigned_agent_id=a.id AND x.state='open'),
                   (SELECT max(l.start_at) FROM agent_chat_log l WHERE l.agent_id=a.id) ASC NULLS FIRST,
                   a.id
          LIMIT 1
       )
     UPDATE conversations c SET assigned_agent_id = pick.id, assigned_at = NOW() FROM pick
      WHERE c.id=$1 AND c.assigned_agent_id IS NULL AND c.taken_over_by IS NULL
      RETURNING pick.id`, [conversationId, online],
  )).rows[0];
  return row?.id ?? null;
}

// Is at least one agent on the conversation's brand team set to 'accepting'?
// Gate for console-only routing (transferToHumans): with nobody accepting, a
// handoff still goes to LiveChat so the customer is never left unattended.
// A conversation with no brand / no team counts as "nobody" (safe side).
export async function teamHasAcceptingAgent(conversationId: number): Promise<boolean> {
  const conn = await db();
  const online = await onlineAcceptingIds();
  if (!online.length) return false;
  const row = (await conn.query<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM conversations c
         JOIN brands b ON b.id=c.brand_id
         JOIN team_agents a ON b.assigned_team_group_id IN (SELECT tag.group_id FROM team_agent_groups tag WHERE tag.agent_id=a.id)
        WHERE c.id=$1 AND a.status='accepting' AND a.id = ANY($2::int[])
     ) ok`, [conversationId, online],
  )).rows[0];
  return !!row?.ok;
}

/** Presence for a company's widget before it has created a conversation. */
export async function companyTeamHasAcceptingAgent(market: string, company: string): Promise<boolean> {
  const online = await onlineAcceptingIds();
  if (!online.length) return false;
  const { rows } = await (await db()).query<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM brands b JOIN markets m ON m.id = b.market_id
         JOIN team_agent_groups tag ON tag.group_id = b.assigned_team_group_id
         JOIN team_agents a ON a.id = tag.agent_id
       WHERE m.code = $1 AND lower(b.name) = lower($2)
         AND a.status = 'accepting' AND a.id = ANY($3::int[])
     ) ok`, [market, company, online],
  );
  return rows[0]?.ok === true;
}

// True when the conversation is already assigned to this agent, OR it's
// still untouched by any human (assigned_agent_id IS NULL) and its brand is
// run by the agent's own team group — i.e. still-on-bot traffic for their
// team, visible/actionable ahead of formal assignment.
export async function agentOwnsConversation(adminUserId: number, market: string, conversationId: number): Promise<boolean> {
  const conn = await db();
  const row = (await conn.query<{ ok: boolean }>(
    `SELECT true ok
       FROM conversations c
       JOIN markets m ON m.id=c.market_id
       JOIN team_agents viewer ON viewer.admin_user_id=$3 AND viewer.market_id=m.id
       LEFT JOIN team_agents assigned ON assigned.id=c.assigned_agent_id
       LEFT JOIN brands b ON b.id=c.brand_id
      WHERE c.id=$1 AND m.code=$2
        AND (
          assigned.admin_user_id=$3
          OR (c.assigned_agent_id IS NULL AND b.assigned_team_group_id IN (SELECT tag.group_id FROM team_agent_groups tag WHERE tag.agent_id=viewer.id))
        )`,
    [conversationId, market.toUpperCase(), adminUserId],
  )).rows[0];
  return !!row?.ok;
}

// Past chats an agent may review (owner request 2026-10-07: "unable to
// access other's archived chats … refer back to a member's previous
// conversation or reopen a chat for follow-up"): their own, their
// teammates' (any shared group), and the chats of brands their team runs.
// An agent in no group sees only their own.
export function agentTeamScopeSql(c: string, agentParam: string): string {
  return `(${c}.assigned_agent_id = ${agentParam}
    OR ${c}.assigned_agent_id IN (SELECT y.agent_id FROM team_agent_groups x JOIN team_agent_groups y ON y.group_id = x.group_id WHERE x.agent_id = ${agentParam})
    OR EXISTS (SELECT 1 FROM brands bb WHERE bb.id = ${c}.brand_id
               AND bb.assigned_team_group_id IN (SELECT tag.group_id FROM team_agent_groups tag WHERE tag.agent_id = ${agentParam})))`;
}

// Archive for Leaders (owner 2026-10-21): an agent login whose Level is Leader
// or above sees the WHOLE market's Archive (every ended chat, any team) and may
// open / reopen any of them; CS keeps their team's chats only. The first thing
// the Level grants — before this it was a label only (081). Senior joined
// 2026-10-27 (owner): they search a ticket number in Archived Chats and help
// other CS, whatever the brand.
const WHOLE_ARCHIVE_LEVELS: ReadonlySet<string> = new Set(['senior', 'leader', 'spv', 'manager', 'admin']);
export function seesWholeArchive(agent: { level?: string | null } | null): boolean {
  return !!agent?.level && WHOLE_ARCHIVE_LEVELS.has(agent.level);
}

// Traffic by Level (owner rule 2026-10-22): a CS agent sees the chats of the
// brands assigned to their team(s) — every state, on the AI too; Senior and
// above see every brand. Viewing only: replying / claiming keep their rules.
const ALL_TRAFFIC_LEVELS: ReadonlySet<string> = new Set(['senior', 'leader', 'spv', 'manager', 'admin']);
export function seesAllTraffic(agent: { level?: string | null } | null): boolean {
  return !!agent?.level && ALL_TRAFFIC_LEVELS.has(agent.level);
}
/** SQL: the brand ids assigned to agent `agentParam`'s groups (both links). */
export function agentBrandIdsSql(agentParam: string): string {
  return `(SELECT bb.id FROM brands bb WHERE bb.assigned_team_group_id IN (SELECT tag.group_id FROM team_agent_groups tag WHERE tag.agent_id = ${agentParam})
           UNION SELECT tgb.brand_id FROM team_group_brands tgb WHERE tgb.group_id IN (SELECT tag.group_id FROM team_agent_groups tag WHERE tag.agent_id = ${agentParam}))`;
}
/** May this agent VIEW the chat because Traffic lists it (brand / level rule above)? */
export async function agentMayViewTraffic(adminUserId: number, market: string, conversationId: number): Promise<boolean> {
  const agent = await agentForUser(adminUserId, market);
  if (!agent) return false;
  const all = seesAllTraffic(agent);
  const row = (await (await db()).query<{ ok: boolean }>(
    `SELECT true ok FROM conversations c JOIN markets m ON m.id = c.market_id
      WHERE c.id = $1 AND m.code = $2 AND ${all ? 'true' : `c.brand_id IN ${agentBrandIdsSql('$3')}`}`,
    all ? [conversationId, market.toUpperCase()] : [conversationId, market.toUpperCase(), agent.id],
  )).rows[0];
  return !!row?.ok;
}

/** An ENDED (closed or archived) chat in the agent's team scope (any team for a
 *  Senior and above) — read-only review + "Reopen for follow-up". */
export async function agentMayReview(adminUserId: number, market: string, conversationId: number): Promise<boolean> {
  const agent = await agentForUser(adminUserId, market);
  if (!agent) return false;
  const whole = seesWholeArchive(agent);
  const row = (await (await db()).query<{ ok: boolean }>(
    `SELECT true ok FROM conversations c JOIN markets m ON m.id = c.market_id
      WHERE c.id = $1 AND m.code = $2 AND (c.state = 'closed' OR c.archived_at IS NOT NULL)
        AND ${whole ? 'true' : agentTeamScopeSql('c', '$3')}`,
    whole ? [conversationId, market.toUpperCase()] : [conversationId, market.toUpperCase(), agent.id],
  )).rows[0];
  return !!row?.ok;
}

/** Reopen an ended chat for follow-up: back in Traffic, open, AI paused, and
 *  (for an agent) assigned to them. assigned_at stays NULL — a deliberate
 *  pick-up like "Take this chat", so the 1-min missed-chat sweep never
 *  switches the agent off for it. */
export async function reopenConversation(market: string, conversationId: number, agentId: number | null): Promise<boolean> {
  const r = await (await db()).query(
    `UPDATE conversations c SET state = 'open', archived_at = NULL, archived_by = NULL, ai_paused = TRUE,
            assigned_agent_id = COALESCE($3, c.assigned_agent_id), assigned_at = CASE WHEN $3::int IS NULL THEN c.assigned_at END
      WHERE c.id = $1 AND c.market_id = (SELECT id FROM markets WHERE code = $2)`,
    [conversationId, market.toUpperCase(), agentId],
  );
  return (r.rowCount ?? 0) > 0;
}

// Formalizes ownership the first time an agent acts (reply/close/resume) on
// a still-unassigned same-brand-group conversation reached via
// agentOwnsConversation's group-scoped branch — otherwise assigned_agent_id
// would stay NULL forever and any other agent on the same team could act on
// it concurrently. A no-op once the conversation already has an owner.
/** The agent missed this chat and it is no longer theirs (owner 2026-10-26,
 *  #72459): they may not reply to it — the name it went to, or '' while it is
 *  between agents / back in the queue. null = not blocked. Also closes the gap
 *  in the sweep (unassign, then assign the next agent), when the chat looked
 *  unassigned and the missing agent could have claimed it. */
export async function missedAndReassigned(agentId: number, conversationId: number): Promise<string | null> {
  const row = (await (await db()).query<{ to_name: string | null }>(
    `SELECT ta.name to_name FROM conversations c
       LEFT JOIN team_agents ta ON ta.id = c.assigned_agent_id
      WHERE c.id = $1 AND c.assigned_agent_id IS DISTINCT FROM $2
        AND EXISTS (SELECT 1 FROM agent_missed_log l WHERE l.conversation_id = c.id AND l.agent_id = $2
                     AND l.at >= COALESCE((SELECT max(x.at) FROM agent_missed_log x WHERE x.conversation_id = c.id AND x.agent_id <> $2 AND x.reassigned_to = $2), '-infinity'))`,
    [conversationId, agentId],
  )).rows[0];
  return row ? (row.to_name ?? '') : null;
}

export async function claimConversationForAgent(agentId: number, conversationId: number): Promise<void> {
  const conn = await db();
  await conn.query('UPDATE conversations SET assigned_agent_id=$1 WHERE id=$2 AND assigned_agent_id IS NULL', [agentId, conversationId]);
}

// The "actually unassigned and in queue" predicate — group-scoped, and
// stricter than traffic.ts's 'waiting' status (which only checks that no
// human has REPLIED yet, not that assigned_agent_id is still NULL). Shared
// between claimWaitingConversations (which agent) and queuePosition (which
// place in line), so both use the exact same definition of "in the queue".
// ai_paused: a chat whose bot was resumed (by hand, the customer's "continue
// with AI" button, or the idle auto-resume) has left the human queue even
// though its handoff_audit row stays — an agent must never be "connected" to
// a chat the AI is answering.
const UNASSIGNED_QUEUE_SQL = `
  c.assigned_agent_id IS NULL AND c.state='open' AND c.ai_paused
  AND EXISTS (SELECT 1 FROM handoff_audit h WHERE h.conversation_id=c.id)
  AND c.taken_over_by IS NULL
`;

export interface ClaimedConversation { id: number; chatId: string; groupId: number | null; }

export async function claimWaitingConversations(agentId: number): Promise<ClaimedConversation[]> {
  const conn = await db();
  const { rows } = await conn.query<{ id: number; livechat_chat_id: string; assigned_team_group_id: number | null }>(
    `WITH agent AS (
       SELECT a.id, a.group_id, ${CAP_SQL} cap
         FROM team_agents a WHERE a.id=$1 AND a.status='accepting'
     ), candidates AS (
       SELECT c.id FROM conversations c
        JOIN brands b ON b.id=c.brand_id
        CROSS JOIN agent a
       WHERE ${UNASSIGNED_QUEUE_SQL}
         AND b.assigned_team_group_id IN (SELECT tag.group_id FROM team_agent_groups tag WHERE tag.agent_id=a.id)
       ORDER BY c.created_at
       LIMIT GREATEST((SELECT cap FROM agent) - (SELECT count(*) FROM conversations x WHERE x.assigned_agent_id=$1 AND x.state='open'), 0)
     )
     UPDATE conversations c SET assigned_agent_id=$1, assigned_at=NOW() FROM candidates x, brands b
      WHERE c.id=x.id AND b.id=c.brand_id
      RETURNING c.id, c.livechat_chat_id, b.assigned_team_group_id`,
    [agentId],
  );
  return rows.map((r) => ({ id: r.id, chatId: r.livechat_chat_id, groupId: r.assigned_team_group_id }));
}

// 1-based position of a just-queued conversation among all others still
// unassigned in the SAME team group, oldest-first (matches the ORDER BY in
// claimWaitingConversations, so "you are #3" is always consistent with who
// actually gets drained next). Returns null if the conversation isn't
// currently in the queue (already assigned, closed, or never handed off).
export async function queuePosition(conversationId: number): Promise<number | null> {
  const conn = await db();
  const row = (await conn.query<{ position: number | null }>(
    `WITH target AS (
       SELECT c.id, c.created_at, b.assigned_team_group_id grp
         FROM conversations c JOIN brands b ON b.id=c.brand_id
        WHERE c.id=$1 AND ${UNASSIGNED_QUEUE_SQL} AND b.assigned_team_group_id IS NOT NULL
     )
     SELECT (SELECT count(*) FROM conversations c
               JOIN brands b ON b.id=c.brand_id, target
              WHERE ${UNASSIGNED_QUEUE_SQL}
                AND b.assigned_team_group_id = target.grp
                AND c.created_at < target.created_at) + 1 AS position
       FROM target`,
    [conversationId],
  )).rows[0];
  return row?.position ?? null;
}

// Every conversation still in queue for a given group, oldest first — used
// to re-broadcast updated positions after the queue advances.
export async function waitingConversationsInGroup(groupId: number): Promise<number[]> {
  const conn = await db();
  const { rows } = await conn.query<{ id: number }>(
    `SELECT c.id FROM conversations c JOIN brands b ON b.id=c.brand_id
      WHERE ${UNASSIGNED_QUEUE_SQL} AND b.assigned_team_group_id=$1
      ORDER BY c.created_at`,
    [groupId],
  );
  return rows.map((r) => r.id);
}

export async function deleteAgent(market: string, id: number): Promise<boolean> {
  const mid = await marketId(market);
  if (mid == null) return false;
  const conn = await db();
  const { rowCount } = await conn.query('DELETE FROM team_agents WHERE id=$1 AND market_id=$2', [id, mid]);
  return (rowCount ?? 0) > 0;
}


// ---------------------------------------------------------------------------
// Missed-chat auto switch-off (owner request 2026-10-01). Agent A was
// auto-assigned a chat and did not reply within MISSED_CHAT_MS → the chat is
// taken off A (and offered to the next eligible agent by the caller), and A is
// switched to not_accepting with missed_at set, which keeps A's dashboard
// notifying until A switches accepting back on.
// Protects against: a customer waiting on an agent who isn't there.
// False trigger: an agent reading the chat for >1 min before typing loses it;
// they get it back only if nobody else is free. Manual claims (assigned_at
// NULL) are never touched. Bypass: MISSED_CHAT_MS env (0 disables).
// ---------------------------------------------------------------------------
export interface MissedAssignment { conversationId: number; chatId: string; agentId: number; agentName: string }

// Auto FRT (TKT-1013 follow-up, owner 2026-11-12): the auto welcome sent in
// the agent's name COUNTS as their reply here — with Auto FRT Active a greeted
// chat is never "returned to the queue because X hasn't replied in 25 seconds".
// An agent who then never writes is still caught by the human-idle auto-resume
// (runHumanIdleResume ignores the auto welcome). Not active → no welcome, same as before.
export async function takeMissedAssignments(timeoutMs: number, skipConversationIds: number[] = []): Promise<MissedAssignment[]> {
  const conn = await db();
  const { rows } = await conn.query<{ id: number; livechat_chat_id: string; agent_id: number; agent_name: string }>(
    `WITH missed AS (
       SELECT c.id, c.assigned_agent_id
         FROM conversations c
        WHERE c.state = 'open' AND c.assigned_agent_id IS NOT NULL AND c.assigned_at IS NOT NULL
          AND c.assigned_at < NOW() - ($1::int * INTERVAL '1 millisecond')
          AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role = 'agent' AND m.created_at >= c.assigned_at)
          AND c.id <> ALL($2::int[]) -- the assigned agent is mid-send (src/lib/agent-inflight.ts)
        FOR UPDATE OF c SKIP LOCKED
     ), freed AS (
       UPDATE conversations c SET assigned_agent_id = NULL, assigned_at = NULL
         FROM missed WHERE c.id = missed.id
       RETURNING c.id, c.livechat_chat_id, missed.assigned_agent_id AS agent_id
     ), off AS (
       UPDATE team_agents a SET status = 'not_accepting', status_reason = 'missed_chat', missed_at = NOW(),
              missed_conversation_id = (SELECT min(f.id) FROM freed f WHERE f.agent_id = a.id), updated_at = NOW()
        WHERE a.id IN (SELECT agent_id FROM freed)
       RETURNING a.id, a.name
     ), logged AS (
       -- Reports → Agents counts misses from here (migration 060).
       INSERT INTO agent_missed_log (agent_id, conversation_id, after_ms) SELECT f.agent_id, f.id, $1::int FROM freed f
     )
     SELECT f.id, f.livechat_chat_id, f.agent_id, o.name AS agent_name FROM freed f JOIN off o ON o.id = f.agent_id`,
    [timeoutMs, skipConversationIds],
  );
  return rows.map((r) => ({ conversationId: r.id, chatId: r.livechat_chat_id, agentId: r.agent_id, agentName: r.agent_name }));
}

// Admin alert (owner request 2026-10-21): "Agent idle, chat handover" — new
// missed-chat handovers since the last poll. sinceId < 0 (the dashboard's
// first poll) = just the high-water mark, no replay of old misses; 0 is a real
// mark (an empty log), so the first miss after it still alerts.
export async function missedHandoverAlerts(market: string, sinceId: number): Promise<{ lastId: number; alerts: Array<{ id: number; conversationId: number | null; from: string; to: string | null; at: string }> }> {
  const conn = await db();
  const lastId = Number((await conn.query<{ m: string | null }>('SELECT max(id) m FROM agent_missed_log')).rows[0]?.m ?? 0);
  if (sinceId < 0) return { lastId, alerts: [] };
  const rows = (await conn.query<{ id: string; conversation_id: number | null; from_name: string; to_name: string | null; at: Date }>(
    `SELECT l.id, l.conversation_id, fa.name from_name, ta.name to_name, l.at
       FROM agent_missed_log l JOIN team_agents fa ON fa.id = l.agent_id JOIN markets m ON m.id = fa.market_id
       LEFT JOIN team_agents ta ON ta.id = l.reassigned_to
      WHERE m.code = $1 AND l.id > $2 ORDER BY l.id LIMIT 20`, [market.toUpperCase(), sinceId],
  )).rows;
  return { lastId, alerts: rows.map((r) => ({ id: Number(r.id), conversationId: r.conversation_id, from: r.from_name, to: r.to_name, at: new Date(r.at).toISOString() })) };
}

export async function agentMissedState(agentId: number): Promise<{ missedAt: string | null; conversationId: number | null; afterSec: number | null }> {
  const row = (await (await db()).query<{ missed_at: string | null; missed_conversation_id: number | null; after_ms: number | null }>(
    `SELECT to_char(missed_at, 'YYYY-MM-DD"T"HH24:MI:SSZ') missed_at, missed_conversation_id,
            (SELECT l.after_ms FROM agent_missed_log l WHERE l.agent_id = a.id ORDER BY l.id DESC LIMIT 1) after_ms
       FROM team_agents a WHERE id = $1`, [agentId],
  )).rows[0];
  return { missedAt: row?.missed_at ?? null, conversationId: row?.missed_conversation_id ?? null, afterSec: row?.after_ms != null ? Math.round(row.after_ms / 1000) : null };
}

// The inbox's agent profile card: who is handling a chat right now.
export interface AgentCard { id: number; name: string; status: AgentStatus; avatarUrl: string | null; groupName: string | null; openChats: number; maxConcurrentChats: number; login: string | null }
export async function agentCard(market: string, agentId: number): Promise<AgentCard | null> {
  const r = (await (await db()).query<{ id: number; name: string; status: AgentStatus; avatar_url: string | null; group_name: string | null; open_chats: number; cap: number; login: string | null }>(
    `SELECT a.id, a.name, a.status, a.avatar_url, g.name group_name, u.username login,
            (SELECT count(*)::int FROM conversations x WHERE x.assigned_agent_id = a.id AND x.state = 'open') open_chats,
            ${CAP_SQL} cap
       FROM team_agents a JOIN markets m ON m.id = a.market_id
       LEFT JOIN LATERAL (SELECT string_agg(tg.name, ', ' ORDER BY tg.name) name FROM team_agent_groups tag JOIN team_groups tg ON tg.id = tag.group_id WHERE tag.agent_id = a.id) g ON true
       LEFT JOIN admin_users u ON u.id = a.admin_user_id
      WHERE a.id = $1 AND m.code = $2`, [agentId, market.toUpperCase()],
  )).rows[0];
  return r ? { id: r.id, name: r.name, status: r.status, avatarUrl: r.avatar_url, groupName: r.group_name, openChats: r.open_chats, maxConcurrentChats: r.cap, login: r.login } : null;
}

// "Agents online" pill (owner request 2026-10-03): agents whose dashboard is
// open right now (agent-events presence — the same test auto-assignment uses),
// with status and load. groupIds limits it to those teams (an agent viewer
// sees their own teams); undefined = everyone (owner / manager).
export interface OnlineAgent { id: number; name: string; status: AgentStatus; openChats: number; cap: number; groups: string[]; avatarUrl: string | null }
export async function onlineAgentsSummary(market: string, groupIds?: number[]): Promise<{
  online: number; accepting: number; notAccepting: number; freeSlots: number; total: number; agents: OnlineAgent[];
}> {
  const mid = await marketId(market);
  if (mid == null) return { online: 0, accepting: 0, notAccepting: 0, freeSlots: 0, total: 0, agents: [] };
  const { rows } = await (await db()).query<{ id: number; name: string; status: AgentStatus; open_chats: number; cap: number; groups: string[] | null; avatar_url: string | null }>(
    `SELECT a.id, a.name, a.status, a.avatar_url, ${CAP_SQL}::int cap,
            (SELECT count(*)::int FROM conversations x WHERE x.assigned_agent_id = a.id AND x.state = 'open') open_chats,
            (SELECT array_agg(g.name ORDER BY g.name) FROM team_agent_groups tg JOIN team_groups g ON g.id = tg.group_id WHERE tg.agent_id = a.id) groups
       FROM team_agents a
      WHERE a.market_id = $1
        AND ($2::int[] IS NULL OR EXISTS (SELECT 1 FROM team_agent_groups tg WHERE tg.agent_id = a.id AND tg.group_id = ANY($2::int[])))
      ORDER BY lower(a.name)`,
    [mid, groupIds ?? null],
  );
  const { onlineAgentIds } = await import('./agent-events.js');
  const on = new Set(onlineAgentIds(rows.map((r) => r.id)));
  const agents = rows.filter((r) => on.has(r.id)).map((r) => ({ id: r.id, name: r.name, status: r.status, openChats: r.open_chats, cap: r.cap, groups: r.groups ?? [], avatarUrl: r.avatar_url }));
  // Order: accepting first, then not accepting, then off duty (dashboard open but off duty).
  const rank: Record<string, number> = { accepting: 0, not_accepting: 1, off_duty: 2 };
  agents.sort((p, q) => (rank[p.status] ?? 3) - (rank[q.status] ?? 3) || p.name.localeCompare(q.name));
  const accepting = agents.filter((a) => a.status === 'accepting');
  return {
    online: agents.length, accepting: accepting.length, notAccepting: agents.filter((a) => a.status === 'not_accepting').length,
    freeSlots: accepting.reduce((p, a) => p + Math.max(0, a.cap - a.openChats), 0), total: rows.length, agents,
  };
}

// Agent Log (owner request 2026-10-06): is each agent logged in, is their
// dashboard open (and in front), are they active or idle, are they ready to
// receive chats — plus an event history and idle alerts for owners/managers.
//
// Sources:
//  - login / logout: the auth routes (logAgentEvent)
//  - online / offline: agent-events presence (dashboard SSE), diffed by the sweep
//  - page_away / page_back + last input: the agent dashboard's heartbeat
//  - idle_start / idle_end: the sweep, when no input for agent_idle_alert_minutes
//    while the dashboard is open (idle_start is the alert owners/managers get)
//  - accepting / not accepting / off duty: agent_status_log (migration 057)
// GUARD (rule 4c): idle only counts while the dashboard is open — a closed
// dashboard is "offline", not idle. False trigger: an agent reading a long
// chat without touching mouse/keyboard; raise the minutes in Agent Log.
//
// Owner request 2026-10-12:
//  - Activity = the whole COMPUTER, not just the dashboard tab (agents switch
//    between chat platforms). The dashboard uses Chrome's Idle Detection API
//    when the agent allowed it (source 'system'); otherwise it falls back to
//    input on the dashboard itself (source 'page') — see AgentHeartbeat.
//  - Idle only counts while the agent is ACCEPTING CHATS. NOT ACCEPTING
//    (a break) or OFF DUTY ends any idle state and pauses the timer; going
//    back to ACCEPTING restarts it from that moment (isIdleCounting /
//    idleReferenceMs). False trigger it prevents: a break flagged as idle.
import { db } from '../db/pool.js';
import { getConfig } from '../config/store.js';
import { logger } from '../lib/logger.js';
import { reportTz } from '../lib/report-tz.js';

export type AgentEvent = 'login' | 'logout' | 'online' | 'offline' | 'page_away' | 'page_back' | 'idle_start' | 'idle_end';

export type ActivitySource = 'system' | 'page';
// Per-agent detection mode from the latest heartbeat. In memory on purpose:
// it is only display context for Agent Log and is re-sent every ~30 s.
const activitySource = new Map<number, ActivitySource>();
// Why a 'page' agent isn't on whole-computer detection (owner 2026-10-13: the
// admin needs to know what to ask the agent to fix). Also display-only.
export type DetectState = 'granted' | 'prompt' | 'denied' | 'unsupported';
const detectState = new Map<number, DetectState>();

/** Idle is only counted while the agent is accepting chats. */
export function isIdleCounting(status: string | null | undefined): boolean {
  return status === 'accepting';
}
/** Idle is measured from the later of the last activity and the moment the
 *  agent (re)entered their current status — so a break never carries over. */
export function idleReferenceMs(lastActiveAt: Date | string | null, statusAt: Date | string | null): number | null {
  const a = lastActiveAt ? new Date(lastActiveAt).getTime() : NaN;
  const b = statusAt ? new Date(statusAt).getTime() : NaN;
  const m = Math.max(Number.isFinite(a) ? a : -Infinity, Number.isFinite(b) ? b : -Infinity);
  return Number.isFinite(m) ? m : null;
}

export async function getIdleAlertMinutes(market: string): Promise<number> {
  const o = await getConfig<number>(market, 'agent_idle_alert_minutes');
  return typeof o === 'number' && o >= 1 && o <= 240 ? Math.round(o) : 5;
}
export async function getIdleAlertEnabled(market: string): Promise<boolean> {
  const o = await getConfig<boolean>(market, 'agent_idle_alert_enabled');
  return typeof o === 'boolean' ? o : true;
}

export async function logAgentEvent(agentId: number, event: AgentEvent, detail: Record<string, unknown> = {}): Promise<void> {
  await (await db()).query('INSERT INTO agent_activity_log (agent_id, event, detail) VALUES ($1, $2, $3)', [agentId, event, JSON.stringify(detail)]).catch((err) => {
    logger.warn({ err: String(err), agentId, event }, 'agent activity log failed');
  });
}

export async function logAgentEventForUser(adminUserId: number, event: AgentEvent): Promise<void> {
  const a = (await (await db()).query<{ id: number }>('SELECT id FROM team_agents WHERE admin_user_id = $1', [adminUserId])).rows[0];
  if (a) await logAgentEvent(a.id, event);
}

/** Heartbeat from the agent dashboard (every ~30 s, and on tab show/hide). */
export async function recordHeartbeat(agentId: number, hb: { visible: boolean; lastInputAt?: string | null; source?: ActivitySource; detect?: DetectState | null }): Promise<void> {
  const conn = await db();
  activitySource.set(agentId, hb.source === 'system' ? 'system' : 'page');
  if (hb.detect) detectState.set(agentId, hb.detect); else detectState.delete(agentId);
  const prev = (await conn.query<{ page_visible: boolean | null; idle_since: Date | null; last_active_at: Date | null }>(
    'SELECT page_visible, idle_since, last_active_at FROM team_agents WHERE id = $1', [agentId],
  )).rows[0];
  if (!prev) return;
  const now = Date.now();
  let input = hb.lastInputAt ? Date.parse(hb.lastInputAt) : NaN;
  if (!Number.isFinite(input) || input > now) input = now;   // browser clock ahead → now
  const prevActive = prev.last_active_at ? new Date(prev.last_active_at).getTime() : 0;
  const lastActive = Math.max(prevActive, input);
  await conn.query(
    'UPDATE team_agents SET last_seen_at = NOW(), page_visible = $2, last_active_at = to_timestamp($3 / 1000.0) WHERE id = $1',
    [agentId, hb.visible, lastActive],
  );
  if (prev.page_visible !== null && prev.page_visible !== hb.visible) await logAgentEvent(agentId, hb.visible ? 'page_back' : 'page_away');
  if (prev.idle_since && lastActive > new Date(prev.idle_since).getTime()) {
    const mins = Math.round((lastActive - new Date(prev.idle_since).getTime()) / 60_000);
    await conn.query('UPDATE team_agents SET idle_since = NULL WHERE id = $1', [agentId]);
    await logAgentEvent(agentId, 'idle_end', { idleMinutesAfterAlert: mins });
  }
}

const lastOnline = new Set<number>();
let seeded = false;
/** Every ~30 s: online/offline transitions, and idle detection. */
export async function sweepAgentActivity(market: string): Promise<void> {
  const conn = await db();
  const { onlineAgentIds } = await import('./agent-events.js');
  const agents = (await conn.query<{ id: number; name: string; status: string; last_active_at: Date | null; idle_since: Date | null; status_at: Date | null }>(
    `SELECT a.id, a.name, a.status, a.last_active_at, a.idle_since,
            (SELECT max(s.at) FROM agent_status_log s WHERE s.agent_id = a.id) status_at
       FROM team_agents a JOIN markets m ON m.id = a.market_id WHERE m.code = $1`, [market.toUpperCase()],
  )).rows;
  const online = new Set(onlineAgentIds(agents.map((a) => a.id)));
  if (seeded) {
    for (const a of agents) {
      if (online.has(a.id) && !lastOnline.has(a.id)) await logAgentEvent(a.id, 'online');
      if (!online.has(a.id) && lastOnline.has(a.id)) {
        await logAgentEvent(a.id, 'offline');
        if (a.idle_since) await conn.query('UPDATE team_agents SET idle_since = NULL WHERE id = $1', [a.id]);
      }
    }
  }
  lastOnline.clear(); for (const id of online) lastOnline.add(id);
  seeded = true;
  const mins = await getIdleAlertMinutes(market);
  for (const a of agents) {
    // Went on a break / off duty while flagged idle → idle is over.
    if (a.idle_since && !isIdleCounting(a.status)) {
      await conn.query('UPDATE team_agents SET idle_since = NULL WHERE id = $1', [a.id]);
      await logAgentEvent(a.id, 'idle_end', { reason: 'status', status: a.status });
      continue;
    }
    if (!online.has(a.id) || a.idle_since || !isIdleCounting(a.status)) continue;
    const ref = idleReferenceMs(a.last_active_at, a.status_at);
    if (ref == null) continue;
    const idleMs = Date.now() - ref;
    if (idleMs < mins * 60_000) continue;
    await conn.query('UPDATE team_agents SET idle_since = NOW() WHERE id = $1 AND idle_since IS NULL', [a.id]);
    await logAgentEvent(a.id, 'idle_start', { idleMinutes: Math.round(idleMs / 60_000), threshold: mins, status: a.status });
  }
}

export interface AgentBoardRow {
  agentId: number; name: string; login: string | null; avatarUrl: string | null;
  loggedIn: boolean; online: boolean; pageVisible: boolean | null;
  lastActiveAt: string | null; idleMinutes: number | null; idle: boolean;
  /** Not accepting chats → idle is not counted. */ idlePaused: boolean;
  /** How activity is detected: whole computer, or the dashboard tab only. */ activitySource: ActivitySource | null;
  /** Why not whole-computer: not allowed yet / blocked / browser lacks it (null = unknown, older dashboard). */ detectState: DetectState | null;
  status: string; openChats: number; cap: number; lastEventAt: string | null;
}
export async function agentBoard(market: string): Promise<{ thresholdMin: number; alertsEnabled: boolean; agents: AgentBoardRow[] }> {
  const conn = await db();
  const { CAP_SQL } = await import('./team.js');
  const { onlineAgentIds } = await import('./agent-events.js');
  const rows = (await conn.query<{ id: number; name: string; login: string | null; avatar_url: string | null; status: string; last_active_at: Date | null; page_visible: boolean | null; idle_since: Date | null; open_chats: number; cap: number; last_login: string | null; last_ev: Date | null; status_at: Date | null }>(
    `SELECT a.id, a.name, u.username login, a.avatar_url, a.status, a.last_active_at, a.page_visible, a.idle_since, ${CAP_SQL}::int cap,
            (SELECT max(s.at) FROM agent_status_log s WHERE s.agent_id = a.id) status_at,
            (SELECT count(*)::int FROM conversations x WHERE x.assigned_agent_id = a.id AND x.state = 'open') open_chats,
            (SELECT l.event FROM agent_activity_log l WHERE l.agent_id = a.id AND l.event IN ('login','logout') ORDER BY l.at DESC LIMIT 1) last_login,
            GREATEST((SELECT max(at) FROM agent_activity_log l WHERE l.agent_id = a.id), (SELECT max(at) FROM agent_status_log s WHERE s.agent_id = a.id)) last_ev
       FROM team_agents a JOIN markets m ON m.id = a.market_id LEFT JOIN admin_users u ON u.id = a.admin_user_id
      WHERE m.code = $1 ORDER BY lower(a.name)`, [market.toUpperCase()],
  )).rows;
  const online = new Set(onlineAgentIds(rows.map((r) => r.id)));
  const mins = await getIdleAlertMinutes(market);
  const agents = rows.map((r) => {
    const on = online.has(r.id);
    const ref = on && isIdleCounting(r.status) ? idleReferenceMs(r.last_active_at, r.status_at) : null;
    const idleMinutes = ref != null ? Math.max(0, Math.floor((Date.now() - ref) / 60_000)) : null;
    return {
      agentId: r.id, name: r.name, login: r.login, avatarUrl: r.avatar_url,
      // No login/logout event yet (before this log existed) → infer from status.
      loggedIn: r.last_login ? r.last_login === 'login' : r.status !== 'off_duty' || on,
      online: on, pageVisible: on ? r.page_visible : null,
      lastActiveAt: r.last_active_at ? new Date(r.last_active_at).toISOString() : null,
      idleMinutes, idle: on && idleMinutes != null && idleMinutes >= mins,
      idlePaused: on && !isIdleCounting(r.status),
      activitySource: on ? activitySource.get(r.id) ?? null : null,
      detectState: on ? detectState.get(r.id) ?? null : null,
      status: r.status, openChats: r.open_chats, cap: r.cap,
      lastEventAt: r.last_ev ? new Date(r.last_ev).toISOString() : null,
    };
  });
  return { thresholdMin: mins, alertsEnabled: await getIdleAlertEnabled(market), agents };
}

export interface AgentLogEvent { id: string; at: string; agentId: number; agent: string; event: string; detail: Record<string, unknown> }
/** Activity events + status changes, newest first. */
export async function agentEvents(market: string, from: string, to: string, agentId?: number | null, kind?: string | null): Promise<AgentLogEvent[]> {
  const rows = (await (await db()).query<{ id: string; at: Date; agent_id: number; agent: string; event: string; detail: Record<string, unknown> }>(
    `WITH b AS (SELECT ($2::date)::timestamp AT TIME ZONE '${reportTz()}' s, ($3::date + 1)::timestamp AT TIME ZONE '${reportTz()}' e)
     SELECT * FROM (
       SELECT 'a' || l.id id, l.at, l.agent_id, a.name agent, l.event, l.detail
         FROM agent_activity_log l JOIN team_agents a ON a.id = l.agent_id JOIN markets m ON m.id = a.market_id, b
        WHERE m.code = $1 AND l.at >= b.s AND l.at < b.e
       UNION ALL
       SELECT 's' || s.id, s.at, s.agent_id, a.name, 'status_' || s.status, '{}'::jsonb
         FROM agent_status_log s JOIN team_agents a ON a.id = s.agent_id JOIN markets m ON m.id = a.market_id, b
        WHERE m.code = $1 AND s.at >= b.s AND s.at < b.e
     ) x
     WHERE ($4::int IS NULL OR x.agent_id = $4) AND ($5::text IS NULL OR x.event = $5 OR ($5 = 'status' AND x.event LIKE 'status_%'))
     ORDER BY x.at DESC LIMIT 2000`,
    [market.toUpperCase(), from, to, agentId ?? null, kind ?? null],
  )).rows;
  return rows.map((r) => ({ id: r.id, at: new Date(r.at).toISOString(), agentId: r.agent_id, agent: r.agent, event: r.event, detail: r.detail ?? {} }));
}

/** Idle alerts newer than `sinceId` (for the owner/manager popup). */
export async function idleAlerts(market: string, sinceId: number): Promise<{ lastId: number; alerts: Array<{ id: number; agent: string; at: string; idleMinutes: number; status: string }> }> {
  const conn = await db();
  const lastId = Number((await conn.query<{ m: string | null }>('SELECT max(id) m FROM agent_activity_log')).rows[0]?.m ?? 0);
  if (!(await getIdleAlertEnabled(market)) || !sinceId) return { lastId, alerts: [] };
  const rows = (await conn.query<{ id: string; agent: string; at: Date; detail: { idleMinutes?: number; status?: string } }>(
    `SELECT l.id, a.name agent, l.at, l.detail FROM agent_activity_log l JOIN team_agents a ON a.id = l.agent_id JOIN markets m ON m.id = a.market_id
      WHERE m.code = $1 AND l.event = 'idle_start' AND l.id > $2 ORDER BY l.id LIMIT 20`, [market.toUpperCase(), sinceId],
  )).rows;
  return { lastId, alerts: rows.map((r) => ({ id: Number(r.id), agent: r.agent, at: new Date(r.at).toISOString(), idleMinutes: r.detail?.idleMinutes ?? 0, status: r.detail?.status ?? '' })) };
}

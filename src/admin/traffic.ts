import { agentBrandIdsSql } from './team.js';
import { db } from '../db/pool.js';
import { chatEndLine, END_COLS, idleMinutes } from './chat-end.js';
import { clientLabel, type ClientInfo } from '../lib/user-agent.js';
import { getSessionGapMinutes } from '../config/store.js';
import { searchSql, likeParam } from './contacts.js';
import { reportTz } from '../lib/report-tz.js';

export type TrafficStatus = 'chatbot' | 'waiting' | 'human' | 'left';

export interface TrafficRow {
  conversationId: number;
  customer: string;
  /** Raw LiveChat customer id / chat key, for the tooltip. */
  customerRef: string;
  /** This person had an earlier chat (Returning Visitor sound). */
  returning: boolean;
  chatId: string;
  /** Archive tab only: 'auto' (ended before today) or who archived it. */
  archivedBy: string | null;
  channel: string;
  /** Web chat only: "Mobile · Android · Chrome" (src/lib/user-agent.ts); null when unknown. */
  device: string | null;
  /** desktop | mobile | tablet, for the card icon. */
  deviceType: string | null;
  brand: string | null;
  isSandbox: boolean;
  status: TrafficStatus;
  lastRole: string | null;
  lastText: string | null;
  lastAt: string;
  latestCustomerAt: string | null;
  startedAt: string;
  /** Set once the chat has ended (left/closed): the card timer freezes at endedAt − startedAt. */
  endedAt: string | null;
  /** The member's first unanswered message (the response timer starts here); null = answered / ended. */
  waitingSince: string | null;
  /** A human agent has written since the last handoff (reply timer: "Replied" vs "Check"). */
  humanEngaged: boolean;
  /** The human handling the chat: the assigned agent, else whoever last
   *  replied as an agent from the dashboard. null while only the bot is on it. */
  agentName: string | null;
  /** team_agents.id of the assigned agent (for the inbox's agent profile card). */
  agentId: number | null;
  /** Names of everyone supervising this chat. */
  supervisors: string[];
  /** The viewing login supervises this chat. */
  supervisedByMe: boolean;
  /** Should the viewer's "waiting for an agent" chime count this chat? For an
   *  agent only their own chats; for owners/managers every chat. */
  alertsMe: boolean;
  /** Assigned to the viewing agent ("My chats" tab). */
  mine: boolean;
  /** Assigned to a teammate of the viewing agent ("My team chats" tab). */
  teamChat: boolean;
  /** CRM username recorded by CS, else the one the customer stated. */
  username: string | null;
}

// Conversation traffic, not website-presence tracking. A conversation is
// live until the configured session gap expires; handoff state then tells us
// whether the customer is with the bot, waiting, or talking to an operator.
// viewerUserId (agents): also returns the chats this login SUPERVISES and its
// teammates' human-handled open chats (so they can be supervised) — never the
// team's still-on-bot chats.
// q (search): username (CRM or stated), customer/chat id, conversation number
// or message text, over the last 30 days instead of the live 24 h.
// archived=false: the live view (last 24 h, archive excluded). archived=true:
// the Archive tab (last 30 days, archived chats only). See migration 063.
/** scope (owner rule 2026-10-22, by agent Level): 'own' = assigned / supervised
 *  / teammates' chats (as before); 'brands' = + every chat of the brands their
 *  team(s) are assigned (CS); 'all' = every brand (Senior and above). */
// Every open console asks for this list every 5 s (waiting watcher) and every
// 10 s (the list) — identical calls within SHARE_MS share one query (owner
// 2026-10-26: Postgres was using both CPUs and opening a chat took 2–11 s).
// Guard context: protects the database from duplicate polling. False trigger:
// a change shows up to SHARE_MS later — the console polls slower than that,
// and a pushed "customer wrote" event refreshes the open chat, not this list.
const SHARE_MS = 2_000;
const shared = new Map<string, { at: number; p: Promise<TrafficRow[]> }>();
export function listTraffic(...args: Parameters<typeof listTrafficOnce>): Promise<TrafficRow[]> {
  const key = JSON.stringify(args);
  const now = Date.now();
  for (const [k, v] of shared) if (now - v.at > SHARE_MS) shared.delete(k);
  const hit = shared.get(key);
  if (hit) return hit.p;
  const p = listTrafficOnce(...args);
  shared.set(key, { at: now, p });
  p.catch(() => shared.delete(key));
  return p;
}

// range: whole days (report timezone) on when the chat started — JavaFX QA ADM-020
// (2026-12-08: Traffic had no date filter). Within the last 30 days.
async function listTrafficOnce(market: string, assignedAgentId?: number, hideContent = false, agentGroupId?: number | null, viewerUserId?: number | null, q?: string, archived = false, scope: 'own' | 'brands' | 'all' = 'own', range?: { from?: string | null; to?: string | null }): Promise<TrafficRow[]> {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>(
    'SELECT id FROM markets WHERE code=$1', [market.toUpperCase()],
  )).rows[0]?.id;
  if (mid == null) return [];

  const gapMinutes = await getSessionGapMinutes(market);
  const { rows } = await conn.query<{
    conversation_id: number; customer: string; customer_ref: string; returning_visitor: boolean; chat_id: string; channel: string; client_info: ClientInfo | null;
    brand: string | null; state: string; last_role: string | null;
    last_text: string | null; last_at: string; latest_customer_at: string | null; started_at: string;
    handed_off: boolean; human_engaged: boolean; ended_at: string; waiting_since: string | null; agent_name: string | null; agent_id: number | null; supervisors: string[] | null; supervised_by_me: boolean; team_chat: boolean; username: string | null; archived_by: string | null; close_reason: string | null; close_by: string | null; closed_at: string | null; archived_at: string | null;
  }>(
    `SELECT c.id conversation_id,
            -- "BAYPH Customer" / the member's username (migration 059).
            conv_customer_name(c.member_username, c.stated_username, conv_brand(c.brand_id, c.livechat_chat_id)) customer,
            COALESCE(NULLIF(c.customer_id, ''), c.livechat_chat_id) customer_ref,
            -- Returning visitor: the same person had an earlier chat — same LiveChat
            -- customer id, same Telegram chat (a closed chat reopens as a new row
            -- with the same key), or the same member username.
            -- Four separate lookups, each on its own index (owner 2026-10-26: the
            -- single OR'd EXISTS scanned every conversation once per row — 34 ms
            -- × each listed chat, 92% of this query; chats were slow to open).
            ((NULLIF(c.customer_id, '') IS NOT NULL AND EXISTS (SELECT 1 FROM conversations p
                WHERE p.market_id = c.market_id AND p.customer_id = c.customer_id AND p.customer_id IS NOT NULL AND p.customer_id <> '' AND p.id < c.id))
             OR (c.livechat_chat_id NOT LIKE '__sandbox__:%' AND EXISTS (SELECT 1 FROM conversations p
                WHERE p.livechat_chat_id = c.livechat_chat_id AND p.market_id = c.market_id AND p.id < c.id))
             OR (COALESCE(c.member_username, c.stated_username) IS NOT NULL AND (
                  EXISTS (SELECT 1 FROM conversations p WHERE p.member_username IS NOT NULL
                           AND lower(p.member_username) = lower(COALESCE(c.member_username, c.stated_username)) AND p.market_id = c.market_id AND p.id < c.id)
               OR EXISTS (SELECT 1 FROM conversations p WHERE p.stated_username IS NOT NULL
                           AND lower(p.stated_username) = lower(COALESCE(c.member_username, c.stated_username)) AND p.market_id = c.market_id AND p.id < c.id)))) returning_visitor,
            c.livechat_chat_id chat_id, c.client_info, ${END_COLS},
            CASE WHEN c.livechat_chat_id LIKE '__sandbox__:%' THEN 'sandbox' ELSE COALESCE(c.channel, 'livechat') END channel,
            conv_brand(c.brand_id, c.livechat_chat_id) brand,
            c.state,
            lm.role last_role, lm.text last_text,
            to_char(COALESCE(lm.created_at, c.created_at), 'YYYY-MM-DD"T"HH24:MI:SSZ') last_at,
            (SELECT to_char(MAX(cm.created_at), 'YYYY-MM-DD"T"HH24:MI:SSZ') FROM messages cm
              WHERE cm.conversation_id=c.id AND cm.role='customer') latest_customer_at,
            to_char(c.created_at, 'YYYY-MM-DD"T"HH24:MI:SSZ') started_at,
            to_char(COALESCE(c.closed_at, lm.created_at, c.created_at), 'YYYY-MM-DD"T"HH24:MI:SSZ') ended_at,
            -- Response timer (owner request 2026-10-03): the member's FIRST message
            -- since the last reply. A reply = a human agent's message, or the AI's
            -- before the chat was handed off (bot notices after handoff aren't a CS
            -- reply). NULL = nothing unanswered. Millisecond precision for the 1s tick.
            -- A missed-chat handover restarts it at 0 for the new agent (owner 2026-10-21).
            to_char((SELECT CASE WHEN w.ws IS NULL THEN NULL ELSE GREATEST(w.ws, COALESCE(
                       (SELECT max(l.at) FROM agent_missed_log l WHERE l.conversation_id = c.id), '-infinity'::timestamptz)) END
                     FROM (SELECT (SELECT min(cm.created_at) FROM messages cm
                      WHERE cm.conversation_id=c.id AND cm.role='customer'
                        AND cm.created_at > COALESCE((
                              SELECT max(r.created_at) FROM messages r
                               WHERE r.conversation_id=c.id
                                 AND ((r.role='agent' AND NOT COALESCE(r.auto_sent, FALSE)) OR (r.role='bot' AND NOT EXISTS (
                                       SELECT 1 FROM handoff_audit h WHERE h.conversation_id=c.id AND h.created_at <= r.created_at)))
                            ), '-infinity'::timestamptz)) ws) w) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') waiting_since,
            -- ai_paused is the source of truth: every handoff sets it, as do a reopen
            -- and a human reply without a formal handoff; a resumed bot (by hand or
            -- the idle auto-resume) clears it, so that chat is "chatbot" again.
            COALESCE(c.ai_paused, FALSE) handed_off,
            EXISTS (
              SELECT 1 FROM messages am WHERE am.conversation_id=c.id AND am.role='agent' AND NOT COALESCE(am.auto_sent, FALSE)
                AND am.created_at >= COALESCE((SELECT MAX(h.created_at) FROM handoff_audit h WHERE h.conversation_id=c.id), c.created_at)
            ) human_engaged,
            -- A login without an agent profile (owner / manager) that took the chat
            -- over holds it as taken_over_by: show them, not "not assigned"
            -- (RRFX UAT TC-TKO-003). Only a take-over since the latest hand-off.
            COALESCE(ta.name,
              CASE WHEN c.taken_over_at >= COALESCE((SELECT MAX(h.created_at) FROM handoff_audit h WHERE h.conversation_id=c.id), c.created_at) THEN c.taken_over_by END,
              (SELECT am.author_name FROM messages am WHERE am.conversation_id=c.id AND am.role='agent'
                                 AND am.author_name IS NOT NULL ORDER BY am.id DESC LIMIT 1)) agent_name,
            c.assigned_agent_id agent_id,
            COALESCE(c.member_username, c.stated_username) username,
            (SELECT array_agg(cs.username ORDER BY cs.started_at) FROM conversation_supervisors cs WHERE cs.conversation_id=c.id) supervisors,
            EXISTS (SELECT 1 FROM conversation_supervisors cs WHERE cs.conversation_id=c.id AND cs.admin_user_id=$4) supervised_by_me,
            -- "My team chats" tab (owner 2026-10-23): handled by a teammate (shares a team group with the viewer).
            ($4::int IS NOT NULL AND c.assigned_agent_id IN (
               SELECT mate.id FROM team_agents mate JOIN team_agents me ON me.admin_user_id=$4
                WHERE mate.id<>me.id AND EXISTS (SELECT 1 FROM team_agent_groups x JOIN team_agent_groups y ON y.group_id=x.group_id WHERE x.agent_id=mate.id AND y.agent_id=me.id))) team_chat
       FROM conversations c
       LEFT JOIN brands b ON b.id=c.brand_id
       LEFT JOIN team_agents ta ON ta.id=c.assigned_agent_id
       LEFT JOIN LATERAL (
         SELECT m.role, m.text, m.created_at FROM messages m
          WHERE m.conversation_id=c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1
       ) lm ON true
      WHERE c.market_id=$1
        AND (
          $2::int IS NULL OR c.assigned_agent_id=$2
          -- chats this login supervises
          OR EXISTS (SELECT 1 FROM conversation_supervisors cs WHERE cs.conversation_id=c.id AND cs.admin_user_id=$4)
          -- teammates' human-handled open chats (supervisable)
          OR ($4::int IS NOT NULL AND c.state='open' AND c.assigned_agent_id IN (
                SELECT mate.id FROM team_agents mate JOIN team_agents me ON me.admin_user_id=$4
                 WHERE mate.id<>me.id AND EXISTS (SELECT 1 FROM team_agent_groups x JOIN team_agent_groups y ON y.group_id=x.group_id WHERE x.agent_id=mate.id AND y.agent_id=me.id)))
          -- Still-on-bot chats for a brand run by the viewing agent's team,
          -- so they can see incoming traffic before it's escalated to anyone.
          OR ($3::int IS NOT NULL AND c.assigned_agent_id IS NULL AND b.assigned_team_group_id IN (SELECT tag.group_id FROM team_agent_groups tag WHERE tag.agent_id=$2))
          -- By Level: CS → their team's brands (any state); Senior+ → every brand.
          OR $8::text = 'all'
          OR ($8::text = 'brands' AND c.brand_id IN ${agentBrandIdsSql('$2')})
        )
        -- Candidates first, from the indexes: started, or with a message, inside
        -- the window — so the latest-message lookup runs on those, not on every
        -- conversation in the market. Implied by the exact test below.
        AND (c.created_at >= NOW() - ($5::text)::interval
             OR c.id IN (SELECT wm.conversation_id FROM messages wm WHERE wm.created_at >= NOW() - ($5::text)::interval))
        AND COALESCE(lm.created_at, c.created_at) >= NOW() - ($5::text)::interval
        -- In the archive while archived_at >= last activity (a new message brings it back).
        -- A search from Traffic also finds archived chats ("Searching the last 30 days"):
        -- a chat closed and archived after its username was saved was unfindable (RRFX TC-TRF-002 / TC-ARC-010).
        AND (($6::text IS NOT NULL AND NOT $7::boolean)
             OR (c.archived_at IS NOT NULL AND c.archived_at >= COALESCE(lm.created_at, c.created_at)) = $7::boolean)
        AND ($6::text IS NULL OR ${searchSql('$6')})
        AND ($9::date IS NULL OR c.created_at >= ($9::date)::timestamp AT TIME ZONE '${reportTz()}')
        AND ($10::date IS NULL OR c.created_at < ($10::date + 1)::timestamp AT TIME ZONE '${reportTz()}')
      ORDER BY COALESCE(lm.created_at, c.created_at) DESC
      LIMIT 200`,
    [mid, assignedAgentId ?? null, agentGroupId ?? null, viewerUserId ?? null, archived || q?.trim() || range?.from || range?.to ? '30 days' : '24 hours', q?.trim() ? likeParam(q) : null, archived, assignedAgentId == null ? 'own' : scope,
      range?.from ?? null, range?.to ?? null],
  );

  const liveAfter = Date.now() - gapMinutes * 60_000;
  const idle = await idleMinutes(market);
  return rows.map((r) => {
    const live = r.state !== 'closed' && new Date(r.last_at).getTime() >= liveAfter;
    let status: TrafficStatus = 'left';
    if (live && !r.handed_off) status = 'chatbot';
    else if (live && r.human_engaged) status = 'human';
    else if (live && r.handed_off) status = 'waiting';
    return {
      conversationId: r.conversation_id, customer: r.customer, customerRef: r.customer_ref, returning: r.returning_visitor, chatId: r.chat_id,
      archivedBy: archived ? r.archived_by : null,
      ended: chatEndLine({ ...r, closed: r.state === 'closed', archived_at: archived ? r.archived_at : null }, idle),
      channel: r.channel, device: clientLabel(r.client_info), deviceType: r.client_info?.device ?? null, brand: r.brand, isSandbox: r.chat_id.startsWith('__sandbox__:'), status,
      lastRole: hideContent ? null : r.last_role,
      lastText: hideContent ? null : r.last_text, lastAt: r.last_at, startedAt: r.started_at,
      // Ended chat: when it ended (closed_at, else the last message) — the card's timer stops there.
      endedAt: status === 'left' ? (r.state === 'closed' ? r.ended_at : r.last_at) : null,
      // Ticking response timer on the card — live chats only.
      waitingSince: status === 'left' ? null : r.waiting_since,
      humanEngaged: !!r.human_engaged,
      latestCustomerAt: r.latest_customer_at,
      agentName: r.agent_name,
      agentId: r.agent_id,
      supervisors: r.supervisors ?? [],
      supervisedByMe: r.supervised_by_me,
      alertsMe: assignedAgentId == null || r.agent_id === assignedAgentId,
      mine: assignedAgentId != null && r.agent_id === assignedAgentId,
      teamChat: !!r.team_chat,
      username: r.username,
    };
  });
}

// ── Archive (owner request 2026-10-03) ──────────────────────────────────────
// Last activity of a conversation, as used by the archive rule.
const LAST_ACTIVITY = `COALESCE((SELECT max(m.created_at) FROM messages m WHERE m.conversation_id = c.id), c.created_at)`;

/** Move a chat into (archive=true) or out of the archive. Moving one out
 *  leaves archived_by = 'kept:<user>' so runClosedArchive doesn't put it
 *  straight back (archived_by is only shown while archived_at is set). */
export async function setArchived(market: string, id: number, archive: boolean, by: string): Promise<boolean> {
  const r = await (await db()).query(
    `UPDATE conversations c SET archived_at = CASE WHEN $3 THEN NOW() END, archived_by = CASE WHEN $3 THEN $4 ELSE 'kept:' || $4 END
      WHERE c.id = $2 AND c.market_id = (SELECT id FROM markets WHERE code = $1)`,
    [market.toUpperCase(), id, archive, by],
  );
  return (r.rowCount ?? 0) > 0;
}

/** Market codes that have chats — the archive sweeps run for each (owner
 *  2026-12-06: JAVAFX chats are filed under JAVA, not this server's market, and
 *  never reached Archive because the sweeps only ran for instanceMarket()). */
export async function marketsWithChats(): Promise<string[]> {
  const { rows } = await (await db()).query<{ code: string }>('SELECT m.code FROM markets m WHERE EXISTS (SELECT 1 FROM conversations c WHERE c.market_id = m.id) ORDER BY m.id');
  return rows.map((r) => r.code);
}

// Auto-archive: every chat that ENDED before today (Asia/Manila) — closed, or
// idle past the session gap — whose last activity is before today's midnight.
// GUARD: never archives a live chat (still within the session gap and not
// closed). False trigger: a customer who went quiet yesterday and comes back
// today — their new message takes the chat out of the archive by itself.
export async function runAutoArchive(market: string): Promise<number> {
  const gapMinutes = await getSessionGapMinutes(market);
  const r = await (await db()).query(
    `UPDATE conversations c SET archived_at = NOW(), archived_by = 'auto'
      WHERE c.market_id = (SELECT id FROM markets WHERE code = $1)
        AND (c.archived_at IS NULL OR c.archived_at < ${LAST_ACTIVITY})
        AND ${LAST_ACTIVITY} < (date_trunc('day', NOW() AT TIME ZONE 'Asia/Manila') AT TIME ZONE 'Asia/Manila')
        AND (c.state = 'closed' OR ${LAST_ACTIVITY} < NOW() - make_interval(mins => $2))`,
    [market.toUpperCase(), gapMinutes],
  );
  return r.rowCount ?? 0;
}

// Closed-chat auto-archive (owner request 2026-10-16): a chat that has ENDED
// (state = 'closed' — agent/console close, customer left, LiveChat timeout,
// idle close) moves to Archive on the next sweep, so nobody has to click
// "Move to Archive" on each one.
// GUARD: only closed chats, so a live or queued chat never disappears from
// Traffic. False trigger: an agent who wants a closed chat kept in Traffic —
// moving it out of the archive marks it archived_by = 'kept:<user>' and this
// sweep leaves it alone (the nightly runAutoArchive still files it after
// midnight). A reopen clears the mark.
export async function runClosedArchive(market: string): Promise<number> {
  const r = await (await db()).query(
    `UPDATE conversations c SET archived_at = NOW(), archived_by = 'closed'
      WHERE c.market_id = (SELECT id FROM markets WHERE code = $1)
        AND c.state = 'closed'
        AND (c.archived_at IS NULL OR c.archived_at < ${LAST_ACTIVITY})
        AND (c.archived_by IS NULL OR c.archived_by NOT LIKE 'kept:%')`,
    [market.toUpperCase()],
  );
  return r.rowCount ?? 0;
}

// Closed-chat auto "Resume bot" (owner request 2026-10-16): an ended chat
// drops its human pause, so it no longer shows "Resume bot" and a member who
// comes back meets the AI. The assigned agent is KEPT — it's who handled the
// chat (history, reports, the agent's own Archive). Safe for risk chats too:
// a returning member gets a fresh conversation row anyway, and a reopen for
// follow-up pauses the AI again (team.ts reopenConversation).
export async function runClosedResume(market: string): Promise<number> {
  const r = await (await db()).query(
    `UPDATE conversations c SET ai_paused = FALSE
      WHERE c.market_id = (SELECT id FROM markets WHERE code = $1)
        AND c.state = 'closed' AND c.ai_paused`,
    [market.toUpperCase()],
  );
  return r.rowCount ?? 0;
}

// AI idle auto-archive (owner request 2026-10-03): a chat where the member
// talked ONLY with the AI, and the AI's last reply has gone unanswered for
// N minutes (ai_idle_archive_minutes, default 30), moves to Archive by itself.
// GUARD: never archives a chat a human is part of or waiting for — any
// handoff_audit row, an assigned/taken-over agent, AI paused, or any agent
// message — so a customer queued for an agent never disappears from Traffic.
// False trigger: a member who is just slow to reply — their next message
// brings the chat back out of the archive by itself (archived_at < last
// activity). Bypass: set ai_idle_archive_minutes higher (max 1440).
export async function runAiIdleArchive(market: string, minutes: number): Promise<number> {
  const r = await (await db()).query(
    `WITH last_turn AS (
       SELECT DISTINCT ON (conversation_id) conversation_id, role, created_at
         FROM messages ORDER BY conversation_id, created_at DESC, id DESC
     )
     UPDATE conversations c SET archived_at = NOW(), archived_by = 'ai-idle'
       FROM last_turn lt
      WHERE lt.conversation_id = c.id
        AND c.market_id = (SELECT id FROM markets WHERE code = $1)
        AND (c.archived_at IS NULL OR c.archived_at < lt.created_at)
        AND lt.role = 'bot'
        AND lt.created_at <= NOW() - make_interval(mins => $2)
        AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role = 'customer')
        AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role = 'agent')
        AND NOT EXISTS (SELECT 1 FROM handoff_audit h WHERE h.conversation_id = c.id)
        AND c.assigned_agent_id IS NULL AND c.taken_over_by IS NULL AND NOT c.ai_paused`,
    [market.toUpperCase(), minutes],
  );
  return r.rowCount ?? 0;
}

// In-process pub/sub for pushing live "a chat was just assigned to you"
// notifications to an agent's open dashboard tab. A single PM2 fork process
// serves the whole app, so a plain in-memory EventEmitter is enough — no
// Redis/external bus needed. Not persisted: an agent who wasn't connected at
// publish time simply relies on the dashboard's existing periodic poll to
// pick up the new assignment on its next tick.
import { EventEmitter } from 'node:events';

export interface AgentAssignedEvent {
  /** 'missed': the agent didn't reply in time, the chat moved on, and they
   *  were switched to not accepting. 'message': the customer just wrote in a
   *  chat assigned to this agent — the console refreshes it at once instead
   *  of on its next poll (owner 2026-10-19: agent-side delay). */
  type: 'assigned' | 'missed' | 'message';
  conversationId: number;
  /** 'assigned' after another agent missed it: the console says "Agent idle,
   *  chat handover" instead of the chime (owner 2026-10-21). */
  handoverFrom?: string;
  chatId: string;
  customer?: string;
}

const bus = new EventEmitter();
bus.setMaxListeners(0); // unbounded: one listener per open agent dashboard tab

function channel(agentId: number): string {
  return `agent:${agentId}`;
}

// Presence: an agent is ONLINE while their dashboard holds this event stream
// open (or did within ONLINE_GRACE_MS — the browser reconnects a dropped
// stream after ~5 s). Auto-assignment only goes to online agents, so an agent
// who closed the browser without logging out isn't handed chats (owner
// request 2026-10-01: "if I'm logged in as agent, the AI should auto-assign").
const ONLINE_GRACE_MS = 60_000;
const lastGone = new Map<number, number>();

export function subscribe(agentId: number, cb: (event: AgentAssignedEvent) => void): () => void {
  bus.on(channel(agentId), cb);
  return () => { bus.off(channel(agentId), cb); if (bus.listenerCount(channel(agentId)) === 0) lastGone.set(agentId, Date.now()); };
}

export function isAgentOnline(agentId: number): boolean {
  if (bus.listenerCount(channel(agentId)) > 0) return true;
  const gone = lastGone.get(agentId);
  return gone != null && Date.now() - gone < ONLINE_GRACE_MS;
}

/** Of these agent ids, the ones online right now. */
export function onlineAgentIds(ids: number[]): number[] {
  return ids.filter(isAgentOnline);
}

export function publish(agentId: number, event: AgentAssignedEvent): void {
  bus.emit(channel(agentId), event);
}

/** Broadcast to every open console (all roles): these chats changed on the
 *  Traffic board — the tab refetches its (role-filtered) lists. Ids only, no
 *  content. Fed by traffic-notify.ts. Not part of agent presence. */
export interface TrafficChangedEvent {
  type: 'traffic';
  conversationIds: number[];
}

const TRAFFIC = 'traffic';

export function subscribeTraffic(cb: (event: TrafficChangedEvent) => void): () => void {
  bus.on(TRAFFIC, cb);
  return () => { bus.off(TRAFFIC, cb); };
}

export function publishTraffic(conversationIds: number[]): void {
  bus.emit(TRAFFIC, { type: 'traffic', conversationIds } satisfies TrafficChangedEvent);
}

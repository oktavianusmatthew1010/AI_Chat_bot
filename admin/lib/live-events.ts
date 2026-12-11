// Window events the console uses to refresh at once when the server pushes a
// change over the event stream (/agent-events, connectLiveEvents below)
// instead of waiting for the next poll (owner 2026-10-18/19: FRT, agent-side
// delay; new chats / handovers showed ~5 s late on the dashboard).
/** The chat list should reload (a chat was assigned, a customer wrote, a chat was handed over …). */
export const CHATS_CHANGED_EVENT = 'aics-chats-changed';
/** One conversation changed; detail = { conversationId }. */
export const CONV_CHANGED_EVENT = 'aics-conv-changed';

export type LiveEvent =
  | { type: 'assigned' | 'missed' | 'message'; conversationId: number; chatId: string; handoverFrom?: string }
  | { type: 'traffic'; conversationIds: number[] };

/** Tell the open lists / chats to refetch now. */
export function announceChanged(conversationIds: number[]): void {
  window.dispatchEvent(new CustomEvent(CHATS_CHANGED_EVENT));
  for (const conversationId of conversationIds) window.dispatchEvent(new CustomEvent(CONV_CHANGED_EVENT, { detail: { conversationId } }));
}

/** Listen for CHATS_CHANGED_EVENT; returns the remover (for useEffect cleanup). */
export function onChatsChanged(cb: () => void): () => void {
  window.addEventListener(CHATS_CHANGED_EVENT, cb);
  return () => window.removeEventListener(CHATS_CHANGED_EVENT, cb);
}

/** One event stream per tab (mounted by TrafficAlerts / AgentAssignedAlerts,
 *  which page.tsx mounts by role — never both). 'traffic' pushes are handled
 *  here; the rest go to onEvent. A reconnect refetches once, for whatever
 *  changed while the stream was down. Returns the closer. */
export function connectLiveEvents(url: string, onEvent: (event: LiveEvent) => void): () => void {
  let es: EventSource | null = null;
  let reconnectTimer: number | undefined;
  let dropped = false;
  let closed = false;
  const connect = () => {
    es = new EventSource(url);
    es.onopen = () => { if (dropped) announceChanged([]); dropped = false; };
    es.onmessage = (msg) => {
      if (!msg.data) return; // heartbeat/comment lines carry no `data:` field
      let event: LiveEvent;
      try { event = JSON.parse(msg.data) as LiveEvent; } catch { return; }
      if (event.type === 'traffic') { announceChanged(event.conversationIds ?? []); return; }
      onEvent(event);
    };
    es.onerror = () => {
      dropped = true;
      // Let the BROWSER reconnect (it retries on its own, every `retry:` ms
      // the server sets) — its own retry isn't a page timer, so it isn't
      // slowed down in a background tab. A page setTimeout is: Chrome holds
      // background-tab timers to once a minute, so an agent working in other
      // tabs reconnected up to a minute late and missed new chats meanwhile
      // (owner 2026-10-20). Only a stream the browser gave up on (CLOSED) is
      // reopened by hand.
      if (es?.readyState === EventSource.CLOSED && !closed) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = window.setTimeout(connect, 2000);
      }
    };
  };
  connect();
  // Coming back to the tab, or back online: refetch now, and reopen the
  // stream if the browser had given up on it.
  const catchUp = () => {
    if (document.visibilityState !== 'visible' || closed) return;
    if (!es || es.readyState === EventSource.CLOSED) connect();
    announceChanged([]);
  };
  document.addEventListener('visibilitychange', catchUp);
  window.addEventListener('online', catchUp);
  window.addEventListener('focus', catchUp);
  return () => {
    closed = true; window.clearTimeout(reconnectTimer); es?.close();
    document.removeEventListener('visibilitychange', catchUp);
    window.removeEventListener('online', catchUp);
    window.removeEventListener('focus', catchUp);
  };
}

/** Polls `fn` every `ms` while the tab is visible, and once more the moment it
 *  becomes visible again. The live push above does the real-time work; this is
 *  the safety net, slowed down to take load off the server (owner 2026-10-30:
 *  ~16 polls/s from open consoles on a 2-CPU box). Returns the stopper. */
export function pollWhileVisible(fn: () => void, ms: number): () => void {
  const t = window.setInterval(() => { if (document.visibilityState === 'visible') fn(); }, ms);
  const onVis = () => { if (document.visibilityState === 'visible') fn(); };
  document.addEventListener('visibilitychange', onVis);
  return () => { window.clearInterval(t); document.removeEventListener('visibilitychange', onVis); };
}


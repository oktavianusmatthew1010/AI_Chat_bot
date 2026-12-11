// Agent replies in flight, per conversation (owner 2026-10-26, #72459: Lori
// pressed send 23.5 s into the 25 s window; the send took ~3 s, the missed-chat
// sweep saw no agent message yet and reassigned the chat to Thea, then Lori's
// greeting landed on Thea's chat). The sweep skips a chat whose assigned agent
// is mid-send: pressing send in time counts as replying in time. Single Node
// process (the admin API and the sweep share it).
// Guard context: protects a reply already sent from racing the reassignment.
// False trigger: a send that hangs — its mark expires after MAX_AGE_MS, so the
// chat is reassigned on the next sweep after that. Bypass: none needed.
const MAX_AGE_MS = 30_000;
const inflight = new Map<number, { at: number; token: number }>();
let seq = 0;

export function beginAgentSend(conversationId: number): () => void {
  const token = ++seq;
  inflight.set(conversationId, { at: Date.now(), token });
  return () => { if (inflight.get(conversationId)?.token === token) inflight.delete(conversationId); };
}

export function conversationsWithAgentSendInFlight(now = Date.now()): number[] {
  const out: number[] = [];
  for (const [id, x] of inflight) { if (now - x.at > MAX_AGE_MS) inflight.delete(id); else out.push(id); }
  return out;
}

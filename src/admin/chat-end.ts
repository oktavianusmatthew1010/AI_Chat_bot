// How a chat ended, in the owner's three statuses (2026-10-14) — shown under
// the last message in the transcript and on the Archive / Traffic lists:
//   Member left chat   the customer left or closed it
//   Agent closed chat  an agent closed it (LiveChat or the console)
//   Chat archived      it ended on its own: timeout, auto-archive, or a chat
//                      closed before the reason was recorded. Inactivity
//                      (no reply after our last message) reads
//                      "Archived - 5 min inactivity" (owner 2026-10-14),
//                      with the market's configured minutes.
// The finer reason stays in `detail` (tooltip).

export type EndStatus = 'member_left' | 'agent_closed' | 'archived';
export type EndRow = { close_reason: string | null; close_by: string | null; closed_at: string | null; archived_at: string | null; archived_by: string | null };

/** SELECT columns for EndRow (conversations aliased `c`); close_by resolves a
 *  console login to the agent profile name. */
export const END_COLS = `c.close_reason, c.archived_by,
            COALESCE((SELECT ta.name FROM admin_users u JOIN team_agents ta ON ta.admin_user_id = u.id WHERE u.username = c.close_by LIMIT 1), c.close_by) close_by,
            to_char(COALESCE(c.close_reason_at, c.closed_at),'YYYY-MM-DD"T"HH24:MI:SSZ') closed_at,
            to_char(c.archived_at,'YYYY-MM-DD"T"HH24:MI:SSZ') archived_at`;

const DETAIL: Record<string, string> = {
  customer_left: 'customer left the chat',
  customer_button: 'customer closed the chat',
  auto_closed: 'chat timed out',
  idle_closed: 'no reply from the customer',
  human_idle_closed: 'no reply to the agent',
  chat_inactive: 'chat was no longer active',
  customer_blocked_bot: 'the member blocked the Telegram bot or deleted the chat',
  session_expired: 'no activity past the session gap — the customer came back as a new chat',
};

/** The market's inactivity minutes: idle_close_after_minutes (idle sweep),
 *  ai_idle_archive_minutes (AI-only chat archive) and human_idle_close_minutes
 *  (human-handled chat). */
export type IdleMinutes = { close: number; archive: number; human?: number };

export function chatEndLine(c: EndRow & { closed: boolean }, idle?: IdleMinutes): { status: EndStatus; label: string; detail: string | null; atIso: string | null } | null {
  if (!c.closed && !c.archived_at) return null;
  const atIso = (c.close_reason ? c.closed_at : null) ?? c.archived_at ?? c.closed_at;
  if (c.close_reason === 'customer_left' || c.close_reason === 'customer_button') {
    return { status: 'member_left', label: 'Member left chat', detail: DETAIL[c.close_reason]!, atIso };
  }
  if (c.close_reason === 'customer_blocked_bot') {
    return { status: 'member_left', label: 'Member blocked the bot', detail: DETAIL[c.close_reason]!, atIso };
  }
  if (c.close_reason === 'agent_closed' || c.close_reason === 'console_closed') {
    const by = (c.close_by ?? '').split('@')[0];
    return { status: 'agent_closed', label: by ? `Agent closed chat (${by})` : 'Agent closed chat', detail: by ? `closed by ${by}` : null, atIso };
  }
  const idleMin = c.close_reason === 'idle_closed' ? idle?.close
    : c.close_reason === 'human_idle_closed' ? idle?.human
    : !c.close_reason && c.archived_at && c.archived_by === 'ai-idle' ? idle?.archive : undefined;
  if (idleMin) return { status: 'archived', label: `Archived - ${idleMin} min inactivity`, detail: `no reply from the customer for ${idleMin} min`, atIso };
  let detail = c.close_reason ? DETAIL[c.close_reason] ?? null : null;
  if (!detail && c.archived_at && c.archived_by) {
    detail = c.archived_by === 'auto' ? 'ended before today' : c.archived_by === 'ai-idle' ? 'no reply from the customer'
      : c.archived_by === 'closed' ? 'chat closed' : `archived by ${c.archived_by}`;
  }
  return { status: 'archived', label: 'Chat archived', detail, atIso };
}

export async function idleMinutes(market: string): Promise<IdleMinutes> {
  const { getIdleCloseAfterMinutes, getAiIdleArchiveMinutes, getHumanIdleCloseMinutes } = await import('../config/store.js');
  const [close, archive, human] = await Promise.all([getIdleCloseAfterMinutes(market), getAiIdleArchiveMinutes(market), getHumanIdleCloseMinutes(market)]);
  return { close, archive, human };
}

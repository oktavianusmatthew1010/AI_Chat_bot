// Auto FRT (ReqAI TKT-1013, owner 2026-11-12): with the market setting
// "Auto FRT" Active, the moment a handed-off chat is assigned to a human agent
// the AI sends ONE welcome message in that agent's name, so the member is
// greeted at once; the agent then handles the rest. Not active (default) = the
// agent sends the first reply by hand, as before.
//
// Guard context — what this protects against and what it must never break:
// - Sent at most once per chat: a reassignment (missed chat, hand-over) never
//   greets the member a second time.
// - Never sent when the agent already wrote after the assignment or the chat is
//   closed. Risk escalations ARE greeted too (owner 2026-11-13, chat #151127 —
//   was skipped until then): the risk console script is sent first and the
//   human handoff always happens; the welcome only follows them.
// - Stored as role 'agent' with auto_sent = TRUE and sent_via '…:auto-frt'.
//   It COUNTS as the agent's reply for the 25-second missed-chat check and
//   ends the Fast Reply chips (owner 2026-11-12: no "returned to the queue"
//   line, no greeting chip, when Auto FRT is Active) and it is the first
//   response in the agent FRT / FRT-breach report (ReqAI TKT-1032, 2026-11-12).
//   Only the bot auto-resume timers still wait for the agent's OWN reply, so an
//   agent who never writes is still caught (the bot takes the chat back).
// Bypass: set Auto FRT to "Not active" in Settings (owner / manager).
import { db } from '../db/pool.js';
import { getAutoFrtEnabled } from '../config/store.js';
import { logger } from '../lib/logger.js';
import { sendAgentReplyToConversation } from './conversation-reply.js';

// Requester wording (ReqAI TKT-1013 follow-up 2026-11-12), always in BOTH
// languages, English then Tagalog (owner 2026-11-12) — the Tagalog line is the
// team's own canned greeting wording. `lang` no longer changes the text.
export function autoFrtText(lang: string, agentName: string, market?: string): string {
  const name = agentName.trim();
  if (market === 'JAVA' || market === 'JAVAFX') {
    if (lang === 'en') return `Hi, thanks for waiting! This is ${name}. Please allow me up to 3 minutes to review your conversation. 😊`;
    return `Terima kasih sudah menunggu! Saya ${name}. Mohon tunggu hingga 3 menit sementara saya meninjau percakapan Anda. 😊`;
  }
  return `Hi, thanks for waiting! This is ${name}. Please allow me up to 3 minutes to review your conversation to assist you further. 😊\n\n`
    + `Hi po, salamat sa paghihintay! Ako po si ${name}. Pakihintay lang po ng hanggang 3 minuto habang nire-review ko ang inyong conversation upang mas matulungan ko po kayo. 😊`;
}

/** Sends the Auto FRT welcome for a chat just assigned to `agentId`. Never throws. */
export async function sendAutoFrtGreeting(convId: number, agentId: number, lang: string): Promise<boolean> {
  try {
    const conn = await db();
    const row = (await conn.query<{ market: string; state: string; assigned: number | null; assigned_at: Date | null; agent: string | null; greeted: boolean; replied: boolean }>(
      `SELECT mk.code market, c.state, c.assigned_agent_id assigned, c.assigned_at,
              (SELECT a.name FROM team_agents a WHERE a.id = $2) agent,
              EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role = 'agent' AND m.sent_via LIKE '%:auto-frt') greeted,
              EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role = 'agent' AND NOT COALESCE(m.auto_sent, FALSE)
                        AND m.created_at >= COALESCE(c.assigned_at, c.created_at)) replied
         FROM conversations c JOIN markets mk ON mk.id = c.market_id WHERE c.id = $1`, [convId, agentId])).rows[0];
    if (!row || !(await getAutoFrtEnabled(row.market))) return false;
    if (row.state !== 'open' || row.assigned !== agentId || !row.agent?.trim() || row.greeted || row.replied) return false;
    const res = await sendAgentReplyToConversation(row.market, convId, autoFrtText(lang, row.agent, row.market), row.agent.trim(), { auto: true });
    if (!res.ok) { logger.warn({ conv: convId, reason: res.reason }, 'auto FRT greeting not delivered'); return false; }
    return true;
  } catch (err) {
    logger.warn({ err: String(err), conv: convId }, 'auto FRT greeting failed');
    return false;
  }
}

// WhatsApp idle nudge + auto-close for JAVA (QA ADMWA-023, 2026-12-17). The
// LiveChat sweep in server.ts only covers the instance's own market and
// channel='livechat'; the web widget times itself in the browser. WhatsApp had
// neither, so "Nudge after 1 minute" / "Auto-close 5 minutes" did nothing.
//
// GUARD (rule 4c):
//   Protects: a chat a human has or is queued for (ai_paused / assigned), a risk
//   escalation no human has answered, and a customer who was never answered
//   (only a chat whose LAST message is the AI's is nudged).
//   RECENT_MIN protects old open chats: without it the first run after a deploy
//   or an outage would message every customer who ever left a chat open.
//   False trigger: a customer who is just slow — writing again keeps / reopens
//   the chat. Bypass: idle_followup_minutes / idle_close_minutes in Settings.
import { db } from '../../db/pool.js';
import { getIdleFollowupMinutes, getIdleCloseAfterMinutes } from '../../config/store.js';
import { getIdleCloseMessage } from '../../lib/chat-buttons.js';
import { logger } from '../../lib/logger.js';
import { waClientForChat, waNumberForChat } from './config.js';

const RECENT_MIN = 30;
const ELIGIBLE = `m.code = $1 AND c.state = 'open' AND c.livechat_chat_id LIKE 'wa:%'
  AND NOT c.ai_paused AND c.assigned_agent_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM handoff_audit h WHERE h.conversation_id = c.id AND h.risk_category IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM messages a WHERE a.conversation_id = c.id AND a.role = 'agent' AND NOT COALESCE(a.auto_sent, FALSE) AND a.created_at >= h.created_at))`;
const LAST = `JOIN LATERAL (SELECT id, role, sent_via, created_at FROM messages WHERE conversation_id = c.id AND role IN ('customer','bot','agent') ORDER BY id DESC LIMIT 1) l ON TRUE`;

type Send = (chatKey: string, text: string) => Promise<void>;
const sendWa: Send = async (chatKey, text) => {
  const client = await waClientForChat(chatKey);
  if (!client || !(await waNumberForChat(chatKey))?.enabled) throw new Error('WhatsApp number is off or removed');
  await client.sendText(chatKey, text);
};

export async function runWaIdle(market: string, send: Send = sendWa): Promise<{ nudged: number; closed: number }> {
  const conn = await db();
  const { conversationLocalLang } = await import('../../admin/translate.js');
  const { IDLE_FOLLOWUP, surveyLangOf } = await import('../../feedback/survey.js');
  const langOf = async (id: number) => surveyLangOf((await conversationLocalLang(id).catch(() => null))?.code ?? 'id');
  const nudgeMin = await getIdleFollowupMinutes(market);
  let nudged = 0, closed = 0;

  const due = (await conn.query<{ id: number; chat: string; last: number }>(
    `SELECT c.id, c.livechat_chat_id chat, l.id AS last FROM conversations c JOIN markets m ON m.id = c.market_id ${LAST}
      WHERE ${ELIGIBLE} AND l.role = 'bot' AND COALESCE(l.sent_via, '') <> 'whatsapp-idle'
        AND l.created_at <= NOW() - make_interval(mins => $2) AND l.created_at > NOW() - make_interval(mins => $2 + ${RECENT_MIN})
      ORDER BY l.id LIMIT 20`, [market, nudgeMin])).rows;
  for (const r of due) {
    const text = IDLE_FOLLOWUP[await langOf(r.id)];
    const eventId = `wa-idle:${r.id}:${r.last}`;
    // The row is the claim: a second sweep cannot send the same nudge again.
    const claim = await conn.query(
      `INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via, auto_sent) VALUES ($1, $2, 'bot', $3, 'whatsapp-idle', TRUE)
       ON CONFLICT (livechat_event_id) DO NOTHING`, [r.id, eventId, text]);
    if (!claim.rowCount) continue;
    try { await send(r.chat, text); nudged += 1; } catch (err) {
      await conn.query('DELETE FROM messages WHERE livechat_event_id = $1', [eventId]).catch(() => {});
      logger.warn({ err: String(err), conversationId: r.id }, 'whatsapp idle nudge failed');
    }
  }

  const ended = (await conn.query<{ id: number; chat: string }>(
    `UPDATE conversations SET state = 'closed', close_reason = 'idle_closed'
      WHERE state = 'open' AND id IN (SELECT c.id FROM conversations c JOIN markets m ON m.id = c.market_id ${LAST}
        WHERE ${ELIGIBLE} AND l.sent_via = 'whatsapp-idle' AND l.created_at <= NOW() - make_interval(mins => $2))
      RETURNING id, livechat_chat_id chat`, [market, await getIdleCloseAfterMinutes(market)])).rows;
  for (const r of ended) {
    closed += 1;
    const text = await getIdleCloseMessage(market, await langOf(r.id));
    try {
      await send(r.chat, text);
      await conn.query(
        `INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via, auto_sent) VALUES ($1, $2, 'bot', $3, 'whatsapp', TRUE)
         ON CONFLICT (livechat_event_id) DO NOTHING`, [r.id, `wa-idle-close:${r.id}`, text]);
      await (await import('./wa-survey.js')).startWaSurvey(r.id);
    } catch (err) { logger.warn({ err: String(err), conversationId: r.id }, 'whatsapp idle close message failed'); }
  }
  return { nudged, closed };
}

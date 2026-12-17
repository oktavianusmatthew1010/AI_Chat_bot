// A CS answering from the WhatsApp app on the linked phone (QA ADMWA-025).
// WAHA reports it on the `message.any` event as fromMe with source 'app'; the
// agent message is stored and the AI goes silent on the chat, like a reply
// typed in LiveChat's own UI (recordLiveChatAgentMessage).
//
// GUARD (rule 4c): only source 'app' counts. Everything this platform sends
// also comes back as fromMe, with source 'api' — taking that for a human would
// silence the AI after its own first answer. A missing source is ignored for
// the same reason. False trigger: an auto-reply set up inside the WhatsApp
// Business app. Bypass: Resume bot in the console.
import { db } from '../../db/pool.js';
import { isPersonalChat, waChatKey } from './normalize.js';
import type { WahaMessagePayload } from './types.js';

export function phoneReplyChat(p: WahaMessagePayload | null | undefined): string | null {
  if (!p?.fromMe || p.source !== 'app') return null;
  const key = (p._data?.key ?? {}) as Record<string, unknown>;
  return [p.to, key.remoteJid].find((x): x is string => typeof x === 'string' && isPersonalChat(x)) ?? null;
}

export async function recordPhoneReply(p: WahaMessagePayload, marketId: number, companyId: number, numberId: number | null): Promise<boolean> {
  const to = phoneReplyChat(p);
  if (!to) return false;
  const conn = await db();
  const conv = (await conn.query<{ id: number }>(
    "SELECT id FROM conversations WHERE livechat_chat_id = $1 AND state = 'open' ORDER BY id DESC LIMIT 1", [waChatKey(marketId, companyId, to, numberId)])).rows[0];
  if (!conv) return false;
  const text = (p.body ?? '').trim().slice(0, 16_000) || (p.hasMedia ? '[Lampiran dikirim dari HP]' : '');
  if (!text) return false;
  const ins = await conn.query(
    `INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via, auto_sent, author_name)
     VALUES ($1, $2, 'agent', $3, 'whatsapp-phone', FALSE, 'WhatsApp (HP)') ON CONFLICT (livechat_event_id) DO NOTHING`,
    [conv.id, `wa:phone:${numberId ?? companyId}:${p.id}`, text]);
  if (!ins.rowCount) return false;
  await conn.query('UPDATE conversations SET ai_paused = TRUE WHERE id = $1', [conv.id]);
  return true;
}

// Human-reply path for the Conversations menu, so an operator can continue a
// handed-off chat without leaving the dashboard. This is the ONLY way to
// reach a Telegram customer — Telegram's Bot API has no "agent joins the
// chat" concept, a human can't just add themselves to that 1:1 DM the way a
// LiveChat agent joins a chat via their own seat — but it also covers
// LiveChat conversations, so an operator can reply from this one menu
// regardless of which channel the customer came in on.
import { db } from '../db/pool.js';
import { logger } from '../lib/logger.js';

export interface ReplyResult {
  ok: boolean;
  code?: number;
  reason?: string;
  /** The same reply was already sent moments ago — nothing sent again. */
  duplicate?: boolean;
}

// One agent reply, sent once (owner 2026-10-24, #62237: the same reply reached
// the member 21 times in ~1 s — repeated sends from the console). The same
// agent + chat + text within DUP_WINDOW_MS counts as the same reply. Claimed
// SYNCHRONOUSLY, before any await, so simultaneous requests can't all pass
// (single Node process). A failed send releases the claim so a retry works.
// Guard context: protects the member from duplicate messages. False trigger:
// an agent who really means to send the identical text twice within 10 s —
// the second is dropped; they can send it again after 10 s. Bypass: any
// change to the text.
const DUP_WINDOW_MS = 10_000;
const recentReplies = new Map<string, number>();
function claimReply(id: number, byUser: string, text: string): string | null {
  const now = Date.now();
  for (const [k, t] of recentReplies) if (now - t > DUP_WINDOW_MS) recentReplies.delete(k);
  const key = `${id}\u0000${byUser}\u0000${text.trim()}`;
  if (recentReplies.has(key)) return null;
  recentReplies.set(key, now);
  return key;
}

export async function sendAgentReplyToConversation(
  market: string,
  id: number,
  text: string,
  byUser: string,
  opts: { auto?: boolean } = {},
): Promise<ReplyResult> {
  const claim = claimReply(id, byUser, text);
  if (!claim) return { ok: true, duplicate: true };
  const res = await sendAgentReplyOnce(market, id, text, byUser, opts);
  if (!res.ok) recentReplies.delete(claim);
  return res;
}

async function sendAgentReplyOnce(
  market: string,
  id: number,
  text: string,
  byUser: string,
  opts: { auto?: boolean } = {},
): Promise<ReplyResult> {
  const conn = await db();
  const conv = (await conn.query<{ id: number; chat: string; channel: string; telegram_bot_token: string | null }>(
    `SELECT c.id, c.livechat_chat_id chat, c.channel, b.telegram_bot_token
       FROM conversations c JOIN markets m ON m.id = c.market_id
       LEFT JOIN brands b ON b.id=c.brand_id
      WHERE c.id = $1 AND m.code = $2`,
    [id, market.toUpperCase()],
  )).rows[0];
  if (!conv) return { ok: false, code: 404, reason: 'not found' };

  // A "Test the AI" sandbox conversation has no real customer on the other
  // end — chat.startsWith('__sandbox__:') is the same marker reports.ts uses
  // to badge it in the Conversations queue. Sending through the real
  // Telegram/LiveChat client would just error on the fake chat id, so record
  // the reply directly instead of ever touching a real transport.
  if (conv.chat.startsWith('__sandbox__:')) {
    await conn.query(
      `INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via, auto_sent, author_name)
       VALUES ($1, $2, 'agent', $3, $5, $6, $4)`,
      [id, `${conv.chat}:agent:${Date.now()}`, text, byUser, opts.auto ? 'sandbox-admin:auto-frt' : 'sandbox-admin', !!opts.auto],
    );
    await conn.query(`UPDATE conversations SET ai_paused = TRUE WHERE id = $1`, [id]);
    return { ok: true };
  }

  let eventId: string;
  let sentVia: string;
  try {
    if (conv.channel === 'telegram') {
      const { telegramClient, telegramClientForToken } = await import('../connectors/telegram/client.js');
      const client = conv.telegram_bot_token ? telegramClientForToken(conv.telegram_bot_token) : telegramClient();
      // An agent's reply never carries the AI's topic buttons, and the ones
      // on the bot's earlier messages come off (owner 2026-10-20).
      ({ event_id: eventId } = await client.sendEvent({
        chat_id: conv.chat,
        event: { type: 'message', text, visibility: 'all', noMenu: true },
      }));
      const { stripTelegramMenus } = await import('../connectors/telegram/client.js');
      void stripTelegramMenus(client, id, conv.chat);
      sentVia = 'telegram-admin';
    } else if (conv.channel === 'whatsapp') {
      const { waClientForChat } = await import('../connectors/whatsapp/config.js');
      const client = await waClientForChat(conv.chat);
      if (!client) throw new Error('WhatsApp is not connected for this company');
      ({ event_id: eventId } = await client.sendEvent({ chat_id: conv.chat, event: { type: 'message', text, visibility: 'all' } }));
      sentVia = 'whatsapp-admin';
    } else if (conv.channel === 'line') {
      // LINE (Thailand OA): the member's reply token when still fresh, else a
      // push — a failed push throws and is reported below.
      const { lineClientForChat } = await import('../connectors/line/config.js');
      const client = await lineClientForChat(conv.chat);
      if (!client) throw new Error('LINE channel is not configured for this market');
      ({ event_id: eventId } = await client.sendEvent({ chat_id: conv.chat, event: { type: 'message', text, visibility: 'all' } }));
      await client.flush(conv.chat);
      sentVia = 'line-admin';
    } else {
      const { liveChatClient } = await import('../connectors/livechat/client.js');
      ({ event_id: eventId } = await liveChatClient().sendEvent({
        chat_id: conv.chat,
        event: { type: 'message', text, visibility: 'all' },
      }));
      sentVia = 'livechat-admin';
    }
  } catch (err) {
    // A closed/timed-out chat is the common, actionable failure (customer
    // left before the operator replied) — surface that instead of a raw
    // provider error, and never throw an unhandled error to the admin UI.
    const msg = String(err instanceof Error ? err.message : err);
    // Telegram's own refusal (owner 2026-10-25, #68094: four agent replies
    // failed and nobody could tell why — the reason was never logged).
    // "bot was blocked by the user" / "user is deactivated" / "chat not found":
    // the member blocked the bot or deleted the chat; nothing can reach them.
    const tgGone = conv.channel === 'telegram' && /blocked by the user|user is deactivated|chat not found|bot was kicked|have no rights to send/i.test(msg);
    logger.warn({ conv: id, channel: conv.channel, err: msg.slice(0, 300) }, 'agent reply not delivered');
    const isDead = tgGone || /chat not active|invalid `?chat_id`?/i.test(msg);
    if (isDead) {
      // Self-heal: LiveChat's chat_deactivated webhook is the intended signal
      // for this, but it isn't reliably landing in practice (conversations.state
      // stays 'open' long after the chat is actually dead) — a failed send is
      // definitive proof, so mark it closed right here. This is what moves the
      // conversation into the Conversations menu's "Closed" tab.
      await conn.query(`UPDATE conversations SET state = 'closed', close_reason = $2 WHERE id = $1 AND state <> 'closed'`, [id, tgGone ? 'customer_blocked_bot' : 'chat_inactive']);
    }
    const reason = tgGone
      ? 'not delivered — the member has blocked the Telegram bot or deleted the chat, so no message can reach them'
      : isDead
        ? 'this chat is no longer active — the customer may have left or it timed out'
        : `could not deliver the reply (${conv.channel === 'telegram' ? 'Telegram' : conv.channel === 'line' ? 'LINE' : conv.channel === 'whatsapp' ? 'WhatsApp' : 'LiveChat'}: ${msg.replace(/^(?:Telegram|LINE|WAHA) \S+ \S* ?failed: /, '').slice(0, 120)}) — please try again`;
    return { ok: false, code: 502, reason };
  }

  await conn.query(
    `INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via, auto_sent, author_name)
     VALUES ($1, $2, 'agent', $3, $4, $6, $5)
     ON CONFLICT (livechat_event_id) DO NOTHING`,
    // Auto FRT greeting (TKT-1013): auto_sent + ':auto-frt' — never counted as the agent's own reply (missed-chat timer, FRT, auto-resume).
    [id, eventId, text, opts.auto ? `${sentVia}:auto-frt` : sentVia, byUser, !!opts.auto],
  );
  // A human reply is itself proof the AI should go silent here, independent
  // of whether this conversation ever went through a formal handoff() call —
  // an owner/manager can jump into any conversation from this dashboard (the
  // route's own auth check has no "was this handed off" precondition), and
  // ai_paused was previously only ever set by transferToHumans(). Without
  // this, the customer's next message sailed straight past runPipeline's
  // ai_paused guard and got a full AI reply moments after a human had just
  // spoken — confirmed live 2026-09-19 (screenshot: "halo" from a human
  // agent, immediately followed by the AI answering "can you help me" with
  // quick-reply buttons).
  await conn.query(`UPDATE conversations SET ai_paused = TRUE WHERE id = $1`, [id]);
  return { ok: true };
}

// Agent → customer image or PDF (agent feedback 2026-09-24: agents could not
// send attachments at all; PDFs allowed by owner decision the same day). Same
// channel routing and sandbox handling as the text reply above. GUARD: images
// (PNG/JPG/GIF/WEBP) and PDF only, max 10 MB — protects the customer's chat
// and our DB from arbitrary/huge uploads. False trigger: another file type or
// an oversized file; the agent gets a clear reason instead of a silent failure.
export const AGENT_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const AGENT_ATTACHMENT_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf'];

export async function sendAgentAttachmentToConversation(
  market: string,
  id: number,
  file: { bytes: Buffer; mime: string; filename: string },
  byUser: string,
  caption?: string,
): Promise<ReplyResult> {
  // JavaFX QA ADMWA-007: text typed with an attachment travels WITH it — as
  // the caption where the channel has one (WhatsApp image/document, Telegram
  // image), else as a text message right after the file.
  caption = typeof caption === 'string' && caption.trim().toLowerCase() !== 'null' ? caption.trim().slice(0, 1000) || undefined : undefined;
  let captionSent = false;
  if (!AGENT_ATTACHMENT_TYPES.includes(file.mime)) return { ok: false, code: 400, reason: 'only images (PNG, JPG, GIF, WEBP) and PDFs can be sent' };
  // A file claiming to be a PDF must actually start with the PDF signature.
  if (file.mime === 'application/pdf' && file.bytes.subarray(0, 5).toString('latin1') !== '%PDF-') return { ok: false, code: 400, reason: 'that file is not a valid PDF' };
  if (file.bytes.length > AGENT_ATTACHMENT_MAX_BYTES) return { ok: false, code: 400, reason: 'file too large (max 10 MB)' };
  if (!file.bytes.length) return { ok: false, code: 400, reason: 'empty file' };
  const conn = await db();
  const conv = (await conn.query<{ id: number; chat: string; channel: string; telegram_bot_token: string | null }>(
    `SELECT c.id, c.livechat_chat_id chat, c.channel, b.telegram_bot_token
       FROM conversations c JOIN markets m ON m.id = c.market_id
       LEFT JOIN brands b ON b.id=c.brand_id
      WHERE c.id = $1 AND m.code = $2`,
    [id, market.toUpperCase()],
  )).rows[0];
  if (!conv) return { ok: false, code: 404, reason: 'not found' };
  const filename = file.filename.replace(/[^\w.\- ]+/g, '_').slice(0, 80) || (file.mime === 'application/pdf' ? 'document.pdf' : 'image');
  const meta = JSON.stringify([{ type: file.mime, url: `data:${file.mime};base64,${file.bytes.toString('base64')}`, filename }]);

  let eventId: string;
  let sentVia: string;
  if (conv.chat.startsWith('__sandbox__:')) {
    eventId = `${conv.chat}:agent-file:${Date.now()}`;
    sentVia = 'sandbox-admin';
  } else {
    let sent: { event_id: string } | null;
    if (conv.channel === 'telegram') {
      const { telegramClient, telegramClientForToken } = await import('../connectors/telegram/client.js');
      const client = conv.telegram_bot_token ? telegramClientForToken(conv.telegram_bot_token) : telegramClient();
      sent = file.mime.startsWith('image/')
        ? await client.sendImage(conv.chat, file.bytes, filename, file.mime, caption)
        : await client.sendDocument(conv.chat, file.bytes, filename, file.mime);
      captionSent = !!caption && file.mime.startsWith('image/');
      sentVia = 'telegram-admin';
    } else if (conv.channel === 'whatsapp') {
      const { waClientForChat } = await import('../connectors/whatsapp/config.js');
      const client = await waClientForChat(conv.chat);
      sent = !client ? null : file.mime.startsWith('image/')
        ? await client.sendImage(conv.chat, file.bytes, filename, file.mime, caption)
        : await client.sendDocument(conv.chat, file.bytes, filename, file.mime, caption);
      captionSent = !!caption;
      sentVia = 'whatsapp-admin';
    } else if (conv.channel === 'line') {
      const { lineClientForChat } = await import('../connectors/line/config.js');
      const client = await lineClientForChat(conv.chat);
      sent = !client ? null : file.mime.startsWith('image/')
        ? await client.sendImage(conv.chat, file.bytes, filename, file.mime)
        : await client.sendDocument(conv.chat, file.bytes, filename, file.mime);
      if (client) await client.flush(conv.chat);
      sentVia = 'line-admin';
    } else {
      const { liveChatClient } = await import('../connectors/livechat/client.js');
      sent = await liveChatClient().sendImage(conv.chat, file.bytes, filename, file.mime);
      sentVia = 'livechat-admin';
    }
    if (!sent) return { ok: false, code: 502, reason: 'could not deliver the file — the chat may have ended' };
    eventId = sent.event_id;
  }
  await conn.query(
    `INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via, auto_sent, author_name, attachment_meta)
     VALUES ($1, $2, 'agent', $6, $3, FALSE, $4, $5::jsonb)
     ON CONFLICT (livechat_event_id) DO NOTHING`,
    [id, eventId, sentVia, byUser, meta, captionSent || conv.chat.startsWith('__sandbox__:') ? caption ?? '' : ''],
  );
  // Channels without a caption: the text follows as its own message.
  if (caption && !captionSent && !conv.chat.startsWith('__sandbox__:')) {
    const t = await sendAgentReplyToConversation(market, id, caption, byUser);
    if (!t.ok) return t;
  }
  // Same as a text reply: a human spoke, so the AI goes silent here.
  await conn.query(`UPDATE conversations SET ai_paused = TRUE WHERE id = $1`, [id]);
  return { ok: true };
}

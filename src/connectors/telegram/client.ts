import { videoMimeFromBytes } from '../../lib/video.js';
// Telegram Bot API client, shaped to satisfy the SAME `LiveChatClient`
// interface the pipeline already calls everywhere (src/connectors/livechat/
// client.ts). Injecting this via runWithLiveChatClient() for Telegram-sourced
// jobs means the pipeline's ~8 send call sites need zero changes — this is
// exactly the seam src/pipeline/simulate.ts already proves in production for
// the sandbox test console.
import { env, telegramApiBase, instanceMarket } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { sendAlert } from '../../lib/alerts.js';
import type { LiveChatClient } from '../livechat/client.js';
import type { SendEventBody, TransferChatBody } from '../livechat/types.js';
import type { TelegramApiResponse, TelegramFile, TelegramSentMessage } from './types.js';
import { telegramNumericChatId } from './normalize.js';
import { rootMenuKeyboard, type TelegramInlineKeyboard } from './menu.js';
import { stripMarkdown } from '../../pipeline/stages/reply-format.js';

class NonRetryableHttpError extends Error {}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// messages.livechat_event_id is one GLOBAL unique key, and Telegram numbers
// messages per bot↔user chat. Our outbound ids used to drop the bot
// (`telegram:<user>:<msg>`), so a user who had chatted with another brand's
// bot collided on the same numbers and the reply row was silently skipped
// (ON CONFLICT DO NOTHING) — the console showed the customer but none of the
// AI's replies (prod chat #41227, 2026-10-14). Key off the full chat key,
// which carries the bot (`telegram:<bot>:<user>`), like inbound ids do.
// The last text / photo the bot sent in each chat (not menus or cards): the
// pipeline puts the topic buttons on it once a reply turn is complete, so they
// come AFTER all of the reply's texts and images (owner 2026-10-20).
const lastContent = new Map<string, { id: number; at: number }>();
export function lastTelegramContent(chatKey: string): { id: number; at: number } | undefined { return lastContent.get(chatKey); }
function noteContent(chatKey: string, messageId: number | undefined): void {
  if (messageId != null) lastContent.set(chatKey.startsWith('telegram:') ? chatKey : `telegram:${chatKey}`, { id: messageId, at: Date.now() });
  if (lastContent.size > 5000) lastContent.delete(lastContent.keys().next().value!);
}

function outboundEventId(chatKey: string, suffix: string | number): string {
  return chatKey.startsWith('telegram:') ? `${chatKey}:${suffix}` : `telegram:${chatKey}:${suffix}`;
}

export class TelegramBotClient implements LiveChatClient {
  constructor(private token: string, private apiBase: string) {}

  private async call<T>(action: string, body: unknown): Promise<T> {
    const url = `${this.apiBase}/bot${this.token}/${action}`;
    let attempt = 0;
    let lastErr: unknown;
    while (attempt < 4) {
      attempt++;
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (res.status === 429 || res.status >= 500) {
          const delay = Math.min(8000, 250 * 2 ** (attempt - 1));
          logger.warn({ action, status: res.status, attempt, delay }, 'telegram retrying');
          await sleep(delay);
          continue;
        }
        const json = (await res.json()) as TelegramApiResponse<T>;
        if (!json.ok) {
          throw new NonRetryableHttpError(`Telegram ${action} failed: ${json.description ?? res.status}`);
        }
        return json.result as T;
      } catch (err) {
        if (err instanceof NonRetryableHttpError) throw err;
        lastErr = err;
        const delay = Math.min(8000, 250 * 2 ** (attempt - 1));
        logger.warn({ action, err: String(err), attempt, delay }, 'telegram network retry');
        await sleep(delay);
      }
    }
    throw new Error(`Telegram ${action} failed after ${attempt} attempts: ${String(lastErr)}`);
  }

  private async callMultipart<T>(action: string, fields: Record<string, string>, file?: { field: string; bytes: Buffer; filename: string; mime: string }): Promise<T> {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    if (file) form.append(file.field, new Blob([new Uint8Array(file.bytes)], { type: file.mime }), file.filename);
    const res = await fetch(`${this.apiBase}/bot${this.token}/${action}`, { method: 'POST', body: form });
    const json = (await res.json()) as TelegramApiResponse<T>;
    if (!json.ok) throw new NonRetryableHttpError(`Telegram ${action} failed: ${json.description ?? res.status}`);
    return json.result as T;
  }

  async sendEvent(body: SendEventBody): Promise<{ event_id: string }> {
    const ev = body.event;
    const chatId = telegramNumericChatId(body.chat_id);

    if (ev.visibility === 'agents') {
      // CRITICAL: LiveChat's 'agents' visibility is a side-channel only human
      // agents see in their LiveChat panel. Telegram's Bot API has NO such
      // channel — the bot's only outbound surface IS the customer's own chat.
      // Forwarding this to sendMessage would leak internal AI handoff
      // summaries (identity status, member tier, draft replies — see
      // src/pipeline/index.ts handoff()) straight to the customer. Redirect
      // to the existing owner alert channel instead.
      const text = ev.type === 'message' ? ev.text : `[internal ${ev.type} event, chat ${body.chat_id}]`;
      void sendAlert(instanceMarket(), `🤖 [Telegram handoff] chat ${body.chat_id}\n${text}`, 'telegram-handoff').catch(() => {});
      return { event_id: outboundEventId(body.chat_id, `internal:${Date.now()}`) };
    }

    if (ev.type === 'message') {
      // Every customer-visible reply carries the top-level shortcut menu
      // (src/lib/quick-menu.ts), mirroring the web widget which redisplays
      // its topic chips after every bot turn — so a Telegram customer always
      // has tappable options instead of having to type. EXCEPT when this text
      // is immediately followed by scenario image(s) for the same reply
      // (ev.deferMenu) — attaching the menu here made it visually pop in
      // ahead of images that hadn't arrived yet. In that case the pipeline
      // attaches the menu to the LAST image instead (sendImage's `showMenu`).
      const sent = await this.call<TelegramSentMessage>('sendMessage', {
        chat_id: chatId,
        text: stripMarkdown(ev.text),
        ...(ev.deferMenu || ev.noMenu ? {} : await this.menuMarkup(body.chat_id)),
      });
      noteContent(body.chat_id, sent.message_id);
      return { event_id: outboundEventId(body.chat_id, sent.message_id) };
    }
    if (ev.type === 'file') {
      const sent = await this.call<TelegramSentMessage>('sendPhoto', { chat_id: chatId, photo: ev.url });
      noteContent(body.chat_id, sent.message_id);
      return { event_id: outboundEventId(body.chat_id, sent.message_id) };
    }
    // A button card (the "End chat | Continue to human" style cards the
    // pipeline sends): its title as text, each button as an inline-keyboard
    // button whose callback_data is the postback_id — the webhook route feeds
    // those taps into the same postback job LiveChat's
    // incoming_rich_message_postback uses. Only known postback shapes are
    // rendered (callback_data max 64 bytes); anything else is a no-op below.
    if (ev.type === 'rich_message') {
      const el = ev.elements[0];
      const buttons = el?.buttons ?? [];
      if (el?.title && buttons.length && buttons.every((b) => isTelegramPostbackId(b.postback_id))) {
        const sent = await this.call<TelegramSentMessage>('sendMessage', {
          chat_id: chatId,
          text: el.title,
          reply_markup: { inline_keyboard: [buttons.map((b) => ({ text: b.text, callback_data: b.postback_id }))] },
        });
        return { event_id: outboundEventId(body.chat_id, sent.message_id) };
      }
    }
    // Any other card has no Telegram equivalent — defensive no-op rather
    // than a throw, so an unexpected call degrades safely instead of
    // crashing the pipeline.
    logger.warn({ type: ev.type }, 'telegram: unsupported sendEvent type ignored');
    return { event_id: outboundEventId(body.chat_id, `unsupported:${Date.now()}`) };
  }

  // Sends a submenu prompt with its own inline keyboard (menu.ts's
  // menuKeyboard(path)) — used when a customer drills into a category. Not
  // part of the LiveChatClient interface (no such concept there); called
  // directly by the webhook route's callback_query handler.
  async sendMenuMessage(chatId: string, text: string, keyboard: TelegramInlineKeyboard): Promise<{ event_id: string }> {
    const numericChatId = telegramNumericChatId(chatId);
    const sent = await this.call<TelegramSentMessage>('sendMessage', { chat_id: numericChatId, text, reply_markup: keyboard });
    return { event_id: outboundEventId(chatId, sent.message_id) };
  }

  /** This chat's top-level menu as a reply_markup field ({} when its brand /
   *  market has no menu) — src/lib/quick-menu-store.ts menuForTelegramChat. */
  private async menuMarkup(chatKey: string): Promise<{ reply_markup?: TelegramInlineKeyboard }> {
    const { menuForTelegramChat } = await import('../../lib/quick-menu-store.js');
    const kb = rootMenuKeyboard(await menuForTelegramChat(chatKey));
    return kb ? { reply_markup: kb } : {};
  }
  /** Same, JSON-encoded for a multipart call (sendPhoto). */
  private async menuMarkupJson(chatKey: string): Promise<Record<string, string>> {
    const m = await this.menuMarkup(chatKey);
    return m.reply_markup ? { reply_markup: JSON.stringify(m.reply_markup) } : {};
  }

  /** Put the topic menu on one of the bot's messages (best-effort). */
  async setMenu(chatId: string, messageId: number | string): Promise<void> {
    try {
      const markup = await this.menuMarkup(chatId);
      if (!markup.reply_markup) return;
      await this.call('editMessageReplyMarkup', { chat_id: telegramNumericChatId(chatId), message_id: Number(messageId), ...markup });
    } catch (err) { logger.warn({ err: String(err) }, 'telegram: setMenu failed'); }
  }

  /** Remove the inline buttons from one of the bot's messages (best-effort). */
  async clearMenu(chatId: string, messageId: number | string): Promise<void> {
    try {
      await this.call('editMessageReplyMarkup', { chat_id: telegramNumericChatId(chatId), message_id: Number(messageId), reply_markup: { inline_keyboard: [] } });
    } catch { /* already gone / too old / not ours — nothing to do */ }
  }

  // Telegram requires every callback_query to be acknowledged or the
  // tapping client shows a loading spinner until it times out. Best-effort:
  // never blocks the webhook route on a slow/failed Telegram API call.
  async answerCallbackQuery(callbackQueryId: string, text?: string): Promise<void> {
    try {
      await this.call('answerCallbackQuery', { callback_query_id: callbackQueryId, ...(text ? { text, show_alert: false } : {}) });
    } catch (err) {
      logger.warn({ err: String(err) }, 'telegram answerCallbackQuery failed');
    }
  }

  async transferChat(body: TransferChatBody): Promise<void> {
    // No agent-routing concept on Telegram (a bot conversation is strictly
    // 1:1 with the customer). Safe no-op: transferToHumans() in
    // pipeline/index.ts writes the handoff_audit row unconditionally right
    // after calling this, so the audit trail is unaffected. The customer
    // already got a "connecting you to a specialist" message via the normal
    // sendReply() path before this is reached, and the owner alert channel
    // was notified via the visibility:'agents' branch above.
    logger.info({ body }, 'telegram: transferChat no-op (no agent routing on this channel)');
  }

  async deactivateChat(chatId: string): Promise<void> {
    // No chat-session concept on Telegram (the bot chat never "ends"). The
    // shortcut card is a rich_message, which Telegram doesn't render anyway.
    logger.info({ chatId }, 'telegram: deactivateChat no-op (no chat sessions on this channel)');
  }

  async setRoutingStatus(_status: 'accepting_chats' | 'not_accepting_chats'): Promise<void> {
    // Unused by any pipeline call site today. No-op.
  }

  async setTyping(chatId: string, isTyping: boolean): Promise<void> {
    if (!isTyping) return; // Telegram has no "stop typing" call — it auto-expires (~5s)
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1200);
    try {
      await fetch(`${this.apiBase}/bot${this.token}/sendChatAction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: telegramNumericChatId(chatId), action: 'typing' }),
        signal: ctrl.signal,
      });
    } catch {
      /* best-effort: ignore network/abort errors, same posture as HttpLiveChatClient.setTyping */
    } finally {
      clearTimeout(timer);
    }
  }

  async sendImage(chatId: string, bytes: Buffer, filename: string, mime: string, caption?: string, showMenu?: boolean): Promise<{ event_id: string } | null> {
    try {
      const sent = await this.callMultipart<TelegramSentMessage>(
        'sendPhoto',
        {
          chat_id: telegramNumericChatId(chatId),
          ...(caption ? { caption } : {}),
          // Multipart fields are all strings — Telegram accepts reply_markup
          // here as a JSON-encoded string, same shape as the object passed
          // for a JSON sendMessage call.
          ...(showMenu ? await this.menuMarkupJson(chatId) : {}),
        },
        { field: 'photo', bytes, filename, mime },
      );
      noteContent(chatId, sent.message_id);
      return { event_id: outboundEventId(chatId, sent.message_id) };
    } catch (err) {
      logger.warn({ err: String(err) }, 'telegram sendImage failed');
      return null;
    }
  }

  // A non-image file (e.g. an agent's PDF) — sendPhoto only takes images.
  async sendDocument(chatId: string, bytes: Buffer, filename: string, mime: string): Promise<{ event_id: string } | null> {
    try {
      const sent = await this.callMultipart<TelegramSentMessage>(
        'sendDocument',
        { chat_id: telegramNumericChatId(chatId) },
        { field: 'document', bytes, filename, mime },
      );
      return { event_id: outboundEventId(chatId, sent.message_id) };
    } catch (err) {
      logger.warn({ err: String(err) }, 'telegram sendDocument failed');
      return null;
    }
  }

  // Resolves a photo's file_id to a temporary, directly-fetchable https URL
  // (describeImage() needs a real URL, not a file_id). Best-effort: throws on
  // failure so the caller (the webhook route) can fall back to text-only.
  async resolveFileUrl(fileId: string): Promise<string> {
    const file = await this.call<TelegramFile>('getFile', { file_id: fileId });
    if (!file.file_path) throw new Error('telegram getFile returned no file_path');
    return `${this.apiBase}/file/bot${this.token}/${file.file_path}`;
  }

  // Download a customer photo into a data: URI. The download URL embeds the
  // BOT TOKEN and expires (~1h), so it must never be stored or shown in the
  // agent's browser — it used to be saved in messages.attachment_meta, leaking
  // the token and turning into a broken image an hour later.
  // GUARD: capped at maxBytes (default 10 MB) so a huge upload can't bloat the
  // DB. False trigger: a very large legit photo — it's dropped (text-only turn,
  // same as a failed resolution), and the customer can resend a smaller one.
  // kind 'pdf': the bytes must really start with %PDF- (a renamed file is
  // rejected the same way as a failed download).
  async downloadFileAsDataUri(fileId: string, maxBytes = 10 * 1024 * 1024, kind: 'image' | 'pdf' | 'video' = 'image'): Promise<string> {
    const url = await this.resolveFileUrl(fileId);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`telegram file download ${res.status}`);
    const len = Number(res.headers.get('content-length') ?? 0);
    if (len > maxBytes) throw new Error(`telegram file too large (${len} bytes)`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > maxBytes) throw new Error(`telegram file too large (${bytes.length} bytes)`);
    if (kind === 'video') {
      // The bytes must really be a video we play (MP4 / MOV / WebM), never what the name says.
      const vm = videoMimeFromBytes(bytes);
      if (!vm) throw new Error('telegram file is not a video');
      return `data:${vm};base64,${bytes.toString('base64')}`;
    }
    if (kind === 'pdf') {
      if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('telegram file is not a PDF');
      return `data:application/pdf;base64,${bytes.toString('base64')}`;
    }
    const ct = res.headers.get('content-type') ?? '';
    const mime = ct.startsWith('image/') ? ct.split(';')[0]! : 'image/jpeg';
    return `data:${mime};base64,${bytes.toString('base64')}`;
  }
}

// Card-button postbacks the pipeline understands (runQueuePostback). Shared by
// the card renderer above and the webhook route's callback_query handler.
export function isTelegramPostbackId(id: string): boolean {
  return /^(?:talk_to_human|close_chat|queue_continue_with_ai):\d+$/.test(id) && id.length <= 64;
}

let cached: TelegramBotClient | null = null;
export function telegramClient(): TelegramBotClient {
  if (cached) return cached;
  const token = env().TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN not set');
  cached = new TelegramBotClient(token, telegramApiBase());
  return cached;
}

// Per-company bots deliberately do not use the global singleton: queued work
// may be processing messages for several bots concurrently.
export function telegramClientForToken(token: string): TelegramBotClient {
  return new TelegramBotClient(token, telegramApiBase());
}

// Test seam, mirrors _setLiveChatClient in the LiveChat client.
export function _setTelegramClient(c: TelegramBotClient | null): void {
  cached = c;
}

/** The topic menu belongs to the AI (owner 2026-10-20): once a human handles a
 *  Telegram chat, strip the buttons from the bot's recent messages there so a
 *  tap can't restart the AI flow. Best-effort, never throws. */
export async function stripTelegramMenus(client: unknown, convId: number, chatKey: string): Promise<void> {
  if (!chatKey.startsWith('telegram:') || typeof (client as TelegramBotClient)?.clearMenu !== 'function') return;
  try {
    const { db } = await import('../../db/pool.js');
    const rows = (await (await db()).query<{ ev: string }>(
      `SELECT livechat_event_id ev FROM messages WHERE conversation_id = $1 AND role = 'bot' AND livechat_event_id LIKE $2
        ORDER BY id DESC LIMIT 12`, [convId, `${chatKey}:%`],
    )).rows;
    for (const r of rows) {
      const mid = r.ev.slice(chatKey.length + 1);
      if (/^\d+$/.test(mid)) await (client as TelegramBotClient).clearMenu(chatKey, mid);
    }
  } catch (err) { logger.warn({ err: String(err), convId }, 'telegram: strip menus failed'); }
}

import { MAX_VIDEO_BYTES, VIDEO_TOO_LARGE_TYPE } from '../../lib/video.js';
import type { NormalizedInbound } from '../livechat/normalize.js';
import type { TelegramUpdate } from './types.js';

// Namespaced so a Telegram chat id/message id can never collide with a real
// LiveChat chat_id, and so messages.livechat_event_id (a BARE global UNIQUE,
// not composite with chat id — see 001_init.sql) stays unique across chats:
// Telegram's message_id only increments per-chat, so two different chats can
// both produce message_id=1.
export function telegramChatKey(chatId: number | string, botId?: number | string): string {
  return botId == null ? `telegram:${chatId}` : `telegram:${botId}:${chatId}`;
}

// Convert a namespaced chat key back to the bare numeric id Telegram's API expects.
export function telegramNumericChatId(chatKey: string): string {
  const parts = chatKey.split(':');
  return parts[parts.length - 1] ?? chatKey;
}

// Pulled out of normalizeTelegramUpdate so the webhook route can resolve the
// photo's file_id -> a temporary https URL (via getFile, which needs the bot
// token) and patch it back in before enqueueing. This function stays
// token-free, mirroring how src/connectors/livechat/normalize.ts never touches
// LIVECHAT_PAT either.
export function normalizeTelegramUpdate(update: TelegramUpdate, botId?: number | string): NormalizedInbound | null {
  const msg = update.message;
  if (!msg) return null; // edited_message / channel_post / callback_query etc. — v1 ignores these

  const chatKey = telegramChatKey(msg.chat.id, botId);
  const text = (msg.text ?? msg.caption ?? '').toString();
  const largestPhoto = msg.photo?.length ? msg.photo[msg.photo.length - 1] : undefined;
  // The url here is a PLACEHOLDER carrying the file_id — the webhook route
  // resolves it to a real fetchable URL via getFile before this ever reaches
  // the vision stage. describeImage() requires a real https URL, not a
  // Telegram file_id.
  const attachments = largestPhoto ? [{ type: 'image', url: `telegram-file:${largestPhoto.file_id}` }] : [];
  // A PDF sent as a document: stored for the human agent (same placeholder
  // url, resolved by the webhook route). Other document types are still
  // ignored — only PDFs were asked for (owner, 2026-09-25).
  const doc = msg.document;
  const isPdf = !!doc && (doc.mime_type === 'application/pdf' || /\.pdf$/i.test(doc.file_name ?? ''));
  const files: Array<{ type: string; url: string; filename: string }> = isPdf ? [{ type: 'application/pdf', url: `telegram-file:${doc!.file_id}`, filename: doc!.file_name || 'document.pdf' }] : [];
  // A video (owner 2026-11-04, max 10 MB): a video, a video note, or a video sent
  // as a file. Over 10 MB by Telegram's own size → the too-large marker (the
  // pipeline answers it); otherwise the webhook downloads and re-checks it.
  const vid = msg.video ?? msg.video_note ?? (doc && /^video\//i.test(doc.mime_type ?? '') ? doc : undefined);
  if (vid && !files.length) {
    const name = ('file_name' in vid && typeof vid.file_name === 'string' && vid.file_name) ? vid.file_name : 'video.mp4';
    files.push(vid.file_size != null && vid.file_size > MAX_VIDEO_BYTES
      ? { type: VIDEO_TOO_LARGE_TYPE, url: '', filename: name }
      : { type: 'video/mp4', url: `telegram-file:${vid.file_id}`, filename: name });
  }

  if (!text && !attachments.length && !files.length) return null;

  return {
    livechat_chat_id: chatKey,
    livechat_thread_id: chatKey,
    livechat_event_id: botId == null
      ? `telegram:${msg.chat.id}:${msg.message_id}`
      : `telegram:${botId}:${msg.chat.id}:${msg.message_id}`,
    author_id: String(msg.from?.id ?? msg.chat.id),
    text: text.slice(0, 16_000),
    created_at: new Date(msg.date * 1000).toISOString(),
    visibility: 'all',
    channel: 'telegram',
    ...(attachments.length ? { attachments } : {}),
    ...(files.length ? { files } : {}),
  };
}

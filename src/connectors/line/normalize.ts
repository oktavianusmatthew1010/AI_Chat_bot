import { MAX_VIDEO_BYTES, VIDEO_TOO_LARGE_TYPE } from '../../lib/video.js';
import type { NormalizedInbound } from '../livechat/normalize.js';
import type { LineEvent } from './types.js';

// One permanent 1:1 chat per LINE user and OA: `line:<marketId>:<companyId>:<userId>`
// (one OA per company — owner 2026-11-11). The company is in the key because
// LINE gives a user the SAME id on every OA of one provider: a member of two
// brands must never share one chat. Chats from the earlier market-level OA keep
// `line:<marketId>:<userId>`. Namespaced so it never collides with a LiveChat /
// Telegram chat id (messages.livechat_event_id is one global UNIQUE key).
export function lineChatKey(marketId: number | string, userId: string, companyId?: number | string | null): string {
  return companyId == null ? `line:${marketId}:${userId}` : `line:${marketId}:${companyId}:${userId}`;
}
export function lineCompanyIdOf(chatKey: string): number | null {
  const m = /^line:\d+:(\d+):[^:]+$/.exec(chatKey);
  return m ? Number(m[1]) : null;
}
export function lineUserId(chatKey: string): string {
  const parts = chatKey.split(':');
  return parts[parts.length - 1] ?? chatKey;
}
export function lineMarketIdOf(chatKey: string): number | null {
  const m = /^line:(\d+):/.exec(chatKey);
  return m ? Number(m[1]) : null;
}

// Placeholder carried until the route downloads the bytes with the channel token.
export const LINE_CONTENT_PREFIX = 'line-content:';

/** A LINE `message` event → the pipeline's inbound shape (null = nothing to answer). Token-free. */
export function normalizeLineEvent(ev: LineEvent, marketId: number, companyId?: number | null): NormalizedInbound | null {
  if (ev.type !== 'message' || !ev.message || ev.source?.type !== 'user' || !ev.source.userId) return null;
  if (ev.mode === 'standby') return null; // another channel (module) owns the chat right now
  const chatKey = lineChatKey(marketId, ev.source.userId, companyId);
  const msg = ev.message;
  let text = '';
  const attachments: Array<{ type: string; url: string }> = [];
  const files: Array<{ type: string; url: string; filename: string }> = [];
  if (msg.type === 'text') text = msg.text ?? '';
  else if (msg.type === 'image') attachments.push({ type: 'image', url: `${LINE_CONTENT_PREFIX}${msg.id}` });
  else if (msg.type === 'file' && /\.pdf$/i.test(msg.fileName ?? '')) files.push({ type: 'application/pdf', url: `${LINE_CONTENT_PREFIX}${msg.id}`, filename: msg.fileName || 'document.pdf' });
  else if (msg.type === 'video') {
    files.push(msg.fileSize != null && msg.fileSize > MAX_VIDEO_BYTES
      ? { type: VIDEO_TOO_LARGE_TYPE, url: '', filename: 'video.mp4' }
      : { type: 'video/mp4', url: `${LINE_CONTENT_PREFIX}${msg.id}`, filename: 'video.mp4' });
  } else if (msg.type === 'sticker') text = '(sticker)';
  else return null; // audio / location / other files: not handled in v1
  if (!text.trim() && !attachments.length && !files.length) return null;
  return {
    livechat_chat_id: chatKey,
    livechat_thread_id: chatKey,
    // webhookEventId is unique per event and stable across LINE's redeliveries,
    // so a redelivered event dedupes on messages.livechat_event_id.
    livechat_event_id: `line:${marketId}:${companyId != null ? `${companyId}:` : ''}${ev.webhookEventId ?? msg.id}`,
    author_id: ev.source.userId,
    text: text.slice(0, 16_000),
    created_at: new Date(ev.timestamp || Date.now()).toISOString(),
    visibility: 'all',
    channel: 'line',
    ...(attachments.length ? { attachments } : {}),
    ...(files.length ? { files } : {}),
  };
}

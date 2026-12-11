import type { IncomingEventWebhook, LiveChatEventMessage } from './types.js';

export interface InboundAttachment {
  type: string;        // mime/content type, e.g. 'image/png'
  url: string;
  filename?: string;
}

export interface NormalizedInbound {
  livechat_chat_id: string;
  livechat_thread_id: string;
  livechat_event_id: string;
  author_id: string;
  text: string;
  created_at: string;
  visibility: 'all' | 'agents';
  attachments?: InboundAttachment[];
  // Non-image files (PDFs etc.). Stored for the human agent to see, but never
  // handed to the AI pipeline (vision + every "customer sent a screenshot"
  // gate read only `attachments`, which stays images-only).
  files?: InboundAttachment[];
  // Which channel this came in on. Optional and unset by LiveChat's own
  // normalizeIncomingEvent below (defaults to 'livechat' downstream) — only
  // the Telegram connector (src/connectors/telegram/normalize.ts) sets this.
  channel?: 'livechat' | 'telegram' | 'line' | 'whatsapp';
}

// Extract image attachments from a LiveChat 'file' event (or a message that
// carries a file). Only images are surfaced — the vision stage handles them.
export function extractAttachments(ev: LiveChatEventMessage): InboundAttachment[] {
  if (!ev.url) return [];
  const type = ev.content_type ?? '';
  const looksImage = type.startsWith('image/') || /\.(png|jpe?g|gif|webp|heic)$/i.test(ev.name ?? ev.url);
  if (!looksImage) return [];
  return [{ type: type || 'image', url: ev.url, filename: ev.name }];
}

// Non-image files from the same event. These used to be dropped silently, so
// an agent never saw a customer's PDF (agent feedback 2026-09-24).
export function extractFiles(ev: LiveChatEventMessage): InboundAttachment[] {
  if (!ev.url || extractAttachments(ev).length) return [];
  return [{ type: ev.content_type || 'application/octet-stream', url: ev.url, filename: ev.name }];
}

export function normalizeIncomingEvent(w: IncomingEventWebhook): NormalizedInbound | null {
  const ev = w.payload?.event;
  if (!ev) return null;
  // Accept text messages AND file events (customer screenshots).
  if (ev.type !== 'message' && ev.type !== 'file') return null;

  const text = (ev.text ?? '').toString();
  const attachments = extractAttachments(ev);
  const files = extractFiles(ev);
  // Nothing actionable: empty text, no image, no file.
  if (text.length === 0 && attachments.length === 0 && files.length === 0) return null;

  return {
    livechat_chat_id: w.payload.chat_id,
    livechat_thread_id: w.payload.thread_id,
    livechat_event_id: ev.id,
    author_id: ev.author_id,
    text: text.slice(0, 16_000),
    created_at: ev.created_at,
    visibility: ev.visibility ?? 'all',
    ...(attachments.length ? { attachments } : {}),
    ...(files.length ? { files } : {}),
  };
}

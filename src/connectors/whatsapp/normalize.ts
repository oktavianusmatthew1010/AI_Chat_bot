// WhatsApp (WAHA) chat keys + inbound normalisation. Token-free / pure.
//
// One permanent 1:1 chat per WhatsApp contact and company number:
// `wa:<marketId>:<companyId>:n<numberId>:<waId>` (waId = "62812…@c.us" or a
// "…@lid"). A company can link several numbers (migration 115), so the number
// is part of the key — the reply goes out from the number the customer wrote
// to. Legacy key without `n<id>:` = the company's first number (linked before
// multi-number; kept so its existing chats don't split).
// Namespaced so it never collides with a LiveChat / Telegram / LINE chat id
// (messages.livechat_event_id is one global UNIQUE key).
import { MAX_VIDEO_BYTES, VIDEO_TOO_LARGE_TYPE } from '../../lib/video.js';
import type { NormalizedInbound } from '../livechat/normalize.js';
import type { WahaMessagePayload } from './types.js';

export function waChatKey(marketId: number | string, companyId: number | string, waId: string, numberId?: number | null): string {
  return numberId != null ? `wa:${marketId}:${companyId}:n${numberId}:${waId}` : `wa:${marketId}:${companyId}:${waId}`;
}
const KEY_RE = /^wa:(\d+):(\d+):(?:n(\d+):)?(.+)$/;
export function waMarketIdOf(chatKey: string): number | null { const m = KEY_RE.exec(chatKey); return m ? Number(m[1]) : null; }
export function waCompanyIdOf(chatKey: string): number | null { const m = KEY_RE.exec(chatKey); return m ? Number(m[2]) : null; }
/** The company number this chat is on; null = legacy key (the company's first number). */
export function waNumberIdOf(chatKey: string): number | null { const m = KEY_RE.exec(chatKey); return m?.[3] ? Number(m[3]) : null; }
export function waIdOf(chatKey: string): string { return KEY_RE.exec(chatKey)?.[4] ?? chatKey; }
export const isWaChat = (chatKey: string): boolean => chatKey.startsWith('wa:');

/**
 * Only a person's 1:1 chat is served.
 * GUARD (rule 4c): groups (@g.us), status updates (status@broadcast), channels
 * (@newsletter) and broadcast lists are ignored — protects against the bot
 * posting into a group or answering a status. Falsely triggers for a customer
 * who asks inside a group the number was added to: intended (no reply there).
 */
export function isPersonalChat(waId: string): boolean {
  return /@(c\.us|s\.whatsapp\.net|lid)$/.test(waId) && waId !== 'status@broadcast';
}

/**
 * The real number behind a hidden "@lid" sender, when WhatsApp sends it along
 * (NOWEB/Baileys message key: remoteJidAlt / senderPn / participantPn) —
 * JavaFX QA ADMWA-016: every JAVA chat arrives as @lid, so Details and Lead had
 * no phone. null when absent (then WAHA's lid store is the only source).
 */
export function waAltPhone(p: { from?: string; _data?: Record<string, unknown> } | null | undefined): string | null {
  if (!p?.from || !/@lid$/.test(p.from)) return null;
  const key = (p._data?.key ?? {}) as Record<string, unknown>;
  for (const v of [key.remoteJidAlt, key.senderPn, key.participantPn, p._data?.senderPn]) {
    if (typeof v === 'string' && /^\d{7,15}@(s\.whatsapp\.net|c\.us)$/.test(v)) return `+${v.split('@')[0]}`;
  }
  return null;
}

/** "+62 812-3456" style display of a WhatsApp id (the digits before @). */
export function waPhone(waId: string): string {
  const d = waId.split('@')[0] ?? waId;
  return /@lid$/.test(waId) ? d : `+${d}`;
}

// Placeholder carried until the route downloads the bytes with the WAHA key.
export const WA_MEDIA_PREFIX = 'waha-media:';
/** A customer file that arrived but could not be downloaded (ADMWA-014) — shown to the agent, no bytes. */
export const MEDIA_UNAVAILABLE_TYPE = 'media/unavailable';

/**
 * The options a bare digit picks from: the last bot message when it asks for a
 * choice, else the Suggested Services menu of this chat (QA ADMWA-021: "2" after
 * the contact question, or after an answer with numbered steps, was read as a
 * new message and answered wrongly).
 */
export function digitOptions(last: string | null, menu: string | null): string[] {
  const own = numberedOptions(last ?? '');
  if (!menu || (own.length && /\?|pilih|balas|reply|choose/i.test(last!))) return own;
  return numberedOptions(menu);
}

/** A WAHA `message` payload → the pipeline's inbound shape (null = nothing to answer). */
/** numberId null = the legacy per-company number (old key / event id format). */
export function normalizeWahaMessage(p: WahaMessagePayload, marketId: number, companyId: number, numberId: number | null = null): NormalizedInbound | null {
  if (!p || p.fromMe || !p.from || !isPersonalChat(p.from)) return null;
  const chatKey = waChatKey(marketId, companyId, p.from, numberId);
  const text = typeof p.body === 'string' && (!p.hasMedia || p.body.trim().toLowerCase() !== 'null') ? p.body : '';
  const attachments: Array<{ type: string; url: string }> = [];
  const files: Array<{ type: string; url: string; filename: string }> = [];
  const mime = p.media?.mimetype ?? '';
  const url = p.media?.url ?? '';
  if (p.hasMedia && url) {
    if (mime.startsWith('image/')) attachments.push({ type: 'image', url: `${WA_MEDIA_PREFIX}${url}` });
    else if (mime === 'application/pdf') files.push({ type: 'application/pdf', url: `${WA_MEDIA_PREFIX}${url}`, filename: p.media?.filename || 'document.pdf' });
    else if (mime.startsWith('video/')) files.push({ type: 'video/mp4', url: `${WA_MEDIA_PREFIX}${url}`, filename: p.media?.filename || 'video.mp4' });
    // JavaFX QA ADMWA-014: voice notes (audio/ogg; codecs=opus) and any other
    // document (Word, Excel, ZIP…) used to be dropped without a trace.
    else if (mime.startsWith('audio/')) files.push({ type: mime.split(';')[0]!.trim(), url: `${WA_MEDIA_PREFIX}${url}`, filename: p.media?.filename || `voice-note.${/mpeg/.test(mime) ? 'mp3' : /mp4|aac/.test(mime) ? 'm4a' : 'ogg'}` });
    else files.push({ type: mime.split(';')[0]!.trim() || 'application/octet-stream', url: `${WA_MEDIA_PREFIX}${url}`, filename: p.media?.filename || 'document' });
  } else if (p.hasMedia) {
    // Media WAHA could not fetch (no url): keep a marker so the agent sees something arrived.
    files.push({ type: MEDIA_UNAVAILABLE_TYPE, url: '', filename: p.media?.filename || (mime.startsWith('image/') ? 'image' : 'file') });
  }
  if (!text.trim() && !attachments.length && !files.length) return null;
  return {
    livechat_chat_id: chatKey,
    livechat_thread_id: chatKey,
    // The WhatsApp message id is stable across WAHA's webhook retries, so a
    // redelivery dedupes on messages.livechat_event_id.
    livechat_event_id: numberId != null ? `wa:n${numberId}:${p.id}` : `wa:${companyId}:${p.id}`,
    author_id: p.from,
    text: text.slice(0, 16_000),
    created_at: new Date(p.timestamp ? p.timestamp * 1000 : Date.now()).toISOString(),
    visibility: 'all',
    channel: 'whatsapp',
    ...(attachments.length ? { attachments } : {}),
    ...(files.length ? { files } : {}),
  };
}
export { MAX_VIDEO_BYTES, VIDEO_TOO_LARGE_TYPE };

/**
 * A bare number reply ("2", " 2. ") to the bot's last numbered list → that
 * option. WhatsApp (WAHA) has no reliable free buttons, so choices go out as a
 * numbered list and come back as a digit. Out of range / not a number → null
 * (the text goes to the pipeline as typed).
 */
export function pickNumbered(reply: string, options: string[]): string | null {
  const m = /^\s*(\d{1,2})\s*[.)]?\s*$/.exec(reply ?? '');
  if (!m) return null;
  const i = Number(m[1]) - 1;
  return i >= 0 && i < options.length ? options[i]! : null;
}
/** The options of a numbered list inside a bot message ("1. x\n2. y"); [] when none / not consecutive from 1. */
export function numberedOptions(text: string): string[] {
  const out: string[] = [];
  for (const line of (text ?? '').split('\n')) {
    const m = /^\s*(\d{1,2})[.)]\s+(.+?)\s*$/.exec(line);
    if (m && Number(m[1]) === out.length + 1) out.push(m[2]!);
    else if (m && Number(m[1]) === 1) { out.length = 0; out.push(m[2]!); }
  }
  return out.length >= 2 ? out : [];
}

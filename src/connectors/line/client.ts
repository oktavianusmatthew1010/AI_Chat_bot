// LINE Messaging API client, shaped as the SAME `LiveChatClient` the pipeline
// already calls (src/connectors/livechat/client.ts) — injected per job with
// runWithLiveChatClient(), exactly like the Telegram connector, so the
// pipeline's send call sites need no LINE-specific code.
//
// Sending (owner 2026-11-11): REPLY FIRST, PUSH AS FALLBACK. A webhook event's
// replyToken is free to use (push messages count against the OA's monthly
// quota) but is single-use and valid ~1 minute. While a fresh token is held for
// the chat, the turn's messages are batched (≤5 per call, LINE's limit) into
// one reply call; anything without a fresh token (agent replies, ticket
// follow-ups, a slow turn) is pushed. Every send is counted in metrics_events
// (line.reply / line.push / line.send_failed) so the quota can be watched.
import { randomBytes, randomUUID } from 'node:crypto';
import { env, instanceMarket, lineApiBase } from '../../config/env.js';
import { db } from '../../db/pool.js';
import { logger } from '../../lib/logger.js';
import { sendAlert } from '../../lib/alerts.js';
import { videoMimeFromBytes } from '../../lib/video.js';
import type { LiveChatClient } from '../livechat/client.js';
import type { SendEventBody, TransferChatBody } from '../livechat/types.js';
import { lineUserId, lineCompanyIdOf } from './normalize.js';
import { oaTargetFor, sendOaText } from './oa-manager.js';
import type { LineOutMessage, LineQuickReplyItem } from './types.js';
import { stripMarkdown } from '../../pipeline/stages/reply-format.js';

class NonRetryableHttpError extends Error {}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- reply tokens (in-process; the webhook notes one per inbound event) ----
// A token older than this is treated as expired (LINE's limit is ~60 s; the
// margin covers the queue + network).
export const REPLY_TOKEN_MAX_AGE_MS = 50_000;
// Each member message brings its OWN token, kept in arrival order: a turn
// takes the OLDEST fresh one. With only the latest kept, a message sent while
// the previous turn was still running lost its token to that turn and its own
// answer was pushed (paid) — staging chat 5944, owner's phone, 2026-11-11.
const replyTokens = new Map<string, Array<{ token: string; at: number }>>();
const MAX_TOKENS_PER_CHAT = 10;
function freshTokens(chatKey: string, now: number): Array<{ token: string; at: number }> {
  const list = (replyTokens.get(chatKey) ?? []).filter((t) => now - t.at < REPLY_TOKEN_MAX_AGE_MS);
  if (list.length) replyTokens.set(chatKey, list); else replyTokens.delete(chatKey);
  return list;
}
export function noteLineReplyToken(chatKey: string, token: string | undefined, at = Date.now()): void {
  if (!token) return;
  const list = replyTokens.get(chatKey) ?? [];
  list.push({ token, at });
  replyTokens.set(chatKey, list.slice(-MAX_TOKENS_PER_CHAT));
  if (replyTokens.size > 5000) replyTokens.delete(replyTokens.keys().next().value!);
}
function freshReplyToken(chatKey: string, now = Date.now()): boolean {
  return freshTokens(chatKey, now).length > 0;
}
/** Single use: the chat's oldest still-fresh token (and forgets it). */
export function takeLineReplyToken(chatKey: string, now = Date.now()): string | null {
  const list = freshTokens(chatKey, now);
  const t = list.shift();
  if (list.length) replyTokens.set(chatKey, list); else replyTokens.delete(chatKey);
  return t?.token ?? null;
}

// ---- outgoing batches (per chat, in order) ----
// Long enough that a turn's last message (the "anything else?" card, sent
// after the answer + screenshots) still rides the same free reply call; the
// job-end flush (server.ts runOnLine) sends earlier when the turn is over.
const BATCH_DEBOUNCE_MS = 2500;
const MAX_PER_CALL = 5;
interface Outbox { msgs: LineOutMessage[]; timer: NodeJS.Timeout | null; chain: Promise<void>; client: LineBotClient }
const outboxes = new Map<string, Outbox>();

/** Splits a long text at line / sentence breaks into LINE's 5000-char limit. */
export function splitLineText(text: string, max = 5000): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max);
    if (cut < max * 0.5) cut = max;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

// Card-button postbacks the pipeline understands (runQueuePostback) — the
// same ids Telegram renders.
export function isLinePostbackId(id: string): boolean {
  return /^(?:talk_to_human|close_chat|queue_continue_with_ai):\d+$/.test(id);
}
/** Quick-reply buttons for a card. LINE: ≤13 items, label ≤20 chars. */
export function lineQuickReply(buttons: Array<{ text: string; postback_id: string }>): { items: LineQuickReplyItem[] } {
  return {
    items: buttons.slice(0, 13).map((b) => ({
      type: 'action' as const,
      action: { type: 'postback' as const, label: [...b.text].slice(0, 20).join(''), data: b.postback_id, displayText: b.text.slice(0, 300) },
    })),
  };
}

const isPlainText = (m: LineOutMessage): m is LineOutMessage & { type: 'text'; text: string } =>
  m.type === 'text' && !(m as { quickReply?: unknown }).quickReply;

async function metric(kind: string, marketId: number, value: Record<string, unknown>): Promise<void> {
  try {
    await (await db()).query('INSERT INTO metrics_events (kind, market_id, value) VALUES ($1, $2, $3::jsonb)', [kind, marketId, JSON.stringify(value)]);
  } catch { /* metrics are best-effort */ }
}

export class LineBotClient implements LiveChatClient {
  private api: string;
  private data: string;
  constructor(private marketId: number, private token: string, bases = lineApiBase()) {
    this.api = bases.api;
    this.data = bases.data;
  }

  private async call<T>(path: string, body: unknown, method: 'POST' | 'GET' | 'PUT' = 'POST', base = this.api): Promise<T> {
    let lastErr: unknown;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await fetch(`${base}${path}`, {
          method,
          headers: { Authorization: `Bearer ${this.token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        if (res.status === 429 || res.status >= 500) {
          // 429 on push = monthly quota reached or rate limit: retrying a quota
          // error is pointless, a rate limit clears in a moment.
          const txt = await res.text().catch(() => '');
          if (res.status === 429 && /monthly limit/i.test(txt)) throw new NonRetryableHttpError(`LINE ${path} failed: 429 ${txt.slice(0, 160)}`);
          lastErr = new Error(`LINE ${path} ${res.status}`);
          await sleep(300 * 2 ** (attempt - 1));
          continue;
        }
        const txt = await res.text();
        if (!res.ok) throw new NonRetryableHttpError(`LINE ${path} failed: ${res.status} ${txt.slice(0, 200)}`);
        return (txt ? JSON.parse(txt) : {}) as T;
      } catch (err) {
        if (err instanceof NonRetryableHttpError) throw err;
        lastErr = err;
        await sleep(300 * 2 ** (attempt - 1));
      }
    }
    throw new Error(`LINE ${path} failed after retries: ${String(lastErr)}`);
  }

  /**
   * Sends in order. Plain text goes through chat.line.biz first when the
   * company has it Active and the member's chat is linked (free, owner
   * 2026-11-13 — AI and agent replies alike); everything else (buttons,
   * images) and any chat.line.biz failure goes the official way: reply token,
   * else push. After one chat.line.biz failure the rest of the batch goes the
   * official way too. Throws when the official push fails.
   */
  private async deliver(chatKey: string, msgs: LineOutMessage[], replyToken: string | null): Promise<'reply' | 'push' | 'oa'> {
    const companyId = lineCompanyIdOf(chatKey);
    const oa = companyId != null && msgs.some(isPlainText) ? await oaTargetFor(companyId, lineUserId(chatKey)).catch(() => null) : null;
    if (!oa) return this.deliverOfficial(chatKey, msgs, replyToken);
    let token = replyToken;
    let oaUp = true;
    let last: 'reply' | 'push' | 'oa' = 'oa';
    let pending: LineOutMessage[] = [];
    const official = async () => {
      if (!pending.length) return;
      const batch = pending; pending = [];
      last = await this.deliverOfficial(chatKey, batch, token);
      token = null; // single use
    };
    for (const m of msgs) {
      if (oaUp && isPlainText(m)) {
        await official(); // keep the order
        if ((await sendOaText(oa, m.text)).ok) { last = 'oa'; continue; }
        oaUp = false;
      }
      pending.push(m);
    }
    await official();
    return last;
  }

  /** Reply with the token when given, else (or on a reply failure) push. Throws when the push fails. */
  private async deliverOfficial(chatKey: string, msgs: LineOutMessage[], replyToken: string | null): Promise<'reply' | 'push'> {
    if (replyToken) {
      try {
        await this.call('/v2/bot/message/reply', { replyToken, messages: msgs });
        await metric('line.reply', this.marketId, { n: msgs.length });
        return 'reply';
      } catch (err) {
        logger.warn({ err: String(err) }, 'line: reply failed; pushing instead');
      }
    }
    try {
      await this.call('/v2/bot/message/push', { to: lineUserId(chatKey), messages: msgs });
    } catch (err) {
      await metric('line.send_failed', this.marketId, { n: msgs.length, err: String(err).slice(0, 200) });
      throw err;
    }
    await metric('line.push', this.marketId, { n: msgs.length });
    return 'push';
  }

  private outbox(chatKey: string): Outbox {
    let ob = outboxes.get(chatKey);
    if (!ob) { ob = { msgs: [], timer: null, chain: Promise.resolve(), client: this }; outboxes.set(chatKey, ob); }
    ob.client = this;
    return ob;
  }

  /** Sends everything waiting for this chat now (end of a pipeline job). */
  async flush(chatKey: string): Promise<void> {
    const ob = outboxes.get(chatKey);
    if (!ob) return;
    if (ob.timer) { clearTimeout(ob.timer); ob.timer = null; }
    const msgs = ob.msgs.splice(0);
    if (msgs.length) {
      ob.chain = ob.chain.then(async () => {
        for (let i = 0; i < msgs.length; i += MAX_PER_CALL) {
          try { await ob.client.deliver(chatKey, msgs.slice(i, i + MAX_PER_CALL), takeLineReplyToken(chatKey)); } catch (err) { logger.warn({ err: String(err), chatKey }, 'line: batch delivery failed'); }
        }
      });
    }
    await ob.chain;
    if (!ob.msgs.length && !ob.timer) outboxes.delete(chatKey);
  }

  /**
   * Queue (fresh reply token → batched reply) or push now (no token → awaited,
   * throws on failure so callers like the console reply can say so).
   */
  private async send(chatKey: string, msgs: LineOutMessage[]): Promise<void> {
    if (!msgs.length) return;
    if (freshReplyToken(chatKey)) {
      const ob = this.outbox(chatKey);
      ob.msgs.push(...msgs);
      if (ob.timer) clearTimeout(ob.timer);
      ob.timer = ob.msgs.length >= MAX_PER_CALL ? null : setTimeout(() => { void this.flush(chatKey); }, BATCH_DEBOUNCE_MS);
      if (!ob.timer) await this.flush(chatKey);
      return;
    }
    await this.flush(chatKey); // keep order behind anything still queued
    for (let i = 0; i < msgs.length; i += MAX_PER_CALL) await this.deliver(chatKey, msgs.slice(i, i + MAX_PER_CALL), null);
  }

  async sendEvent(body: SendEventBody): Promise<{ event_id: string }> {
    const ev = body.event;
    const id = `${body.chat_id}:out:${randomUUID()}`;
    if (ev.visibility === 'agents') {
      // LiveChat's agents-only side channel has no LINE equivalent — the
      // bot's only surface is the customer's own chat. Never send it there
      // (internal handoff summaries); alert the owner channel instead.
      const text = ev.type === 'message' ? ev.text : `[internal ${ev.type} event, chat ${body.chat_id}]`;
      void sendAlert(instanceMarket(), `🤖 [LINE handoff] chat ${body.chat_id}\n${text}`, 'line-handoff').catch(() => {});
      return { event_id: id };
    }
    if (ev.type === 'message') {
      await this.send(body.chat_id, splitLineText(stripMarkdown(ev.text)).map((text) => ({ type: 'text' as const, text })));
      return { event_id: id };
    }
    if (ev.type === 'file') {
      if (/^https:\/\//.test(ev.url)) await this.send(body.chat_id, [{ type: 'image', originalContentUrl: ev.url, previewImageUrl: ev.url }]);
      return { event_id: id };
    }
    if (ev.type === 'rich_message') {
      // A button card ("Anything else? — No, close chat | Yes, Live Agent"):
      // its title as text with the buttons as quick replies; a tap comes back
      // as a postback the webhook feeds into the same postback job.
      const el = ev.elements[0];
      const buttons = (el?.buttons ?? []).filter((b) => isLinePostbackId(b.postback_id));
      if (el?.title && buttons.length) {
        await this.send(body.chat_id, [{ type: 'text', text: el.title, quickReply: lineQuickReply(buttons) }]);
        return { event_id: id };
      }
    }
    logger.warn({ type: ev.type }, 'line: unsupported sendEvent type ignored');
    return { event_id: id };
  }

  async transferChat(_body: TransferChatBody): Promise<void> {
    // No agent routing on LINE (1:1 OA chat); agents answer from our console.
  }
  async deactivateChat(_chatId: string): Promise<void> {
    // LINE chats never end; nothing to close on LINE's side.
  }
  async setRoutingStatus(_status: 'accepting_chats' | 'not_accepting_chats'): Promise<void> {}

  async setTyping(chatId: string, isTyping: boolean): Promise<void> {
    if (!isTyping) return; // the loading animation ends when our message arrives
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1200);
    try {
      await fetch(`${this.api}/v2/bot/chat/loading/start`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ chatId: lineUserId(chatId), loadingSeconds: 20 }),
        signal: ctrl.signal,
      });
    } catch { /* best-effort */ } finally { clearTimeout(timer); }
  }

  /** Keeps bytes for GET /line/media/:token; null when no public base URL is configured. */
  private async hostMedia(bytes: Buffer, mime: string): Promise<string | null> {
    const base = env().LINE_PUBLIC_BASE_URL?.replace(/\/+$/, '');
    if (!base || !/^https:\/\//.test(base)) return null;
    const token = randomBytes(32).toString('hex');
    const conn = await db();
    await conn.query('DELETE FROM line_media WHERE expires_at < NOW()').catch(() => {});
    await conn.query('INSERT INTO line_media (token, mime, bytes) VALUES ($1, $2, $3)', [token, mime, bytes]);
    return `${base}/line/media/${token}`;
  }

  // LINE takes images by public HTTPS URL only (JPEG / PNG, ≤10 MB).
  // Best-effort like every channel: null never blocks the text reply.
  // No caption: LINE images have none, so it would be one more (English,
  // e.g. "How to Withdraw") message in a Thai chat — the reply text already
  // points at the guide images.
  async sendImage(chatId: string, bytes: Buffer, _filename: string, mime: string, _caption?: string): Promise<{ event_id: string } | null> {
    try {
      if (!/^image\/(jpeg|jpg|png)$/i.test(mime) || bytes.length > 10 * 1024 * 1024) {
        logger.warn({ mime, size: bytes.length }, 'line: image type/size not sendable');
        return null;
      }
      const url = await this.hostMedia(bytes, mime.toLowerCase().replace('jpg', 'jpeg'));
      if (!url) { logger.warn('line: LINE_PUBLIC_BASE_URL not set — image not sent'); return null; }
      await this.send(chatId, [{ type: 'image', originalContentUrl: url, previewImageUrl: url }]);
      return { event_id: `${chatId}:out:${randomUUID()}` };
    } catch (err) {
      logger.warn({ err: String(err) }, 'line sendImage failed');
      return null;
    }
  }

  // LINE bots can't send files; an agent's PDF goes out as a link to it.
  async sendDocument(chatId: string, bytes: Buffer, filename: string, mime: string): Promise<{ event_id: string } | null> {
    try {
      const url = await this.hostMedia(bytes, mime);
      if (!url) return null;
      await this.send(chatId, [{ type: 'text', text: `📄 ${filename}\n${url}` }]);
      return { event_id: `${chatId}:out:${randomUUID()}` };
    } catch (err) {
      logger.warn({ err: String(err) }, 'line sendDocument failed');
      return null;
    }
  }

  /**
   * A member's image / PDF / video → data: URI (the content URL needs the
   * channel token, so it is never stored or shown to an agent's browser).
   * GUARD: capped at maxBytes (default 10 MB). False trigger: a very large
   * legit file — dropped, the member can send a smaller one.
   */
  async downloadContentAsDataUri(messageId: string, maxBytes = 10 * 1024 * 1024, kind: 'image' | 'pdf' | 'video' = 'image'): Promise<string> {
    const res = await fetch(`${this.data}/v2/bot/message/${encodeURIComponent(messageId)}/content`, { headers: { Authorization: `Bearer ${this.token}` } });
    if (!res.ok) throw new Error(`line content download ${res.status}`);
    const len = Number(res.headers.get('content-length') ?? 0);
    if (len > maxBytes) throw new Error(`line file too large (${len} bytes)`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > maxBytes) throw new Error(`line file too large (${bytes.length} bytes)`);
    if (kind === 'video') {
      const vm = videoMimeFromBytes(bytes);
      if (!vm) throw new Error('line file is not a video');
      return `data:${vm};base64,${bytes.toString('base64')}`;
    }
    if (kind === 'pdf') {
      if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('line file is not a PDF');
      return `data:application/pdf;base64,${bytes.toString('base64')}`;
    }
    const ct = res.headers.get('content-type') ?? '';
    return `data:${ct.startsWith('image/') ? ct.split(';')[0]! : 'image/jpeg'};base64,${bytes.toString('base64')}`;
  }

  /** The member's LINE profile — name + picture (best-effort, null on any failure). Free. */
  async profile(userId: string): Promise<{ displayName: string | null; pictureUrl: string | null } | null> {
    try {
      const p = await this.call<{ displayName?: string; pictureUrl?: string }>(`/v2/bot/profile/${encodeURIComponent(userId)}`, undefined, 'GET');
      return { displayName: p.displayName?.slice(0, 100) || null, pictureUrl: /^https:\/\//.test(p.pictureUrl ?? '') ? p.pictureUrl!.slice(0, 500) : null };
    } catch { return null; }
  }

  /** The member's LINE display name (best-effort, null on any failure). */
  async displayName(userId: string): Promise<string | null> {
    try {
      const p = await this.call<{ displayName?: string }>(`/v2/bot/profile/${encodeURIComponent(userId)}`, undefined, 'GET');
      return p.displayName?.slice(0, 100) || null;
    } catch { return null; }
  }

  /** Validates the token (Team > LINE save). */
  async botInfo(): Promise<{ userId?: string; basicId?: string; displayName?: string }> {
    return this.call('/v2/bot/info', undefined, 'GET');
  }
  async setWebhook(endpoint: string): Promise<void> {
    await this.call('/v2/bot/channel/webhook/endpoint', { endpoint }, 'PUT');
  }
  async webhookInfo(): Promise<{ endpoint?: string; active?: boolean }> {
    return this.call('/v2/bot/channel/webhook/endpoint', undefined, 'GET');
  }
}

/** Test seam: forget tokens / queued batches. */
export function _resetLineState(): void {
  replyTokens.clear();
  for (const ob of outboxes.values()) if (ob.timer) clearTimeout(ob.timer);
  outboxes.clear();
}

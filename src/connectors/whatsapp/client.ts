// WhatsApp client over WAHA (self-hosted WhatsApp HTTP API, owner 2026-12-02),
// shaped as the SAME `LiveChatClient` the pipeline already calls — injected per
// job with runWithLiveChatClient(), exactly like the LINE / Telegram
// connectors, so the pipeline's send call sites need no WhatsApp code.
//
// WAHA Core (free) = ONE session (number) and text only; images / files need
// WAHA Plus. sendImage / sendDocument are best-effort: a refusal returns null
// (a link / nothing) and never blocks the text reply.
import { randomUUID } from 'node:crypto';
import { env, instanceMarket, wahaApiBase } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { sendAlert } from '../../lib/alerts.js';
import type { LiveChatClient } from '../livechat/client.js';
import type { SendEventBody, TransferChatBody } from '../livechat/types.js';
import { waIdOf } from './normalize.js';
import { plainLinks } from '../../pipeline/stages/reply-format.js';
import type { WahaSession } from './types.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
class NonRetryableHttpError extends Error {}

/** Markdown (our reply format) → WhatsApp's: **b** → *b*, "## Title" → *Title*. */
export function toWhatsAppText(text: string): string {
  const out = (text ?? '')
    .replace(/\*\*([^*\n]+)\*\*/g, '*$1*')
    .replace(/(^|\n)#{1,6}\s+([^\n]+)/g, (_m, pre: string, h: string) => `${pre}*${h.replace(/\*/g, '').trim()}*`);
  return plainLinks(out);
}

/** Splits a long text at line / sentence breaks (WhatsApp takes ~65k, but long bubbles read badly). */
export function splitWaText(text: string, max = 4000): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max);
    if (cut < max * 0.5) cut = max;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest.trim()) out.push(rest);
  return out;
}

// ---- button cards → numbered list (per chat, 30 min) ----
// "Anything else? — No, close chat | Yes, Live Agent" cards carry postback ids.
// WhatsApp gets "1. … 2. …"; a bare digit reply is mapped back here.
const CARD_TTL_MS = 30 * 60_000;
const cards = new Map<string, { at: number; buttons: Array<{ text: string; postback_id: string }> }>();
export function noteWaCard(chatKey: string, buttons: Array<{ text: string; postback_id: string }>, at = Date.now()): void {
  cards.set(chatKey, { at, buttons });
  if (cards.size > 5000) cards.delete(cards.keys().next().value!);
}
export function clearWaCard(chatKey: string): void {
  cards.delete(chatKey);
}
/** The postback id for a digit reply to the chat's last card (single use), else null. */
export function takeWaCardChoice(chatKey: string, reply: string, now = Date.now()): string | null {
  const c = cards.get(chatKey);
  if (!c || now - c.at > CARD_TTL_MS) { cards.delete(chatKey); return null; }
  const m = /^\s*(\d{1,2})\s*[.)]?\s*$/.exec(reply ?? '');
  if (!m) { cards.delete(chatKey); return null; } // they typed something else: the card is answered
  const b = c.buttons[Number(m[1]) - 1];
  if (!b) return null;
  cards.delete(chatKey);
  return b.postback_id;
}
export function isWaPostbackId(id: string): boolean {
  return /^(?:talk_to_human|close_chat|queue_continue_with_ai):\d+$/.test(id);
}

// Per-chat send chain: a turn's messages arrive in order.
const chains = new Map<string, Promise<unknown>>();

export class WahaClient implements LiveChatClient {
  private base: string;
  constructor(private session: string, private apiKey: string | undefined = env().WAHA_API_KEY, base?: string) {
    this.base = (base ?? wahaApiBase()).replace(/\/+$/, '');
  }

  private async call<T>(method: string, path: string, body?: unknown, attempts = 3, timeoutMs = 20_000): Promise<T> {
    let last: unknown;
    for (let i = 0; i < attempts; i++) {
      try {
        const res = await fetch(`${this.base}${path}`, {
          method,
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(this.apiKey ? { 'X-Api-Key': this.apiKey } : {}) },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(timeoutMs),
        });
        const txt = await res.text();
        if (res.ok) return (txt ? JSON.parse(txt) : {}) as T;
        const err = `WAHA ${method} ${path.split('?')[0]} failed: HTTP ${res.status} ${txt.slice(0, 200)}`;
        if (res.status !== 429 && res.status < 500) throw new NonRetryableHttpError(err);
        last = new Error(err);
      } catch (e) {
        if (e instanceof NonRetryableHttpError) throw e;
        last = e;
      }
      await sleep(400 * (i + 1));
    }
    throw last instanceof Error ? last : new Error(String(last));
  }

  private queue<T>(chatKey: string, fn: () => Promise<T>): Promise<T> {
    const prev = chains.get(chatKey) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    chains.set(chatKey, next);
    void next.finally(() => { if (chains.get(chatKey) === next) chains.delete(chatKey); }).catch(() => {});
    return next;
  }

  async phoneForLid(chatKey: string): Promise<string | null> {
    const lid = waIdOf(chatKey);
    if (!/^\d+@lid$/.test(lid)) return null;
    try {
      const result = await this.call<{ pn?: string | null }>(
        'GET', `/api/${encodeURIComponent(this.session)}/lids/${encodeURIComponent(lid)}`, undefined, 1, 2500);
      const phone = /^(\d{7,15})@(?:c\.us|s\.whatsapp\.net)$/.exec(result.pn ?? '')?.[1];
      return phone ? `+${phone}` : null;
    } catch {
      return null;
    }
  }

  async sendText(chatKey: string, text: string): Promise<void> {
    const chatId = waIdOf(chatKey);
    for (const part of splitWaText(toWhatsAppText(text))) {
      await this.queue(chatKey, () => this.call('POST', '/api/sendText', { session: this.session, chatId, text: part, linkPreview: false }));
    }
  }

  async sendEvent(body: SendEventBody): Promise<{ event_id: string }> {
    const ev = body.event;
    const id = `${body.chat_id}:out:${randomUUID()}`;
    if (ev.visibility === 'agents') {
      // No agents-only side channel on WhatsApp: the customer's chat is the
      // only surface. Internal handoff notes go to the owner alert channel.
      const text = ev.type === 'message' ? ev.text : `[internal ${ev.type} event, chat ${body.chat_id}]`;
      void sendAlert(instanceMarket(), `🤖 [WhatsApp handoff] chat ${body.chat_id}\n${text}`, 'wa-handoff').catch(() => {});
      return { event_id: id };
    }
    if (ev.type === 'message') {
      await this.sendText(body.chat_id, ev.text);
      return { event_id: id };
    }
    if (ev.type === 'file') {
      if (/^https:\/\//.test(ev.url)) await this.sendText(body.chat_id, ev.url);
      return { event_id: id };
    }
    if (ev.type === 'rich_message') {
      const el = ev.elements[0];
      const buttons = (el?.buttons ?? []).filter((b) => isWaPostbackId(b.postback_id));
      if (el?.title && buttons.length) {
        noteWaCard(body.chat_id, buttons);
        await this.sendText(body.chat_id, `${el.title}\n${buttons.map((b, i) => `${i + 1}. ${b.text}`).join('\n')}\n\n_Balas dengan angka / Reply with the number._`);
        return { event_id: id };
      }
    }
    logger.warn({ type: ev.type }, 'whatsapp: unsupported sendEvent type ignored');
    return { event_id: id };
  }

  async transferChat(_body: TransferChatBody): Promise<void> { /* agents answer from our console */ }
  async deactivateChat(_chatId: string): Promise<void> { /* WhatsApp chats never end */ }
  async setRoutingStatus(_status: 'accepting_chats' | 'not_accepting_chats'): Promise<void> {}

  async setTyping(chatKey: string, isTyping: boolean): Promise<void> {
    try {
      const chatId = waIdOf(chatKey);
      if (isTyping) await this.call('POST', '/api/sendSeen', { session: this.session, chatId }, 1).catch(() => {});
      await this.call('POST', isTyping ? '/api/startTyping' : '/api/stopTyping', { session: this.session, chatId }, 1);
    } catch { /* best-effort */ }
  }

  /** Images need WAHA Plus; Core refuses → null (never blocks the text reply). */
  async sendImage(chatKey: string, bytes: Buffer, filename: string, mime: string, caption?: string): Promise<{ event_id: string } | null> {
    try {
      await this.queue(chatKey, () => this.call('POST', '/api/sendImage', {
        session: this.session, chatId: waIdOf(chatKey), caption: caption ?? '',
        file: { mimetype: mime, filename, data: bytes.toString('base64') },
      }, 1));
      return { event_id: `${chatKey}:out:${randomUUID()}` };
    } catch (err) {
      logger.warn({ err: String(err).slice(0, 200) }, 'whatsapp sendImage failed (WAHA Core sends text only)');
      return null;
    }
  }

  async sendDocument(chatKey: string, bytes: Buffer, filename: string, mime: string, caption?: string): Promise<{ event_id: string } | null> {
    try {
      await this.queue(chatKey, () => this.call('POST', '/api/sendFile', {
        session: this.session, chatId: waIdOf(chatKey), ...(caption ? { caption } : {}),
        file: { mimetype: mime, filename, data: bytes.toString('base64') },
      }, 1));
      return { event_id: `${chatKey}:out:${randomUUID()}` };
    } catch (err) {
      logger.warn({ err: String(err).slice(0, 200) }, 'whatsapp sendDocument failed (WAHA Core sends text only)');
      return null;
    }
  }

  /**
   * A customer's media → data: URI. WAHA's media URL carries its own host
   * (WAHA_BASE_URL inside the container); only its path is used, against our
   * WAHA base, with the API key — never stored or shown to a browser.
   * GUARD: capped at maxBytes (default 10 MB). False trigger: a very large
   * legit file — dropped, the customer can send a smaller one.
   */
  async downloadMediaAsDataUri(mediaUrl: string, maxBytes = 10 * 1024 * 1024): Promise<string> {
    const u = new URL(mediaUrl, this.base);
    if (!u.pathname.startsWith('/api/files/')) throw new Error('unexpected WAHA media path');
    const res = await fetch(`${this.base}${u.pathname}`, { headers: this.apiKey ? { 'X-Api-Key': this.apiKey } : {}, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`WAHA media HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error('media too large');
    const mime = (res.headers.get('content-type') ?? 'application/octet-stream').split(';')[0]!.trim();
    return `data:${mime};base64,${buf.toString('base64')}`;
  }

  // ---- session management (Team › WhatsApp) ----
  async getSession(): Promise<WahaSession | null> {
    try { return await this.call<WahaSession>('GET', `/api/sessions/${encodeURIComponent(this.session)}`, undefined, 1); }
    catch (err) { if (/HTTP 404/.test(String(err))) return null; throw err; }
  }
  /** Creates (or updates + starts) the session with our signed webhook. */
  async startSession(webhookUrl: string, hmacKey: string): Promise<WahaSession> {
    const config = { webhooks: [{ url: webhookUrl, events: ['message', 'message.any', 'session.status'], hmac: { key: hmacKey }, retries: { policy: 'constant', delaySeconds: 2, attempts: 3 } }] };
    const existing = await this.getSession();
    if (!existing) return this.call<WahaSession>('POST', '/api/sessions', { name: this.session, start: true, config }, 1);
    await this.call('PUT', `/api/sessions/${encodeURIComponent(this.session)}`, { name: this.session, config }, 1);
    if (existing.status === 'STOPPED' || existing.status === 'FAILED') await this.call('POST', `/api/sessions/${encodeURIComponent(this.session)}/start`, {}, 1);
    return (await this.getSession()) ?? existing;
  }
  async qrPng(): Promise<Buffer> {
    const res = await fetch(`${this.base}/api/${encodeURIComponent(this.session)}/auth/qr?format=image`, {
      headers: { Accept: 'image/png', ...(this.apiKey ? { 'X-Api-Key': this.apiKey } : {}) }, signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`WAHA QR HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }
  async logout(): Promise<void> {
    await this.call('POST', `/api/sessions/${encodeURIComponent(this.session)}/logout`, {}, 1).catch(() => {});
    await this.call('POST', `/api/sessions/${encodeURIComponent(this.session)}/stop`, {}, 1).catch(() => {});
  }
  async version(): Promise<{ version?: string; tier?: string; engine?: string }> {
    return this.call('GET', '/api/version', undefined, 1);
  }
}

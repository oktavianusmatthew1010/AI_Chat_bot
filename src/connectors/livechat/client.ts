// Agent Chat API client. See docs/livechat-api.md §6.
import { env, liveChatBase } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { SendEventBody, TransferChatBody } from './types.js';
import { stripMarkdown } from '../../pipeline/stages/reply-format.js';

export interface LiveChatClient {
  sendEvent(body: SendEventBody): Promise<{ event_id: string }>;
  transferChat(body: TransferChatBody): Promise<void>;
  setRoutingStatus(status: 'accepting_chats' | 'not_accepting_chats'): Promise<void>;
  // Typing indicator shown to the customer while the AI composes a reply.
  // recipients:'all' makes it visible to the customer (not just agents).
  setTyping(chatId: string, isTyping: boolean): Promise<void>;
  // Send an image/screenshot to the customer: upload the bytes (returns a
  // LiveChat-hosted URL), then post a file event referencing it. Returns the
  // event id, or null if image sending isn't available/failed (best-effort —
  // a missing screenshot must never block the text reply).
  // showMenu: attach the channel's tappable shortcut menu to THIS image
  // instead of the text that preceded it (Telegram only — see SendEventBody's
  // deferMenu). Channels with no such menu concept ignore it.
  sendImage(chatId: string, bytes: Buffer, filename: string, mime: string, caption?: string, showMenu?: boolean): Promise<{ event_id: string } | null>;
  // End the chat on the channel's side (LiveChat Agent API `deactivate_chat`)
  // — used by the shortcut card's "No, close chat" button.
  deactivateChat(chatId: string): Promise<void>;
}

// A non-2xx, non-429/5xx response (e.g. 422 validation error) is permanent —
// retrying it burns time/log noise for no chance of success.
class NonRetryableHttpError extends Error {}

class HttpLiveChatClient implements LiveChatClient {
  constructor(private baseUrl: string, private pat: string, private scheme: 'basic' | 'bearer' = 'bearer') {}

  private authHeader(): string {
    return this.scheme === 'basic' ? `Basic ${this.pat}` : `Bearer ${this.pat}`;
  }

  private async call<T>(action: string, body: unknown): Promise<T> {
    const url = `${this.baseUrl}/agent/action/${action}`;
    let attempt = 0;
    let lastErr: unknown;
    while (attempt < 4) {
      attempt++;
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            Authorization: this.authHeader(),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        });
        if (res.status === 429 || res.status >= 500) {
          const delay = Math.min(8000, 250 * 2 ** (attempt - 1));
          logger.warn({ action, status: res.status, attempt, delay }, 'livechat retrying');
          await sleep(delay);
          continue;
        }
        if (!res.ok) {
          const text = await res.text();
          throw new NonRetryableHttpError(`LiveChat ${action} ${res.status}: ${text.slice(0, 200)}`);
        }
        const ct = res.headers.get('content-type') ?? '';
        if (ct.includes('json')) return (await res.json()) as T;
        return {} as T;
      } catch (err) {
        if (err instanceof NonRetryableHttpError) throw err;
        lastErr = err;
        const delay = Math.min(8000, 250 * 2 ** (attempt - 1));
        logger.warn({ action, err: String(err), attempt, delay }, 'livechat network retry');
        await sleep(delay);
      }
    }
    throw new Error(`LiveChat ${action} failed after ${attempt} attempts: ${String(lastErr)}`);
  }

  sendEvent(body: SendEventBody): Promise<{ event_id: string }> {
    // Plain-text channel: **bold** / ## marks are for the web widget only.
    if (body.event?.type === 'message') body = { ...body, event: { ...body.event, text: stripMarkdown(body.event.text) } };
    return this.call<{ event_id: string }>('send_event', body);
  }

  // Two-step image send per LiveChat Agent API: upload_file (multipart) → URL,
  // then send_event {type:'file', url}. Best-effort: returns null on failure so
  // the text reply is never blocked by an image problem.
  async sendImage(chatId: string, bytes: Buffer, filename: string, mime: string, caption?: string): Promise<{ event_id: string } | null> {
    try {
      const url = `${this.baseUrl}/agent/action/upload_file`;
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(bytes)], { type: mime }), filename);
      const res = await fetch(url, { method: 'POST', headers: { Authorization: this.authHeader() }, body: form });
      if (!res.ok) {
        logger.warn({ status: res.status, body: (await res.text()).slice(0, 200) }, 'livechat upload_file failed');
        return null;
      }
      const { url: fileUrl } = (await res.json()) as { url: string };
      if (!fileUrl) return null;
      // LiveChat's upload_file returns a TEMPORARY attachment URL that only
      // renders inside the chat via the native 'file' event. Embedding that raw
      // temp URL in a rich_message card's image.url shows the customer a BROKEN
      // image — the widget loads it as a plain <img> and the temp URL 403s
      // (verified 2026-07-31). So send the documented 2-step file event, which
      // LiveChat renders as a proper inline image the customer can tap to open
      // full-size. (A large in-card image would need the bytes re-hosted at a
      // PUBLIC url first; `caption` is kept on the signature for that future path.)
      void caption;
      return await this.call<{ event_id: string }>('send_event', {
        chat_id: chatId,
        event: { type: 'file', url: fileUrl, visibility: 'all' },
      } as SendEventBody);
    } catch (err) {
      logger.warn({ err: String(err) }, 'livechat sendImage failed');
      return null;
    }
  }
  transferChat(body: TransferChatBody): Promise<void> {
    return this.call<void>('transfer_chat', body);
  }
  deactivateChat(chatId: string): Promise<void> {
    return this.call<void>('deactivate_chat', { id: chatId });
  }
  setRoutingStatus(status: 'accepting_chats' | 'not_accepting_chats'): Promise<void> {
    return this.call<void>('set_routing_status', { status });
  }
  // Typing is ephemeral + best-effort: single shot, short timeout, NO retries.
  // A dropped typing ping is harmless and must NEVER delay a real reply, so we
  // bypass the retrying call() path entirely and swallow all errors here.
  async setTyping(chatId: string, isTyping: boolean): Promise<void> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1200);
    try {
      await fetch(`${this.baseUrl}/agent/action/send_typing_indicator`, {
        method: 'POST',
        headers: { Authorization: this.authHeader(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, recipients: 'all', is_typing: isTyping }),
        signal: ctrl.signal,
      });
    } catch {
      /* best-effort: ignore network/abort errors */
    } finally {
      clearTimeout(timer);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

let cached: LiveChatClient | null = null;
// Per-request client override (AsyncLocalStorage): the Test console runs the REAL
// pipeline but inside runWithLiveChatClient(capturingClient, …) so every send is
// captured instead of reaching LiveChat. The live webhook path sets no override,
// so it always uses the real cached client — unchanged.
const clientALS = new AsyncLocalStorage<LiveChatClient>();
export function liveChatClient(): LiveChatClient {
  const override = clientALS.getStore();
  if (override) return override;
  if (cached) return cached;
  const pat = env().LIVECHAT_PAT ?? 'phase1-stub-pat';
  cached = new HttpLiveChatClient(liveChatBase(), pat, env().LIVECHAT_AUTH);
  return cached;
}
export function runWithLiveChatClient<T>(client: LiveChatClient, fn: () => Promise<T>): Promise<T> {
  return clientALS.run(client, fn);
}

// Test seam.
export function _setLiveChatClient(c: LiveChatClient | null): void {
  cached = c;
}

// Captures everything the pipeline WOULD send, for the dry-run Test console.
export interface CapturedEvent {
  kind: 'message' | 'image' | 'rich_message' | 'transfer' | 'typing' | 'deactivate' | 'other';
  text?: string;
  caption?: string;
  mime?: string;
  b64?: string;
  visibility?: 'all' | 'agents';
  // rich_message only (e.g. the queue "Continue with AI" / "Talk to a human"
  // shortcut cards) — previously collapsed into the generic 'image' bucket
  // with no title/buttons captured at all, so the Test console had no way to
  // preview these; a tester could never see them without a real LiveChat chat.
  title?: string;
  buttons?: Array<{ text: string; postback_id: string }>;
}
// Module-level so ids stay unique ACROSS instances: a new capturing client is
// built for every console turn, and per-instance numbering made turn 2 reuse
// '__dryrun__:1', so the bot message INSERT was silently skipped by
// ON CONFLICT (livechat_event_id) DO NOTHING and console memory lost it.
// A pure counter isn't enough — messages.livechat_event_id is UNIQUE globally
// (not per-conversation), and the counter resets to 0 on every process
// restart, so '__dryrun__:1' from a prior server lifetime is still sitting in
// the table and silently swallows the next restart's '__dryrun__:1' too
// (confirmed live 2026-08-22: repeated deploys made several real Test Console
// replies vanish — the API response still showed the right text because
// CapturingLiveChatClient captured it in memory before the DB insert no-op'd,
// but nothing persisted). Date.now() makes every restart's ids start from a
// wall-clock value no earlier lifetime could have produced.
let dryRunSeq = 0;
export class CapturingLiveChatClient implements LiveChatClient {
  readonly events: CapturedEvent[] = [];
  private id(): string { dryRunSeq += 1; return `__dryrun__:${Date.now()}:${dryRunSeq}`; }
  async sendEvent(body: SendEventBody): Promise<{ event_id: string }> {
    const ev = body.event;
    if (ev?.type === 'message') this.events.push({ kind: 'message', text: ev.text, visibility: ev.visibility });
    else if (ev?.type === 'file') this.events.push({ kind: 'image' });
    else if (ev?.type === 'rich_message') {
      const el = ev.elements[0];
      this.events.push({ kind: 'rich_message', title: el?.title, buttons: el?.buttons?.map((b) => ({ text: b.text, postback_id: b.postback_id })), visibility: ev.visibility });
    }
    else this.events.push({ kind: 'other' });
    return { event_id: this.id() };
  }
  async transferChat(_body: TransferChatBody): Promise<void> { this.events.push({ kind: 'transfer' }); }
  async deactivateChat(_chatId: string): Promise<void> { this.events.push({ kind: 'deactivate' }); }
  async setRoutingStatus(_status: 'accepting_chats' | 'not_accepting_chats'): Promise<void> {}
  async setTyping(_chatId: string, _isTyping: boolean): Promise<void> { this.events.push({ kind: 'typing' }); }
  async sendImage(_chatId: string, bytes: Buffer, _filename: string, mime: string, caption?: string): Promise<{ event_id: string } | null> {
    this.events.push({ kind: 'image', caption, mime, b64: Buffer.from(bytes).toString('base64') });
    return { event_id: this.id() };
  }
}

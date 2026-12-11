// LiveChat RTM (Real-Time Messaging) WebSocket connector — the RECEIVE channel.
// Used when a real PAT is configured (app/webhook path is gated on trial
// accounts). The droplet opens an outbound socket, logs in as the agent,
// sets routing to accepting_chats, and forwards customer messages into the
// pipeline. Replies/transfers go out over the existing REST client.
//
// Protocol: connect → {action:login,payload:{token}} → ping every ~10s →
// pushes arrive as {action:'incoming_event', payload:{chat_id,thread_id,event}}.
import WebSocket from 'ws';
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { instanceMarket } from '../../config/env.js';
import { enqueue } from '../../queue/index.js';
import type { NormalizedInbound } from './normalize.js';
import { extractAttachments, extractFiles } from './normalize.js';

const PIPELINE_JOB = 'pipeline.run';
const CHAT_OPENED_JOB = 'pipeline.chat_opened';
const PING_MS = 10_000;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
// Only reset the backoff after a connection has been STABLY alive this long.
// Prevents a flapping upstream (drops right after login) from resetting backoff
// to 0 every time and hammering the endpoint in a tight ~1s loop.
const RECONNECT_STABLE_MS = 30_000;

let started = false;
let myAgentId: string | null = null;

export function startRtm(): void {
  if (started) return;
  started = true;
  connect(0);
}

function authToken(): string {
  const pat = env().LIVECHAT_PAT ?? '';
  return env().LIVECHAT_AUTH === 'basic' ? `Basic ${pat}` : `Bearer ${pat}`;
}

function connect(attempt: number): void {
  const url = env().LIVECHAT_RTM_URL;
  const ws = new WebSocket(url);
  let pingTimer: NodeJS.Timeout | null = null;
  let aliveSince = 0; // ms timestamp of successful login this connection; 0 = never

  const cleanup = (): void => {
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = null;
  };

  ws.on('open', () => {
    logger.info({ url }, 'RTM connected; logging in');
    ws.send(JSON.stringify({ action: 'login', payload: { token: authToken() } }));
  });

  ws.on('message', (raw: WebSocket.RawData) => {
    let msg: any;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    switch (msg.action) {
      case 'login': {
        if (msg.success) {
          aliveSince = Date.now();
          myAgentId = extractAgentId(msg.payload);
          // Only pull live chats when explicitly enabled (safety gate).
          if (env().LIVECHAT_ACCEPT_CHATS) {
            logger.info({ agentId: myAgentId }, 'RTM login ok; setting accepting_chats (LIVE)');
            ws.send(JSON.stringify({ action: 'set_routing_status', payload: { status: 'accepting_chats' } }));
          } else {
            logger.info({ agentId: myAgentId }, 'RTM login ok; NOT accepting chats (LIVECHAT_ACCEPT_CHATS=false)');
          }
          // Keepalive ping (LiveChat drops idle sockets).
          pingTimer = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ action: 'ping' }));
          }, PING_MS);
        } else {
          logger.error({ payload: msg.payload }, 'RTM login failed');
          ws.close();
        }
        break;
      }
      case 'incoming_event':
      case 'incoming_chat': {
        handlePush(msg);
        break;
      }
      // Sneak Peek: the customer's not-yet-sent text (needs "sneak peek"
      // enabled in LiveChat settings). Memory only — see src/lib/sneak-peek.ts.
      case 'incoming_sneak_peek': {
        const chatId = msg.payload?.chat_id;
        const text = msg.payload?.sneak_peek?.text;
        if (typeof chatId === 'string') {
          void import('../../lib/sneak-peek.js').then((m) => m.setDraft(chatId, typeof text === 'string' ? text : ''));
        }
        break;
      }
      default:
        break; // pong, routing_status_set, etc.
    }
  });

  ws.on('close', () => {
    cleanup();
    // Reset backoff ONLY if this connection was stably alive; a socket that
    // logged in but dropped almost immediately keeps escalating the backoff.
    const stableAlive = aliveSince > 0 && Date.now() - aliveSince >= RECONNECT_STABLE_MS;
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** attempt);
    logger.warn({ delay, attempt, stableAlive }, 'RTM closed; reconnecting');
    setTimeout(() => connect(stableAlive ? 0 : attempt + 1), delay);
  });

  ws.on('error', (err) => {
    logger.warn({ err: String(err) }, 'RTM error');
    try {
      ws.close();
    } catch {
      /* ignore */
    }
  });
}

function extractAgentId(payload: any): string | null {
  // login payload typically carries the agent/license context.
  return payload?.author_id ?? payload?.agent_id ?? payload?.id ?? null;
}

// LiveChat agent ids are the agent's login EMAIL; customer ids are UUIDs.
// GUARD: an email-shaped author on RTM is a human agent typing in LiveChat's
// own UI. Before this, those messages were stored as role 'customer' — and
// run through the AI, which could answer the agent. False trigger: a
// customer id that is an email (not something LiveChat issues for widget
// customers). Bypass: LIVECHAT_AGENT_AUTHOR_DETECT=false.
export function isLiveChatAgentAuthor(authorId: string | undefined | null): boolean {
  return !!authorId && env().LIVECHAT_AGENT_AUTHOR_DETECT && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(authorId);
}

// Forward a customer message into the pipeline. Skips our own/agent-authored
// events to avoid reply loops; only text messages are processed.
function handlePush(msg: any): void {
  const p = msg.payload ?? {};
  const ev = p.event;
  if (msg.action === 'incoming_chat') {
    // A new chat opened, before any message exists. Greet proactively instead
    // of waiting in silence for the customer's first line (the first message,
    // once typed, will still arrive separately as incoming_event).
    const chatId = p.chat?.id;
    if (chatId) {
      enqueue(CHAT_OPENED_JOB, { market: instanceMarket(), chatId, threadId: p.chat?.thread?.id }, chatId);
    }
    return;
  }
  if (!ev || (ev.type !== 'message' && ev.type !== 'file')) return;
  const text = (ev.text ?? '').toString();
  const attachments = extractAttachments(ev);
  const files = extractFiles(ev);
  if (!text && attachments.length === 0 && files.length === 0) return;
  // Loop-guard: never re-process our own (agent-authored) messages. Skip if the
  // author matches the logged-in agent id or the configured agent id.
  const selfIds = [myAgentId, env().LIVECHAT_AGENT_ID].filter(Boolean);
  if (ev.author_id && selfIds.includes(ev.author_id)) return;

  const inbound: NormalizedInbound = {
    livechat_chat_id: p.chat_id,
    livechat_thread_id: p.thread_id,
    livechat_event_id: ev.id,
    author_id: ev.author_id ?? 'customer',
    text: text.slice(0, 16_000),
    created_at: ev.created_at ?? new Date().toISOString(),
    visibility: ev.visibility ?? 'all',
    ...(attachments.length ? { attachments } : {}),
    ...(files.length ? { files } : {}),
  };
  if (!inbound.livechat_chat_id || !inbound.livechat_event_id) return;

  if (isLiveChatAgentAuthor(ev.author_id)) {
    logger.info({ chat: inbound.livechat_chat_id, event: inbound.livechat_event_id }, 'RTM agent-authored message → recorded as agent, AI skipped');
    void import('../../pipeline/index.js')
      .then(({ recordLiveChatAgentMessage }) => recordLiveChatAgentMessage(inbound))
      .catch((err) => logger.warn({ err: String(err) }, 'recording LiveChat agent message failed'));
    return;
  }

  logger.info({ chat: inbound.livechat_chat_id, event: inbound.livechat_event_id }, 'RTM inbound → pipeline');
  // Key by chat id so same-conversation messages process one-at-a-time, in order.
  enqueue(PIPELINE_JOB, { market: instanceMarket(), inbound }, inbound.livechat_chat_id);
}

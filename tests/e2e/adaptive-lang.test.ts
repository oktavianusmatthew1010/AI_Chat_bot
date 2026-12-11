import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3016';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'lang-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4045/v3.6';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory for test. MUST be '' not `delete` —
// dotenv/config (imported inside config/env.ts) re-populates a DELETED key from .env
// the moment anything first imports env.ts, silently undoing the isolation and
// hitting production. An empty string survives: dotenv only fills in ABSENT keys.

const { startMockLiveChat } = await import('../../scripts/simulate-livechat-server.js');
const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { flushQueue } = await import('../../src/queue/index.js');
const { setConfig, _clearConfigCacheForTest } = await import('../../src/config/store.js');

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  await setConfig('PH', 'auto_send_rate', 1, 'test');
  _clearConfigCacheForTest();
  mock = await startMockLiveChat(4045);
  server = await buildServer();
  await server.listen({ port: 3016, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

let seq = 0;
async function send(chat: string, text: string): Promise<void> {
  seq++;
  await fetch('http://127.0.0.1:3016/livechat/webhook/PH', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ webhook_id: 'wh', secret_key: 'lang-secret', action: 'incoming_event', organization_id: 'o', payload: { chat_id: chat, thread_id: chat + '-t', event: { id: `${chat}-ev-${seq}`, type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } } }),
  });
  await flushQueue();
}
async function replyLang(chat: string): Promise<string> {
  const conn = await db();
  return (await conn.query<{ l: string }>('SELECT reply_lang l FROM conversations WHERE livechat_chat_id=$1', [chat])).rows[0]!.l;
}

// Sequential real-LLM round-trips — inherently slow; generous timeout.
// Owner decision 2026-09-15 (superseding the ASYMMETRIC 2026-09-05 policy
// below, after live reports that a clearly-English message kept getting
// answered in Tagalog just because the chat had drifted to Tagalog earlier):
// the reply language follows the CUSTOMER'S CURRENT message, every turn —
// Tagalog content wins 'tl', an unambiguous English message wins 'en', and
// an explicit request ("speak english please") always wins outright. Only a
// bare, content-free affirmation/closer ("ok", "thanks", "sige") is exempt —
// it carries no language of its own, so it continues whatever is running
// instead of resetting to the Tagalog default.
test('adaptive language: the reply follows the customer\'s current message, not a locked language', { timeout: 60000 }, async () => {
  const CHAT = 'LANG-LOCK-1';
  // First message establishes English.
  await send(CHAT, 'how do I withdraw my money');
  expect(await replyLang(CHAT)).toBe('en');

  // Real Tagalog content always wins, even over an established English reply.
  await send(CHAT, 'saan po pwede maglaro ng slots dito');
  expect(await replyLang(CHAT)).toBe('tl');

  // A short, real (non-affirmation) English word now also wins the reply
  // back to English — accepted trade-off of the 2026-09-15 decision: the
  // 2026-09-05 policy specifically kept a bare brand name like "gcash" from
  // flipping an established Tagalog conversation, and simple current-message
  // detection can no longer distinguish that case from genuine English.
  await send(CHAT, 'gcash');
  expect(await replyLang(CHAT)).toBe('en');
  await send(CHAT, 'saan po pwede maglaro ng slots dito');
  expect(await replyLang(CHAT)).toBe('tl');

  // English wins back too now — no explicit request needed, it just follows
  // this message's own (unambiguous) content.
  await send(CHAT, 'what are the withdrawal fees');
  expect(await replyLang(CHAT)).toBe('en');

  // An explicit request still always wins outright.
  await send(CHAT, 'tagalog na lang po');
  expect(await replyLang(CHAT)).toBe('tl');
});

// A bare, content-free affirmation/closer carries no language signal of its
// own (isOnlyAffirmation) — it must not reset the conversation to the
// Tagalog default just because it isn't recognizably Tagalog.
test('adaptive language: a bare affirmation/closer continues the current language instead of resetting it', { timeout: 60000 }, async () => {
  const CHAT = 'LANG-LOCK-2';
  await send(CHAT, 'how do I withdraw my money');
  expect(await replyLang(CHAT)).toBe('en');

  await send(CHAT, 'ok thanks');
  expect(await replyLang(CHAT)).toBe('en');
});

// A real (non-affirmation) English word or well-formed question now DOES win
// the reply back to English mid a Tagalog conversation — the behavior the
// 2026-09-05 policy deliberately prevented and the 2026-09-15 decision
// reverted, after live reports that a clearly-English message kept being
// answered in Tagalog purely because the chat had drifted to Tagalog earlier.
test('adaptive language: an unambiguous English message mid a Tagalog conversation wins the reply back to English', { timeout: 60000 }, async () => {
  const CHAT = 'LANG-LOCK-3';
  await send(CHAT, 'Kumusta, tanong ko lang po tungkol sa laro dito');
  expect(await replyLang(CHAT)).toBe('tl');

  await send(CHAT, 'How to become VIP?');
  expect(await replyLang(CHAT)).toBe('en');
});

// Regression for a live report (conversations 9801/9795/9695/8727,
// 2026-09-21): a bare username sent in answer to the bot's own "may I have
// your username?" was flipping an ongoing Tagalog conversation to a full
// English reply, because a single Latin-alphabet token like "sonjay007"
// unambiguously "looks English". A username carries no language content of
// its own (looksLikeIdentifierToken) — it must continue whatever language
// was already running, same as a bare affirmation.
test('adaptive language: a bare username does not flip an ongoing Tagalog conversation to English', { timeout: 60000 }, async () => {
  const CHAT = 'LANG-LOCK-5';
  await send(CHAT, 'wla pa din po?');
  expect(await replyLang(CHAT)).toBe('tl');

  await send(CHAT, 'rhose98');
  expect(await replyLang(CHAT)).toBe('tl');
});

// A Tagalog follow-up still switches an English-opened conversation to
// Tagalog immediately — unchanged by the 2026-09-15 decision, since Tagalog
// content winning was never the asymmetric half of the old policy.
test('adaptive language: a Tagalog follow-up switches an English-opened conversation to Tagalog', { timeout: 60000 }, async () => {
  const CHAT = 'LANG-LOCK-4';
  await send(CHAT, 'How can I withdraw?');
  expect(await replyLang(CHAT)).toBe('en');

  await send(CHAT, 'Hi, paano po ako mag-deposit?');
  expect(await replyLang(CHAT)).toBe('tl');
});

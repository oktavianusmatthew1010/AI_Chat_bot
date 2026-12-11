import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3028';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'loss-complaint-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4052/v3.6';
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

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;

const { LOSS_COMPLAINT_REPLY_EN: LOSS_REPLY_EN } = await import('../../src/pipeline/stages/gate.js');

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  mock = await startMockLiveChat(4052);
  server = await buildServer();
  await server.listen({ port: 3028, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function sendText(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3028/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'loss-complaint-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } },
    }),
  });
  await flushQueue();
}
async function lastBotText(chatId: string): Promise<string | null> {
  const conn = await db();
  const r = await conn.query<{ text: string }>(
    `SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id DESC LIMIT 1`,
    [chatId],
  );
  return r.rows[0]?.text ?? null;
}
async function lastMetric(chatId: string): Promise<{ kind: string; value: Record<string, unknown> } | null> {
  const conn = await db();
  const r = await conn.query<{ kind: string; value: Record<string, unknown> }>(
    `SELECT kind, value FROM metrics_events WHERE kind='pipeline.template_reply' ORDER BY id DESC LIMIT 1`,
  );
  void chatId;
  return r.rows[0] ?? null;
}

test('a plain "I lost" complaint gets the exact owner-approved loss answer verbatim', async () => {
  const chatId = 'loss-1';
  await sendText('i just lost again, sobrang sakit', chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).toBe(LOSS_REPLY_EN);
  const metric = await lastMetric(chatId);
  expect(metric?.value).toMatchObject({ route: 'loss_complaint' });
});

test('"I keep losing" also routes to the same verbatim answer', async () => {
  const chatId = 'loss-2';
  await sendText('I keep losing every time I play', chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).toBe(LOSS_REPLY_EN);
});

// Owner report 2026-09-24: broken-English / present-tense venting missed the
// detector and got a probing question / free-form empathy instead.
test.each([['i keeping lose', 'loss-5'], ['i always lose', 'loss-6'], ['i lose', 'loss-7']])('"%s" routes to the same verbatim answer', async (text, chatId) => {
  await sendText(text, chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).toBe(LOSS_REPLY_EN);
});

// The existing "how to win"/rigged/scam wording (asksHowToWin, gate.ts) must
// keep going to the RTP disclaimer, not this new loss-complaint reply —
// isLossComplaint is only checked when asksHowToWin did NOT already match.
test('"this game is rigged" still gets the RTP disclaimer, not the loss reply', async () => {
  const chatId = 'loss-3';
  await sendText('this game is rigged', chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).not.toBe(LOSS_REPLY_EN);
});

// "lost my password" is an account/technical problem, not a losing-money
// vent — must not be swallowed by this reply.
test('"I lost my password" is not treated as a loss complaint', async () => {
  const chatId = 'loss-4';
  await sendText('i lost my password', chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).not.toBe(LOSS_REPLY_EN);
});

import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test'; // mockIntent simulates the real "yes after Slothack" misclassification
process.env.PORT = '3029';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'slothack-yes-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4053/v3.6';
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

const ACCESS_STEPS_EN = 'What is SLOTHACK? — How to Access / Open Slothack?\n\nTo access Slothack, you may follow steps below:\n1. Click "Promotion"\n2. Select "Slothack"\n3. Choose games with Green RTP to play';

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  await conn.query(
    `INSERT INTO sop_chunks (market_id, intent, lang, company, heading, chunk_text, embedding, source_file, category)
     VALUES ($1, NULL, 'en', NULL, 'What is SLOTHACK? — How to Access / Open Slothack? - WINMAYA — ENG', $2, '[]', 'codary:what-is-slothack', 'sop')`,
    [marketId, ACCESS_STEPS_EN],
  );
  mock = await startMockLiveChat(4053);
  server = await buildServer();
  await server.listen({ port: 3029, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function sendText(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3029/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'slothack-yes-secret', action: 'incoming_event', organization_id: 'o',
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
async function pendingGameIssue(chatId: string): Promise<unknown> {
  const conn = await db();
  return (await conn.query(
    `SELECT pending_game_issue FROM conversations WHERE livechat_chat_id=$1`, [chatId],
  )).rows[0]?.pending_game_issue;
}

// Seeds a prior bot turn that already raised Slothack (the explainer +
// "share the steps" offer), so the customer's next "yes" is a continuation,
// not a fresh report of a problem.
async function seedSlothackOffer(chatId: string): Promise<void> {
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const convId = (await conn.query<{ id: number }>(
    `INSERT INTO conversations (market_id, livechat_chat_id, livechat_thread_id) VALUES ($1,$2,$3) RETURNING id`,
    [marketId, chatId, chatId + '-t'],
  )).rows[0]!.id;
  await conn.query(
    `INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via)
     VALUES ($1, $2, 'customer', 'what is slothack', 'livechat'),
            ($1, $3, 'bot', 'Slothack shows each slot''s RTP. If you''d like, I can also share the steps to access it, po.', 'livechat')`,
    [convId, chatId + '-seed-c', chatId + '-seed-b'],
  );
}

test('a bare "yes" continuing the Slothack explainer offer gets the real access steps, not a screenshot ask', async () => {
  const chatId = 'slothack-yes-1';
  await seedSlothackOffer(chatId);
  await sendText('yes', chatId, chatId + '-e1');
  expect(await pendingGameIssue(chatId)).toBeNull();
  const reply = await lastBotText(chatId);
  expect(reply).not.toMatch(/send.{0,20}screenshot/i);
});

// Guard against the fix over-firing: a genuinely NEW game-access complaint
// (no prior Slothack offer in play) must still ask for a screenshot.
test('a fresh game-access complaint with no prior Slothack offer still asks for a screenshot', async () => {
  const chatId = 'slothack-yes-2';
  await sendText("i can't play slothack", chatId, chatId + '-e1');
  expect(await pendingGameIssue(chatId)).toMatchObject({ askedCount: 1 });
  const reply = await lastBotText(chatId);
  expect(reply).toMatch(/screenshot/i);
});

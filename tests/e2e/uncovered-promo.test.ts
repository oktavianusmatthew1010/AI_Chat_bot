import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3025';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'promo-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4049/v3.6';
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

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  mock = await startMockLiveChat(4049);
  server = await buildServer();
  await server.listen({ port: 3025, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function sendText(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3025/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'promo-secret', action: 'incoming_event', organization_id: 'o',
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
async function handoffReason(chatId: string): Promise<string | null> {
  const conn = await db();
  return (await conn.query<{ reason: string }>(
    `SELECT reason FROM handoff_audit WHERE conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id DESC LIMIT 1`,
    [chatId],
  )).rows[0]?.reason ?? null;
}

// Regression for an owner report: "Birthday Bonus" and "Lucky Bowling" have
// ZERO Codary content (confirmed live, 2026-09-21), so a question naming
// either previously got the generic promo list (which doesn't mention it —
// live conversation 9787) or an answer leaning on the customer's own wording
// (live conversations 9801/9939). Both must now hand off with an honest,
// specific acknowledgment instead of guessing.
test('a birthday bonus question hands off with an honest acknowledgment instead of the generic promo list', async () => {
  const chatId = 'promo-uncovered-1';
  await sendText('Meron Poba kayong bonus para sa mga member namay birthday?', chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).toMatch(/not.*sure|teammate/i);
  expect(reply).not.toMatch(/daily free|cashback|refer & earn|free balls|free spin/i); // not the generic list
  expect(await handoffReason(chatId)).toBe('promo-not-covered');
});

// Lucky Bowling is an ENDED promotion (Codary INACTIVE PROMOTION category), so
// it gets the Codary "has ended" script, not a guess from an unrelated match.
test('a bowling promo question says the promotion has ended', async () => {
  const chatId = 'promo-uncovered-2';
  await sendText('do you have a bowling promo?', chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).toMatch(/Lucky Bowling promotion has ended/i);
  expect(await handoffReason(chatId)).toBeNull();
});

// A real, KB-covered promo question is unaffected — still answered normally,
// not swept into the new handoff path.
test('a real, covered promo question is unaffected', async () => {
  const chatId = 'promo-uncovered-3';
  await sendText('what is the cashback promotion?', chatId, chatId + '-e1');
  expect(await handoffReason(chatId)).not.toBe('promo-not-covered');
});

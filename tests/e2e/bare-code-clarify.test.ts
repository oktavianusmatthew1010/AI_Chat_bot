import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3024';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'code-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4048/v3.6';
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
  mock = await startMockLiveChat(4048);
  server = await buildServer();
  await server.listen({ port: 3024, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function sendText(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3024/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'code-secret', action: 'incoming_event', organization_id: 'o',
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
async function botTurnCount(chatId: string): Promise<number> {
  const conn = await db();
  return (await conn.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1)`,
    [chatId],
  )).rows[0]?.c ?? 0;
}

// Regression for an owner report: a bare "code" as the OPENING message of a
// chat had no clarification mechanism at all (contextualizeQuery skips
// itself with no history) and could reach intent classification cold, which
// only has ONE code-related bucket (secret_code_redemption) to guess into.
test('a bare "code" opening message asks which kind, instead of guessing', async () => {
  const chatId = 'code-clarify-1';
  await sendText('code', chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).toMatch(/promo|redeem|referral|bonus|verification|otp/i);
  expect(await botTurnCount(chatId)).toBe(1);
});

test('Tagalog filler around a bare "code" mention is stripped the same way', async () => {
  const chatId = 'code-clarify-2';
  await sendText('ano yung code', chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).toMatch(/promo|redeem|referral|bonus|verification|otp/i);
});

// A "code" mention mid-conversation is NOT swallowed by this gate — the
// existing topic/history should keep driving the reply as normal.
test('a "code" follow-up mid-conversation is not intercepted by the bare-mention gate', async () => {
  const chatId = 'code-clarify-3';
  await sendText('how do I deposit using GCash?', chatId, chatId + '-e1');
  const firstReply = await lastBotText(chatId);
  expect(firstReply).not.toMatch(/promo\/redeem code|referral code|bonus code|verification \(otp\) code/i);

  await sendText('code', chatId, chatId + '-e2');
  // Whatever the second reply is, it must not be the bare-mention clarifier
  // (this gate is scoped to a contextless OPENING message only).
  const secondReply = await lastBotText(chatId);
  expect(secondReply).not.toMatch(/promo\/redeem code, a referral code, a bonus code, or a verification/i);
});

import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test'; // → mock LLM (mock vision keyed on the image URL) + mock BO
process.env.PORT = '3021';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'game-issue-secret';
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
  await server.listen({ port: 3021, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function sendText(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3021/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'game-issue-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } },
    }),
  });
  await flushQueue();
}

async function sendImage(chatId: string, eventId: string, url = 'http://example.test/game-error.png', text = ''): Promise<void> {
  await fetch('http://127.0.0.1:3021/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'game-issue-secret', action: 'incoming_event', organization_id: 'o',
      payload: {
        chat_id: chatId, thread_id: chatId + '-t',
        event: {
          id: eventId, type: 'file', author_id: 'c@x', created_at: new Date().toISOString(), visibility: 'all',
          url, content_type: 'image/png', name: 'issue.png', text,
        },
      },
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
async function convState(chatId: string): Promise<{ pending_game_issue: unknown; pending_receipt: unknown; identity_status: string | null; pending_kyc_intent: string | null; ai_paused: boolean }> {
  const conn = await db();
  return (await conn.query(
    `SELECT pending_game_issue, pending_receipt, identity_status, pending_kyc_intent, ai_paused FROM conversations WHERE livechat_chat_id=$1`,
    [chatId],
  )).rows[0];
}
async function handoffReason(chatId: string): Promise<string | null> {
  const conn = await db();
  return (await conn.query<{ reason: string }>(
    `SELECT reason FROM handoff_audit WHERE conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id DESC LIMIT 1`,
    [chatId],
  )).rows[0]?.reason ?? null;
}

test('a game-access complaint is asked for a screenshot before anything else', async () => {
  const chatId = 'chat-game-1';
  await sendText("i can't play slothack", chatId, chatId + '-e1');
  const state = await convState(chatId);
  expect(state.pending_game_issue).toMatchObject({ askedCount: 1 });
  const reply = await lastBotText(chatId);
  expect(reply).toMatch(/screenshot/i);
});

test('a non-receipt screenshot in reply asks for the username, then hands off once given', async () => {
  const chatId = 'chat-game-2';
  await sendText("i can't play slothack", chatId, chatId + '-e1');
  await sendImage(chatId, chatId + '-e2');
  let state = await convState(chatId);
  expect(state.pending_game_issue).toBeNull();
  expect(state.identity_status).toBe('awaiting_id');
  expect(state.pending_kyc_intent).toBe('game_access_issue');
  const askReply = await lastBotText(chatId);
  expect(askReply).toMatch(/username/i);

  await sendText('username: kitzman123', chatId, chatId + '-e3');
  state = await convState(chatId);
  expect(state.ai_paused).toBe(true);
  expect(await handoffReason(chatId)).toBe('account-username-receipt');
});

test('a receipt screenshot sent instead routes into the existing receipt-confirm flow', async () => {
  const chatId = 'chat-game-3';
  await sendText("i can't play slothack", chatId, chatId + '-e1');
  await sendImage(chatId, chatId + '-e2', 'http://example.test/receipt.png');
  const state = await convState(chatId);
  expect(state.pending_game_issue).toBeNull();
  expect(state.pending_receipt).toMatchObject({ transactionRef: 'ABC123' });
  const reply = await lastBotText(chatId);
  expect(reply?.toLowerCase()).toMatch(/yes.*no|correct/i);
});

test('a complaint and screenshot sent in the same message skips straight to the username ask', async () => {
  const chatId = 'chat-game-4';
  await sendImage(chatId, chatId + '-e1', 'http://example.test/game-error.png', "i can't play slothack");
  const state = await convState(chatId);
  expect(state.pending_game_issue).toBeNull();
  expect(state.identity_status).toBe('awaiting_id');
  expect(state.pending_kyc_intent).toBe('game_access_issue');
});

test('two unanswered screenshot re-asks hand off instead of asking forever', async () => {
  const chatId = 'chat-game-5';
  await sendText("i can't play slothack", chatId, chatId + '-e1');
  await sendText('what do you mean', chatId, chatId + '-e2'); // no image #1 → re-ask
  expect((await convState(chatId)).pending_game_issue).toMatchObject({ askedCount: 2 });
  await sendText('still confused', chatId, chatId + '-e3'); // no image #2 → hand off
  expect((await convState(chatId)).pending_game_issue).toBeNull();
  expect(await handoffReason(chatId)).toBe('game-issue-screenshot-unclear');
});

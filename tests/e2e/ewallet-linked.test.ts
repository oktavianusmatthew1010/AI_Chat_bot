import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test'; // → mock LLM (mock vision always returns a GCash-receipt-shaped description) + mock BO
process.env.PORT = '3089';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'ew-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4089/v3.6';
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
  mock = await startMockLiveChat(4089);
  server = await buildServer();
  await server.listen({ port: 3089, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function sendText(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3089/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'ew-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } },
    }),
  });
  await flushQueue();
}

async function sendImage(chatId: string, eventId: string, text = '', url = 'http://example.test/receipt.png'): Promise<void> {
  await fetch('http://127.0.0.1:3089/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'ew-secret', action: 'incoming_event', organization_id: 'o',
      payload: {
        chat_id: chatId, thread_id: chatId + '-t',
        event: {
          id: eventId, type: 'file', author_id: 'c@x', created_at: new Date().toISOString(), visibility: 'all',
          url, content_type: 'image/png', name: 'receipt.png', text,
        },
      },
    }),
  });
  await flushQueue();
}

async function botTexts(chatId: string): Promise<string[]> {
  return (await (await db()).query<{ text: string }>(
    `SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id`, [chatId],
  )).rows.map((r) => r.text);
}
async function newBotTexts(chatId: string, before: number): Promise<string> {
  return (await botTexts(chatId)).slice(before).join('\n');
}
const SCRIPT_EN = "Thank you for waiting. Regarding the issue you're experiencing, this occurred because the account number you're trying to add is already registered under other Username.\n\nTherefore, that account number cannot be added to your current Username. For now, I suggest adding a different GCash/PayMaya E-wallet to your account.";

// Owner 2026-10-15: the site's Add E-Wallet screen, "Already linked to another
// account. Contact CS". Before: "I don't see a receipt…", or a username ask.
test('the "already linked to another account" screen gets the owner reply, word for word', async () => {
  const chatId = 'ew-alone-1';
  await sendImage(chatId, chatId + '-e1', '', 'http://example.test/ewallet-linked.png');
  const reply = await newBotTexts(chatId, 0);
  expect(reply).toBe(SCRIPT_EN); // the owner's exact wording, nothing more
  expect(reply).not.toMatch(/don't see a receipt|username\?/i);
}, 30_000);

test('after "I can\'t add my GCash" (Tagalog) it gets the Tagalog script, not a username ask', async () => {
  const chatId = 'ew-tl-1';
  await sendText('hindi ko ma add yung gcash ko', chatId, chatId + '-e1');
  const before = (await botTexts(chatId)).length;
  await sendImage(chatId, chatId + '-e2', '', 'http://example.test/ewallet-linked.png');
  const reply = await newBotTexts(chatId, before);
  expect(reply).toMatch(/naka-rehistro na po sa ibang Username[\s\S]*ibang GCash\/PayMaya E-wallet sa account ninyo\.$/);
}, 30_000);

test('a sign-up "number already registered" error is not this case', async () => {
  const chatId = 'ew-signup-1';
  await sendImage(chatId, chatId + '-e1', '', 'http://example.test/signup-registered.png');
  expect(await newBotTexts(chatId, 0)).not.toMatch(/registered under other Username|ibang Username/);
}, 30_000);

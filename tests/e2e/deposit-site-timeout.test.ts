import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test'; // → mock LLM (mock vision always returns a GCash-receipt-shaped description) + mock BO
process.env.PORT = '3087';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'st-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4087/v3.6';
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
  mock = await startMockLiveChat(4087);
  server = await buildServer();
  await server.listen({ port: 3087, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function sendText(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3087/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'st-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } },
    }),
  });
  await flushQueue();
}

async function sendImage(chatId: string, eventId: string, text = '', url = 'http://example.test/receipt.png'): Promise<void> {
  await fetch('http://127.0.0.1:3087/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'st-secret', action: 'incoming_event', organization_id: 'o',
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
const TIMEOUT_REPLY = /shows "Timeout"[\s\S]*QR code[\s\S]*not processed[\s\S]*already paid[\s\S]*new deposit/;

// Owner 2026-10-15: the casino site's own Transaction History with a deposit
// marked "Timeout". Before: "I don't see a receipt…" on its own, and the GCash
// "Transaction Details" wrong-screen guides inside the deposit flow.
test('a timed-out site deposit sent on its own gets the timeout explanation', async () => {
  const chatId = 'st-alone-1';
  await sendImage(chatId, chatId + '-e1', '', 'http://example.test/site-timeout.png');
  const reply = await newBotTexts(chatId, 0);
  expect(reply).toMatch(TIMEOUT_REPLY);
  expect(reply).not.toMatch(/don't see a receipt|Transaction Details/i);
}, 30_000);

test('inside the deposit flow it is explained, and the real receipt after it still goes through', async () => {
  const chatId = 'st-flow-1';
  await sendText('my deposit is not credited', chatId, chatId + '-e1');
  await sendText('juandelacruz', chatId, chatId + '-e2');
  let before = (await botTexts(chatId)).length;
  await sendImage(chatId, chatId + '-e3', '', 'http://example.test/site-timeout.png');
  const reply = await newBotTexts(chatId, before);
  expect(reply).toMatch(TIMEOUT_REPLY);
  expect(reply).not.toMatch(/Transaction Details|username/i);
  // The username + receipt ask is still open: the GCash receipt resolves it.
  before = (await botTexts(chatId)).length;
  await sendImage(chatId, chatId + '-e4', '', 'http://example.test/receipt.png');
  const next = await newBotTexts(chatId, before);
  expect(next.length).toBeGreaterThan(0);
  expect(next).not.toMatch(/shows "Timeout"|username/i);
}, 30_000);

test('a game "Connection Timeout" screenshot is not a timed-out deposit', async () => {
  const chatId = 'st-game-1';
  await sendImage(chatId, chatId + '-e1', '', 'http://example.test/game-error.png');
  expect(await newBotTexts(chatId, 0)).not.toMatch(/shows "Timeout"/);
}, 30_000);

test('Tagalog chat gets the Tagalog explanation', async () => {
  const chatId = 'st-tl-1';
  await sendText('hindi pumasok yung deposit ko', chatId, chatId + '-e1');
  const before = (await botTexts(chatId)).length;
  await sendImage(chatId, chatId + '-e2', '', 'http://example.test/site-timeout.png');
  expect(await newBotTexts(chatId, before)).toMatch(/naka-"Timeout"[\s\S]*bagong QR code/);
}, 30_000);

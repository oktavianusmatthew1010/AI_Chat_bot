import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3015';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'ramp-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4044/v3.6';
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
const { upsertChunks } = await import('../../src/retrieval/pgvector.js');
const { setConfig, _clearConfigCacheForTest } = await import('../../src/config/store.js');
const { passesRamp } = await import('../../src/pipeline/stages/decide.js');

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  const conn = await db();
  const mid = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  await upsertChunks(mid, [{ intent: 'faq_how_to', lang: 'en', heading: 'How deposits work', text: 'How deposits work\nTo deposit, log in, tap Deposit, choose GCash, enter amount.', sourceFile: 'deposit.md' }]);
  mock = await startMockLiveChat(4044);
  server = await buildServer();
  await server.listen({ port: 3015, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function send(text: string, chatId: string): Promise<void> {
  await fetch('http://127.0.0.1:3015/livechat/webhook/PH', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ webhook_id: 'wh', secret_key: 'ramp-secret', action: 'incoming_event', organization_id: 'o', payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: chatId + '-ev', type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } } }),
  });
  await flushQueue();
}
async function outcome(chatId: string): Promise<'auto' | 'held'> {
  const conn = await db();
  const auto = (await conn.query<{ c: number }>("SELECT count(*)::int c FROM messages WHERE role='bot' AND auto_sent=true AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1)", [chatId])).rows[0]?.c ?? 0;
  return auto > 0 ? 'auto' : 'held';
}

test('passesRamp is deterministic and respects bounds', () => {
  expect(passesRamp(0, 'x')).toBe(false);
  expect(passesRamp(1, 'x')).toBe(true);
  const a = passesRamp(0.5, 'conv-123');
  expect(passesRamp(0.5, 'conv-123')).toBe(a); // stable
});

test('rate 0 → eligible FAQ is held, not auto-sent', async () => {
  await setConfig('PH', 'auto_send_rate', 0, 'test');
  _clearConfigCacheForTest();
  await send('how do I deposit using GCash?', 'RAMP-0');
  expect(await outcome('RAMP-0')).toBe('held');
});

test('rate 1 → eligible FAQ auto-sends', async () => {
  await setConfig('PH', 'auto_send_rate', 1, 'test');
  _clearConfigCacheForTest();
  await send('how do I deposit using GCash?', 'RAMP-1');
  expect(await outcome('RAMP-1')).toBe('auto');
});

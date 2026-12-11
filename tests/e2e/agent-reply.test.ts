import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3023';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'agent-reply-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4051/v3.6';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.ADMIN_BOOTSTRAP_USER = 'admin';
process.env.ADMIN_BOOTSTRAP_PASSWORD = 'sekret';
process.env.ADMIN_SESSION_SECRET = 'test-secret';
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
const { seedOwnerIfEmpty } = await import('../../src/admin/users.js');
const { sandboxKey, simulateReply } = await import('../../src/pipeline/simulate.js');

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;
const BASE = 'http://127.0.0.1:3023';

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  await seedOwnerIfEmpty(); // creates owner from ADMIN_BOOTSTRAP_* (admin/sekret)
  mock = await startMockLiveChat(4051);
  server = await buildServer();
  await server.listen({ port: 3023, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function login(): Promise<string> {
  const r = await fetch(`${BASE}/admin/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user: 'admin', password: 'sekret' }),
  });
  expect(r.status).toBe(200);
  return r.headers.get('set-cookie')!.split(';')[0]!;
}

async function sendText(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch(`${BASE}/livechat/webhook/PH`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'agent-reply-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } },
    }),
  });
  await flushQueue();
}

async function sendImage(chatId: string, eventId: string, url = 'http://example.test/lobby.png'): Promise<void> {
  await fetch(`${BASE}/livechat/webhook/PH`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'agent-reply-secret', action: 'incoming_event', organization_id: 'o',
      payload: {
        chat_id: chatId, thread_id: chatId + '-t',
        event: { id: eventId, type: 'file', author_id: 'c@x', created_at: new Date().toISOString(), visibility: 'all', url, content_type: 'image/png', name: 'photo.png' },
      },
    }),
  });
  await flushQueue();
}

async function convRow(chatId: string): Promise<{ id: number; ai_paused: boolean }> {
  const conn = await db();
  return (await conn.query(`SELECT id, ai_paused FROM conversations WHERE livechat_chat_id=$1`, [chatId])).rows[0];
}

async function botTurnCount(chatId: string): Promise<number> {
  const conn = await db();
  return (await conn.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1)`,
    [chatId],
  )).rows[0]?.c ?? 0;
}

test('an owner/manager replying to a NEVER-handed-off conversation still silences the AI on it', async () => {
  const chatId = 'ar-chat-1';
  await sendText('hi', chatId, chatId + '-e0');
  const before = await convRow(chatId);
  expect(before.ai_paused).toBe(false); // a bare greeting never triggers a formal handoff

  const cookie = await login();
  const reply = await fetch(`${BASE}/admin/api/markets/PH/conversation/${before.id}/reply`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ text: 'halo' }),
  });
  expect((await reply.json() as { ok: boolean }).ok).toBe(true);

  const after = await convRow(chatId);
  expect(after.ai_paused).toBe(true);

  // The customer's next message must NOT get an AI reply — confirmed live
  // 2026-09-19: a human agent's "halo" was immediately followed by the AI
  // answering "can you help me" with quick-reply buttons, because ai_paused
  // was never set by a proactive (non-handoff) agent reply.
  const turnsBefore = await botTurnCount(chatId);
  await sendText('can you help me', chatId, chatId + '-e1');
  expect(await botTurnCount(chatId)).toBe(turnsBefore); // no new bot turn
});

test('the agent-replies feed used by the sandbox widget returns the real author name, not the AI persona', async () => {
  const cookie = await login();
  const key = sandboxKey('PH', 'all', 'agent-reply-test');
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  const convId = (await conn.query<{ id: number }>(
    `INSERT INTO conversations (market_id, livechat_chat_id, livechat_thread_id) VALUES ($1, $2, $2)
     ON CONFLICT (livechat_chat_id) WHERE state = 'open' DO UPDATE SET market_id = EXCLUDED.market_id
     RETURNING id`,
    [marketId, key],
  )).rows[0]!.id;

  const reply = await fetch(`${BASE}/admin/api/markets/PH/conversation/${convId}/reply`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ text: 'halo' }),
  });
  expect((await reply.json() as { ok: boolean }).ok).toBe(true);

  const feed = await fetch(`${BASE}/chatbot/agent-replies?market=PH&sinceId=0&sessionId=agent-reply-test`);
  const json = await feed.json() as { ok: boolean; messages: Array<{ text: string; authorName: string | null }> };
  expect(json.ok).toBe(true);
  expect(json.messages).toHaveLength(1);
  expect(json.messages[0]!.text).toBe('halo');
  expect(json.messages[0]!.authorName).toBe('admin'); // the logged-in username, not the AI's "Jess" persona
});

test('a sandbox test session paused by an agent reply explains why instead of a bare "(no reply captured)"', async () => {
  const cookie = await login();
  const sessionId = 'agent-reply-paused-test';
  await simulateReply('PH', 'hi', 'auto', null, null, sessionId);

  const key = sandboxKey('PH', null, sessionId);
  const conn = await db();
  const convId = (await conn.query<{ id: number }>(`SELECT id FROM conversations WHERE livechat_chat_id=$1`, [key])).rows[0]!.id;

  const reply = await fetch(`${BASE}/admin/api/markets/PH/conversation/${convId}/reply`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ text: 'halo from tester' }),
  });
  expect((await reply.json() as { ok: boolean }).ok).toBe(true);

  // Confirmed live 2026-09-19: a customer message sent after this point (e.g.
  // one with an image attachment) got the bare, unexplained "(no reply
  // captured)" placeholder — the sandbox conversation was silently ai_paused
  // (a correct side effect of the agent reply above, per v1.44.134) with no
  // way for the tester to tell why nothing came back.
  const result = await simulateReply('PH', '', 'auto', null, { dataUri: 'http://example.test/lobby.png', filename: 'lobby.png' }, sessionId);
  expect(result.reply).not.toBe('(no reply captured)');
  expect(result.reply).toMatch(/paused|handed off|clear/i);
  // The widget must render this as a neutral system note, not a "Jess ·
  // Support AI · Verified" bubble — that would misleadingly look like the AI
  // itself is still active and talking.
  expect(result.paused).toBe(true);
});

test('the admin conversation view surfaces a customer-attached image, not just an empty bubble', async () => {
  const chatId = 'ar-chat-image';
  await sendImage(chatId, chatId + '-e0', 'http://example.test/lobby.png');
  const conv = await convRow(chatId);

  const cookie = await login();
  const detail = await fetch(`${BASE}/admin/api/markets/PH/conversation/${conv.id}`, { headers: { cookie } });
  const json = await detail.json() as { ok: boolean; conversation: { messages: Array<{ role: string; text: string; attachments: Array<{ type: string; url: string }> | null }> } };
  const customerMsg = json.conversation.messages.find((m) => m.role === 'customer');
  expect(customerMsg?.attachments).toMatchObject([{ type: 'image/png', url: 'http://example.test/lobby.png' }]);
});

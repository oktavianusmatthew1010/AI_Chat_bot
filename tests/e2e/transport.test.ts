import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

// Force test env BEFORE any module reads env.
process.env.NODE_ENV = 'test';
process.env.PORT = '3010';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'e2e-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4040/v3.6';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1'; // validator should only run after traffic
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
  mock = await startMockLiveChat(4040);
  server = await buildServer();
  await server.listen({ port: 3010, host: '127.0.0.1' });
});

afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  const conn = await db();
  await conn.close();
});

function buildPayload(text: string, eventId = `EV-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`) {
  return {
    webhook_id: 'wh-e2e',
    secret_key: 'e2e-secret',
    action: 'incoming_event',
    organization_id: 'org-e2e',
    payload: {
      chat_id: 'CHAT-e2e',
      thread_id: 'TH-e2e',
      event: {
        id: eventId,
        type: 'message',
        author_id: 'cust@example.com',
        created_at: new Date().toISOString(),
        text,
        visibility: 'all',
      },
    },
  };
}

test('rejects webhook with wrong secret', async () => {
  const r = await fetch('http://127.0.0.1:3010/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...buildPayload('x'), secret_key: 'wrong' }),
  });
  expect(r.status).toBe(401);
});

test('happy path: webhook → store → reply → transfer (risk escalation)', async () => {
  const eventId = `EV-happy-${Date.now()}`;
  const t0 = Date.now();
  const r = await fetch('http://127.0.0.1:3010/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // Regulator-risk message deterministically exercises reply + transfer.
    body: JSON.stringify(buildPayload('I will report you to PAGCOR', eventId)),
  });
  const dt = Date.now() - t0;
  expect(r.status).toBe(200);
  expect(dt).toBeLessThan(500);

  await flushQueue();

  // DB rows landed.
  const conn = await db();
  const msgs = await conn.query<{ id: number; role: string; text: string }>(
    `SELECT id, role, text FROM messages WHERE livechat_event_id = $1`,
    [eventId],
  );
  expect(msgs.rows.length).toBe(1);
  expect(msgs.rows[0]!.role).toBe('customer');

  // RISK GATE: regulator → script reply + transfer to a human.
  const botMsgs = await conn.query<{ text: string }>(
    `SELECT text FROM messages
       WHERE role = 'bot'
         AND conversation_id = (SELECT conversation_id FROM messages WHERE livechat_event_id = $1)`,
    [eventId],
  );
  expect(botMsgs.rows.length).toBeGreaterThanOrEqual(1);
  expect(botMsgs.rows.some((r) => /compliance|team/i.test(r.text))).toBe(true);

  const handoffs = await conn.query<{ reason: string; risk_category: string | null }>(
    `SELECT reason, risk_category FROM handoff_audit
       WHERE conversation_id = (SELECT conversation_id FROM messages WHERE livechat_event_id = $1)`,
    [eventId],
  );
  expect(handoffs.rows.length).toBe(1);
  expect(handoffs.rows[0]!.risk_category).toBe('regulator');

  // Mock LiveChat saw both calls.
  const recorded = mock.recorded;
  const actions = recorded.map((r) => r.action);
  expect(actions).toContain('send_event');
  expect(actions).toContain('transfer_chat');

  // Typing indicator shown to the customer while the AI worked, then cleared.
  const typing = recorded.filter((r) => r.action === 'send_typing_indicator');
  expect(typing.length).toBeGreaterThanOrEqual(2); // at least one true + one false
  expect(typing.some((r) => (r.body as { is_typing?: boolean }).is_typing === true)).toBe(true);
  expect(typing.some((r) => (r.body as { is_typing?: boolean }).is_typing === false)).toBe(true);
  expect((typing[0]!.body as { recipients?: string }).recipients).toBe('all');
});

test('idempotency: duplicate event_id does not double-process', async () => {
  const eventId = `EV-dup-${Date.now()}`;
  // Clear mock LiveChat record buffer.
  await fetch('http://127.0.0.1:4040/__recorded', { method: 'DELETE' });

  // First delivery.
  const r1 = await fetch('http://127.0.0.1:3010/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(buildPayload('duplicate test', eventId)),
  });
  expect(r1.status).toBe(200);
  await flushQueue();

  // Snapshot counts.
  const conn = await db();
  const before = (await conn.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM messages
      WHERE conversation_id = (SELECT conversation_id FROM messages WHERE livechat_event_id = $1)`,
    [eventId],
  )).rows[0]?.c ?? 0;

  // Second (retry-shaped) delivery of the SAME event_id.
  const r2 = await fetch('http://127.0.0.1:3010/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(buildPayload('duplicate test', eventId)),
  });
  expect(r2.status).toBe(200);
  await flushQueue();

  const after = (await conn.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM messages
      WHERE conversation_id = (SELECT conversation_id FROM messages WHERE livechat_event_id = $1)`,
    [eventId],
  )).rows[0]?.c ?? 0;
  expect(after).toBe(before);
});

test('chat_deactivated webhook closes the conversation', async () => {
  const eventId = `EV-close-${Date.now()}`;
  const payload = buildPayload('one last question', eventId);
  const r1 = await fetch('http://127.0.0.1:3010/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  expect(r1.status).toBe(200);
  await flushQueue();

  const conn = await db();
  const before = await conn.query<{ state: string }>(
    'SELECT state FROM conversations WHERE livechat_chat_id = $1',
    [payload.payload.chat_id],
  );
  expect(before.rows[0]?.state).toBe('open');

  const r2 = await fetch('http://127.0.0.1:3010/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh-e2e',
      secret_key: 'e2e-secret',
      action: 'chat_deactivated',
      organization_id: 'org-e2e',
      payload: { chat_id: payload.payload.chat_id, thread_id: payload.payload.thread_id },
    }),
  });
  expect(r2.status).toBe(200);
  await flushQueue();

  const after = await conn.query<{ state: string }>(
    'SELECT state FROM conversations WHERE livechat_chat_id = $1',
    [payload.payload.chat_id],
  );
  expect(after.rows[0]?.state).toBe('closed');
  // No user_id → LiveChat closed it itself (timeout).
  const why = await conn.query<{ close_reason: string; close_reason_at: string | null }>(
    'SELECT close_reason, close_reason_at FROM conversations WHERE livechat_chat_id = $1', [payload.payload.chat_id]);
  expect(why.rows[0]?.close_reason).toBe('auto_closed');
  expect(why.rows[0]?.close_reason_at).not.toBeNull();
});

test('chat_deactivated by the customer → "customer left"; by an agent → closed by them; reopen clears it', async () => {
  const conn = await db();
  const deactivate = async (chatId: string, threadId: string, userId: string) => {
    await fetch('http://127.0.0.1:3010/livechat/webhook/PH', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ webhook_id: 'wh-e2e', secret_key: 'e2e-secret', action: 'chat_deactivated', organization_id: 'org-e2e', payload: { chat_id: chatId, thread_id: threadId, user_id: userId } }),
    });
    await flushQueue();
  };
  const reason = async (chatId: string) => (await conn.query<{ close_reason: string | null; close_by: string | null }>(
    'SELECT close_reason, close_by FROM conversations WHERE livechat_chat_id = $1', [chatId])).rows[0];
  const p1 = buildPayload('hello po', `EV-left-${Date.now()}`);
  await fetch('http://127.0.0.1:3010/livechat/webhook/PH', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(p1) });
  await flushQueue();
  await deactivate(p1.payload.chat_id, p1.payload.thread_id, '8f0c8a52-6d2b-4b3e-9a51-3c1f0e2d7b90');
  expect(await reason(p1.payload.chat_id)).toEqual({ close_reason: 'customer_left', close_by: null });
  // Reopen → the reason is cleared for the next close.
  await conn.query("UPDATE conversations SET state = 'open' WHERE livechat_chat_id = $1", [p1.payload.chat_id]);
  expect((await reason(p1.payload.chat_id))?.close_reason).toBeNull();
  await deactivate(p1.payload.chat_id, p1.payload.thread_id, 'bella@example.com');
  expect(await reason(p1.payload.chat_id)).toEqual({ close_reason: 'agent_closed', close_by: 'bella@example.com' });
});

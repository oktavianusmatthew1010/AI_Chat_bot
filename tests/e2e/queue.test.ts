import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3022';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'queue-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4050/v3.6';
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
const { closeConversation } = await import('../../src/admin/reports.js');

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;
let groupId: number;
let agentId: number;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  mock = await startMockLiveChat(4050);
  server = await buildServer();
  await server.listen({ port: 3022, host: '127.0.0.1' });

  const conn = await db();
  const marketId = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  await conn.query(`INSERT INTO brands (market_id, code, name) VALUES ($1, 'queue-test', 'QueueTestBrand') ON CONFLICT DO NOTHING`, [marketId]);
  const brandId = (await conn.query<{ id: number }>(`SELECT id FROM brands WHERE market_id=$1 AND code='queue-test'`, [marketId])).rows[0]!.id;
  groupId = (await conn.query<{ id: number }>(`INSERT INTO team_groups (market_id, name) VALUES ($1, 'Queue Test Group') RETURNING id`, [marketId])).rows[0]!.id;
  await conn.query(`UPDATE brands SET assigned_team_group_id=$1 WHERE id=$2`, [groupId, brandId]);
  agentId = (await conn.query<{ id: number }>(
    `INSERT INTO team_agents (market_id, name, group_id, status, max_concurrent_chats) VALUES ($1, 'Agent Uno', $2, 'accepting', 1) RETURNING id`,
    [marketId, groupId],
  )).rows[0]!.id;
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function sendText(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3022/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'queue-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } },
    }),
  });
  await flushQueue();
}

async function sendPostback(chatId: string, postbackId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3022/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'queue-secret', action: 'incoming_rich_message_postback', organization_id: 'o',
      payload: { user_id: 'c@x', chat_id: chatId, thread_id: chatId + '-t', event_id: eventId, postback: { id: postbackId } },
    }),
  });
  await flushQueue();
}

async function setBrand(chatId: string): Promise<number> {
  const conn = await db();
  const brandId = (await conn.query<{ id: number }>(`SELECT id FROM brands WHERE code='queue-test'`)).rows[0]!.id;
  const row = (await conn.query<{ id: number }>(
    `UPDATE conversations SET brand_id=$1 WHERE livechat_chat_id=$2 RETURNING id`, [brandId, chatId],
  )).rows[0]!;
  return row.id;
}

async function convRow(chatId: string): Promise<{ id: number; assigned_agent_id: number | null; ai_paused: boolean; state: string }> {
  const conn = await db();
  return (await conn.query(
    `SELECT id, assigned_agent_id, ai_paused, state FROM conversations WHERE livechat_chat_id=$1`, [chatId],
  )).rows[0];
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

test('the first customer to ask for a human, with capacity free, is assigned immediately (no queue message)', async () => {
  const chatId = 'q-chat-1';
  await sendText('hi', chatId, chatId + '-e0');
  await setBrand(chatId);
  // The live "assigned to you" push must fire for an immediate assignment
  // too, not only on queue drains (agent feedback 2026-09-24: delays).
  const { subscribe } = await import('../../src/admin/agent-events.js');
  const events: Array<{ type: string; conversationId: number }> = [];
  const unsubscribe = subscribe(agentId, (e) => events.push(e));
  await sendText('please connect me to a human agent', chatId, chatId + '-e1');
  unsubscribe();
  const row = await convRow(chatId);
  expect(row.assigned_agent_id).toBe(agentId);
  expect(events).toEqual([expect.objectContaining({ type: 'assigned', conversationId: row.id })]);
  // The console gets the same handoff context the LiveChat note carries.
  const { conversationDetail } = await import('../../src/admin/reports.js');
  const detail = await conversationDetail('PH', row.id);
  const h = detail!.handoffs[detail!.handoffs.length - 1]!;
  expect(h.reason).toBe('customer-requested-human');
  expect(typeof h.nextStep).toBe('string');
  expect(Array.isArray(h.openIssues)).toBe(true);
  const reply = await lastBotText(chatId);
  expect(reply).not.toMatch(/in line|queue/i);
});

test('with the agent at capacity, the next customer is queued at position #1 with a Continue-with-AI button', async () => {
  const chatId = 'q-chat-2';
  await sendText('hi', chatId, chatId + '-e0');
  await setBrand(chatId);
  await sendText('please connect me to a human agent', chatId, chatId + '-e1');
  const row = await convRow(chatId);
  expect(row.assigned_agent_id).toBeNull();
  const reply = await lastBotText(chatId);
  expect(reply).toMatch(/#1/);
});

test('a second queued customer sees position #2, then #1 once the first one is drained', async () => {
  const chatId2 = 'q-chat-2';
  const chatId3 = 'q-chat-3';
  await sendText('hi', chatId3, chatId3 + '-e0');
  await setBrand(chatId3);
  await sendText('please connect me to a human agent', chatId3, chatId3 + '-e1');
  expect(await lastBotText(chatId3)).toMatch(/#2/);

  // Free up the agent by closing their one active chat (q-chat-1) — should
  // drain q-chat-2 (oldest still-queued) into the freed agent, and rebroadcast
  // q-chat-3's position down to #1.
  await closeConversation('PH', (await convRow('q-chat-1')).id);
  await flushQueue();
  // Closing from the console also ends the chat in LiveChat now.
  expect(mock.recorded.some((r) => r.action === 'deactivate_chat' && (r.body as { id: string }).id === 'q-chat-1')).toBe(true);

  const row2 = await convRow(chatId2);
  expect(row2.assigned_agent_id).toBe(agentId);
  expect(await lastBotText(chatId2)).toMatch(/connected/i);
  expect(await lastBotText(chatId3)).toMatch(/#1/);
});

test('"Continue with AI" resumes the bot for a still-waiting, non-risk conversation', async () => {
  const chatId = 'q-chat-3';
  const row = await convRow(chatId);
  expect(row.assigned_agent_id).toBeNull(); // still queued from the previous test
  await sendPostback(chatId, `queue_continue_with_ai:${row.id}`, chatId + '-pb1');
  const after = await convRow(chatId);
  expect(after.ai_paused).toBe(false);
  expect(after.assigned_agent_id).toBeNull();
  expect(await lastBotText(chatId)).toMatch(/how can i help|maitutulong/i);
});

test('"Continue with AI" is a no-op for a risk-flagged conversation', async () => {
  const chatId = 'q-chat-risk';
  await sendText('hi', chatId, chatId + '-e0');
  await setBrand(chatId);
  await sendText('I will report you to PAGCOR', chatId, chatId + '-e1');
  expect(await handoffReason(chatId)).toBe('risk:regulator');
  const before = await convRow(chatId);
  expect(before.ai_paused).toBe(true);
  const beforeText = await lastBotText(chatId);
  // No queue-position/button message for a risk case — the risk script ack is
  // the only thing sent.
  expect(beforeText).not.toMatch(/in line|queue/i);

  await sendPostback(chatId, `queue_continue_with_ai:${before.id}`, chatId + '-pb1');
  const after = await convRow(chatId);
  expect(after.ai_paused).toBe(true); // unchanged — never resumed
  expect(await lastBotText(chatId)).toBe(beforeText); // no new reply sent
});

test('"Continue with AI" on an already-assigned conversation gets a soft "already connected" reply, no crash', async () => {
  const chatId = 'q-chat-2'; // queued in test #2, then auto-drained into the agent in test #3
  const row = await convRow(chatId);
  expect(row.assigned_agent_id).not.toBeNull();
  await sendPostback(chatId, `queue_continue_with_ai:${row.id}`, chatId + '-pb1');
  const after = await convRow(chatId);
  expect(after.assigned_agent_id).toBe(row.assigned_agent_id); // unchanged
  expect(await lastBotText(chatId)).toMatch(/already connected/i);
});

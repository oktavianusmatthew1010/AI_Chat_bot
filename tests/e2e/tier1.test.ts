import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3017';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'tier1-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4047/v3.6';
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
const { setConfig, _clearConfigCacheForTest } = await import('../../src/config/store.js');
const { normalizeIncomingEvent } = await import('../../src/connectors/livechat/normalize.js');
const { chooseHandoffGroup } = await import('../../src/pipeline/routing.js');

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;
const BASE = 'http://127.0.0.1:3017';

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  mock = await startMockLiveChat(4047);
  server = await buildServer();
  await server.listen({ port: 3017, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

function payload(text: string, eventId: string, extra: Record<string, unknown> = {}) {
  return {
    webhook_id: 'wh', secret_key: 'tier1-secret', action: 'incoming_event', organization_id: 'org',
    payload: { chat_id: `T1-${eventId}`, thread_id: 'th', event: { id: eventId, type: 'message', author_id: 'cust', created_at: new Date().toISOString(), text, visibility: 'all', ...extra } },
  };
}
async function send(text: string, eventId: string) {
  const r = await fetch(`${BASE}/livechat/webhook/PH`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload(text, eventId)) });
  expect(r.status).toBe(200);
  await flushQueue();
}

test('sentiment is persisted on the inbound customer message', async () => {
  const ev = `SENT-${Date.now()}`;
  await send('salamat po, malaking tulong!', ev); // positive (mock)
  const conn = await db();
  const row = (await conn.query<{ sentiment_label: string | null }>(
    `SELECT sentiment_label FROM messages WHERE livechat_event_id=$1`, [ev])).rows[0];
  expect(row?.sentiment_label).toBe('positive');
});

test('handoff writes an AI summary + posts an agents-only note', async () => {
  await fetch('http://127.0.0.1:4047/__recorded', { method: 'DELETE' });
  const ev = `RISK-${Date.now()}`;
  await send('I will report you to PAGCOR', ev); // regulator risk → handoff
  const conn = await db();
  const h = (await conn.query<{ summary: string | null }>(
    `SELECT summary FROM handoff_audit WHERE conversation_id=(SELECT conversation_id FROM messages WHERE livechat_event_id=$1)`, [ev])).rows[0];
  expect(h?.summary).toBeTruthy();
  // An agents-only internal note was posted to LiveChat.
  const agentNotes = mock.recorded.filter((r) => r.action === 'send_event' && (r.body as any)?.event?.visibility === 'agents');
  expect(agentNotes.length).toBeGreaterThanOrEqual(1);
  expect(String((agentNotes[0]!.body as any).event.text)).toContain('AI handoff summary');
});

test('CX score is recorded on an auto-sent reply', async () => {
  await setConfig('PH', 'auto_send_rate', 1, 'test');
  _clearConfigCacheForTest();
  const ev = `CX-${Date.now()}`;
  await send('how do i deposit using gcash?', ev); // faq_how_to → auto_send
  // CX scoring is fire-and-forget; poll briefly for it to settle.
  const conn = await db();
  let cx: number | null = null;
  for (let i = 0; i < 20; i++) {
    const row = (await conn.query<{ cx_score: number | null }>(
      `SELECT cx_score FROM messages WHERE conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) AND role='bot' ORDER BY id DESC LIMIT 1`,
      [`T1-${ev}`])).rows[0];
    if (row?.cx_score != null) { cx = row.cx_score; break; }
    await new Promise((r) => setTimeout(r, 100));
  }
  expect(cx).not.toBeNull();
  expect(cx!).toBeGreaterThanOrEqual(1);
  expect(cx!).toBeLessThanOrEqual(5);
});

test('conversational memory: does not re-greet mid-conversation', async () => {
  await setConfig('PH', 'auto_send_rate', 1, 'test');
  _clearConfigCacheForTest();
  const chat = `MEM-${Date.now()}`;
  const post = async (text: string, ev: string) => {
    await fetch(`${BASE}/livechat/webhook/PH`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ webhook_id: 'w', secret_key: 'tier1-secret', action: 'incoming_event', organization_id: 'o',
        payload: { chat_id: chat, thread_id: 't', event: { id: ev, type: 'message', author_id: 'c', created_at: new Date().toISOString(), text, visibility: 'all' } } }),
    });
    await flushQueue();
  };
  await post('hello', `${chat}-1`);          // fresh → greeting
  await post('hello', `${chat}-2`);          // mid-conversation → must NOT re-greet identically
  const conn = await db();
  const bots = (await conn.query<{ text: string }>(
    `SELECT text FROM messages WHERE conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) AND role='bot' ORDER BY id ASC`, [chat])).rows;
  expect(bots.length).toBeGreaterThanOrEqual(2);
  // The English greeting is now a single fixed brand-greeting line (owner
  // choice — no more rotating variants), so a genuine repeated "hello" now
  // legitimately re-sends the SAME line rather than a different one. The
  // regression this test guards against (L-022: mid-chat "hi" wrongly handed
  // off instead of greeted) is proven by the second reply still being a
  // greeting, not by the two replies differing.
  expect(bots[1]!.text).toContain('happy to help');
});

test('greeting after an auto-welcome bot line still greets (no false handoff)', async () => {
  await setConfig('PH', 'auto_send_rate', 1, 'test');
  _clearConfigCacheForTest();
  const chat = `WELC-${Date.now()}`;
  const conn = await db();
  // Simulate the chat opening with an automatic welcome bot message already on
  // record (this is what made midConversation true and broke the first "hi").
  const mk = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!;
  const c = (await conn.query<{ id: number }>(
    `INSERT INTO conversations (market_id, livechat_chat_id, livechat_thread_id)
     VALUES ($1,$2,'t') ON CONFLICT (livechat_chat_id) WHERE state = 'open' DO UPDATE SET livechat_thread_id=EXCLUDED.livechat_thread_id
     RETURNING id`, [mk.id, chat])).rows[0]!;
  await conn.query(
    `INSERT INTO messages (conversation_id, role, text, livechat_event_id, created_at)
     VALUES ($1,'bot','Hello. How may I help you?',$2, NOW())`, [c.id, `${chat}-welcome`]);
  // Now the customer's first real message is just "hi".
  await fetch(`${BASE}/livechat/webhook/PH`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ webhook_id: 'w', secret_key: 'tier1-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chat, thread_id: 't', event: { id: `${chat}-hi`, type: 'message', author_id: 'c', created_at: new Date().toISOString(), text: 'hi', visibility: 'all' } } }),
  });
  await flushQueue();
  const bot = (await conn.query<{ text: string }>(
    `SELECT text FROM messages WHERE conversation_id=$1 AND role='bot' AND livechat_event_id <> $2 ORDER BY id DESC LIMIT 1`,
    [c.id, `${chat}-welcome`])).rows[0];
  expect(bot?.text).toBeTruthy();
  // Must be an actual greeting, NOT the "connect you with a teammate" handoff.
  expect(bot!.text.toLowerCase()).not.toContain('teammate');
  expect(/hi|hello|kumusta|help|assist|tulong/i.test(bot!.text)).toBe(true);
});

test('normalize parses a file (image) event into attachments', () => {
  const w = {
    webhook_id: 'w', secret_key: 's', action: 'incoming_event', organization_id: 'o',
    payload: { chat_id: 'c', thread_id: 't', event: { id: 'f1', type: 'file', author_id: 'cust', created_at: new Date().toISOString(), url: 'https://cdn.livechat/x.png', name: 'slip.png', content_type: 'image/png' } },
  } as any;
  const n = normalizeIncomingEvent(w);
  expect(n).not.toBeNull();
  expect(n!.attachments?.[0]?.url).toBe('https://cdn.livechat/x.png');
  expect(n!.attachments?.[0]?.type).toBe('image/png');
});

test('VIP routing: VIP/high tier → vip group; others → default; risk untouched', () => {
  expect(chooseHandoffGroup({ isRisk: false, tier: 'vip', vipGroupId: 9, defaultGroup: 1 })).toEqual({ group: 9, priority: 'vip' });
  expect(chooseHandoffGroup({ isRisk: false, tier: 'high', vipGroupId: 9, defaultGroup: 1 })).toEqual({ group: 9, priority: 'vip' });
  expect(chooseHandoffGroup({ isRisk: false, tier: 'default', vipGroupId: 9, defaultGroup: 1 })).toEqual({ group: 1, priority: 'standard' });
  expect(chooseHandoffGroup({ isRisk: true, tier: 'vip', vipGroupId: 9, defaultGroup: 5 })).toEqual({ group: 5, priority: 'standard' });
  expect(chooseHandoffGroup({ isRisk: false, tier: 'vip', vipGroupId: null, defaultGroup: 1 })).toEqual({ group: 1, priority: 'standard' });
});

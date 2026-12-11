import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3013';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'deesc-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4043/v3.6';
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

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  await upsertChunks(marketId, [
    { intent: 'faq_how_to', lang: 'en', heading: 'How deposits work', text: 'How deposits work\nTo deposit, log in, tap Deposit, choose GCash, Maya, or bank, enter the amount. Deposits usually credit within 5 minutes.', sourceFile: 'deposit.md' },
  ]);
  mock = await startMockLiveChat(4043);
  server = await buildServer();
  await server.listen({ port: 3013, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function send(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3013/livechat/webhook/PH', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ webhook_id: 'wh', secret_key: 'deesc-secret', action: 'incoming_event', organization_id: 'o', payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } } }),
  });
  await flushQueue();
}
async function botText(chatId: string): Promise<string> {
  const conn = await db();
  const r = await conn.query<{ text: string }>("SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id", [chatId]);
  return r.rows.map((x) => x.text).join(' ');
}
async function emotionRan(chatId: string): Promise<boolean> {
  const conn = await db();
  const r = await conn.query<{ c: number }>("SELECT count(*)::int c FROM llm_calls WHERE stage='emotion' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1)", [chatId]);
  return (r.rows[0]?.c ?? 0) > 0;
}
async function riskCategory(chatId: string): Promise<string | null> {
  const conn = await db();
  return (await conn.query<{ rc: string | null }>("SELECT risk_category rc FROM handoff_audit WHERE conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id DESC LIMIT 1", [chatId])).rows[0]?.rc ?? null;
}

test('emotional FAQ → empathetic tone applied, no tier leak', async () => {
  await send('this is so frustrating!!! how do I deposit using GCash??', 'DE-emo', 'EV-de-1');
  expect(await emotionRan('DE-emo')).toBe(true);
  const t = await botText('DE-emo');
  expect(t).toMatch(/understand your frustration/i); // tone overlay applied
  expect(t).not.toMatch(/\bvip\b|\btier\b|low-value/i); // no leakage
});

test('calm FAQ → no tone overlay', async () => {
  await send('how do I deposit using GCash?', 'DE-calm', 'EV-de-2');
  const t = await botText('DE-calm');
  expect(t).not.toMatch(/understand your frustration/i);
});

test('risk + emotional → still escalates (tone never suppresses safety)', async () => {
  await send('I am furious!!! I will report you to PAGCOR', 'DE-risk', 'EV-de-3');
  expect(await riskCategory('DE-risk')).toBe('regulator');
  // No tier leak even on the risk script.
  expect(await botText('DE-risk')).not.toMatch(/\bvip\b|\btier\b/i);
});

// Empathy first (owner request 2026-10-12): acknowledge feelings BEFORE the
// solution — on every path, exactly once, never on the risk script.
async function firstBot(chatId: string): Promise<string> {
  const conn = await db();
  return (await conn.query<{ text: string }>("SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id LIMIT 1", [chatId])).rows[0]?.text ?? '';
}
async function empathyMetrics(chatId: string): Promise<string[]> {
  const conn = await db();
  const c = (await conn.query<{ id: number; market_id: number }>('SELECT id, market_id FROM conversations WHERE livechat_chat_id=$1', [chatId])).rows[0]!;
  const r = await conn.query<{ src: string }>(
    "SELECT value->>'source' src FROM metrics_events WHERE kind='pipeline.empathy_opener' AND market_id=$1 AND created_at > NOW() - INTERVAL '1 minute' ORDER BY id", [c.market_id]);
  return r.rows.map((x) => x.src);
}

test('disappointed (not heated) → reply OPENS with an acknowledgement, then the answer', async () => {
  await send("honestly I'm disappointed with your service. how do I deposit using GCash?", 'DE-disap', 'EV-de-4');
  const first = await firstBot('DE-disap');
  expect(first).toMatch(/^I'm sorry you're going through this — I understand how frustrating it is\./);
  // …and the actual reply still follows the opener (not an opener-only message).
  expect(first.replace(/^I'm sorry you're going through this — I understand how frustrating it is\./, '').trim().length).toBeGreaterThan(5);
  expect(first).not.toMatch(/\bvip\b|\btier\b/i);
});

test('reply that already acknowledges → no second opener stacked on top', async () => {
  const t = await firstBot('DE-emo');
  expect(t).toMatch(/^I understand your frustration/);
  expect(t).not.toMatch(/going through this/);
});

test('calm customer → no opener', async () => {
  expect(await firstBot('DE-calm')).not.toMatch(/sorry|understand|going through/i);
});

test('risk script stays verbatim — no opener prepended', async () => {
  expect(await firstBot('DE-risk')).not.toMatch(/going through this/);
});

test('empathy decisions are recorded as metrics (llm / already)', async () => {
  const srcs = await empathyMetrics('DE-disap');
  expect(srcs).toContain('llm');
  expect(srcs).toContain('already');
});

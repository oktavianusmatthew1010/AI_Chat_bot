import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test'; // → mock LLM + mock BO
process.env.PORT = '3013';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'issues-secret';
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
const { setConfig } = await import('../../src/config/store.js');

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  await setConfig('PH', 'multi_issue_enabled', true, 'test');
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  await upsertChunks(marketId, [
    {
      intent: 'faq_how_to',
      lang: 'en',
      heading: 'How to claim the 50% deposit bonus',
      text: 'How to claim the 50% deposit bonus\nHow do I claim the 50% deposit bonus? Deposit any amount, tap Claim Bonus, and the 50% deposit bonus is credited automatically.',
      sourceFile: 'bonus.md',
    },
    {
      intent: 'faq_how_to',
      lang: 'en',
      heading: 'How to get free spins',
      text: 'How to get free spins\nHow do I get free spins? Free spins are awarded daily when you log in — check the Free Spin promo page.',
      sourceFile: 'freespins.md',
    },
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
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'issues-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } },
    }),
  });
  await flushQueue();
}
async function openIssues(chatId: string): Promise<Array<{ text: string; accountSpecific: boolean }>> {
  const conn = await db();
  const r = await conn.query<{ open_issues: Array<{ text: string; accountSpecific: boolean }> }>(
    `SELECT open_issues FROM conversations WHERE livechat_chat_id=$1`, [chatId],
  );
  return r.rows[0]?.open_issues ?? [];
}
async function identityStatus(chatId: string): Promise<string | null> {
  const conn = await db();
  return (await conn.query<{ s: string }>('SELECT identity_status s FROM conversations WHERE livechat_chat_id=$1', [chatId])).rows[0]?.s ?? null;
}
async function autoSent(chatId: string): Promise<boolean> {
  const conn = await db();
  const r = await conn.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM messages WHERE role='bot' AND auto_sent=true AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1)`,
    [chatId],
  );
  return (r.rows[0]?.c ?? 0) > 0;
}
async function customerMessageText(chatId: string): Promise<string | null> {
  const conn = await db();
  return (await conn.query<{ text: string }>(
    `SELECT text FROM messages WHERE role='customer' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id LIMIT 1`,
    [chatId],
  )).rows[0]?.text ?? null;
}
async function riskCategory(chatId: string): Promise<string | null> {
  const conn = await db();
  return (await conn.query<{ risk_category: string | null }>(
    `SELECT risk_category FROM handoff_audit WHERE conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id DESC LIMIT 1`,
    [chatId],
  )).rows[0]?.risk_category ?? null;
}
test('two general issues in one message: first answered now, second queued as pending', async () => {
  await send('How do I claim the 50% deposit bonus, also how do I get free spins?', 'MI-general', 'EV-mi-1');
  // The raw customer message is stored untouched, regardless of internal splitting.
  expect(await customerMessageText('MI-general')).toBe('How do I claim the 50% deposit bonus, also how do I get free spins?');
  expect(await autoSent('MI-general')).toBe(true);
  const pending = await openIssues('MI-general');
  expect(pending.length).toBe(1);
  expect(pending[0]!.text.toLowerCase()).toContain('free spins');

  // Proactive resume: a filler follow-up still surfaces the queued issue, and
  // "thanks!" itself is never enqueued as a stray issue.
  await send('thanks!', 'MI-general', 'EV-mi-2');
  expect(await openIssues('MI-general')).toEqual([]);
});

test('an account-specific sub-issue wins priority and correctly triggers KYC; the general one is queued', async () => {
  await send('My deposit isn\'t showing, also how do I get free spins?', 'MI-kyc', 'EV-mi-3');
  expect(await identityStatus('MI-kyc')).toBe('awaiting_id');
  const pending = await openIssues('MI-kyc');
  expect(pending.length).toBe(1);
  expect(pending[0]!.text.toLowerCase()).toContain('free spins');
});

test('RISK GATE sees the whole message even when only the second clause is risky', async () => {
  await send('How do I claim the 50% deposit bonus, also I will report you to PAGCOR', 'MI-risk', 'EV-mi-4');
  expect(await riskCategory('MI-risk')).toBe('regulator');
  expect(await autoSent('MI-risk')).toBe(false);
  // Risk short-circuits before orchestration ever runs — nothing should be queued.
  expect(await openIssues('MI-risk')).toEqual([]);
});

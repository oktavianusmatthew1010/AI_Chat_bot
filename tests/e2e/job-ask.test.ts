// Job / recruitment questions (owner 2026-10-29, LUCKON #87736 / #87732):
// "Where's can apply" + "Handler" got the promo list, then the Daily Free
// steps — they get the Codary "Unrelated to Website" template, then a plain
// "outside the scope of our service" when asked again.
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test'; // → mock LLM + mock BO
process.env.PORT = '3097';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'job-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4097/v3.6';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory — '' not delete (see reports-2026-10-28.test.ts)

const { startMockLiveChat } = await import('../../scripts/simulate-livechat-server.js');
const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  await (await db()).query("INSERT INTO companies (market_id, name) SELECT id, 'Luckon' FROM markets WHERE code = 'PH' ON CONFLICT DO NOTHING");
  mock = await startMockLiveChat(4097);
  server = await buildServer();
  await server.listen({ port: 3097, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function widget(sessionId: string, text: string): Promise<{ reply: string }> {
  const res = await fetch('http://127.0.0.1:3097/chatbot/simulate', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ market: 'PH', company: 'Luckon', sessionId, text, locked: true }),
  });
  return ((await res.json()) as { result: { reply: string } }).result;
}
const UNRELATED = 'You are now connected with the Customer Support service of LUCKON. May I kindly ask if you are already familiar with the LUCKON platform?';

test('#87736 "Where\'s can apply" → what to apply for; "Handler" → the Unrelated to Website template; asked again → outside our scope', async () => {
  expect((await widget('job-87736', "Where's can apply")).reply).toBe('May I know what you would like to apply for? 😊');
  expect((await widget('job-87736', 'Handler')).reply).toBe(UNRELATED);
  const again = (await widget('job-87736', 'i want to apply as a handler')).reply;
  expect(again).toMatch(/outside the scope of our LUCKON Customer Support service/);
  expect(again).not.toMatch(/Daily Free|promotion ➔/i);
}, 60_000);

test('#87732 "Hello where can apply as a handler" → the template at once; "are you hiring?" too', async () => {
  expect((await widget('job-87732', 'Hello where can apply as a handler')).reply).toBe(UNRELATED);
  expect((await widget('job-hiring', 'are you hiring po?')).reply).toMatch(/(connected with|nakakonekta na sa) the Customer Support service|Customer Support service ng LUCKON/);
}, 60_000);

test('applying for a promo is not a job ask', async () => {
  const r = (await widget('job-promo', 'how to apply the cashback bonus?')).reply;
  expect(r).not.toBe(UNRELATED);
  expect(r).not.toMatch(/what you would like to apply for/);
}, 60_000);

test('a welcome card we sent before the member wrote is not context to rewrite their first message with', async () => {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const cid = (await conn.query<{ id: number }>("INSERT INTO conversations (market_id, livechat_chat_id) VALUES ($1, '__sandbox__:PH:Luckon:job-welcome') RETURNING id", [mid])).rows[0]!.id;
  await conn.query("INSERT INTO messages (conversation_id, livechat_event_id, role, text, created_at) VALUES ($1, 'job-welcome-w', 'bot', 'Welcome to LUCKON! Explore our exclusive promotions: Daily Free | Refer & Earn | VIP | Cashback', now() - interval '10 seconds')", [cid]);
  await widget('job-welcome', 'how long is the withdrawal?');
  const n = (await conn.query<{ n: number }>("SELECT count(*)::int n FROM llm_calls WHERE conversation_id = $1 AND stage = 'contextualize'", [cid])).rows[0]!.n;
  expect(n).toBe(0);
}, 60_000);

// Chat #4516 (owner 2026-12-15 "pelajari chat ini lalu perbaiki"): seven
// numbered, fully specific questions about a named bonus, to a company with
// no knowledge on it, got "Could you please specify which bonus…?" — no
// handoff. An already-specific message (or one where the model finds nothing
// missing) must reach a human instead of a clarifying question.
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3043';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'ask-details-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4063/v3.6';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory

const { startMockLiveChat } = await import('../../scripts/simulate-livechat-server.js');
const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { flushQueue } = await import('../../src/queue/index.js');
const { setConfig } = await import('../../src/config/store.js');

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;
const BASE = 'http://127.0.0.1:3043';

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  mock = await startMockLiveChat(4063);
  server = await buildServer();
  await server.listen({ port: 3043, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

const send = async (text: string, chatId: string) => {
  await fetch(`${BASE}/livechat/webhook/PH`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'ask-details-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: chatId + '-e1', type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } },
    }),
  });
  await flushQueue();
};
const botTexts = (chatId: string): string[] => mock.recorded
  .filter((r) => r.action === 'send_event')
  .map((r) => r.body as { chat_id: string; event: { type: string; text?: string } })
  .filter((b) => b.chat_id === chatId && b.event.type === 'message' && b.event.text)
  .map((b) => b.event.text!);
// The skip is followed by the normal handoff; with nobody online in this
// harness that handoff becomes the "live support is off" reply, so the skip is
// read from its metric rather than from handoff_audit.
const skips = async () => (await (await db()).query<{ n: number }>(
  "SELECT count(*)::int n FROM metrics_events WHERE kind = 'pipeline.ask_details_skipped'")).rows[0]!.n;
const ASKED = /Which promotion or game are you asking about/;

// "NOKB" makes the mock's general answer give up (needHuman), as the real
// model did for #4516; the topic avoids words the mock reads as account data.
const SEVEN = `Hello, I am new here (ref NOKB). Before I register, please confirm in writing:

1. Which trading platforms does the Platinum account support?
2. What is the minimum lot size on the Platinum account?
3. Is there a swap-free version of the Platinum account?
4. Can you send me the official terms page for the Platinum account?

Thank you.`;

test('#4516: a numbered, specific multi-question message with no knowledge → a human, not "please specify"', async () => {
  const before = await skips();
  await send(SEVEN, 'spec-1');
  expect(botTexts('spec-1').some((t) => ASKED.test(t))).toBe(false);
  expect(await skips()).toBe(before + 1);
});

test('a vague short question still gets the one clarifying question', async () => {
  const before = await skips();
  await send('NOKB can you tell me more about it?', 'spec-2');
  expect(botTexts('spec-2').some((t) => ASKED.test(t))).toBe(true);
  expect(await skips()).toBe(before);
});

test('a short question that already names its subject (model: nothing missing) → a human', async () => {
  const before = await skips();
  await send('NOKB does the NODEPOSIT30 account support MT5?', 'spec-3');
  expect(botTexts('spec-3').some((t) => ASKED.test(t))).toBe(false);
  expect(await skips()).toBe(before + 1);
});

test('bypass: ask_details_skip_specific=false restores asking', async () => {
  await setConfig('PH', 'ask_details_skip_specific', false, 'test');
  await send(SEVEN, 'spec-4');
  expect(botTexts('spec-4').some((t) => ASKED.test(t))).toBe(true);
  await setConfig('PH', 'ask_details_skip_specific', true, 'test');
});

import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3041';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'shortcut-card-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4061/v3.6';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory — '' not delete (see loss-complaint-slothack.test.ts)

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
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  // A deterministic auto-sent reply (loss-complaint template) so the chat
  // reliably crosses HUMAN_SHORTCUT_AFTER_REPLIES without depending on the LLM.
  await conn.query(
    `INSERT INTO sop_chunks (market_id, intent, lang, company, heading, chunk_text, embedding, source_file, category)
     VALUES ($1, NULL, 'en', NULL, 'LOSS COMPLAINT — SLOTHACK/DAILY FREE — ENG', 'Sorry you lost. Try SlotHack or Daily Free, po.', '[]', 'manual:test', 'template')`,
    [marketId],
  );
  mock = await startMockLiveChat(4061);
  server = await buildServer();
  await server.listen({ port: 3041, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function post(body: unknown): Promise<void> {
  await fetch('http://127.0.0.1:3041/livechat/webhook/PH', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  await flushQueue();
}
const sendText = (text: string, chatId: string, eventId: string) => post({
  webhook_id: 'wh', secret_key: 'shortcut-card-secret', action: 'incoming_event', organization_id: 'o',
  payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } },
});
const tap = (postbackId: string, chatId: string) => post({
  webhook_id: 'wh', secret_key: 'shortcut-card-secret', action: 'incoming_rich_message_postback', organization_id: 'o',
  payload: { user_id: 'c@x', chat_id: chatId, postback: { id: postbackId } },
});
type Card = { elements: Array<{ title: string; buttons: Array<{ text: string; postback_id: string }> }> };
function shortcutCard(chatId: string): Card | undefined {
  return mock.recorded
    .filter((r) => r.action === 'send_event')
    .map((r) => r.body as { chat_id: string; event: Card & { type: string } })
    .find((b) => b.chat_id === chatId && b.event.type === 'rich_message' && b.event.elements[0]?.buttons.some((x) => x.postback_id.startsWith('close_chat:')))?.event;
}
async function reachShortcut(chatId: string): Promise<Card> {
  for (const [i, t] of ['i keep losing', 'i always lose', 'i lost again', 'i just lost 500'].entries()) {
    await sendText(t, chatId, `${chatId}-e${i}`);
  }
  const card = shortcutCard(chatId);
  expect(card).toBeTruthy();
  return card!;
}
async function convState(chatId: string) {
  return (await (await db()).query<{ id: number; state: string; ai_paused: boolean }>(
    `SELECT id, state, ai_paused FROM conversations WHERE livechat_chat_id=$1`, [chatId],
  )).rows[0]!;
}

test('shortcut card uses the owner layout: title + "No, close chat" then "Yes, Live Agent"', async () => {
  const card = await reachShortcut('card-1');
  expect(card.elements[0]!.title).toBe('Is there anything else that I can assist you with?');
  expect(card.elements[0]!.buttons.map((b) => b.text)).toEqual(['No, close chat', 'Yes, Live Agent']);
});

test('"No, close chat" says thanks, deactivates the LiveChat chat, and marks it closed', async () => {
  const card = await reachShortcut('card-2');
  const closeId = card.elements[0]!.buttons[0]!.postback_id;
  await tap(closeId, 'card-2');
  const deact = mock.recorded.filter((r) => r.action === 'deactivate_chat' && (r.body as { id: string }).id === 'card-2');
  expect(deact).toHaveLength(1);
  expect((await convState('card-2')).state).toBe('closed');
  const lastBot = (await (await db()).query<{ text: string }>(
    `SELECT text FROM messages WHERE role='bot' AND conversation_id=$1 ORDER BY id DESC LIMIT 1`, [(await convState('card-2')).id],
  )).rows[0]?.text;
  expect(lastBot).toMatch(/Thank you for chatting/);
});

test('"Yes, Live Agent" hands off to a human', async () => {
  const card = await reachShortcut('card-3');
  await tap(card.elements[0]!.buttons[1]!.postback_id, 'card-3');
  expect((await convState('card-3')).ai_paused).toBe(true);
  expect(mock.recorded.some((r) => r.action === 'deactivate_chat' && (r.body as { id: string }).id === 'card-3')).toBe(false);
});

test('GUARD: "No, close chat" never closes a chat a human already has', async () => {
  const card = await reachShortcut('card-4');
  await tap(card.elements[0]!.buttons[1]!.postback_id, 'card-4'); // handed off first
  await tap(card.elements[0]!.buttons[0]!.postback_id, 'card-4'); // stale close tap
  expect(mock.recorded.some((r) => r.action === 'deactivate_chat' && (r.body as { id: string }).id === 'card-4')).toBe(false);
  expect((await convState('card-4')).state).not.toBe('closed');
});

test('a plain "no" is never treated as close-chat', async () => {
  await reachShortcut('card-5');
  await sendText('no', 'card-5', 'card-5-no');
  expect((await convState('card-5')).state).not.toBe('closed');
});

test('Test console: the card comes back as its own title + buttons, not folded into the reply text', async () => {
  const { simulateReply } = await import('../../src/pipeline/simulate.js');
  let hit: Awaited<ReturnType<typeof simulateReply>> | null = null;
  for (const t of ['i keep losing', 'i always lose', 'i lost again', 'i just lost 500']) {
    const r = await simulateReply('PH', t, 'auto', null, null, 'sim-card');
    if (r.humanShortcut) { hit = r; break; }
  }
  expect(hit).toBeTruthy();
  expect(hit!.humanShortcutTitle).toBe('Is there anything else that I can assist you with?');
  expect([hit!.humanShortcutClose, hit!.humanShortcut]).toEqual(['No, close chat', 'Yes, Live Agent']);
  expect(hit!.reply).not.toContain('Is there anything else');
});

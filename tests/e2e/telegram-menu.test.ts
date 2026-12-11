import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import http from 'node:http';

process.env.NODE_ENV = 'test';
process.env.PORT = '3013';
process.env.DATABASE_URL = ''; // pglite in-memory for test — see tests/e2e/ai-pipeline.test.ts
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.TELEGRAM_BOT_TOKEN = 'test-bot-token';
process.env.TELEGRAM_WEBHOOK_SECRET = 'test-webhook-secret';
process.env.TELEGRAM_API_BASE_TEST = 'http://127.0.0.1:4043';

const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { flushQueue } = await import('../../src/queue/index.js');
const { upsertChunks } = await import('../../src/retrieval/pgvector.js');

// Minimal Telegram Bot API stand-in: every /bot<token>/<action> call is
// recorded and answered with just enough shape (message_id/chat/ok:true) for
// the real TelegramBotClient (src/connectors/telegram/client.ts) to succeed —
// no real Telegram, no real network.
interface RecordedCall { action: string; body: any }
let calls: RecordedCall[] = [];
let mockServer: http.Server;
let nextMessageId = 1;

function startMockTelegram(port: number): Promise<http.Server> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const action = (req.url ?? '').split('/').pop() ?? '';
        // sendPhoto arrives as multipart (a file upload), not JSON.
        let body: any = {};
        try { body = raw ? JSON.parse(raw) : {}; } catch { body = { multipart: true, reply_markup: /name="reply_markup"/.test(raw) ? 'set' : undefined }; }
        calls.push({ action, body });
        res.writeHead(200, { 'content-type': 'application/json' });
        if (action === 'answerCallbackQuery') {
          res.end(JSON.stringify({ ok: true, result: true }));
        } else {
          res.end(JSON.stringify({ ok: true, result: { message_id: nextMessageId++, chat: { id: body.chat_id } } }));
        }
      });
    });
    srv.listen(port, '127.0.0.1', () => resolve(srv));
  });
}

let server: FastifyInstance;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  await upsertChunks(marketId, [
    {
      intent: 'faq_how_to',
      lang: 'en',
      heading: 'Minimum deposit amount',
      text: 'Minimum deposit amount\nThe minimum deposit is PHP 100 across all supported payment methods.',
      sourceFile: 'min-deposit.md',
    },
  ]);

  mockServer = await startMockTelegram(4043);
  server = await buildServer();
  await server.listen({ port: 3013, host: '127.0.0.1' });
});

afterAll(async () => {
  await server?.close();
  await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  await (await db()).close();
});

const TG_HEADERS = { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'test-webhook-secret' };

test('"/start" greets the customer and attaches the top-level shortcut menu', async () => {
  calls = [];
  await fetch('http://127.0.0.1:3013/telegram/webhook', {
    method: 'POST',
    headers: TG_HEADERS,
    body: JSON.stringify({
      update_id: 1,
      message: { message_id: 1, chat: { id: 1001, type: 'private' }, date: Math.floor(Date.now() / 1000), text: '/start' },
    }),
  });
  await flushQueue();

  const sendMessageCalls = calls.filter((c) => c.action === 'sendMessage');
  expect(sendMessageCalls.length).toBe(1);
  const kb = sendMessageCalls[0]!.body.reply_markup.inline_keyboard;
  // Owner 2026-10-20: "Deposit | Withdrawal" on one row, "Other Concern" under it.
  expect(kb.map((row: any) => row.map((b: any) => b.text))).toEqual([['Deposit', 'Withdrawal'], ['Other Concern']]);
  expect(kb.map((row: any) => row.map((b: any) => b.callback_data))).toEqual([['m:0', 'm:1'], ['m:o']]);
});

test('tapping a category button ("Promotions") answers the tap and shows its sub-category buttons', async () => {
  calls = [];
  await fetch('http://127.0.0.1:3013/telegram/webhook', {
    method: 'POST',
    headers: TG_HEADERS,
    body: JSON.stringify({
      update_id: 2,
      callback_query: { id: 'cbq-1', from: { id: 1001 }, message: { message_id: 2, chat: { id: 1001, type: 'private' }, date: 0 }, data: 'm:4' },
    }),
  });
  await flushQueue();

  expect(calls.some((c) => c.action === 'answerCallbackQuery' && c.body.callback_query_id === 'cbq-1')).toBe(true);
  const submenuCall = calls.find((c) => c.action === 'sendMessage');
  expect(submenuCall).toBeTruthy();
  expect(submenuCall!.body.text).toContain('Promotions');
  const kb = submenuCall!.body.reply_markup.inline_keyboard;
  expect(kb.map((row: any) => row[0].text)).toEqual(['Daily Free', 'Cashback', 'Free Spin', 'Referral Bonus', 'Free Ball', '◀ Back']);
});

test('tapping a leaf button ("Deposit > Min Deposit") runs the real pipeline and re-attaches the shortcut menu on the AI reply', async () => {
  calls = [];
  await fetch('http://127.0.0.1:3013/telegram/webhook', {
    method: 'POST',
    headers: TG_HEADERS,
    body: JSON.stringify({
      update_id: 3,
      // QUICK_MENU[0] "Deposit" -> subs[3] "Min Deposit" -> "What is the minimum deposit amount?"
      callback_query: { id: 'cbq-2', from: { id: 1001 }, message: { message_id: 3, chat: { id: 1001, type: 'private' }, date: 0 }, data: 's:0.3' },
    }),
  });
  await flushQueue();

  expect(calls.some((c) => c.action === 'answerCallbackQuery' && c.body.callback_query_id === 'cbq-2')).toBe(true);
  const aiReply = calls.find((c) => c.action === 'sendMessage');
  expect(aiReply).toBeTruthy();
  expect(aiReply!.body.text.toLowerCase()).toContain('minimum deposit amount'); // grounded in the seeded chunk
  // Owner 2026-10-20: the reply goes out without buttons; when the turn is
  // complete the menu is put on its LAST message (after every text/image).
  expect(aiReply!.body.reply_markup).toBeUndefined();
  const menuEdit = calls.filter((c) => c.action === 'editMessageReplyMarkup').pop();
  expect(menuEdit).toBeTruthy();
  // …after every text/photo of the answer (a "Anything else?" card with its
  // own buttons may follow — it is not part of the answer).
  const content = calls.filter((c) => (c.action === 'sendMessage' || c.action === 'sendPhoto') && !c.body.reply_markup);
  expect(calls.indexOf(menuEdit!)).toBeGreaterThan(calls.indexOf(content[content.length - 1]!));
  expect(menuEdit!.body.reply_markup.inline_keyboard.map((row: any) => row.map((b: any) => b.text))).toEqual([['Deposit', 'Withdrawal'], ['Other Concern']]);
});

// Prod conv 31105 (owner report 2026-10-14): a customer handed to a human on
// Oct 1 wrote again 13 days later; the messages joined the old, still-paused
// conversation, so the AI stayed silent and nobody picked it up. Past the
// session gap, the old chat closes and the message opens a fresh one.
test('a Telegram customer writing again after the session gap gets a fresh chat, not the old paused one', async () => {
  const send = async (id: number, text: string) => {
    await fetch('http://127.0.0.1:3013/telegram/webhook', {
      method: 'POST', headers: TG_HEADERS,
      body: JSON.stringify({ update_id: 9000 + id, message: { message_id: 9000 + id, chat: { id: 4242, type: 'private' }, date: Math.floor(Date.now() / 1000), text } }),
    });
    await flushQueue();
  };
  const conn = await db();
  const rows = async () => (await conn.query<{ id: number; state: string; close_reason: string | null; ai_paused: boolean }>(
    "SELECT id, state, close_reason, ai_paused FROM conversations WHERE livechat_chat_id LIKE 'telegram:%4242' ORDER BY id")).rows;
  await send(1, 'hi');
  const [old] = await rows();
  expect(old).toBeDefined();
  // Within the gap: same conversation.
  await send(2, 'hello again');
  expect((await rows()).length).toBe(1);
  // Handed to a human, then silent for 2 hours (gap is 60 min by default).
  await conn.query("UPDATE conversations SET ai_paused = TRUE WHERE id = $1", [old!.id]);
  await conn.query("UPDATE messages SET created_at = created_at - INTERVAL '2 hours' WHERE conversation_id = $1", [old!.id]);
  await conn.query("UPDATE conversations SET created_at = created_at - INTERVAL '2 hours' WHERE id = $1", [old!.id]);
  calls = [];
  await send(3, 'hi');
  const after = await rows();
  expect(after.length).toBe(2);
  expect(after[0]).toMatchObject({ id: old!.id, state: 'closed', close_reason: 'session_expired' });
  expect(after[1]).toMatchObject({ state: 'open', ai_paused: false });
  // The AI answers the new chat instead of skipping it.
  expect(calls.filter((c) => c.action === 'sendMessage').length).toBeGreaterThan(0);
});

// Owner 2026-10-20: the topic buttons belong to the AI. Once the customer is
// handed to a human: the bot's earlier buttons are removed, messages sent
// while the human handles the chat carry none, and a tap on a leftover menu
// button only says "you're chatting with a teammate".
test('handoff to a human: earlier menu buttons removed, no new ones, a leftover tap is only acknowledged', async () => {
  const chat = 7070;
  const send = async (id: number, text: string) => {
    await fetch('http://127.0.0.1:3013/telegram/webhook', {
      method: 'POST', headers: TG_HEADERS,
      body: JSON.stringify({ update_id: 7000 + id, message: { message_id: 7000 + id, chat: { id: chat, type: 'private' }, date: Math.floor(Date.now() / 1000), text } }),
    });
    await flushQueue();
  };
  await send(1, '/start');
  calls = [];
  await send(2, 'I want to talk to a human agent');
  // The handoff strips the inline keyboards of the bot's recent messages.
  expect(calls.some((c) => c.action === 'editMessageReplyMarkup' && c.body.reply_markup?.inline_keyboard?.length === 0)).toBe(true);
  const conn = await db();
  const conv = (await conn.query<{ id: number; ai_paused: boolean }>(`SELECT id, ai_paused FROM conversations WHERE livechat_chat_id LIKE 'telegram:%${chat}' ORDER BY id DESC LIMIT 1`)).rows[0]!;
  expect(conv.ai_paused).toBe(true);
  // A message the bot sends while the human handles the chat: no menu.
  calls = [];
  await send(3, 'hello? anyone there');
  for (const c of calls.filter((x) => x.action === 'sendMessage')) expect(c.body.reply_markup).toBeUndefined();
  // A tap on a leftover menu button: acknowledged with a notice, no submenu, no pipeline.
  calls = [];
  await fetch('http://127.0.0.1:3013/telegram/webhook', {
    method: 'POST', headers: TG_HEADERS,
    body: JSON.stringify({ update_id: 7099, callback_query: { id: 'cbq-human', from: { id: chat }, message: { message_id: 1, chat: { id: chat, type: 'private' }, date: 0 }, data: 'm:0' } }),
  });
  await flushQueue();
  const ack = calls.find((c) => c.action === 'answerCallbackQuery' && c.body.callback_query_id === 'cbq-human');
  expect(ack?.body.text).toMatch(/teammate/i);
  expect(calls.some((c) => c.action === 'sendMessage')).toBe(false);
  expect(calls.some((c) => c.action === 'editMessageReplyMarkup')).toBe(true);
});

// Owner 2026-10-20: on Telegram the topic buttons come after ALL of the AI's
// reply — the text AND its screenshot(s). The pipeline puts the menu on the
// LAST text/photo it sent (lastTelegramContent) once the turn is complete.
test('the last message of a reply is tracked across text + photo, and the menu goes on the photo', async () => {
  const { TelegramBotClient, lastTelegramContent } = await import('../../src/connectors/telegram/client.js');
  const client = new (TelegramBotClient as any)('test-bot-token', 'http://127.0.0.1:4043');
  calls = [];
  const chatKey = 'telegram:8800';
  const t = await client.sendEvent({ chat_id: chatKey, event: { type: 'message', text: 'Here is how to deposit:', visibility: 'all', noMenu: true } });
  const p = await client.sendImage(chatKey, Buffer.from('fake-png'), 'guide.png', 'image/png', undefined, false);
  expect(calls.find((c) => c.action === 'sendMessage')?.body.reply_markup).toBeUndefined();
  expect(calls.find((c) => c.action === 'sendPhoto')?.body.reply_markup).toBeUndefined();
  const last = lastTelegramContent(chatKey)!;
  expect(`${chatKey}:${last.id}`).toBe(p.event_id); // the photo, not the text
  expect(`${chatKey}:${last.id}`).not.toBe(t.event_id);
  await client.setMenu(chatKey, last.id);
  const edit = calls.find((c) => c.action === 'editMessageReplyMarkup');
  expect(edit?.body.message_id).toBe(last.id);
  expect(edit?.body.reply_markup.inline_keyboard[0][0].text).toBe('Deposit');
});

test('"Other Concern" opens Register, Account, Promotions, Referral Bonus (+ Back); their Back returns to Other Concern', async () => {
  calls = [];
  await fetch('http://127.0.0.1:3013/telegram/webhook', {
    method: 'POST', headers: TG_HEADERS,
    body: JSON.stringify({ update_id: 6601, callback_query: { id: 'cbq-other', from: { id: 1001 }, message: { message_id: 2, chat: { id: 1001, type: 'private' }, date: 0 }, data: 'm:o' } }),
  });
  await flushQueue();
  const sub = calls.find((c) => c.action === 'sendMessage');
  expect(sub!.body.text).toContain('Other Concern');
  expect(sub!.body.reply_markup.inline_keyboard.map((row: any) => row[0].text)).toEqual(['Register', 'Account', 'Promotions', 'Referral Bonus', '◀ Back']);
  expect(sub!.body.reply_markup.inline_keyboard.at(-1)[0].callback_data).toBe('m:');
  const { menuKeyboard } = await import('../../src/connectors/telegram/menu.js');
  expect(menuKeyboard([4]).inline_keyboard.at(-1)![0]!.callback_data).toBe('m:o'); // Promotions → Back → Other Concern
  expect(menuKeyboard([0]).inline_keyboard.at(-1)![0]!.callback_data).toBe('m:'); // Deposit → Back → top
});

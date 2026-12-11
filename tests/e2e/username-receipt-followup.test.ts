import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test'; // → mock LLM (mock vision always returns a GCash-receipt-shaped description) + mock BO
process.env.PORT = '3023';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'ur-secret';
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

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  mock = await startMockLiveChat(4047);
  server = await buildServer();
  await server.listen({ port: 3023, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function sendText(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3023/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'ur-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } },
    }),
  });
  await flushQueue();
}

async function sendImage(chatId: string, eventId: string, text = '', url = 'http://example.test/receipt.png'): Promise<void> {
  await fetch('http://127.0.0.1:3023/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'ur-secret', action: 'incoming_event', organization_id: 'o',
      payload: {
        chat_id: chatId, thread_id: chatId + '-t',
        event: {
          id: eventId, type: 'file', author_id: 'c@x', created_at: new Date().toISOString(), visibility: 'all',
          url, content_type: 'image/png', name: 'receipt.png', text,
        },
      },
    }),
  });
  await flushQueue();
}

async function lastBotText(chatId: string): Promise<string | null> {
  const conn = await db();
  const r = await conn.query<{ text: string }>(
    `SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id DESC LIMIT 1`,
    [chatId],
  );
  return r.rows[0]?.text ?? null;
}
async function pendingUsernameReceipt(chatId: string): Promise<unknown> {
  const conn = await db();
  return (await conn.query<{ pending_username_receipt: unknown }>(
    `SELECT pending_username_receipt FROM conversations WHERE livechat_chat_id=$1`, [chatId],
  )).rows[0]?.pending_username_receipt ?? null;
}
async function handoffReason(chatId: string): Promise<string | null> {
  const conn = await db();
  return (await conn.query<{ reason: string }>(
    `SELECT reason FROM handoff_audit WHERE conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id DESC LIMIT 1`,
    [chatId],
  )).rows[0]?.reason ?? null;
}
async function botTurnCount(chatId: string): Promise<number> {
  const conn = await db();
  return (await conn.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1)`,
    [chatId],
  )).rows[0]?.c ?? 0;
}

// Regression for a live report (owner, 2026-09-21): "I want to delete this
// account" / "pakidelete ng account ko" got the generic ASK_ID's "screenshot
// of your transaction receipt/slip" wording — a non-sequitur for someone
// asking to close their account (live in conversations 5551, 6348).
test('account deletion gets its own username-only ask, not the transaction-receipt template', async () => {
  const chatId = 'ur-delete-1';
  await sendText('I want to delete this account', chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).toMatch(/leave us/i);
  expect(reply).not.toMatch(/transaction receipt|screenshot/i);
});

test('account deletion is recognized in Tagalog phrasing too', async () => {
  const chatId = 'ur-delete-2';
  await sendText('pakidelete ng account ko', chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).toMatch(/paalis/i);
  expect(reply).not.toMatch(/resibo|transaksyon/i);
});

// Regression for a live report: a customer who already gave their username
// for a deposit/bonus/promo issue got asked for "your username and a
// screenshot" all over again on the very next turn (live in conversations
// 5551, 6348, 9606). The AI must acknowledge the username and ask ONLY for
// the outstanding screenshot instead.
test('a username given alone gets acknowledged and only the screenshot is requested — not a repeat of the full ask', async () => {
  const chatId = 'ur-followup-1';
  await sendText('my deposit is not credited', chatId, chatId + '-e1');
  const firstAsk = await lastBotText(chatId);
  expect(firstAsk).toMatch(/username/i);
  expect(firstAsk).toMatch(/screenshot/i);

  await sendText('jona1111', chatId, chatId + '-e2');
  const secondReply = await lastBotText(chatId);
  // Acknowledges the username, asks ONLY for the screenshot — never repeats
  // a request for the username itself.
  expect(secondReply).toMatch(/got your username|salamat.*username/i);
  expect(secondReply).toMatch(/screenshot/i);
  expect(await pendingUsernameReceipt(chatId)).toMatchObject({ askedCount: 1 });
  expect(await handoffReason(chatId)).toBeNull();
  // Two bot turns so far — no premature handoff.
  expect(await botTurnCount(chatId)).toBe(2);
});

test('the screenshot arriving on a LATER turn resolves the outstanding ask directly, without re-asking for the username', async () => {
  const chatId = 'ur-followup-2';
  await sendText('my deposit is not credited', chatId, chatId + '-e1');
  await sendText('jona1111', chatId, chatId + '-e2');
  expect(await pendingUsernameReceipt(chatId)).not.toBeNull();

  await sendImage(chatId, chatId + '-e3');
  expect(await pendingUsernameReceipt(chatId)).toBeNull();
  expect(await handoffReason(chatId)).toBe('account-username-receipt');
  const finalReply = await lastBotText(chatId);
  expect(finalReply).not.toMatch(/username/i); // the handoff ack never re-asks for it
});

test('two replies in a row with no screenshot hand off instead of asking forever', async () => {
  const chatId = 'ur-followup-3';
  await sendText('my deposit is not credited', chatId, chatId + '-e1');
  await sendText('jona1111', chatId, chatId + '-e2');
  await sendText('one moment please', chatId, chatId + '-e3'); // no screenshot #1 → re-ask
  expect(await pendingUsernameReceipt(chatId)).toMatchObject({ askedCount: 2 });
  expect(await handoffReason(chatId)).toBeNull();

  await sendText('still preparing it', chatId, chatId + '-e4'); // no screenshot #2 → hand off
  expect(await pendingUsernameReceipt(chatId)).toBeNull();
  expect(await handoffReason(chatId)).toBe('account-username-receipt');
});

// Username AND screenshot given together in one message is unaffected —
// still hands off immediately, same as before this fix.
test('username and screenshot given in the SAME message still hands off immediately', async () => {
  const chatId = 'ur-followup-4';
  await sendText('my deposit is not credited', chatId, chatId + '-e1');
  // A non-receipt-shaped image URL — this test is about the username+
  // screenshot ask flow, not the separate receipt-confirm gate (which would
  // otherwise intercept a receipt-shaped image before intent classification
  // even runs, since the vision-fold happens earlier).
  await sendImage(chatId, chatId + '-e2', 'jona1111', 'http://example.test/lobby.png');
  expect(await pendingUsernameReceipt(chatId)).toBeNull();
  // jona1111 isn't in the mock BO: since 2026-10-15 the deposit check asks to
  // double-check it first (then the Profile guide, then a teammate —
  // tests/e2e/deposit-username-not-found.test.ts) instead of handing off.
  expect(await lastBotText(chatId)).toBe('I can’t find an account with this username. Could you please double-check and resend your username? 😊');
  expect(await handoffReason(chatId)).toBeNull();
});

// An intent whose ask is username-only (no screenshot named at all) is
// unaffected — still hands off as soon as the username arrives, same as
// before this fix.
test('an intent with a username-only ask (no screenshot) still hands off on username alone', async () => {
  const chatId = 'ur-followup-5';
  await sendText('what is my balance', chatId, chatId + '-e1');
  const ask = await lastBotText(chatId);
  expect(ask).not.toMatch(/screenshot/i);
  await sendText('jona1111', chatId, chatId + '-e2');
  expect(await pendingUsernameReceipt(chatId)).toBeNull();
  expect(await handoffReason(chatId)).toBe('account-username-receipt');
});

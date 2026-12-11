import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test'; // → mock LLM (mock vision always returns a GCash-receipt-shaped description) + mock BO
process.env.PORT = '3061';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'ua-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4081/v3.6';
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
  mock = await startMockLiveChat(4081);
  server = await buildServer();
  await server.listen({ port: 3061, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function sendText(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3061/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'ua-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } },
    }),
  });
  await flushQueue();
}

async function sendImage(chatId: string, eventId: string, text = '', url = 'http://example.test/receipt.png'): Promise<void> {
  await fetch('http://127.0.0.1:3061/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'ua-secret', action: 'incoming_event', organization_id: 'o',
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
async function botTexts(chatId: string): Promise<string[]> {
  const conn = await db();
  return (await conn.query<{ text: string }>(
    `SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id`,
    [chatId],
  )).rows.map((r) => r.text);
}
async function statedUsername(chatId: string): Promise<string | null> {
  const conn = await db();
  return (await conn.query<{ stated_username: string | null }>(
    `SELECT stated_username FROM conversations WHERE livechat_chat_id=$1`, [chatId],
  )).rows[0]?.stated_username ?? null;
}
const ASKS_USERNAME = /(request|share|provide|send|need|give|hingin|ibigay)\b[^.?!]{0,30}\busername/i;

// Owner 2026-10-12: a username given as a bare answer to the ask was used for
// that one request but never kept, so the next issue in the same chat asked
// for it all over again.
test('a bare username answer is kept, and the next issue does not ask for it again', async () => {
  const chatId = 'ua-next-issue-1';
  await sendText('my deposit is not credited', chatId, chatId + '-e1');
  await sendText('jona1111', chatId, chatId + '-e2');
  expect(await statedUsername(chatId)).toBe('jona1111');
  const before = (await botTexts(chatId)).length;

  await sendText('also my spin wheel reward was not given', chatId, chatId + '-e3');
  const after = (await botTexts(chatId)).slice(before);
  expect(after.length).toBeGreaterThan(0);
  for (const t of after) expect(t).not.toMatch(ASKS_USERNAME);
});

test('a username on record is used even while another ask is open', async () => {
  const chatId = 'ua-next-issue-2';
  await sendText('hello', chatId, chatId + '-e1');
  // State left by an earlier issue: username kept, a different ask still open.
  await (await db()).query(
    `UPDATE conversations SET stated_username='jona1111', stated_username_at=NOW(), identity_status='awaiting_id', identity_status_at=NOW(), pending_kyc_intent='account_locked' WHERE livechat_chat_id=$1`, [chatId],
  );
  const before = (await botTexts(chatId)).length;
  await sendText('my deposit is not credited', chatId, chatId + '-e2');
  const after = (await botTexts(chatId)).slice(before);
  expect(after.length).toBeGreaterThan(0);
  for (const t of after) expect(t).not.toMatch(ASKS_USERNAME);
  expect(after.join('\n')).toMatch(/screenshot/i); // straight on to the next step
});

// Owner QA 2026-10-12, #36262: "As an na deposit ko?" → ask for username +
// receipt → the member sends a screenshot of their own transaction history.
// The vision text ("transaction history for account juan_23") read as a
// question about someone else's account and got the privacy refusal.
test('a screenshot of the member\'s own history is not treated as a third-party request', async () => {
  const chatId = 'ua-screenshot-1';
  await sendText('As an na deposit ko?', chatId, chatId + '-e1');
  expect(await lastBotText(chatId)).toMatch(/username/i);
  await sendImage(chatId, chatId + '-e2', '', 'http://example.test/txn-history.png');
  const reply = await lastBotText(chatId);
  expect(reply).not.toMatch(/privacy|taong kausap|another member|ibang member/i);
});

test('typing about a friend\'s account is still refused', async () => {
  const chatId = 'ua-others-1';
  await sendText("check my friend's balance, username maria_77", chatId, chatId + '-e1');
  expect(await lastBotText(chatId)).toMatch(/privacy/i);
});

// Owner 2026-10-15, #41741: the chat OPENED with just the username
// ("rafael543"), and "I didn't receive my withdrawal" right after still asked
// for it — twice, again after a context switch ("Scammer").
test('a username the chat opens with is kept, and the withdrawal question does not ask for it', async () => {
  const chatId = 'ua-opener-1';
  // wdmissing01: the mock BO's member whose latest withdrawal is COMPLETED, like #41741.
  await sendText('wdmissing01', chatId, chatId + '-e1');
  expect(await statedUsername(chatId)).toBe('wdmissing01');
  const before = (await botTexts(chatId)).length;
  await sendText("I didn't receive my withdrawal", chatId, chatId + '-e2');
  await sendText('Scammer', chatId, chatId + '-e3');
  await sendText("Why i didn't receive my withdrawal", chatId, chatId + '-e4');
  const after = (await botTexts(chatId)).slice(before);
  expect(after.length).toBeGreaterThan(0);
  for (const t of after) expect(t).not.toMatch(ASKS_USERNAME);
}, 30_000);

test('an opener that is not username-shaped is not saved', async () => {
  for (const [i, text] of ['hello', 'withdrawal', '500', '500php'].entries()) {
    const chatId = `ua-opener-neg-${i}`;
    await sendText(text, chatId, chatId + '-e1');
    expect(await statedUsername(chatId)).toBeNull();
  }
}, 30_000);

import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test'; // → mock LLM (mock vision always returns a GCash-receipt-shaped description) + mock BO
process.env.PORT = '3091';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'dn-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4091/v3.6';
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
  mock = await startMockLiveChat(4091);
  server = await buildServer();
  await server.listen({ port: 3091, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function sendText(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3091/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'dn-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } },
    }),
  });
  await flushQueue();
}

async function sendImage(chatId: string, eventId: string, text = '', url = 'http://example.test/receipt.png'): Promise<void> {
  await fetch('http://127.0.0.1:3091/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'dn-secret', action: 'incoming_event', organization_id: 'o',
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

async function botTexts(chatId: string): Promise<string[]> {
  return (await (await db()).query<{ text: string }>(
    `SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id`, [chatId],
  )).rows.map((r) => r.text);
}
async function newBotTexts(chatId: string, before: number): Promise<string> {
  return (await botTexts(chatId)).slice(before).join('\n');
}


const last = async (chatId: string) => { const t = await botTexts(chatId); return t[t.length - 1] ?? ''; };

// Owner flow 2026-10-15: a deposit whose username isn't in the BO — double-
// check → the Profile guide → a teammate; a corrected username re-runs the
// check on the receipt already read (never asked for again).
test('deposit: wrong username → double-check → Profile guide → the right one re-uses the receipt', async () => {
  const chatId = 'dn-1';
  await sendText('my deposit is not credited', chatId, chatId + '-e1');
  await sendText('notreal777', chatId, chatId + '-e2');
  await sendImage(chatId, chatId + '-e3', '', 'http://example.test/receipt.png');
  if (/correct\?/i.test(await last(chatId))) await sendText('yes', chatId, chatId + '-e3b'); // receipt read-back
  expect(await last(chatId)).toBe('I can’t find an account with this username. Could you please double-check and resend your username? 😊');
  await sendText('notreal778', chatId, chatId + '-e4');
  expect(await last(chatId)).toMatch(/^To check your Login Username or Login ID, you may go to the “Profile” page/);
  const before = (await botTexts(chatId)).length;
  await sendText('juandelacruz', chatId, chatId + '-e5'); // in the mock BO: a 500 deposit TIMED OUT → a teammate (#83195)
  const after = (await botTexts(chatId)).slice(before).join('\n');
  expect(after).not.toMatch(/(send|provide|share)[^.?!]{0,40}(receipt|resibo|username)/i); // never asked again
  expect(after).not.toMatch(/QR code|timeout|no deposit request/i); // no QR ask, no status conclusion
  expect(after).toMatch(/teammate/i);
}, 40_000);

test('deposit: a third wrong username → the phone-number login, a fourth → a teammate', async () => {
  const chatId = 'dn-2';
  await sendText('my deposit is not credited', chatId, chatId + '-e1');
  await sendText('notreal777', chatId, chatId + '-e2');
  await sendImage(chatId, chatId + '-e3', '', 'http://example.test/receipt.png');
  if (/correct\?/i.test(await last(chatId))) await sendText('yes', chatId, chatId + '-e3b');
  await sendText('notreal778', chatId, chatId + '-e4');
  await sendText('notreal779', chatId, chatId + '-e5');
  expect(await last(chatId)).toMatch(/log in to your account using your phone number/);
  await sendText('notreal780', chatId, chatId + '-e6');
  expect(await last(chatId)).toBe('I’ll connect you now with a teammate who will do further verification. Please wait a moment. 🙏');
  const r = (await (await db()).query<{ reason: string }>("SELECT reason FROM handoff_audit WHERE conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id DESC LIMIT 1", [chatId])).rows[0];
  expect(r?.reason).toBe('deposit-username-not-found');
}, 40_000);

// Owner 2026-10-16 (BayPH sandbox): username, then the GCash "Transaction
// Details" screen sent alone → only "I can't find an account with this
// username"; the screenshot was never judged. Now the receipt verdict comes
// first, the username miss after the corrected receipt, and a Profile
// screenshot showing a phone-number username is taken as the username.
test('deposit: wrong username + wrong receipt screen (image only) → receipt guides first, then the username; a phone on a Profile screenshot is the username', async () => {
  const chatId = 'dn-3';
  await sendText('where is my deposit', chatId, chatId + '-e1');
  await sendText('notreal777', chatId, chatId + '-e2');
  let before = (await botTexts(chatId)).length;
  await sendImage(chatId, chatId + '-e3', '', 'http://example.test/txn-details.png');
  let out = await newBotTexts(chatId, before);
  expect(out).toMatch(/"Transaction Details" page, which is not the correct deposit receipt/);
  expect(out).not.toMatch(/can’t find an account/);
  await sendImage(chatId, chatId + '-e4', '', 'http://example.test/receipt.png');
  if (/correct\?/i.test(await last(chatId))) await sendText('yes', chatId, chatId + '-e4b'); // receipt read-back
  expect(await last(chatId)).toBe('I can’t find an account with this username. Could you please double-check and resend your username? 😊');
  before = (await botTexts(chatId)).length;
  await sendImage(chatId, chatId + '-e5', '', 'http://example.test/profile-phone.png');
  out = await newBotTexts(chatId, before);
  expect(out).not.toMatch(/can’t find an account|Profile” page/);
  const conv = (await (await db()).query<{ stated_username: string | null }>('SELECT stated_username FROM conversations WHERE livechat_chat_id=$1', [chatId])).rows[0];
  expect(conv?.stated_username).toBe('09171230206');
}, 40_000);

// #81016 / #80746 / #80713 (owner 2026-10-28): after username + receipt, the
// member's "Yes" to the receipt read-back must go on to the deposit check —
// never "we'll wait for your username and deposit screenshot" (the "Ok po"
// acknowledgement rule, #78827, caught it 25 times on 10-27). A bare,
// all-letters username must also be taken the first time.
test('deposit: username + receipt + "Yes" → the deposit check, never a repeat username ask', async () => {
  const chatId = 'dn-yes';
  await sendText('di pumasok yung deposit ko', chatId, chatId + '-e1');
  await sendText('juandelacruz', chatId, chatId + '-e2');
  expect(await last(chatId)).not.toMatch(/(ibigay|share|provide)[^.?!]{0,40}username/i); // taken the first time
  await sendImage(chatId, chatId + '-e3', '', 'http://example.test/receipt.png');
  // The exact state #81016 was in at its "Yes" (prod metrics 2026-10-27
  // 12:14): the receipt read-back waiting for YES / NO while the chat still
  // showed the deposit username ask as open (identity awaiting_id).
  expect(await last(chatId)).toMatch(/correct\?|tama po ba/i);
  await (await db()).query(
    `UPDATE conversations SET identity_status = 'awaiting_id', pending_kyc_intent = 'deposit_not_credited', identity_status_at = now(), pending_username_receipt = NULL
      WHERE livechat_chat_id = $1`, [chatId]);
  const before = (await botTexts(chatId)).length;
  await sendText('Yes', chatId, chatId + '-e4');
  const after = (await botTexts(chatId)).slice(before).join('\n');
  // Any "we'll wait for …" here means the YES was swallowed by the "Ok po" ack.
  expect(after).not.toMatch(/We'll wait for you to provide|Hihintayin po namin/i);
  expect(after).not.toMatch(/(ibigay|share|provide|send)[^.?!]{0,40}username/i);
  expect(after.length).toBeGreaterThan(0);
}, 40_000);

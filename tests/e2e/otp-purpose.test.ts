import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test'; // → mock LLM (mock vision always returns a GCash-receipt-shaped description) + mock BO
process.env.PORT = '3092';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'otp-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4092/v3.6';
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
  mock = await startMockLiveChat(4092);
  server = await buildServer();
  await server.listen({ port: 3092, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function sendText(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3092/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'otp-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } },
    }),
  });
  await flushQueue();
}

async function sendImage(chatId: string, eventId: string, text = '', url = 'http://example.test/receipt.png'): Promise<void> {
  await fetch('http://127.0.0.1:3092/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'otp-secret', action: 'incoming_event', organization_id: 'o',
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

// OTP not received (owner 2026-10-28: #63700, #80936, #81064, #81263,
// #81050, #80952 — all went straight to "full name + phone", or got the How to
// Reset image; #83807: an unclear "Yes please" did the same after the fix).
// The purpose is asked first; login / registration → a screenshot of the OTP
// request; the name + phone ask never comes before the purpose is known.
const FULL_NAME = /full name|buong pangalan/i;
const PURPOSE = /logging in to your existing account or for registering|pag-login sa inyong existing account o para sa pagrerehistro/i;

test('OTP: "I did not receive my OTP." → purpose first; "Yes please" → asked again; "for login" → screenshot of the OTP request', async () => {
  const chatId = 'otp-1';
  await sendText('I did not receive my OTP.', chatId, chatId + '-e1');
  expect(await last(chatId)).toMatch(PURPOSE);
  await sendText('Yes please', chatId, chatId + '-e2');
  expect(await last(chatId)).toMatch(/Just to make sure I help you the right way/i);
  expect(await last(chatId)).not.toMatch(FULL_NAME);
  await sendText('for login', chatId, chatId + '-e3');
  expect(await last(chatId)).toMatch(/screenshot while you're requesting the OTP/i);
  expect((await botTexts(chatId)).join('\n')).not.toMatch(FULL_NAME);
}, 40_000);

test('OTP: Tagalog "Bakit Hindi ako Maka tanggap nang OTP po?" → purpose first, never full name', async () => {
  const chatId = 'otp-2';
  await sendText('Bakit Hindi ako Maka tanggap nang OTP po?', chatId, chatId + '-e1');
  expect(await last(chatId)).toMatch(PURPOSE);
  await sendText('pang login po', chatId, chatId + '-e2');
  expect(await last(chatId)).toMatch(/screenshot habang nagre-request kayo ng OTP/i);
  expect((await botTexts(chatId)).join('\n')).not.toMatch(FULL_NAME);
}, 40_000);

test('OTP: "Tagal ko ma receive Yung code" → the OTP purpose ask (not "which code?"); registering → registration screenshot ask', async () => {
  const chatId = 'otp-3';
  await sendText('Tagal ko ma receive Yung code', chatId, chatId + '-e1');
  expect(await last(chatId)).toMatch(PURPOSE);
  expect(await last(chatId)).not.toMatch(/Secret Code/i);
  await sendText('Wala pa akong acc nag reregister paylang ako', chatId, chatId + '-e2');
  expect(await last(chatId)).toMatch(/registration screen/i);
  expect((await botTexts(chatId)).join('\n')).not.toMatch(FULL_NAME);
}, 40_000);

test('#85451 "i didn\'t receive a code for register a new number" → the registration screenshot ask at once; a phone number next never gets "login or registration?"; the screenshot → the registration thank-you', async () => {
  const chatId = 'otp-85451';
  await sendText("i didn't receive a code for register a new number", chatId, chatId + '-e1');
  expect(await last(chatId)).toMatch(/not receiving the OTP for registration/i);
  expect(await last(chatId)).not.toMatch(/phone number you're registering with|logging in to your existing account or for registering/i);
  await sendText('09241619839', chatId, chatId + '-e2');
  expect((await botTexts(chatId)).join('\n')).not.toMatch(/logging in to your existing account or for registering/i);
  expect(await last(chatId)).toMatch(/we still need a screenshot of the registration screen/i);
  await sendImage(chatId, chatId + '-e3', '', 'http://example.test/lobby.png');
  // Owner 2026-10-30 (#88481): the screenshot → thanks + Full Name / Phone / Telco; the details → a teammate.
  expect(await last(chatId)).toMatch(/^Thank you for the attachment you have provided[\s\S]*Full Name:[\s\S]*Phone Number:[\s\S]*Telco Provider/);
  await sendText('Juan Dela Cruz, 09241619839, Globe', chatId, chatId + '-e4');
  expect(await last(chatId)).toMatch(/Thank you for the details!.*teammate/);
}, 60_000);

test('#88481 "No code received. New member" → the registration screenshot ask (never "login or registration?"); the screenshot → Full Name / Phone / Telco', async () => {
  const chatId = 'otp-88481';
  await sendText('No code received. New member', chatId, chatId + '-e1');
  expect(await last(chatId)).toMatch(/not receiving the OTP for registration/i);
  expect((await botTexts(chatId)).join('\n')).not.toMatch(PURPOSE);
  await sendImage(chatId, chatId + '-e2', '', 'http://example.test/lobby.png');
  expect(await last(chatId)).toMatch(/Full Name:[\s\S]*Telco Provider/);
  expect((await botTexts(chatId)).join('\n')).not.toMatch(/don't see a receipt|how I can help you regarding the picture/);
}, 60_000);

test('#88481 a screenshot sent right after "login or registration?" → Full Name / Phone / Telco, not "I don\'t see a receipt"', async () => {
  const chatId = 'otp-88481b';
  await sendText('I did not receive my OTP.', chatId, chatId + '-e1');
  expect(await last(chatId)).toMatch(PURPOSE);
  await sendImage(chatId, chatId + '-e2', '', 'http://example.test/lobby.png');
  expect(await last(chatId)).toMatch(/Full Name:[\s\S]*Telco Provider/);
}, 60_000);

test('#86245 "which code?" → "Yong hinihingi para maka passok sa link" → the owner\'s OTP question, never the Secret Code answer; "Para sa pag log in po" → the login screenshot ask', async () => {
  const chatId = 'otp-86245';
  await sendText('Bakit hundi nag send nang code?', chatId, chatId + '-e1');
  expect(await last(chatId)).toMatch(/aling code ang tinutukoy ninyo/);
  await sendText('Yong hinihingi para maka passok sa link', chatId, chatId + '-e2');
  expect(await last(chatId)).toBe('Maaari ko po bang makumpirma kung ang tinutukoy ninyo ay OTP para mag-log in sa inyong existing account o para mag-register ng bagong account?');
  expect((await botTexts(chatId)).join('\n')).not.toMatch(/kaibigan|Redeem Free Code/i);
  await sendText('Para sa pag log in po', chatId, chatId + '-e3');
  expect(await last(chatId)).toMatch(/OTP para sa pag-login/);
}, 60_000);

test('an answer to "which code?" we cannot read → the OTP question, not a guess', async () => {
  const chatId = 'otp-86245b';
  await sendText('Bakit hundi nag send nang code?', chatId, chatId + '-e1');
  await sendText('yung kanina po', chatId, chatId + '-e2');
  expect(await last(chatId)).toMatch(/makumpirma kung ang tinutukoy ninyo ay OTP/);
}, 60_000);

test('#86245 (staging path) "login or registration?" → "Yong hinihingi para maka passok sa link" → the login screenshot ask, not "which link?"', async () => {
  const chatId = 'otp-86245c';
  await sendText('I did not receive my OTP.', chatId, chatId + '-e1');
  expect(await last(chatId)).toMatch(/logging in to your existing account or for registering/i);
  await sendText('Yong hinihingi para maka passok sa link', chatId, chatId + '-e2');
  expect(await last(chatId)).toMatch(/OTP para sa pag-login|OTP for logging in/i);
}, 60_000);

test('TKT-0493 #81629 "Sa pag register po", then "no code comes" without a screenshot → the registration screenshot asked once more, then a teammate; never the registered name + phone check', async () => {
  const chatId = 'otp-81629';
  await sendText('Yong code lang mam d nag nag bibigay', chatId, chatId + '-e1');
  await sendText('Sa pag register po', chatId, chatId + '-e2');
  expect(await last(chatId)).toMatch(/OTP para sa pag-register|OTP for registration/i);
  await sendText('Naka ilang send na Po ako na ubos lang Ang uras pero wla code na dumadating', chatId, chatId + '-e3');
  expect(await last(chatId)).toMatch(/screenshot ng registration screen|screenshot of the registration screen/i);
  await sendText('Wala pa rin pong code na dumadating kahit ilang beses na ako nag send', chatId, chatId + '-e4');
  expect(await last(chatId)).toMatch(/hindi pa rin dumarating ang OTP sa pag-register|registration OTP still isn't coming through/i);
  expect((await botTexts(chatId)).join('\n')).not.toMatch(FULL_NAME);
  const h = (await (await db()).query<{ reason: string }>(
    `SELECT reason FROM handoff_audit WHERE conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1)`, [chatId])).rows.map((r) => r.reason);
  expect(h).toContain('otp-register-not-received');
}, 60_000);

test('TKT-0496 #90583 "new acc" answers "login or registration?" → the registration flow; a full name next is never looked up as a username, and no login steps', async () => {
  const chatId = 'otp-90583';
  await sendText('I did not receive my OTP.', chatId, chatId + '-e1');
  expect(await last(chatId)).toMatch(PURPOSE);
  await sendText('yes', chatId, chatId + '-e2');
  expect(await last(chatId)).toMatch(/Just to make sure I help you the right way/i);
  await sendText('new acc', chatId, chatId + '-e3');
  expect(await last(chatId)).toMatch(/not receiving the OTP for registration/i);
  await sendText('Daniela Punzalan', chatId, chatId + '-e4');
  expect(await last(chatId)).toMatch(/we still need a screenshot of the registration screen/i);
  const all = (await botTexts(chatId)).join('\n');
  expect(all).not.toMatch(FULL_NAME);
  expect(all).not.toMatch(/can.t find an account with this username|log in to your account using your phone number/i);
}, 60_000);

// ReqAI TKT-1006 / #145306 (WINMAYA): the login screen (phone + empty "Enter
// Code") sent in answer to the login-OTP screenshot ask got "I can see the
// username … trouble logging in?", then "Yes" → another screenshot ask.
test('TKT-1006 #145306 the login screen answering the login-OTP screenshot ask → the Login OTP details ask, not the login-screen question', async () => {
  const chatId = 'otp-145306';
  await sendText('Otp code', chatId, chatId + '-e1');
  expect(await last(chatId)).toMatch(PURPOSE);
  await sendText('Para sa existing acc', chatId, chatId + '-e2');
  expect(await last(chatId)).toMatch(/OTP para sa pag-login|screenshot/);
  await sendImage(chatId, chatId + '-e3', '', 'http://example.test/login-otp-screen.png');
  const r = await last(chatId);
  expect(r).toMatch(/Full Name|Buong Pangalan/);
  expect(r).toMatch(/Telco/);
  expect(r).not.toMatch(/Nahihirapan po ba kayong mag-log in|trouble logging in/);
}, 60_000);

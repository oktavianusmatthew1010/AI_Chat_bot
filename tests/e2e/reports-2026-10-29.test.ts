// Owner reports 2026-10-29: #87666 (BAYPH, the PayMaya receipt guide for a
// GCash screen), #87700 (YESPH, "Why deposit is try again" → username ask),
// #86649 (BIGPH, "bakit wala yung sinend ko 100" → OTP "which code?").
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test'; // → mock LLM + mock BO
process.env.PORT = '3098';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'r29-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4098/v3.6';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory — '' not delete (see reports-2026-10-28.test.ts)

const { startMockLiveChat } = await import('../../scripts/simulate-livechat-server.js');
const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { flushQueue } = await import('../../src/queue/index.js');
const { extractReceiptDetails } = await import('../../src/pipeline/stages/receipt.js');
const { receiptWallet, receiptGuideIntro, CANT_DEPOSIT_SCREENSHOT_ASK } = await import('../../src/pipeline/stages/deposit-check.js');
const { MONEY_KIND_ASK } = await import('../../src/pipeline/stages/conversation.js');

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  await (await db()).query("INSERT INTO companies (market_id, name) SELECT id, 'YesPH' FROM markets WHERE code = 'PH' ON CONFLICT DO NOTHING");
  mock = await startMockLiveChat(4098);
  server = await buildServer();
  await server.listen({ port: 3098, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function widget(sessionId: string, text: string): Promise<{ reply: string }> {
  const res = await fetch('http://127.0.0.1:3098/chatbot/simulate', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ market: 'PH', company: 'YesPH', sessionId, text, locked: true }),
  });
  return ((await res.json()) as { result: { reply: string } }).result;
}

test('#87700 "Why deposit is try again" → a screenshot of the issue, not the username', async () => {
  const r = (await widget('r29-87700', 'Why deposit is try again')).reply;
  expect(r).toBe(CANT_DEPOSIT_SCREENSHOT_ASK.en);
  expect(r).not.toMatch(/username/i);
}, 60_000);

test('#86649 "bakit wala yung sinend ko 100" → deposit or withdrawal?, never OTP; "deposit" → the deposit check (username)', async () => {
  const r1 = (await widget('r29-86649', 'bakit wala yung sinend ko 100')).reply;
  expect(r1).toBe(MONEY_KIND_ASK.tl);
  expect(r1).not.toMatch(/\bOTP\b|code/i);
  const r2 = (await widget('r29-86649', 'deposit po')).reply;
  expect(r2).toMatch(/username/i);
}, 60_000);

test('#87666 a GCash Transaction History screen the reader called "PayMaya/PayMongo" → the GCash guide', async () => {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const cid = (await conn.query<{ id: number }>("INSERT INTO conversations (market_id, livechat_chat_id) VALUES ($1, 'r29-87666') RETURNING id", [mid])).rows[0]!.id;
  const desc = 'This is a payment app transaction history screen, showing several transfers on “Yesterday” with app activity like “Pay via Scanned QR” and “Cashin from PayMongo.” Amounts shown are -500.00 and +1,000.00, with the app identified as PayMaya/PayMongo context; no recipient name, reference number, or phone number is shown.';
  const d = await extractReceiptDetails(cid, desc);
  expect(d.method).toBe('GCash');
  const w = receiptWallet(d.method, '', { historyScreen: true });
  expect(w).toBe('GCASH');
  expect(receiptGuideIntro('wrong_screen', 'en', w)).toMatch(/GCash Inbox/);
  expect(receiptGuideIntro('wrong_screen', 'en', w)).not.toMatch(/PayMaya/);
}, 60_000);

async function sendLc(chatId: string, eventId: string, ev: Record<string, unknown>): Promise<void> {
  await fetch('http://127.0.0.1:3098/livechat/webhook/PH', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ webhook_id: 'wh', secret_key: 'r29-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, author_id: 'c@x', created_at: new Date().toISOString(), visibility: 'all', ...ev } } }),
  });
  await flushQueue();
}
const sayLc = (chatId: string, id: string, text: string) => sendLc(chatId, id, { type: 'message', text });
const imageLc = (chatId: string, id: string, url: string) => sendLc(chatId, id, { type: 'file', url, content_type: 'image/png', name: 'shot.png', text: '' });
async function bots(chatId: string): Promise<string[]> {
  return (await (await db()).query<{ text: string }>(
    "SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id", [chatId])).rows.map((r) => r.text);
}

test('#82358 a login screenshot with the username typed in → thanked, saved; the deposit question that follows is looked up, not asked for again', async () => {
  await imageLc('r29-82358', 'r29-82358-1', 'http://example.test/login-screen.png');
  const b1 = await bots('r29-82358');
  // TKT-0444 (2026-10-30): a login screen on its own asks about a login problem, naming the username read.
  expect(b1.at(-1)).toMatch(/(trouble logging in|Nahihirapan po ba kayong mag-log in)/);
  expect(b1.at(-1)).toMatch(/09753719586/);
  await sayLc('r29-82358', 'r29-82358-2', 'Bakit nawala ang deposit ko');
  const after = (await bots('r29-82358')).slice(b1.length).join('\n');
  // The username from the screenshot is looked up (the test BO doesn't have it → "can't find"),
  // never the opening "may I have your username first?" ask.
  expect(after).not.toMatch(/username (muna|first)/i);
  expect(after).toMatch(/Hindi ko po mahanap|can.t find/i);
  const u = (await (await db()).query<{ u: string | null }>("SELECT stated_username u FROM conversations WHERE livechat_chat_id='r29-82358'")).rows[0]?.u;
  expect(u).toBe('09753719586');
}, 60_000);

test('#82344 an email shown on My profile is the username — read as the email, never the word "email"', async () => {
  await sayLc('r29-82344', 'r29-82344-1', 'I made a deposit but it has not been credited to my account.');
  await imageLc('r29-82344', 'r29-82344-2', 'http://example.test/profile-email.png');
  const all = (await bots('r29-82344')).join('\n');
  expect(all).toMatch(/renecabuenas3@gmail\.com/);
  expect(all).not.toMatch(/username email\b/);
}, 60_000);

import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3026';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'complaint-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4050/v3.6';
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
  // Seed the real Codary "COMPLAINT PROBING" template content (production
  // has it; this test's fresh pglite instance starts empty) — same
  // heading/category shape resolveComplaintProbing queries for.
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  await conn.query(
    `INSERT INTO sop_chunks (market_id, intent, lang, company, heading, chunk_text, embedding, source_file, category)
     VALUES
       ($1, NULL, 'en', NULL, 'COMPLAINT PROBING — COMPLAINT PROBING — ENG', 'May I kindly ask you to share with me the difficulties you are currently experiencing?', '[]', 'codary:complaint-probing', 'template'),
       ($1, NULL, 'tl', NULL, 'COMPLAINT PROBING — COMPLAINT PROBING — TAG', 'Maaari ko bang hilingin sa iyo na ibahagi sa akin ang mga paghihirap na kasalukuyang nararanasan mo?', '[]', 'codary:complaint-probing', 'template')`,
    [marketId],
  );
  mock = await startMockLiveChat(4050);
  server = await buildServer();
  await server.listen({ port: 3026, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function sendText(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3026/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'complaint-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } },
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
async function botTurnCount(chatId: string): Promise<number> {
  const conn = await db();
  return (await conn.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1)`,
    [chatId],
  )).rows[0]?.c ?? 0;
}

// Regression for an owner report: "the AI should consistently recognize
// dissatisfaction/complaints and continue using the approved complaint
// templates from Codary where applicable" — Codary already has a
// "COMPLAINT PROBING" template ("may I kindly ask you to share the
// difficulties you are currently experiencing?"), but nothing routed to it:
// there was no dedicated complaint intent at all, only an anchoring-only
// signal used for retrieval-query purposes.
test('a vague complaint with no specific issue gets the approved Codary complaint-probing template', async () => {
  const chatId = 'complaint-1';
  await sendText('This is unacceptable service!', chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).toMatch(/frustrating experience/i);
  expect(await botTurnCount(chatId)).toBe(1);
});

// Owner request 2026-10-03: "fuckgame" got the cold Codary probe; English
// now gets the owner's exact wording.
test('"fuckgame" gets the owner-worded English complaint probe', async () => {
  const { COMPLAINT_PROBE_REPLY_EN } = await import('../../src/pipeline/stages/gate.js');
  const chatId = 'complaint-profanity-1';
  await sendText('fuckgame', chatId, chatId + '-e1');
  expect(await lastBotText(chatId)).toBe(COMPLAINT_PROBE_REPLY_EN);
});

test('the Tagalog complaint-probing template is used for a Tagalog complaint', async () => {
  const chatId = 'complaint-2';
  await sendText('walang kwenta ang service niyo', chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).toMatch(/paghihirap na kasalukuyang nararanasan/i);
});

// A message that names a SPECIFIC issue alongside complaint-shaped language
// still routes to that issue's own handling, not the generic probe.
test('a complaint naming a specific issue is not swept into the generic probe', async () => {
  const chatId = 'complaint-3';
  await sendText('unacceptable, my deposit is not credited', chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).not.toMatch(/frustrating experience/i);
});

// Conversation #12522 (2026-09-26): loss venting was classified 'complaint'
// and got the generic probe ("i lose", "i keep lose money") or, mid-chat, an
// ambiguous-reference clarifying question ("i lose alot"), never the
// owner-approved loss reply. A loss vent must win over both.
test('"i lose" gets the owner-approved loss reply, not the complaint probe', async () => {
  const { LOSS_COMPLAINT_REPLY_EN } = await import('../../src/pipeline/stages/gate.js');
  const chatId = 'complaint-loss-1';
  await sendText('i lose', chatId, chatId + '-e1');
  expect(await lastBotText(chatId)).toBe(LOSS_COMPLAINT_REPLY_EN);
});

test('#12522 replay: probe once, then "i lose alot" gets the loss reply (no clarify, no second probe)', async () => {
  const { LOSS_COMPLAINT_REPLY_EN } = await import('../../src/pipeline/stages/gate.js');
  const chatId = 'complaint-loss-2';
  await sendText('your website no good', chatId, chatId + '-e1');
  expect(await lastBotText(chatId)).toMatch(/frustrating experience/i);
  await sendText('i lose alot', chatId, chatId + '-e2');
  expect(await lastBotText(chatId)).toBe(LOSS_COMPLAINT_REPLY_EN);
  await sendText('i keep lose money', chatId, chatId + '-e3');
  expect(await lastBotText(chatId)).not.toMatch(/frustrating experience/i);
});

// Conversation #12540: the bot offered "(1) … (2) … (3) …" inline, the customer
// replied "1", and got the generic probe — the option pick was never
// resolved. Now the list is sent one option per line, and "1" is treated as
// if the customer had typed option 1 (RTP question → the RTP answer).
test('#12540: a bare "1" after a numbered options list answers option 1, not the probe', async () => {
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  await conn.query(
    `INSERT INTO sop_chunks (market_id, intent, lang, company, heading, chunk_text, embedding, source_file, category)
     VALUES ($1, NULL, 'en', NULL, 'OUR GAMES — RTP — ENG', 'Each game on our site has its own Return to Player (RTP) percentage or winning rate, and all games are random based on luck.', '[]', 'codary:our-games', 'template')`,
    [marketId],
  );
  const chatId = 'complaint-options-1';
  await sendText('your website no good', chatId, chatId + '-e1');
  const convId = (await conn.query<{ id: number }>('SELECT id FROM conversations WHERE livechat_chat_id=$1', [chatId])).rows[0]!.id;
  const { formatInlineOptions } = await import('../../src/pipeline/stages/gate.js');
  await conn.query(
    `INSERT INTO messages (conversation_id, livechat_event_id, role, text, auto_sent) VALUES ($1, $2, 'bot', $3, true)`,
    [convId, chatId + '-options', formatInlineOptions('Do you want help with (1) understanding why you keep losing (RTP/randomness), (2) finding a specific game to try, or (3) something else like reversing/withdrawing funds?')],
  );
  await sendText('1', chatId, chatId + '-e2');
  // Every bot message after "1" (the one-time human-shortcut card may follow the answer).
  const reply = (await conn.query<{ text: string }>(
    `SELECT text FROM messages WHERE conversation_id=$1 AND role='bot'
        AND id > (SELECT id FROM messages WHERE conversation_id=$1 AND role='customer' AND text='1') ORDER BY id`,
    [convId],
  )).rows.map((r) => r.text).join('\n');
  expect(reply).not.toMatch(/frustrating experience/i);
  expect(reply).toMatch(/Return to Player \(RTP\)/);
  const route = (await conn.query<{ route: string }>(
    `SELECT value->>'route' AS route FROM metrics_events WHERE kind='pipeline.template_reply' ORDER BY id DESC LIMIT 1`,
  )).rows[0]?.route;
  expect(route).toBe('winrate_rtp'); // the deterministic RTP answer, reached via the picked option's text
});

// Live sandbox 2026-09-26: with an options list mentioning RTP in option 1,
// picking "3" still got the RTP answer (winFollowUpContinues read the bare
// "3" as "tell me more about winning"). A pick is judged on its own option.
test('#12540: picking "3" (withdrawing funds) gets neither the probe nor the RTP answer', async () => {
  const conn = await db();
  const chatId = 'complaint-options-3';
  await sendText('your website no good', chatId, chatId + '-e1');
  const convId = (await conn.query<{ id: number }>('SELECT id FROM conversations WHERE livechat_chat_id=$1', [chatId])).rows[0]!.id;
  await conn.query(
    `INSERT INTO messages (conversation_id, livechat_event_id, role, text, auto_sent) VALUES ($1, $2, 'bot', $3, true)`,
    [convId, chatId + '-options', 'Do you want help with:\n1. understanding why you keep losing (RTP/randomness)\n2. finding a specific game to try\n3. something else like reversing/withdrawing funds'],
  );
  await sendText('3', chatId, chatId + '-e2');
  const reply = (await conn.query<{ text: string }>(
    `SELECT text FROM messages WHERE conversation_id=$1 AND role='bot'
        AND id > (SELECT id FROM messages WHERE conversation_id=$1 AND role='customer' AND text='3') ORDER BY id`,
    [convId],
  )).rows.map((r) => r.text).join('\n');
  expect(reply).not.toMatch(/frustrating experience/i);
  expect(reply).not.toMatch(/Return to Player/);
});

// 2026-09-26: "re you scam" (labelled 'complaint' by the live model) got the
// generic probe. It must get the owner-approved ABOUT WEBSITE — LEGIT answer.
test('"re you scam" gets the approved legitimacy answer, not the probe', async () => {
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const LEGIT_EN = 'Certainly 😊 Our website is fully licensed and operates under strict security standards. All transactions and member information are protected, ensuring a safe and reliable gaming experience.\n\nWith this, we can assure you that our site is a legitimate and trustworthy platform.';
  await conn.query(
    `INSERT INTO sop_chunks (market_id, intent, lang, company, heading, chunk_text, embedding, source_file, category)
     VALUES ($1, NULL, 'en', NULL, 'ABOUT WEBSITE — LEGIT — ENG', $2, '[]', 'codary:about-website', 'template')`,
    [marketId, LEGIT_EN],
  );
  const chatId = 'complaint-legit-1';
  await sendText('re you scam', chatId, chatId + '-e1');
  // A scam accusation reads as upset (mock: 'critical'), so empathy-first
  // (2026-10-12) puts one acknowledgement sentence in FRONT of the approved
  // answer — the answer itself is still delivered word for word.
  const scamReply = (await lastBotText(chatId)) ?? '';
  expect(scamReply.endsWith(LEGIT_EN)).toBe(true);
  expect(scamReply).not.toBe(LEGIT_EN);
  // Owner decision 2026-09-26 (product-overview §10 #16): a licence question
  // gets the same approved answer, word for word.
  const chatL = 'complaint-legit-licensed-1';
  await sendText('is fully licensed', chatL, chatL + '-e1');
  expect(await lastBotText(chatL)).toBe(LEGIT_EN);
});

// Live 2026-09-26: "this game is rigged" (labelled 'complaint') got the probe
// instead of the RTP answer.
test('"this game is rigged" is not answered with the complaint probe', async () => {
  const chatId = 'complaint-rigged-1';
  await sendText('unacceptable, this game is rigged', chatId, chatId + '-e1');
  expect(await lastBotText(chatId)).not.toMatch(/frustrating experience/i);
});

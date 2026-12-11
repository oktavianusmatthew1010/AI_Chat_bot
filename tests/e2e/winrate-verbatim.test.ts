import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3027';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'winrate-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4051/v3.6';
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

const RTP_EN = 'Each game on our site has its own Return to Player (RTP) percentage or winning rate, and all games are random based on luck. This means the outcome of every game depends on chance and cannot be predicted.\n\nTherefore, there is no guaranteed win on every spin or round. However, I can recommend some of the most popular and frequently winning games among our members.\n\nIn the meantime, may I know which game you would like to try? Slot, Live, Fishing, Arcade or Sports?';
const RTP_TL = 'Ang bawat laro po sa aming site ay may kanya-kanyang Return to Player (RTP) percentage o winning rate, at lahat po ng laro ay random based on luck. Ibig sabihin, ang resulta ng bawat laro ay nakadepende sa swerte at hindi po maaaring mahulaan.\n\nDahil dito, wala pong kasiguraduhan ng panalo sa bawat spin o round. Gayunpaman, maaari po akong magrekomenda ng ilan sa mga pinakapopular at madalas manalong laro ng aming mga miyembro.\n\nSa ngayon, maaari ko po bang malaman kung aling laro ang nais n’yong subukan — Slot, Live, Fishing, o Arcade?';

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  // Seed the real Codary "OUR GAMES — RTP" template content (production has
  // it; this test's fresh pglite instance starts empty).
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  await conn.query(
    `INSERT INTO sop_chunks (market_id, intent, lang, company, heading, chunk_text, embedding, source_file, category)
     VALUES
       ($1, NULL, 'en', NULL, 'OUR GAMES — RTP — ENG', $2, '[]', 'codary:our-games', 'template'),
       ($1, NULL, 'tl', NULL, 'OUR GAMES — RTP — TAG', $3, '[]', 'codary:our-games', 'template')`,
    [marketId, RTP_EN, RTP_TL],
  );
  mock = await startMockLiveChat(4051);
  server = await buildServer();
  await server.listen({ port: 3027, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function sendText(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3027/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'winrate-secret', action: 'incoming_event', organization_id: 'o',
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

// Owner-specified exact wording (2026-09-21): "how to win money"-style
// questions must get this EXACT approved RTP/luck disclaimer, not an
// LLM paraphrase of it. The content already existed in Codary
// (codary:our-games, "OUR GAMES — RTP") but was only ever fed to
// generate() as context, which is free to reword it.
test('a "how to win money" question gets the exact approved RTP answer verbatim, in English', async () => {
  const chatId = 'winrate-1';
  await sendText('how can I win money here', chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).toBe(RTP_EN);
});

test('the exact Tagalog version is delivered for a Tagalog "how to win" question', async () => {
  const chatId = 'winrate-2';
  await sendText('paano ako manalo dito', chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).toBe(RTP_TL);
});

// Owner-specified wording (2026-09-22): a bare "win back my money" (no "how
// can/do/could/would" prefix) and "how to win back" (no can/do/could/would
// right after "how") previously matched NO alternative in HOW_TO_WIN_RE and
// fell through to plain vector ranking instead of this same RTP/luck answer.
test('a bare "win back my money" question gets the exact approved RTP answer verbatim', async () => {
  const chatId = 'winrate-3';
  await sendText('i want to win back my money', chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).toBe(RTP_EN);
});

test('"how to win back" (no can/do/could/would) gets the exact approved RTP answer verbatim', async () => {
  const chatId = 'winrate-4';
  await sendText('how to win back', chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).toBe(RTP_EN);
});

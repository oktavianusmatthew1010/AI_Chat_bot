import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3030';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'daily-free-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4054/v3.6';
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

const DAILY_FREE_EN = 'Daily Free is one of our exciting promotions where you can enjoy a free bonus of up to PHP 888 every day, with no Deposit and no Turnover requirement. The promotion follows a 7-day login and claim cycle, where members who continuously participate may enjoy multiplier rewards on specific days. In addition, your Daily Free bonus balance can be used to play any available games on our site.';
const RTP_EN = 'Each game on our site has its own Return to Player (RTP) percentage or winning rate, and all games are random based on luck. This means the outcome of every game depends on chance and cannot be predicted.\n\nTherefore, there is no guaranteed win on every spin or round. However, I can recommend some of the most popular and frequently winning games among our members.\n\nIn the meantime, may I know which game you would like to try? Slot, Live, Fishing, Arcade or Sports?';

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  const { upsertChunks } = await import('../../src/retrieval/pgvector.js');
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  // The real owner "fix:" correction (sop_chunks id 14771 in production) —
  // exact text already approved, this test just reproduces it locally.
  // embedText anchors the mock embedding to how customers actually ask
  // ("daily free" bare) rather than to the long answer body, same technique
  // as tests/e2e/knowledge.test.ts's dedup test.
  await upsertChunks(marketId, [
    { intent: null, lang: 'en', heading: 'What is the Daily Free promotion?', text: DAILY_FREE_EN, embedText: 'daily free', sourceFile: 'fix: What is the Daily Free promotion?', category: 'sop' },
    // The RTP disclaimer content — seeded so a still-buggy pipeline would
    // have something to WRONGLY hijack "daily free" into (regression-proof:
    // without this, the bug's absence could just mean rescueWinRateChunks
    // found nothing).
    { intent: null, lang: 'en', heading: 'OUR GAMES — RTP — ENG', text: RTP_EN, embedText: 'how can i win, chance of winning, win rate', sourceFile: 'codary:our-games', category: 'template' },
  ]);
  await conn.query(
    `INSERT INTO knowledge_media (market_id, source_file, heading, ord, mime, data_b64, send_enabled, company)
     VALUES ($1, 'codary:daily-free-meaning', 'DAILY FREE MEANING — HOW TO CLAIM DAILY FREE — ENG', 1, 'image/png', $2, true, 'Winmaya')`,
    [marketId, Buffer.from('fake-png-bytes').toString('base64')],
  );
  mock = await startMockLiveChat(4054);
  server = await buildServer();
  await server.listen({ port: 3030, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function sendText(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3030/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'daily-free-secret', action: 'incoming_event', organization_id: 'o',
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
async function lastMetric(): Promise<{ kind: string; value: Record<string, unknown> } | null> {
  const conn = await db();
  const r = await conn.query<{ kind: string; value: Record<string, unknown> }>(
    `SELECT kind, value FROM metrics_events WHERE kind='pipeline.template_reply' ORDER BY id DESC LIMIT 1`,
  );
  return r.rows[0] ?? null;
}

// Seeds a prior bot turn with loss/budget-toned language (matches
// LOSS_REASSURANCE_RE) — the exact precondition that let a short "daily
// free" message get mistaken for a win-rate follow-up continuation.
async function seedLossReassuranceReply(chatId: string): Promise<void> {
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const convId = (await conn.query<{ id: number }>(
    `INSERT INTO conversations (market_id, livechat_chat_id, livechat_thread_id) VALUES ($1,$2,$3) RETURNING id`,
    [marketId, chatId, chatId + '-t'],
  )).rows[0]!.id;
  await conn.query(
    `INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via)
     VALUES ($1, $2, 'customer', 'i keep losing, give me my money back', 'livechat'),
            ($1, $3, 'bot', 'I understand losing can be frustrating — please remember to set a budget and take breaks.', 'livechat')`,
    [convId, chatId + '-seed-c', chatId + '-seed-b'],
  );
}

test('a bare "daily free" mention right after a loss-toned reply gets the real Daily Free answer, not the RTP disclaimer', async () => {
  const chatId = 'dailyfree-1';
  await seedLossReassuranceReply(chatId);
  await sendText('daily free', chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).toBe(DAILY_FREE_EN);
  // Confirms delivery went through the owner-fix branch that carries the
  // Daily Free screenshot bypass (index.ts ~1676), not some other path that
  // happens to produce the same text.
  const metric = await lastMetric();
  expect(metric?.value).toMatchObject({ source: 'fix: What is the Daily Free promotion?', route: 'owner_training' });
});

test('a bare "daily free" mention with no prior context also gets the real answer', async () => {
  const chatId = 'dailyfree-2';
  await sendText('daily free', chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).toBe(DAILY_FREE_EN);
});

// Root-cause regression guard: the ORIGINAL "so how"-style rescue (L-093,
// 2026-09-14) must still work — only messages that name a specific promo are
// excluded from the win-rate follow-up rescue.
test('a genuine contentless continuation ("so how") after a loss-toned reply still gets the RTP disclaimer', async () => {
  const chatId = 'dailyfree-3';
  await seedLossReassuranceReply(chatId);
  await sendText('so how', chatId, chatId + '-e1');
  const reply = await lastBotText(chatId);
  expect(reply).toBe(RTP_EN);
});

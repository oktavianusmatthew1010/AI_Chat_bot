import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4093/v3.6';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory (must be '' — see complaint-probing.test.ts)

const { startMockLiveChat } = await import('../../scripts/simulate-livechat-server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { runHumanIdleResume } = await import('../../src/pipeline/index.js');
const { runClosedResume } = await import('../../src/admin/traffic.js');

let marketId: number;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;
beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  marketId = (await (await db()).query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  mock = await startMockLiveChat(4093);
});
afterAll(async () => { await mock.app.close(); await (await db()).close(); });

// A human-paused chat: messages are [role, minutes ago]; the pause (and its
// ai_paused_at stamp) is backdated by pausedAgo minutes.
async function seed(chatId: string, turns: Array<[string, number]>, pausedAgo: number, risk: string | null = null): Promise<number> {
  const conn = await db();
  const id = (await conn.query<{ id: number }>(
    `INSERT INTO conversations (market_id, livechat_chat_id, created_at) VALUES ($1, $2, NOW() - INTERVAL '3 hours') RETURNING id`, [marketId, chatId],
  )).rows[0]!.id;
  for (const [i, [role, ago]] of turns.entries()) {
    await conn.query(
      `INSERT INTO messages (conversation_id, livechat_event_id, role, text, created_at)
       VALUES ($1, $2, $3, 'x', NOW() - make_interval(mins => $4))`, [id, `${chatId}-${i}`, role, ago],
    );
  }
  await conn.query(`INSERT INTO handoff_audit (conversation_id, reason, risk_category, created_at) VALUES ($1, $2, $3, NOW() - make_interval(mins => $4))`,
    [id, risk ? `risk:${risk}` : 'customer-requested-human', risk, pausedAgo]);
  await conn.query('UPDATE conversations SET ai_paused = TRUE WHERE id = $1', [id]);
  await conn.query(`UPDATE conversations SET ai_paused_at = NOW() - make_interval(mins => $2) WHERE id = $1`, [id, pausedAgo]);
  return id;
}
const paused = async (id: number) => (await (await db()).query<{ ai_paused: boolean }>('SELECT ai_paused FROM conversations WHERE id=$1', [id])).rows[0]!.ai_paused;
const botTexts = async (id: number) => (await (await db()).query<{ text: string }>(`SELECT text FROM messages WHERE conversation_id=$1 AND role='bot'`, [id])).rows.map((r) => r.text);

test('a paused chat with no agent message for 30 min goes back to the bot; recent, risk and closed chats stay', async () => {
  const waiting = await seed('wait-cust', [['customer', 45]], 40);            // nobody ever answered
  const agentQuiet = await seed('agent-quiet', [['customer', 50], ['agent', 35], ['customer', 34]], 49);
  const agentRecent = await seed('agent-recent', [['customer', 50], ['agent', 10], ['customer', 9]], 49);
  const pausedRecent = await seed('paused-recent', [['customer', 50], ['agent', 45]], 5); // e.g. just reopened / taken over
  const risk = await seed('risk', [['customer', 90]], 90, 'regulator');
  const closed = await seed('closed', [['customer', 90]], 90);
  await (await db()).query("UPDATE conversations SET state='closed' WHERE id=$1", [closed]);

  expect(await runHumanIdleResume('PH', 0)).toBe(0); // 0 = off
  expect(await runHumanIdleResume('PH', 30)).toBe(2);
  expect(await paused(waiting)).toBe(false);
  expect(await paused(agentQuiet)).toBe(false);
  for (const id of [agentRecent, pausedRecent, risk, closed]) expect(await paused(id)).toBe(true);
  // The customer spoke last on both → told the AI is back.
  expect(await botTexts(waiting)).toEqual(["Sorry for the wait! I'm back to help — how can I assist you?"]);
  expect(await runHumanIdleResume('PH', 30)).toBe(0); // idempotent

  // Closed chats drop the pause (risk included); the handling agent is kept.
  expect(await runClosedResume('PH')).toBe(1);
  expect(await paused(closed)).toBe(false);
  expect(await paused(risk)).toBe(true); // still open → stays with a human
});

test('every write that pauses the AI restarts the idle clock (trigger)', async () => {
  const conn = await db();
  const id = await seed('stamp', [['customer', 60]], 60);
  await conn.query('UPDATE conversations SET ai_paused = TRUE WHERE id = $1', [id]); // e.g. an agent reply
  const at = (await conn.query<{ s: number }>('SELECT EXTRACT(EPOCH FROM NOW() - ai_paused_at) s FROM conversations WHERE id=$1', [id])).rows[0]!.s;
  expect(Number(at)).toBeLessThan(5);
  expect(await runHumanIdleResume('PH', 30)).toBe(0);
});

test('an agent answered, then nobody wrote for 5 min → the bot is back (silently); queued chats wait for the 30-min rule', async () => {
  const quiet = await seed('both-quiet', [['customer', 9], ['agent', 7], ['agent', 6]], 8);      // the screenshot case
  const custQuiet = await seed('cust-waits', [['customer', 12], ['agent', 10], ['customer', 6]], 11);
  const talking = await seed('talking', [['customer', 9], ['agent', 3]], 8);
  const queued = await seed('queued', [['customer', 9]], 8);                                    // no agent reply yet
  const risk = await seed('risk-quiet', [['customer', 9], ['agent', 7]], 8, 'chargeback');

  expect(await runHumanIdleResume('PH', 30, 0)).toBe(0);
  await runHumanIdleResume('PH', 30, 5); // (also resumes 'agent-recent' from the first test: answered, then 9 min of silence)
  expect(await paused(quiet)).toBe(false);
  expect(await paused(custQuiet)).toBe(false);
  for (const id of [talking, queued, risk]) expect(await paused(id)).toBe(true);
  expect(await botTexts(quiet)).toEqual([]);           // agent spoke last → nothing sent
  expect((await botTexts(custQuiet)).length).toBe(1);  // customer was left waiting → told the AI is back
});

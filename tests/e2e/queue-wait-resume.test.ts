import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4094/v3.6';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory (must be '' — see complaint-probing.test.ts)

const { startMockLiveChat } = await import('../../scripts/simulate-livechat-server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { runQueueWaitResume, QUEUE_OVERDUE_AI_TEXT } = await import('../../src/pipeline/index.js');

let marketId: number;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;
beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  marketId = (await (await db()).query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  mock = await startMockLiveChat(4094);
});
afterAll(async () => { await mock.app.close(); await (await db()).close(); });

// A chat handed to a human handoffAgo minutes ago; turns are [role, minutes ago].
async function seed(chatId: string, turns: Array<[string, number]>, handoffAgo: number, reason = 'customer-requested-human', risk: string | null = null): Promise<number> {
  const conn = await db();
  const id = (await conn.query<{ id: number }>(
    `INSERT INTO conversations (market_id, livechat_chat_id, created_at) VALUES ($1, $2, NOW() - INTERVAL '1 hour') RETURNING id`, [marketId, chatId],
  )).rows[0]!.id;
  for (const [i, [role, ago]] of turns.entries()) {
    await conn.query(
      `INSERT INTO messages (conversation_id, livechat_event_id, role, text, created_at)
       VALUES ($1, $2, $3, 'x', NOW() - make_interval(secs => $4::float8 * 60))`, [id, `${chatId}-${i}`, role, ago],
    );
  }
  await conn.query(`INSERT INTO handoff_audit (conversation_id, reason, risk_category, created_at) VALUES ($1, $2, $3, NOW() - make_interval(secs => $4::float8 * 60))`,
    [id, reason, risk, handoffAgo]);
  await conn.query('UPDATE conversations SET ai_paused = TRUE WHERE id = $1', [id]);
  return id;
}
const paused = async (id: number) => (await (await db()).query<{ ai_paused: boolean }>('SELECT ai_paused FROM conversations WHERE id=$1', [id])).rows[0]!.ai_paused;
const botTexts = async (id: number) => (await (await db()).query<{ text: string }>(`SELECT text FROM messages WHERE conversation_id=$1 AND role='bot'`, [id])).rows.map((r) => r.text);
const queueTexts = Object.values(QUEUE_OVERDUE_AI_TEXT);

test('a customer still waiting for the first agent reply after 2 min goes back to the AI, once', async () => {
  const overdue = await seed('q-overdue', [['customer', 3]], 2.9);
  const fresh = await seed('q-fresh', [['customer', 1]], 0.9);
  const answered = await seed('q-answered', [['customer', 10], ['agent', 5], ['customer', 4]], 9.5);
  const risk = await seed('q-risk', [['customer', 5]], 5, 'risk:regulator', 'regulator');
  const aiOff = await seed('q-aioff', [['customer', 5]], 5, 'ai-disabled');
  const takenOver = await seed('q-taken', [['customer', 5]], 5);
  await (await db()).query("UPDATE conversations SET taken_over_by='owner', taken_over_at=NOW() - INTERVAL '1 minute' WHERE id=$1", [takenOver]);

  expect(await runQueueWaitResume('PH', 0)).toBe(0); // 0 = off
  expect(await runQueueWaitResume('PH', 2)).toBe(1);
  expect(await paused(overdue)).toBe(false);
  const sent = await botTexts(overdue);
  expect(sent).toHaveLength(1);
  expect(queueTexts).toContain(sent[0]);
  for (const id of [fresh, answered, risk, aiOff, takenOver]) expect(await paused(id)).toBe(true);
  expect(await runQueueWaitResume('PH', 2)).toBe(0); // idempotent

  // The customer asks for a human again and waits again → stays queued (once per chat).
  const conn = await db();
  await conn.query(`INSERT INTO messages (conversation_id, livechat_event_id, role, text, created_at) VALUES ($1, 'q-overdue-again', 'customer', 'agent please', NOW() - INTERVAL '4 minutes')`, [overdue]);
  await conn.query(`INSERT INTO handoff_audit (conversation_id, reason, created_at) VALUES ($1, 'customer-requested-human', NOW() - INTERVAL '4 minutes')`, [overdue]);
  await conn.query('UPDATE conversations SET ai_paused = TRUE WHERE id = $1', [overdue]);
  expect(await runQueueWaitResume('PH', 2)).toBe(0);
  expect(await paused(overdue)).toBe(true);
});

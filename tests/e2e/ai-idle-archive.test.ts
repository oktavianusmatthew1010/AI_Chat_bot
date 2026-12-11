import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory (must be '' — see complaint-probing.test.ts)

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { runAiIdleArchive, runClosedArchive, setArchived } = await import('../../src/admin/traffic.js');

let marketId: number;
beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  marketId = (await (await db()).query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
});
afterAll(async () => { await (await db()).close(); });

// Seed a chat whose messages are [role, minutes ago] pairs.
async function seed(chatId: string, turns: Array<[string, number]>, extra = ''): Promise<number> {
  const conn = await db();
  const id = (await conn.query<{ id: number }>(
    'INSERT INTO conversations (market_id, livechat_chat_id) VALUES ($1, $2) RETURNING id', [marketId, chatId],
  )).rows[0]!.id;
  for (const [i, [role, ago]] of turns.entries()) {
    await conn.query(
      `INSERT INTO messages (conversation_id, livechat_event_id, role, text, created_at)
       VALUES ($1, $2, $3, 'x', NOW() - make_interval(mins => $4))`, [id, `${chatId}-${i}`, role, ago],
    );
  }
  if (extra) await conn.query(extra, [id]);
  return id;
}
async function archivedBy(id: number): Promise<string | null> {
  return (await (await db()).query<{ archived_by: string | null }>('SELECT archived_by FROM conversations WHERE id=$1', [id])).rows[0]!.archived_by;
}

test('AI-only chat with the AI reply unanswered 5+ min is archived; everything else is left alone', async () => {
  const idle = await seed('idle', [['customer', 7], ['bot', 6]]);
  const recent = await seed('recent', [['customer', 3], ['bot', 2]]);
  const customerLast = await seed('cust-last', [['bot', 9], ['customer', 8]]);
  const noCustomer = await seed('greeting-only', [['bot', 9]]);
  const handedOff = await seed('handed-off', [['customer', 9], ['bot', 8]],
    `INSERT INTO handoff_audit (conversation_id, reason) VALUES ($1, 'risk')`);
  const agent = await seed('agent', [['customer', 9], ['agent', 8], ['bot', 7]]);
  const paused = await seed('paused', [['customer', 9], ['bot', 8]], 'UPDATE conversations SET ai_paused = TRUE WHERE id = $1');

  expect(await runAiIdleArchive('PH', 5)).toBe(1);
  expect(await archivedBy(idle)).toBe('ai-idle');
  for (const id of [recent, customerLast, noCustomer, handedOff, agent, paused]) expect(await archivedBy(id)).toBeNull();
  // Idempotent: a second sweep doesn't re-archive.
  expect(await runAiIdleArchive('PH', 5)).toBe(0);
});

test('every closed chat is archived; open chats and chats an agent moved out of the archive stay', async () => {
  const closed = await seed('closed-agent', [['customer', 2], ['agent', 1]],
    "UPDATE conversations SET state = 'closed', close_reason = 'console_closed' WHERE id = $1");
  const closedJustNow = await seed('closed-member', [['customer', 0]],
    "UPDATE conversations SET state = 'closed', close_reason = 'customer_left' WHERE id = $1");
  const open = await seed('open-waiting', [['customer', 40]]);
  const kept = await seed('closed-kept', [['customer', 9]], "UPDATE conversations SET state = 'closed' WHERE id = $1");

  expect(await setArchived('PH', kept, false, 'cs1')).toBe(true);
  expect(await runClosedArchive('PH')).toBe(2);
  expect(await archivedBy(closed)).toBe('closed');
  expect(await archivedBy(closedJustNow)).toBe('closed');
  expect(await archivedBy(open)).toBeNull();
  expect(await archivedBy(kept)).toBe('kept:cs1');
  expect(await runClosedArchive('PH')).toBe(0);
});

// Overview → Top User Intents → click a row → its chats (owner 2026-10-29).
// The list must hold exactly the chats the row counts.
import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory — '' not delete (see admin.test.ts)

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { buildReport, intentChats } = await import('../../src/admin/reports.js');

const ids: Record<string, number> = {};
beforeAll(async () => {
  await runMigrations(); await reconcileMarketsToDb();
  const conn = await db();
  const mid = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString();
  // [chat, intents in order, handed to a human]
  const chats: Array<[string, string[], boolean]> = [
    ['ic-dep-ai', ['greeting', 'deposit_not_credited'], false],
    ['ic-dep-human', ['deposit_not_credited'], true],
    ['ic-howto-then-dep', ['faq_how_to', 'deposit_not_credited'], false], // most specific topic wins → deposit
    ['ic-howto', ['faq_how_to'], false],
    ['__sandbox__:PH:Winmaya:qa-test-1', ['deposit_not_credited'], false], // test chat → left out
  ];
  for (const [chat, intents, human] of chats) {
    const cid = (await conn.query<{ id: number }>('INSERT INTO conversations (market_id, livechat_chat_id) VALUES ($1, $2) RETURNING id', [mid, chat])).rows[0]!.id;
    ids[chat] = cid;
    for (const [k, intent] of intents.entries()) {
      await conn.query("INSERT INTO messages (conversation_id, livechat_event_id, role, text, intent, created_at) VALUES ($1, $2, 'customer', 'hi', $3, $4)", [cid, `${chat}-${k}`, intent, at(30 - k)]);
    }
    if (human) await conn.query("INSERT INTO handoff_audit (conversation_id, reason, created_at) VALUES ($1, 'customer-requested-human', $2)", [cid, at(20)]);
  }
});
afterAll(async () => { await (await db()).close(); });

test('a Top User Intents row opens exactly the chats it counts', async () => {
  const row = (await buildReport('PH', '7d')).topIntents.find((r) => r.intent === 'deposit_not_credited')!;
  const { chats } = await intentChats('PH', '7d', 'deposit_not_credited');
  expect(row.conversations).toBe(3);
  expect(chats.map((c) => c.conversationId).sort()).toEqual([ids['ic-dep-ai'], ids['ic-dep-human'], ids['ic-howto-then-dep']].sort());
  expect(chats.find((c) => c.conversationId === ids['ic-dep-human'])).toMatchObject({ escalated: true, reason: 'customer-requested-human' });
  expect(chats.filter((c) => !c.escalated).length / chats.length * 100).toBeCloseTo(row.resolutionPct, 0);
  expect((await intentChats('PH', '7d', 'faq_how_to')).chats.map((c) => c.conversationId)).toEqual([ids['ic-howto']]);
});

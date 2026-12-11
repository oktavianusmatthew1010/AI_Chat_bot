// Chats per hour → FRT breaches (owner 2026-10-29, #79843): Bea held the chat
// 26 s, missed it, and Alina replied 5 s after it reached her — the 31 s
// breach is Bea's, not Alina's for sending the first reply.
import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory — '' not delete (see admin.test.ts)

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { createUser } = await import('../../src/admin/users.js');
const { hourChatList, hourlyChats } = await import('../../src/admin/agent-reports.js');

const manilaDay = (offsetMs = 0) => new Date(Date.now() + 8 * 3_600_000 + offsetMs).toISOString().slice(0, 10);
const base = Date.now() - 30 * 60_000;
const at = (s: number) => new Date(base + s * 1000).toISOString();
const manilaHour = new Date(base + 8 * 3_600_000).getUTCHours();
const convs: Record<string, number> = {};

beforeAll(async () => {
  await runMigrations(); await reconcileMarketsToDb();
  const conn = await db();
  const mid = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const agents: Record<string, number> = {};
  for (const [login, name] of [['bea', 'Bea'], ['alec', 'Alina'], ['julie', 'Julie']]) {
    const u = await createUser(login!, `pw-${login}`, 'agent');
    agents[name!] = (await conn.query<{ id: number }>('INSERT INTO team_agents (market_id, name, admin_user_id) VALUES ($1, $2, $3) RETURNING id', [mid, name, u.id])).rows[0]!.id;
  }
  // [chat, misses: [agent, second], first reply: [login, second]] — handoff at 0 s, all within the same minute.
  const chats: Array<[string, Array<[string, number]>, [string, number]]> = [
    ['frt-79843', [['Bea', 26]], ['alec', 31]],     // Bea's turn 26 s, Alina's 5 s → Bea
    ['frt-plain', [], ['julie', 25]],                // no miss → the agent who replied
    ['frt-both-late', [['Bea', 26]], ['alec', 60]],  // both over → the first one, Bea
    ['frt-quick-miss', [['Bea', 8]], ['alec', 30]],  // Bea's turn under 10 s, Alina's 22 s → Alina
  ];
  for (const [chat, misses, [login, replyAt]] of chats) {
    const cid = (await conn.query<{ id: number }>('INSERT INTO conversations (market_id, livechat_chat_id) VALUES ($1, $2) RETURNING id', [mid, chat])).rows[0]!.id;
    convs[chat] = cid;
    await conn.query("INSERT INTO messages (conversation_id, livechat_event_id, role, text, created_at) VALUES ($1, $2, 'customer', 'Yes, Live Agent', $3)", [cid, `${chat}-c`, at(0)]);
    await conn.query("INSERT INTO handoff_audit (conversation_id, reason, created_at) VALUES ($1, 'customer-requested-human', $2)", [cid, at(0)]);
    for (const [name, s] of misses) await conn.query('INSERT INTO agent_missed_log (agent_id, conversation_id, at, after_ms) VALUES ($1, $2, $3, 25000)', [agents[name], cid, at(s)]);
    await conn.query("INSERT INTO messages (conversation_id, livechat_event_id, role, text, author_name, created_at) VALUES ($1, $2, 'agent', 'hi', $3, $4)", [cid, `${chat}-a`, login, at(replyAt)]);
  }
});
afterAll(async () => { await (await db()).close(); });

test('the FRT breach goes to the agent whose own turn went over, not to whoever replied first', async () => {
  const { chats } = await hourChatList('PH', manilaDay(-86_400_000), manilaDay(), manilaHour, 'frt');
  const byChat = Object.fromEntries(chats.map((c) => [c.conversationId, { agent: c.agent, frtSec: c.frtSec }]));
  expect(byChat[convs['frt-79843']!]).toEqual({ agent: 'Bea', frtSec: 31 });
  expect(byChat[convs['frt-plain']!]).toEqual({ agent: 'Julie', frtSec: 25 });
  expect(byChat[convs['frt-both-late']!]).toEqual({ agent: 'Bea', frtSec: 60 });
  expect(byChat[convs['frt-quick-miss']!]).toEqual({ agent: 'Alina', frtSec: 30 });

  // The hour card's agent counts agree with the list.
  const card = (await hourlyChats('PH', manilaDay(-86_400_000), manilaDay(), 'frt')).detail[manilaHour]!;
  expect(card.frt).toBe(4);
  expect(card.frtAgents).toEqual([{ name: 'Bea', n: 2 }, { name: 'Alina', n: 1 }, { name: 'Julie', n: 1 }]);
});

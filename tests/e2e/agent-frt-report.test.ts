// Reports → Agents: owner FRT KPI (2026-10-15) — handoff → the CS agent's
// first message, in seconds; over 10 s counts against the agent.
import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory — '' not delete (see admin.test.ts)

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { createUser } = await import('../../src/admin/users.js');
const { agentPerformance } = await import('../../src/admin/agent-reports.js');

const manilaDay = (offsetMs = 0) => new Date(Date.now() + 8 * 3_600_000 + offsetMs).toISOString().slice(0, 10);
beforeAll(async () => {
  await runMigrations(); await reconcileMarketsToDb();
  const conn = await db();
  const mid = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const u = await createUser('julie', 'pw-julie', 'agent');
  await conn.query("INSERT INTO team_agents (market_id, name, admin_user_id) VALUES ($1, 'Julie', $2)", [mid, u.id]);
  const base = Date.now() - 30 * 60_000;
  const at = (s: number) => new Date(base + s * 1000).toISOString();
  // Chat A (#42093): handoff at 1 s, Julie's first reply at 9 s (8 s FRT), more replies later.
  // Chat B: handoff at 0 s, first reply at 25 s (over the 10 s target).
  for (const [chat, handoff, replies] of [['frt-a', 1, [9, 80, 150]], ['frt-b', 0, [25]]] as const) {
    const cid = (await conn.query<{ id: number }>("INSERT INTO conversations (market_id, livechat_chat_id) VALUES ($1, $2) RETURNING id", [mid, chat])).rows[0]!.id;
    await conn.query("INSERT INTO messages (conversation_id, livechat_event_id, role, text, created_at) VALUES ($1, $2, 'customer', 'Yes, Live Agent', $3)", [cid, `${chat}-c`, at(0)]);
    await conn.query("INSERT INTO handoff_audit (conversation_id, reason, created_at) VALUES ($1, 'customer-requested-human', $2)", [cid, at(handoff)]);
    for (const [k, r] of replies.entries()) {
      await conn.query("INSERT INTO messages (conversation_id, livechat_event_id, role, text, author_name, created_at) VALUES ($1, $2, 'agent', 'hi', 'julie', $3)", [cid, `${chat}-a${k}`, at(r)]);
    }
  }
});
afterAll(async () => { await (await db()).close(); });

test('FRT per handoff, and how many were over 10 s', async () => {
  const rep = await agentPerformance('PH', manilaDay(-86_400_000), manilaDay()) // yesterday–today: seeded 30 min ago;
  expect(rep.frtTargetSec).toBe(10);
  const julie = rep.rows.find((r) => r.name === 'Julie')!;
  expect({ frtN: julie.frtN, frtOver: julie.frtOver, frtSec: julie.frtSec }).toEqual({ frtN: 2, frtOver: 1, frtSec: Math.round((8 + 25) / 2) });
  expect(rep.team.frtOver).toBe(1);
});

// ReqAI TKT-1032 (2026-11-12): with Auto FRT the welcome sent in the agent's
// name is the first response — #148681 showed as a 22 s breach although the
// member got the welcome at once.
test('Auto FRT welcome counts as the first reply: no FRT breach when the agent writes 22 s later', async () => {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const base = Date.now() - 20 * 60_000;
  const at = (s: number) => new Date(base + s * 1000).toISOString();
  const cid = (await conn.query<{ id: number }>("INSERT INTO conversations (market_id, livechat_chat_id) VALUES ($1, 'frt-auto') RETURNING id", [mid])).rows[0]!.id;
  await conn.query("INSERT INTO messages (conversation_id, livechat_event_id, role, text, created_at) VALUES ($1, 'frt-auto-c', 'customer', 'Oo, Live Agent', $2)", [cid, at(0)]);
  await conn.query("INSERT INTO handoff_audit (conversation_id, reason, created_at) VALUES ($1, 'customer-requested-human', $2)", [cid, at(0)]);
  await conn.query("INSERT INTO messages (conversation_id, livechat_event_id, role, text, author_name, sent_via, auto_sent, created_at) VALUES ($1, 'frt-auto-w', 'agent', 'Hi, thanks for waiting! This is Julie.', 'julie', 'sandbox-admin:auto-frt', TRUE, $2)", [cid, at(0)]);
  await conn.query("INSERT INTO messages (conversation_id, livechat_event_id, role, text, author_name, created_at) VALUES ($1, 'frt-auto-a', 'agent', 'Pasensya na po…', 'julie', $2)", [cid, at(22)]);
  const rep = await agentPerformance('PH', manilaDay(-86_400_000), manilaDay());
  const julie = rep.rows.find((r) => r.name === 'Julie')!;
  expect({ frtN: julie.frtN, frtOver: julie.frtOver }).toEqual({ frtN: 3, frtOver: 1 }); // chat B (25 s, no welcome) is still the only breach
  const { hourChatList } = await import('../../src/admin/agent-reports.js');
  const list = await hourChatList('PH', manilaDay(-86_400_000), manilaDay(), null, 'frt', null);
  const ids = ((list as any).chats ?? []).map((c: any) => c.conversationId ?? c.id);
  expect(ids.length).toBeGreaterThan(0); // chat B is listed
  expect(ids).not.toContain(cid);
});

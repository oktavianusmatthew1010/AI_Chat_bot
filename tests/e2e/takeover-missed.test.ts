// "Take over" by the agent who MISSED a chat (owner 2026-10-29, #56169): the
// chat was reassigned after the reply window, so — like reply and "Take this
// chat" (10-26) — the agent who missed it can't take it back. On staging the
// missed agent could still press "Take over" and reply under their own name.
import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory — '' not delete (see admin.test.ts)

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { mayTakeOver } = await import('../../src/admin/supervise.js');

beforeAll(async () => { await runMigrations(); await reconcileMarketsToDb(); });
afterAll(async () => { await (await db()).close(); });

test('the agent who missed a chat can no longer take it over from the agent it went to; a teammate and a manager still can', async () => {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const grp = (await conn.query<{ id: number }>('INSERT INTO team_groups (market_id, name) VALUES ($1, $2) RETURNING id', [mid, 'CS'])).rows[0]!.id;
  const agent = async (username: string, name: string) => {
    const u = (await conn.query<{ id: number }>(
      "INSERT INTO admin_users (username, password_hash, role) VALUES ($1, 'x', 'agent') RETURNING id", [username])).rows[0]!.id;
    const a = (await conn.query<{ id: number }>(
      'INSERT INTO team_agents (market_id, name, admin_user_id, group_id) VALUES ($1, $2, $3, $4) RETURNING id', [mid, name, u, grp])).rows[0]!.id;
    await conn.query('INSERT INTO team_agent_groups (agent_id, group_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [a, grp]);
    return { u, a };
  };
  const bowen = await agent('bowen-t', 'Bianca');
  const kellen = await agent('kellen-t', 'Rose');
  const thea = await agent('thea-t', 'Thea');
  const conv = (await conn.query<{ id: number }>(
    "INSERT INTO conversations (market_id, livechat_chat_id, state, ai_paused, assigned_agent_id) VALUES ($1, 'tko-56169', 'open', TRUE, $2) RETURNING id", [mid, kellen.a])).rows[0]!.id;

  // Before any miss, a teammate may take over Kellen's chat (the rule this guard narrows).
  expect(await mayTakeOver('agent', bowen.u, 'PH', conv)).toBe(true);

  // Bowen had it, missed it, and it went to Kellen.
  await conn.query('INSERT INTO agent_missed_log (agent_id, conversation_id, at, reassigned_to, after_ms) VALUES ($1, $2, NOW(), $3, 25000)', [bowen.a, conv, kellen.a]);
  expect(await mayTakeOver('agent', bowen.u, 'PH', conv)).toBe(false);
  expect(await mayTakeOver('agent', thea.u, 'PH', conv)).toBe(true);
  expect(await mayTakeOver('manager', 999, 'PH', conv)).toBe(true);
});

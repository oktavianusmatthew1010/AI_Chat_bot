// A market's own companies are brands of that market (owner report 2026-11-13,
// staging: PK leader "leaderpkr" → "not your team's chat" on claim). Without a
// brand a chat can't be routed to a team group, so no agent may claim it.
import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = ''; // pglite in-memory
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { createCompany } = await import('../../src/admin/companies.js');
const { listBrands } = await import('../../src/admin/brands.js');
const { createGroup, agentOwnsConversation } = await import('../../src/admin/team.js');

let pkId: number;
beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  const conn = await db();
  pkId = (await conn.query<{ id: number }>(`INSERT INTO markets (code, name, default_lang, ai_market) VALUES ('PKT', 'PKT', 'en', 'PH') RETURNING id`)).rows[0]!.id;
  // Codary's catalog lands in every market: a brand PKT does not run.
  await conn.query(`INSERT INTO brands (market_id, code, name) VALUES ($1, 'codary-43', 'YESPH')`, [pkId]);
});
afterAll(async () => { await (await db()).close(); });

test('a new company becomes a brand of its market; Team lists only the market\'s own brands', async () => {
  expect((await createCompany('PKT', 'TEZPKT')).ok).toBe(true);
  const names = (await listBrands('PKT')).map((b) => b.name);
  expect(names).toEqual(['TEZPKT']);
});

test('a leader in the team group of that brand may claim its waiting chat', async () => {
  const conn = await db();
  const brand = (await listBrands('PKT')).find((b) => b.name === 'TEZPKT')!;
  // Ticking the brand on the group is enough — no separate Chatbots assignment.
  const group = await createGroup('PKT', 'PKT Team', [brand.id]);
  const user = (await conn.query<{ id: number }>(`INSERT INTO admin_users (username, password_hash, role) VALUES ('leaderpkt', 'x', 'agent') RETURNING id`)).rows[0]!.id;
  const agent = (await conn.query<{ id: number }>(`INSERT INTO team_agents (name, admin_user_id, market_id, status, level) VALUES ('Maryam', $1, $2, 'accepting', 'leader') RETURNING id`, [user, pkId])).rows[0]!.id;
  await conn.query(`INSERT INTO team_agent_groups (agent_id, group_id) VALUES ($1, $2)`, [agent, group.id]);
  const conv = (await conn.query<{ id: number }>(
    `INSERT INTO conversations (market_id, livechat_chat_id, channel, brand_id, ai_paused) VALUES ($1, '__sandbox__:PH:TEZPKT:abc', 'livechat', $2, TRUE) RETURNING id`, [pkId, brand.id])).rows[0]!.id;
  expect(await agentOwnsConversation(user, 'PKT', conv)).toBe(true);
});

// Staging 2026-11-13 (#6263 PROPK): a test chat of a PK company, answered by
// the PH server's AI, was filed under PK with NO brand (looked up in PH) — so
// it had no team group and leaderpkr got "not your team's chat".
test('a chat of another market\'s company, answered by this server, gets that market\'s brand', async () => {
  const { simulateReply } = await import('../../src/pipeline/simulate.js');
  const conn = await db();
  await simulateReply('PH', 'live agent', 'auto', 'TEZPKT', null, 'brand-6263');
  const row = (await conn.query<{ market_id: number; brand: string | null }>(
    `SELECT c.market_id, b.name brand FROM conversations c LEFT JOIN brands b ON b.id = c.brand_id WHERE c.livechat_chat_id = '__sandbox__:PH:TEZPKT:brand-6263'`)).rows[0]!;
  expect(row).toEqual({ market_id: pkId, brand: 'TEZPKT' });
}, 60_000);

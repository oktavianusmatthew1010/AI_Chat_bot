// Owner report 2026-10-16: an AGENT supervising a teammate's chat saw the
// text but not the images (admins were fine) — the attachment route was
// owner-only while the chat route also lets supervisors in. Same rule now.
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3049';
process.env.ADMIN_BOOTSTRAP_USER = 'admin';
process.env.ADMIN_BOOTSTRAP_PASSWORD = 'sekret';
process.env.ADMIN_SESSION_SECRET = 'test-secret';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory — '' not delete (see admin.test.ts)

const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { seedOwnerIfEmpty, createUser } = await import('../../src/admin/users.js');

const BASE = 'http://127.0.0.1:3049';
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
let server: FastifyInstance;
let convId: number;
let imgMsgId: number;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  await seedOwnerIfEmpty();
  for (const u of ['ana', 'ben', 'carl', 'dee']) await createUser(u, `pw-${u}`, 'agent');
  server = await buildServer();
  await server.listen({ port: 3049, host: '127.0.0.1' });
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const group = async (name: string) => (await conn.query<{ id: number }>('INSERT INTO team_groups (market_id, name) VALUES ($1, $2) RETURNING id', [marketId, name])).rows[0]!.id;
  const [gA, gB] = [await group('A'), await group('B')];
  const agent = async (user: string, groupId: number) => {
    const uid = (await conn.query<{ id: number }>('SELECT id FROM admin_users WHERE username = $1', [user])).rows[0]!.id;
    const id = (await conn.query<{ id: number }>(
      `INSERT INTO team_agents (market_id, name, admin_user_id, group_id, status) VALUES ($1, $2, $3, $4, 'accepting') RETURNING id`, [marketId, user, uid, groupId])).rows[0]!.id;
    await conn.query('INSERT INTO team_agent_groups (agent_id, group_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, groupId]);
    return { id, uid };
  };
  const ana = await agent('ana', gA);   // handles the chat
  const ben = await agent('ben', gB);   // supervising it (other group)
  await agent('carl', gB);              // nothing to do with it
  await agent('dee', gA);               // same group → may supervise
  convId = (await conn.query<{ id: number }>(
    `INSERT INTO conversations (market_id, livechat_chat_id, assigned_agent_id, ai_paused) VALUES ($1, 'sup-att-1', $2, TRUE) RETURNING id`, [marketId, ana.id])).rows[0]!.id;
  imgMsgId = (await conn.query<{ id: number }>(
    `INSERT INTO messages (conversation_id, livechat_event_id, role, text, attachment_meta) VALUES ($1, 'sup-att-img', 'customer', '', $2::jsonb) RETURNING id`,
    [convId, JSON.stringify([{ type: 'image/png', url: PNG, filename: 'receipt.png' }])])).rows[0]!.id;
  await conn.query(`INSERT INTO conversation_supervisors (conversation_id, admin_user_id, username) VALUES ($1, $2, 'ben')`, [convId, ben.uid]);
});
afterAll(async () => { await server?.close(); await (await db()).close(); });

async function login(user: string, password: string): Promise<string> {
  const r = await fetch(`${BASE}/admin/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user, password }) });
  expect(r.status).toBe(200);
  return r.headers.get('set-cookie')!.split(';')[0]!;
}
const get = async (user: string, path: string) => fetch(`${BASE}${path}`, { headers: { cookie: await login(user, user === 'admin' ? 'sekret' : `pw-${user}`) } });

test('the chat\'s images load for every agent who can open the chat; not for anyone else', async () => {
  const img = `/admin/api/markets/PH/conversation/${convId}/attachment/${imgMsgId}/0`;
  const chat = `/admin/api/markets/PH/conversation/${convId}`;
  for (const user of ['admin', 'ana', 'ben', 'dee']) {
    expect((await get(user, chat)).status, `${user} chat`).toBe(200);
    const r = await get(user, img);
    expect(r.status, `${user} image`).toBe(200);
    expect(r.headers.get('content-type'), user).toBe('image/png');
  }
  expect((await get('carl', chat)).status).toBe(403);
  expect((await get('carl', img)).status).toBe(403);
});

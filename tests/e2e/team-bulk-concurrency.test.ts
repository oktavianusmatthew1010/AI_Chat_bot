// Team → Agents bulk "Max concurrent chats" (owner request 2026-10-15): a
// leader sets one value for the selected agents at once.
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3088';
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

const BASE = 'http://127.0.0.1:3088';
let server: FastifyInstance;
const ids: number[] = [];
let otherMarketId = 0;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  await seedOwnerIfEmpty();
  await createUser('vic', 'pw-vic', 'viewer');
  await createUser('mona', 'pw-mona', 'manager');
  server = await buildServer();
  await server.listen({ port: 3088, host: '127.0.0.1' });
  const conn = await db();
  const ph = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  for (const [n, max] of [['Adelina', 3], ['Alena', 5], ['Alice', null]] as const) {
    ids.push((await conn.query<{ id: number }>('INSERT INTO team_agents (market_id, name, max_concurrent_chats) VALUES ($1, $2, $3) RETURNING id', [ph, n, max])).rows[0]!.id);
  }
  const other = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code<>'PH' LIMIT 1")).rows[0]?.id;
  if (other) otherMarketId = (await conn.query<{ id: number }>("INSERT INTO team_agents (market_id, name, max_concurrent_chats) VALUES ($1, 'Elsewhere', 4) RETURNING id", [other])).rows[0]!.id;
});
afterAll(async () => { await server?.close(); await (await db()).close(); });

async function login(user: string, password: string): Promise<string> {
  const r = await fetch(`${BASE}/admin/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user, password }) });
  return r.headers.get('set-cookie')!.split(';')[0]!;
}
const bulk = (cookie: string, body: unknown) => fetch(`${BASE}/admin/api/markets/PH/team/agents/bulk-max-concurrent`, {
  method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body),
});
async function maxOf(id: number): Promise<number | null> {
  return (await (await db()).query<{ m: number | null }>('SELECT max_concurrent_chats m FROM team_agents WHERE id=$1', [id])).rows[0]!.m;
}

test('a leader sets Max concurrent chats for every selected agent at once', async () => {
  const r = await bulk(await login('mona', 'pw-mona'), { ids, maxConcurrentChats: 12 });
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ ok: true, updated: 3 });
  for (const id of ids) expect(await maxOf(id)).toBe(12);
});

test('only the selected agents change', async () => {
  const owner = await login('admin', 'sekret');
  expect((await bulk(owner, { ids: [ids[0]], maxConcurrentChats: 7 })).status).toBe(200);
  expect(await maxOf(ids[0]!)).toBe(7);
  expect(await maxOf(ids[1]!)).toBe(12);
});

test('another market\'s agent is never touched', async () => {
  if (!otherMarketId) return;
  const r = await (await bulk(await login('admin', 'sekret'), { ids: [otherMarketId], maxConcurrentChats: 20 })).json() as { updated: number };
  expect(r.updated).toBe(0);
  expect(await maxOf(otherMarketId)).toBe(4);
});

test('below 3, not a whole number, or no agents is refused; nothing changes', async () => {
  const owner = await login('admin', 'sekret');
  for (const body of [{ ids, maxConcurrentChats: 2 }, { ids, maxConcurrentChats: 4.5 }, { ids, maxConcurrentChats: 'x' }, { ids: [], maxConcurrentChats: 9 }]) {
    expect((await bulk(owner, body)).status).toBe(400);
  }
  expect(await maxOf(ids[1]!)).toBe(12);
});

test('a viewer cannot bulk-update', async () => {
  expect((await bulk(await login('vic', 'pw-vic'), { ids, maxConcurrentChats: 9 })).status).toBe(403);
  expect(await maxOf(ids[1]!)).toBe(12);
});

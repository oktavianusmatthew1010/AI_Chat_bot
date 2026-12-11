// Codary side panel favourites (ReqAI TKT-0490): each login stars its own
// Codary responses; another agent never sees them.
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3099';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.ADMIN_BOOTSTRAP_USER = 'admin';
process.env.ADMIN_BOOTSTRAP_PASSWORD = 'sekret';
process.env.ADMIN_SESSION_SECRET = 'test-secret';
process.env.DATABASE_URL = ''; // pglite in-memory — '' not delete (see agent-reply.test.ts)
process.env.CODARY_EMAIL = ''; // never the real Codary from a test ('' survives dotenv)
process.env.CODARY_PASSWORD = '';
process.env.REQAI_LOGIN_EMAIL = '';
process.env.REQAI_LOGIN_PASSWORD = '';

const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { seedOwnerIfEmpty } = await import('../../src/admin/users.js');
const fav = await import('../../src/admin/codary-favourites.js');

let server: FastifyInstance;
const BASE = 'http://127.0.0.1:3099';

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  await seedOwnerIfEmpty();
  server = await buildServer();
  await server.listen({ port: 3099, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await (await db()).close();
});

async function login(): Promise<string> {
  const r = await fetch(`${BASE}/admin/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user: 'admin', password: 'sekret' }),
  });
  expect(r.status).toBe(200);
  return r.headers.get('set-cookie')!.split(';')[0]!;
}

test('favourites need a login', async () => {
  expect((await fetch(`${BASE}/admin/api/codary/favourites`)).status).toBe(401);
  expect((await fetch(`${BASE}/admin/api/codary/favourites/5`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(401);
});

test('star / unstar a Codary response; newest star first; a bad id is refused', async () => {
  const cookie = await login();
  const star = (id: number | string, on: boolean) => fetch(`${BASE}/admin/api/codary/favourites/${id}`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ on }),
  });
  expect((await star('abc', true)).status).toBe(400);
  expect(await (await star(101, true)).json()).toMatchObject({ ok: true, ids: [101] });
  await new Promise((r) => setTimeout(r, 5));
  expect(await (await star(202, true)).json()).toMatchObject({ ok: true, ids: [202, 101] });
  expect(await (await star(202, true)).json()).toMatchObject({ ids: [202, 101] }); // twice = once
  expect(await (await star(101, false)).json()).toMatchObject({ ids: [202] });
  // Codary not configured here → the ids come back without the live text.
  expect(await (await fetch(`${BASE}/admin/api/codary/favourites`, { headers: { cookie } })).json()).toMatchObject({ ok: true, ids: [202], favourites: [] });
});

test('each agent has their own favourites', async () => {
  await fav.setCodaryFavourite('u9001', 7, true);
  await fav.setCodaryFavourite('u9002', 8, true);
  expect(await fav.listCodaryFavourites('u9001')).toEqual([7]);
  expect(await fav.listCodaryFavourites('u9002')).toEqual([8]);
});

test('the side panel is told which Codary categories are inactive', async () => {
  const cookie = await login();
  const r = await (await fetch(`${BASE}/admin/api/codary/status`, { headers: { cookie } })).json() as { inactiveCategoryIds: number[] };
  expect(r.inactiveCategoryIds).toContain(141);
});

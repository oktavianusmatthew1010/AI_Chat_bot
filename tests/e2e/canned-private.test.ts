// Private canned responses (owner request 2026-10-27, like LiveChat's
// "Shared / Private"): only the creator lists, edits, deletes and uses one.
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3092';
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

const BASE = 'http://127.0.0.1:3092/admin/api';
let server: FastifyInstance;
beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  await seedOwnerIfEmpty();
  await createUser('ana', 'pw-ana', 'agent');
  await createUser('ben', 'pw-ben', 'agent');
  server = await buildServer();
  await server.listen({ port: 3092, host: '127.0.0.1' });
});
afterAll(async () => { await server?.close(); await (await db()).close(); });

async function login(user: string, password: string): Promise<string> {
  const r = await fetch(`${BASE}/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user, password }) });
  return r.headers.get('set-cookie')!.split(';')[0]!;
}
const call = (cookie: string, method: string, path: string, body?: unknown) => fetch(`${BASE}/markets/PH/canned-responses${path}`, {
  method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
});
const titles = async (cookie: string, q = '') => (((await (await call(cookie, 'GET', `?limit=1000&q=${q}`)).json()) as { responses: { title: string }[] }).responses).map((r) => r.title);

test('a private response is only seen, edited and deleted by its creator', async () => {
  const ana = await login('ana', 'pw-ana');
  const ben = await login('ben', 'pw-ben');
  const owner = await login('admin', 'sekret');
  const mine = await (await call(ana, 'POST', '', { title: 'ana_tulong', variants: [{ lang: 'tl', text: 'Maaari ko bang malaman kung ano ang maitutulong ko saiyo?' }], private: true })).json() as { ok: boolean; response: { id: number; private: boolean } };
  expect(mine.ok).toBe(true);
  expect(mine.response.private).toBe(true);
  await call(ana, 'POST', '', { title: 'ana_shared', variants: [{ lang: 'en', text: 'Shared one' }] });

  expect(await titles(ana)).toEqual(expect.arrayContaining(['ana_tulong', 'ana_shared']));
  expect(await titles(ben)).toContain('ana_shared');
  expect(await titles(ben)).not.toContain('ana_tulong');
  expect(await titles(owner)).not.toContain('ana_tulong');
  expect(await titles(ben, 'maitutulong')).toEqual([]);

  // Someone else can't edit or delete it (it doesn't exist for them).
  expect((await call(ben, 'PUT', `/${mine.response.id}`, { title: 'hijack' })).status).toBe(404);
  expect((await call(owner, 'DELETE', `/${mine.response.id}`)).status).toBe(404);
  expect((await call(ben, 'DELETE', `/${mine.response.id}`)).status).toBe(403);

  // The creator (an agent) edits and deletes their own.
  expect((await call(ana, 'PUT', `/${mine.response.id}`, { title: 'ana_tulong2' })).status).toBe(200);
  expect((await call(ana, 'DELETE', `/${mine.response.id}`)).status).toBe(200);
  expect(await titles(ana)).not.toContain('ana_tulong2');
});

test('shared ↔ private: only the creator may hide a shared one', async () => {
  const ana = await login('ana', 'pw-ana');
  const ben = await login('ben', 'pw-ben');
  const r = ((await (await call(ana, 'POST', '', { title: 'flip', variants: [{ lang: 'en', text: 'Flip me' }] })).json()) as { response: { id: number } }).response;
  expect((await call(ben, 'PUT', `/${r.id}`, { private: true })).status).toBe(400);
  expect((await call(ana, 'PUT', `/${r.id}`, { private: true })).status).toBe(200);
  expect(await titles(ben)).not.toContain('flip');
  expect((await call(ana, 'PUT', `/${r.id}`, { private: false })).status).toBe(200);
  expect(await titles(ben)).toContain('flip');
});

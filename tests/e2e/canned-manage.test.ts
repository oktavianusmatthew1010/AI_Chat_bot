// Canned Responses page (owner request 2026-10-15): deleting is for
// owners/managers, agents add and edit, and the page can list every entry.
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3090';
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

const BASE = 'http://127.0.0.1:3090/admin/api';
let server: FastifyInstance;
beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  await seedOwnerIfEmpty();
  await createUser('ana', 'pw-ana', 'agent');
  await createUser('mona', 'pw-mona', 'manager');
  server = await buildServer();
  await server.listen({ port: 3090, host: '127.0.0.1' });
});
afterAll(async () => { await server?.close(); await (await db()).close(); });

async function login(user: string, password: string): Promise<string> {
  const r = await fetch(`${BASE}/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user, password }) });
  return r.headers.get('set-cookie')!.split(';')[0]!;
}
const call = (cookie: string, method: string, path: string, body?: unknown) => fetch(`${BASE}/markets/PH/canned-responses${path}`, {
  method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
});

test('an agent adds and edits, but cannot delete; a manager deletes', async () => {
  const agent = await login('ana', 'pw-ana');
  const made = await (await call(agent, 'POST', '', { title: 'Holding', variants: [{ lang: 'en', text: 'Please hold' }, { lang: 'tl', text: 'Sandali lang po' }] })).json() as any;
  expect(made.ok).toBe(true);
  expect((await call(agent, 'PUT', `/${made.response.id}`, { title: 'Holding 2' })).status).toBe(200);
  expect((await call(agent, 'DELETE', `/${made.response.id}`)).status).toBe(403);
  const mgr = await login('mona', 'pw-mona');
  expect((await call(mgr, 'DELETE', `/${made.response.id}`)).status).toBe(200);
  const left = await (await call(mgr, 'GET', '?q=holding')).json() as any;
  expect(left.responses).toHaveLength(0);
});

test('"#holding": the search lists every response with "holding" in its title or text', async () => {
  const owner = await login('admin', 'sekret');
  for (const [title, text] of [['Holding', 'Please hold'], ['Holding Spiel', 'One moment'], ['Checking', 'Thank you for holding on'], ['Greeting', 'Hello!']]) {
    await call(owner, 'POST', '', { title, variants: [{ lang: 'en', text }] });
  }
  const r = await (await call(owner, 'GET', '?q=holding')).json() as any;
  expect(r.responses.map((x: any) => x.title).sort()).toEqual(['Checking', 'Holding', 'Holding Spiel']);
});

test('the page can list more than the picker\'s 100', async () => {
  const owner = await login('admin', 'sekret');
  for (let i = 0; i < 105; i++) await call(owner, 'POST', '', { title: `bulk ${String(i).padStart(3, '0')}`, variants: [{ lang: 'en', text: 'x' }] });
  expect(((await (await call(owner, 'GET', '?q=bulk')).json()) as any).responses).toHaveLength(100);
  expect(((await (await call(owner, 'GET', '?q=bulk&limit=1000')).json()) as any).responses).toHaveLength(105);
}, 60_000);

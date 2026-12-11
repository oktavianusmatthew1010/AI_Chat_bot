// Local support tickets (owner 2026-12-06): create → list scoping per role →
// status / assignee changes with history, through the real admin API.
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3047';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.ADMIN_SESSION_SECRET = 'test-secret';
process.env.DATABASE_URL = ''; // pglite in-memory

const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { createUser } = await import('../../src/admin/users.js');

const BASE = 'http://127.0.0.1:3047';
const API = `${BASE}/admin/api/markets/PH/support-tickets`;
let server: FastifyInstance;
let support: number; let finance: number; let anaAgent: number; let carlAgent: number;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  server = await buildServer();
  await server.listen({ port: 3047, host: '127.0.0.1' });
  const conn = await db();
  const mid = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  support = (await conn.query<{ id: number }>(`INSERT INTO team_groups (market_id, name) VALUES ($1, 'Support') RETURNING id`, [mid])).rows[0]!.id;
  finance = (await conn.query<{ id: number }>(`INSERT INTO team_groups (market_id, name) VALUES ($1, 'Finance') RETURNING id`, [mid])).rows[0]!.id;
  await createUser('boss', 'pw-boss', 'owner');
  await createUser('vic', 'pw-vic', 'viewer');
  const ids: Record<string, number> = {};
  for (const [name, group] of [['ana', support], ['carl', finance]] as const) {
    const u = await createUser(name, 'pw-' + name, 'agent');
    ids[name] = (await conn.query<{ id: number }>(`INSERT INTO team_agents (market_id, name, group_id, status, admin_user_id) VALUES ($1, $2, $3, 'off_duty', $4) RETURNING id`, [mid, name, group, u.id])).rows[0]!.id;
    await conn.query('INSERT INTO team_agent_groups (agent_id, group_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [ids[name], group]);
  }
  anaAgent = ids.ana!; carlAgent = ids.carl!;
});
afterAll(async () => {
  await server?.close();
  await (await db()).close();
});

async function login(user: string): Promise<string> {
  const r = await fetch(`${BASE}/admin/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user, password: 'pw-' + user }) });
  expect(r.status).toBe(200);
  return r.headers.get('set-cookie')!.split(';')[0]!;
}
const get = (cookie: string, path = '') => fetch(`${API}${path}`, { headers: { cookie } });
const patch = (cookie: string, ref: string, body: unknown) =>
  fetch(`${API}/${ref}`, { method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('support tickets: create, scope, assign, status, history', async () => {
  const boss = await login('boss'); const ana = await login('ana'); const carl = await login('carl'); const vic = await login('vic');

  const meta: any = await (await get(boss, "/meta")).json() as any;
  expect(meta.ok).toBe(true);
  expect(meta.local).toBe(true); // no TICKETING_* configured → local tickets
  expect(meta.groups.map((g: { name: string }) => g.name).sort()).toEqual(['Finance', 'Support']);

  // Validation
  let r = await fetch(API, { method: 'POST', headers: { cookie: boss, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'x', category: 'Akun', priority: 'normal', description: 'd', groupId: support }) });
  expect(r.status).toBe(400);
  // Assignee outside the group is refused
  r = await fetch(API, { method: 'POST', headers: { cookie: boss, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Login gagal', category: 'Akun', priority: 'high', description: 'Customer tidak bisa login', groupId: support, assigneeId: carlAgent }) });
  expect(r.status).toBe(400);

  r = await fetch(API, { method: 'POST', headers: { cookie: boss, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Login gagal', category: 'Akun', priority: 'high', description: 'Customer tidak bisa login', customer: 'budi88', groupId: support }) });
  const created: any = await r.json();
  expect(r.status).toBe(200);
  expect(created.ref).toMatch(/^TK-\d{5}$/);
  const ref = created.ref as string;

  // Since 2026-12-07 an agent may raise one without a chat (Ticket Support page)
  r = await fetch(API, { method: 'POST', headers: { cookie: ana, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Login gagal', category: 'Akun', priority: 'high', description: 'x', groupId: support }) });
  expect(r.status).toBe(200);

  // Scope: ana (Support) sees it, carl (Finance) does not
  expect((await (await get(ana)).json() as any).tickets.map((t: { ref: string }) => t.ref)).toContain(ref);
  expect((await (await get(carl)).json() as any).tickets).toEqual([]);
  expect((await get(carl, `/${ref}`)).status).toBe(403);
  expect((await patch(carl, ref, { status: 'resolved' })).status).toBe(403);

  // Viewer reads, cannot change (RBAC view only)
  const vd = await (await get(vic, `/${ref}`)).json() as any;
  expect(vd.ticket.canChange).toBe(false);
  expect((await patch(vic, ref, { status: 'closed' })).status).toBe(403);

  // ana takes it → assigning an open ticket starts it
  const pr = await patch(ana, ref, { assigneeId: anaAgent }); if (pr.status !== 200) console.log("PATCH", await pr.text());
  expect(pr.status).toBe(200);
  let d = (await (await get(ana, `/${ref}`)).json() as any).ticket;
  expect(d.assigneeName).toBe('ana');
  expect(d.status).toBe('in_progress');
  expect((await (await get(ana, '?mine=1')).json() as any).tickets.map((t: { ref: string }) => t.ref)).toContain(ref);

  expect((await patch(ana, ref, { status: 'resolved' })).status).toBe(200);
  d = (await (await get(boss, `/${ref}`)).json() as any).ticket;
  expect(d.status).toBe('resolved');
  expect(d.resolvedAt).not.toBeNull();
  expect(d.events.map((e: { kind: string }) => e.kind)).toEqual(['created', 'assignee', 'status', 'status']);

  // Moving it to Finance drops ana (not in Finance) and lets carl in
  expect((await patch(boss, ref, { groupId: finance, status: 'open' })).status).toBe(200);
  d = (await (await get(carl, `/${ref}`)).json() as any).ticket;
  expect(d.groupName).toBe('Finance');
  expect(d.assigneeId).toBeNull();
  expect(d.resolvedAt).toBeNull();
  expect(d.canChange).toBe(true);

  // Status filter
  expect((await (await get(boss, '?status=closed')).json() as any).tickets).toEqual([]);
  expect((await (await get(boss, '?status=active')).json() as any).tickets.length).toBe(2);
}, 60_000);

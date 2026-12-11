// Suggested Services per market / per brand (owner 2026-11-16): a BDT chat
// used to get the PH menu (GCash / PayMaya). Now: brand copy → market menu →
// built-in tree (home market only).
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3094';
process.env.ADMIN_BOOTSTRAP_USER = 'admin';
process.env.ADMIN_BOOTSTRAP_PASSWORD = 'sekret';
process.env.ADMIN_SESSION_SECRET = 'test-secret';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory

const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { seedOwnerIfEmpty, createUser } = await import('../../src/admin/users.js');

const ORIGIN = 'http://127.0.0.1:3094';
const BASE = `${ORIGIN}/admin/api`;
let server: FastifyInstance;
beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  await seedOwnerIfEmpty();
  await createUser('ana', 'pw-ana', 'agent');
  const conn = await db();
  const bdt = (await conn.query<{ id: number }>("INSERT INTO markets (code, name, default_lang, ai_market) VALUES ('BDT', 'BDT', 'en', 'PH') RETURNING id")).rows[0]!.id;
  for (const c of ['BDJOY', 'GOLDBD']) await conn.query('INSERT INTO companies (market_id, name) VALUES ($1, $2)', [bdt, c]);
  server = await buildServer();
  await server.listen({ port: 3094, host: '127.0.0.1' });
});
afterAll(async () => { await server?.close(); await (await db()).close(); });

async function login(user: string, password: string): Promise<string> {
  const r = await fetch(`${BASE}/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user, password }) });
  return r.headers.get('set-cookie')!.split(';')[0]!;
}
const api = (cookie: string, method: string, query = '', body?: unknown) => fetch(`${BASE}/markets/BDT/quick-menu${query}`, {
  method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
});
const widgetMenu = async (company: string) => ((await (await fetch(`${ORIGIN}/chatbot/menu?market=PH&company=${company}`)).json()) as any).menu as any[];
const labels = (t: any[]) => t.map((n) => n.label);
const leaves = (t: any[]): string[] => t.flatMap((n) => (n.subs ? leaves(n.subs) : [n.text]));

const BDT_MENU = [
  { label: 'Deposit', icon: '⬇️', subs: [{ label: 'How to Deposit-bKash', text: 'How can I deposit using bKash?' }, { label: 'Min Deposit', text: 'What is the minimum deposit amount?' }] },
  { label: 'Withdrawal', subs: [{ label: 'How to Withdraw?', text: 'How can I withdraw?' }] },
];

test('a BDT brand gets no PH menu until BDT has one; then the market menu; a brand copy wins; reset goes back', async () => {
  expect(await widgetMenu('BDJOY')).toEqual([]);                       // never GCash / PayMaya
  expect(leaves(await widgetMenu('Winmaya'))).toContain('How can I deposit using GCash?'); // home market: built-in, unchanged

  const owner = await login('admin', 'sekret');
  expect((await api(owner, 'PUT', '', { tree: [{ label: 'Deposit' }] })).status).toBe(400); // invalid → refused
  expect((await api(owner, 'PUT', '', { tree: BDT_MENU })).status).toBe(200);
  expect(leaves(await widgetMenu('BDJOY'))).toEqual(['How can I deposit using bKash?', 'What is the minimum deposit amount?', 'How can I withdraw?']);
  expect(labels(await widgetMenu('GOLDBD'))).toEqual(['Deposit', 'Withdrawal']);

  const own = [{ label: 'Lucky Dice', icon: '🎲', text: 'What is the Lucky Dice promotion?' }, ...BDT_MENU];
  expect((await api(owner, 'PUT', '', { company: 'BDJOY', tree: own })).status).toBe(200);
  expect(labels(await widgetMenu('BDJOY'))).toEqual(['Lucky Dice', 'Deposit', 'Withdrawal']);
  expect(labels(await widgetMenu('GOLDBD'))).toEqual(['Deposit', 'Withdrawal']);       // other brand: market menu

  const cfg = await (await api(owner, 'GET', '?company=BDJOY')).json() as any;
  expect(cfg).toMatchObject({ ok: true, source: 'brand', customised: ['BDJOY'], updatedBy: 'admin' });
  expect((await (await api(owner, 'GET', '?company=GOLDBD')).json() as any).source).toBe('market');
  expect((await api(owner, 'PUT', '', { company: 'WINMAYA', tree: BDT_MENU })).status).toBe(400); // not a BDT brand

  expect((await api(owner, 'DELETE', '?company=BDJOY')).status).toBe(200);
  expect(labels(await widgetMenu('BDJOY'))).toEqual(['Deposit', 'Withdrawal']);
});

test('only owners / managers can change a menu', async () => {
  const agent = await login('ana', 'pw-ana');
  expect((await api(agent, 'PUT', '', { tree: BDT_MENU })).status).toBe(403);
  expect((await api(agent, 'GET')).status).toBe(403);
});

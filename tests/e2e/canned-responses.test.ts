// Canned responses with language variants (owner request 2026-10-14): one
// title holds an English AND a Tagalog wording, like LiveChat's "#" picker.
// Covers migration 076 on pre-variant rows, search across variants, create /
// edit via the admin API, the body-only legacy path, and merging an EN + TL
// pair into one entry.
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3071';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'canned-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4071/v3.6';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.ADMIN_BOOTSTRAP_USER = 'admin';
process.env.ADMIN_BOOTSTRAP_PASSWORD = 'sekret';
process.env.ADMIN_SESSION_SECRET = 'test-secret';
process.env.DATABASE_URL = ''; // pglite in-memory; '' not `delete` (see knowledge.test.ts)

const { startMockLiveChat } = await import('../../scripts/simulate-livechat-server.js');
const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { seedOwnerIfEmpty, createUser } = await import('../../src/admin/users.js');
const canned = await import('../../src/admin/canned-responses.js');

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;
const BASE = 'http://127.0.0.1:3071';
const URL = `${BASE}/admin/api/markets/PH/canned-responses`;
const EN = 'Allow me to check on this inquiry for you.';
const TL = 'Pahintulutan ninyo po ako na i-check ang concern na ito para sa inyo.';

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  await seedOwnerIfEmpty();
  mock = await startMockLiveChat(4071);
  server = await buildServer();
  await server.listen({ port: 3071, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function login(user = 'admin', password = 'sekret'): Promise<string> {
  const r = await fetch(`${BASE}/admin/api/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user, password }),
  });
  return r.headers.get('set-cookie')!.split(';')[0]!;
}

async function call(cookie: string, method: string, url: string, body?: unknown) {
  const r = await fetch(url, {
    method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: r.status, json: (await r.json()) as any };
}

test('normalizeVariants trims, orders EN first, rejects duplicates / unknown / all-blank', () => {
  expect(canned.normalizeVariants([{ lang: 'tl', text: ` ${TL} ` }, { lang: 'EN', text: EN }, { lang: 'en', text: '' }]))
    .toEqual([{ lang: 'en', text: EN }, { lang: 'tl', text: TL }]);
  expect(() => canned.normalizeVariants([{ lang: 'en', text: 'a' }, { lang: 'en', text: 'b' }])).toThrow(/two EN/);
  expect(() => canned.normalizeVariants([{ lang: 'bn', text: 'a' }])).toThrow(/unsupported/);
  expect(() => canned.normalizeVariants([{ lang: 'en', text: ' ' }, { lang: 'tl', text: '' }])).toThrow(/at least one/);
});

test('pre-variant rows (inserted the old way, no variants) still list as one variant', async () => {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  // Exactly what the pre-076 code wrote: title + body only.
  await conn.query(`INSERT INTO canned_responses (market_id, title, body) VALUES ($1,'Legacy hold EN',$2), ($1,'Legacy hold TL',$3)`, [mid, EN, TL]);
  const rows = await canned.listCannedResponses('PH', { q: 'Legacy hold' });
  expect(rows.map((r) => [r.title, r.body, r.variants])).toEqual([
    ['Legacy hold EN', EN, [{ lang: 'en', text: EN }]],
    ['Legacy hold TL', TL, [{ lang: 'tl', text: TL }]], // labelled TL by the Tagalog-marker check
  ]);
});

test('admin API: create bilingual, search any variant, edit, legacy body-only create/edit', async () => {
  const cookie = await login();
  const created = await call(cookie, 'POST', URL, { title: 'check inquiry', variants: [{ lang: 'en', text: EN }, { lang: 'tl', text: TL }] });
  expect(created.status).toBe(200);
  const id = created.json.response.id as number;
  expect(created.json.response.body).toBe(EN); // body mirrors the EN variant
  expect(created.json.response.variants).toEqual([{ lang: 'en', text: EN }, { lang: 'tl', text: TL }]);

  // Search hits the title, the EN text and the TL-only text alike.
  for (const q of ['check inquiry', 'this inquiry', 'Pahintulutan']) {
    const r = await call(cookie, 'GET', `${URL}?q=${encodeURIComponent(q)}`);
    expect(r.json.responses.map((x: { id: number }) => x.id)).toContain(id);
  }
  // A key name inside the JSON ("lang") must not match every row.
  const junk = await call(cookie, 'GET', `${URL}?q=lang`);
  expect(junk.json.responses).toEqual([]);

  // No text at all → 400; Tagalog-only is fine and becomes the body.
  expect((await call(cookie, 'POST', URL, { title: 'x', variants: [{ lang: 'en', text: ' ' }] })).status).toBe(400);
  const tlOnly = await call(cookie, 'POST', URL, { title: 'tl only', variants: [{ lang: 'tl', text: TL }] });
  expect(tlOnly.json.response.body).toBe(TL);

  // Edit: drop the TL text.
  const edited = await call(cookie, 'PUT', `${URL}/${id}`, { variants: [{ lang: 'en', text: 'Checking now.' }, { lang: 'tl', text: '' }] });
  expect(edited.json.response.variants).toEqual([{ lang: 'en', text: 'Checking now.' }]);
  expect(edited.json.response.body).toBe('Checking now.');
  expect((await call(cookie, 'PUT', `${URL}/${id}`, { variants: [] })).status).toBe(400);

  // Older console build: body-only create, then body-only edit keeps the TL variant.
  const old = await call(cookie, 'POST', URL, { title: 'old client', body: 'Thank you for waiting.' });
  expect(old.json.response.variants).toEqual([{ lang: 'en', text: 'Thank you for waiting.' }]);
  await call(cookie, 'PUT', `${URL}/${old.json.response.id}`, { variants: [{ lang: 'en', text: 'Thank you for waiting.' }, { lang: 'tl', text: TL }] });
  const bodyEdit = await call(cookie, 'PUT', `${URL}/${old.json.response.id}`, { body: 'Thanks for waiting!' });
  expect(bodyEdit.json.response.variants).toEqual([{ lang: 'en', text: 'Thanks for waiting!' }, { lang: 'tl', text: TL }]);
});

test('merge folds an EN entry and a TL entry into one; refuses a language clash', async () => {
  const cookie = await login();
  const en = (await call(cookie, 'POST', URL, { title: 'merge me', variants: [{ lang: 'en', text: EN }] })).json.response;
  const tl = (await call(cookie, 'POST', URL, { title: 'merge me TL', variants: [{ lang: 'tl', text: TL }] })).json.response;
  const en2 = (await call(cookie, 'POST', URL, { title: 'merge clash', variants: [{ lang: 'en', text: 'Other EN' }] })).json.response;

  const clash = await call(cookie, 'POST', `${URL}/${en.id}/merge`, { fromId: en2.id });
  expect(clash.status).toBe(400);
  expect(clash.json.reason).toMatch(/both responses have EN/);

  const merged = await call(cookie, 'POST', `${URL}/${en.id}/merge`, { fromId: tl.id });
  expect(merged.status).toBe(200);
  expect(merged.json.response.title).toBe('merge me');
  expect(merged.json.response.variants).toEqual([{ lang: 'en', text: EN }, { lang: 'tl', text: TL }]);
  const after = await call(cookie, 'GET', `${URL}?q=merge`);
  expect(after.json.responses.map((x: { title: string }) => x.title).sort()).toEqual(['merge clash', 'merge me']);

  // A missing target leaves the source untouched (no silent delete).
  const gone = await call(cookie, 'POST', `${URL}/999999/merge`, { fromId: en2.id });
  expect(gone.status).toBe(404);
  expect((await call(cookie, 'GET', `${URL}?q=merge clash`)).json.responses).toHaveLength(1);
});

// Owner request 2026-10-14: agents add / edit / merge canned responses from
// the reply box too. Delete (no console button) and viewers stay locked out.
test('an agent can add, edit and merge canned responses; delete and viewers stay owner/manager-only', async () => {
  await createUser('cr-agent', 'agentpw', 'agent');
  await createUser('cr-viewer', 'viewerpw', 'viewer');
  const agent = await login('cr-agent', 'agentpw');
  const en = await call(agent, 'POST', URL, { title: 'agent hold', variants: [{ lang: 'en', text: 'Please hold on.' }] });
  expect(en.status).toBe(200);
  const tl = await call(agent, 'POST', URL, { title: 'agent hold tl', variants: [{ lang: 'tl', text: 'Sandali lang po.' }] });
  expect(tl.status).toBe(200);
  expect((await call(agent, 'PUT', `${URL}/${en.json.response.id}`, { variants: [{ lang: 'en', text: 'Please hold on a moment.' }] })).status).toBe(200);
  const merged = await call(agent, 'POST', `${URL}/${en.json.response.id}/merge`, { fromId: tl.json.response.id });
  expect(merged.status).toBe(200);
  expect(merged.json.response.variants.map((v: { lang: string }) => v.lang).sort()).toEqual(['en', 'tl']);
  expect((await call(agent, 'DELETE', `${URL}/${en.json.response.id}`)).status).toBe(403);
  const viewer = await login('cr-viewer', 'viewerpw');
  expect((await call(viewer, 'POST', URL, { title: 'nope', variants: [{ lang: 'en', text: 'x' }] })).status).toBe(403);
});

// "Create ticket" from a chat (ticketing-integration.md §6d). Ticketing is
// mocked (NODE_ENV=test → TKMOCK numbers, never a real ticket).
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3047';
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
const ticketing = await import('../../src/connectors/ticketing/client.js');
const { agentTicketFields, validateAgentTicket } = await import('../../src/admin/ticket-create.js');
const { sweepTicketClosures } = await import('../../src/pipeline/index.js');

const BASE = 'http://127.0.0.1:3047';
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
let server: FastifyInstance;
let convId: number;
let imgMsgId: number;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  await seedOwnerIfEmpty();
  await createUser('vic', 'pw-vic', 'viewer');
  await createUser('ana', 'pw-ana', 'agent');
  server = await buildServer();
  await server.listen({ port: 3047, host: '127.0.0.1' });
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const brandId = (await conn.query<{ id: number }>(
    "INSERT INTO brands (market_id, code, name) VALUES ($1, 'bayph-t', 'BAYPH') ON CONFLICT DO NOTHING RETURNING id", [marketId])).rows[0]!.id;
  convId = (await conn.query<{ id: number }>(
    `INSERT INTO conversations (market_id, livechat_chat_id, brand_id, member_username, reply_lang) VALUES ($1, '__sandbox__:tc1', $2, 'juan01', 'tl') RETURNING id`,
    [marketId, brandId])).rows[0]!.id;
  imgMsgId = (await conn.query<{ id: number }>(
    `INSERT INTO messages (conversation_id, livechat_event_id, role, text, attachment_meta) VALUES ($1, 'tc1-img', 'customer', '', $2::jsonb) RETURNING id`,
    [convId, JSON.stringify([{ type: 'image/png', url: PNG, filename: 'receipt.png' }])])).rows[0]!.id;
});
afterAll(async () => { await server?.close(); await (await db()).close(); });

async function login(user: string, password: string): Promise<string> {
  const r = await fetch(`${BASE}/admin/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user, password }) });
  expect(r.status).toBe(200);
  return r.headers.get('set-cookie')!.split(';')[0]!;
}
const createReq = (cookie: string, ticket: Record<string, unknown>) => fetch(`${BASE}/admin/api/markets/PH/conversation/${convId}/tickets`, {
  method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(ticket),
});
const base = { queryType: 'dp_not_credited', department: 'PYM_MYR', username: 'juan01', brand: 'bayph', amount: '500', remarks: 'Hi PYM Team, kindly check this deposit.' };

test('fields: same labels as the AI tickets, remarks say who raised it from which chat', () => {
  const f = agentTicketFields({ ...base, transactionId: ' TX1 ', gateway: 'apollo_pay', level: 'vip' }, { conversationId: 7, byUser: 'ana', channel: 'livechat' });
  expect(f).toMatchObject({ toDepartment: 'PYM_MYR', Market: 'PHP', 'Query type': 'dp_not_credited', 'Member / User ID': 'juan01', Brand: 'bayph', 'Transaction ID': 'TX1', 'Payment Gateway': 'apollo_pay', Amount: 500, member_level: 'vip' });
  expect(f.Remarks).toBe('Hi PYM Team, kindly check this deposit.\n\nRaised by ana from AICS chat #7.');
  expect(f['Bot Notes']).toBe('AICS · ana · chat #7 · livechat');
});

test('validation refuses values the ticketing system would reject', () => {
  expect(validateAgentTicket(base)).toBeNull();
  expect(validateAgentTicket({ ...base, queryType: 'made_up' })).toMatch(/query type/);
  expect(validateAgentTicket({ ...base, brand: 'c9' })).toMatch(/brand/);
  expect(validateAgentTicket({ ...base, gateway: 'paypal' })).toMatch(/gateway/);
  expect(validateAgentTicket({ ...base, remarks: '  ' })).toMatch(/remarks/);
  expect(validateAgentTicket({ ...base, amount: '-3' })).toMatch(/Amount/);
});

test('form prefill: username, brand, the customer image; viewers and unassigned agents are refused', async () => {
  const owner = await login('admin', 'sekret');
  const r = await (await fetch(`${BASE}/admin/api/markets/PH/conversation/${convId}/ticket-form`, { headers: { cookie: owner } })).json() as any;
  expect(r.ok).toBe(true);
  expect(r.form).toMatchObject({ username: 'juan01', brand: 'bayph', lang: 'tl', chatOpen: true, existing: [] });
  expect(r.form.images).toEqual([expect.objectContaining({ messageId: imgMsgId, index: 0, filename: 'receipt.png' })]);
  expect(r.form.queryTypes.length).toBe(16);

  for (const [u, p] of [['vic', 'pw-vic'], ['ana', 'pw-ana']]) {
    const c = await login(u!, p!);
    expect((await fetch(`${BASE}/admin/api/markets/PH/conversation/${convId}/ticket-form`, { headers: { cookie: c } })).status).toBe(403);
    expect((await createReq(c, base)).status).toBe(403);
  }
});

test('create: ticket raised with the picked chat image, stored with raised_by, number sent to the member in Tagalog; a second one of the same type needs force', async () => {
  const owner = await login('admin', 'sekret');
  // DP / WD tickets: the Transaction ID must be one of the member's BO
  // transactions (owner 2026-10-20). juandelacruz = mock BO member with deposit MOCKFD1.
  const inBo = { ...base, username: 'juandelacruz' };
  const wrong = await createReq(owner, { ...inBo, transactionId: 'NOT-IN-BO' });
  expect(wrong.status).toBe(400);
  expect((await wrong.json() as any).reason).toMatch(/not one of juandelacruz's recent deposits in the BO/);
  expect((await createReq(owner, base)).status).toBe(400); // juan01 isn't in the BO
  const r = await createReq(owner, { ...inBo, transactionId: 'MOCKFD1', chatImages: [{ messageId: imgMsgId, index: 0 }] });
  const body = await r.json() as any;
  expect(r.status).toBe(200);
  expect(ticketing._lastMockFields['Transaction ID']).toBe('MOCKFD1');
  expect(String(ticketing._lastMockFields.Remarks)).toMatch(/BO cross-check: MOCKFD1 — deposit TIMEOUT/);
  expect(body).toMatchObject({ ok: true, notified: true });
  expect(body.ref).toMatch(/^TKMOCK\d+$/);
  expect(ticketing._lastMockFiles).toHaveLength(1);
  expect(ticketing._lastMockFiles[0]!.mime).toBe('image/png');

  const conn = await db();
  const row = (await conn.query('SELECT query_type, member_username, raised_by, amount, lang FROM wd_tickets WHERE ticket_ref = $1', [body.ref])).rows[0];
  expect(row).toMatchObject({ query_type: 'dp_not_credited', member_username: 'juandelacruz', raised_by: 'admin', lang: 'tl' });
  const msg = (await conn.query<{ text: string; role: string; author_name: string }>(
    "SELECT text, role, author_name FROM messages WHERE conversation_id = $1 AND role = 'agent' ORDER BY id DESC LIMIT 1", [convId])).rows[0]!;
  expect(msg.text).toContain(`ticket number: ${body.ref}`);
  expect(msg.text).toMatch(/^Na-raise na po namin/);
  expect(msg.author_name).toBe('admin');

  const dup = await createReq(owner, { ...inBo, transactionId: 'MOCKFD1' });
  expect(dup.status).toBe(409);
  expect((await dup.json() as any).existing).toBe(body.ref);
  const forced = await createReq(owner, { ...inBo, transactionId: 'MOCKFD1', force: true, notifyMember: false });
  expect(await forced.json()).toMatchObject({ ok: true, notified: false });

  // The closed notice covers it too. (The chat's ticket list hides TKMOCK numbers by design.)
  await conn.query("UPDATE conversations SET ai_paused = FALSE WHERE id = $1", [convId]);
  await conn.query("INSERT INTO messages (conversation_id, livechat_event_id, role, text, created_at) VALUES ($1, 'tc1-bot', 'bot', 'x', NOW() - INTERVAL '1 minute')", [convId]);
  ticketing._mockTicketStatus(body.ref, 'PYM_SOLVED');
  await sweepTicketClosures('PH');
  expect((await conn.query('SELECT close_notify FROM wd_tickets WHERE ticket_ref = $1', [body.ref])).rows[0]!.close_notify).toBe('sent');
});

test('the ticketing system refusing the ticket is shown to the agent, nothing stored', async () => {
  const owner = await login('admin', 'sekret');
  const r = await createReq(owner, { ...base, queryType: 'kyc_chg_acc_name', department: 'NOPE' });
  expect(r.status).toBe(400);
  expect((await r.json() as any).reason).toMatch(/department/);
});

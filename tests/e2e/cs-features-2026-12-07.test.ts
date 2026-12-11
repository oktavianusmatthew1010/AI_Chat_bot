// Owner 2026-12-07 ("kerjakan nomor 1, 2 dan 3"), through the real webhook +
// admin API:
//  1. support tickets: number sent to the customer on create, internal
//     comments, SLA due time / overdue, Resolved → customer told once,
//     a ticket without a chat;
//  2. business hours: a handoff outside them tells the customer when the team
//     is back; a brand's own schedule beats the market's; off = old behaviour;
//  3. "✨ Saran AI": a KB-grounded draft for the agent, none without KB, only
//     for someone on the chat.
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3048';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'cs-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4068/v3.6';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.ADMIN_SESSION_SECRET = 'test-secret';
process.env.DATABASE_URL = ''; // pglite in-memory

const { startMockLiveChat } = await import('../../scripts/simulate-livechat-server.js');
const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { flushQueue } = await import('../../src/queue/index.js');
const { createUser } = await import('../../src/admin/users.js');
const { upsertChunks } = await import('../../src/retrieval/pgvector.js');

const BASE = 'http://127.0.0.1:3048';
const M = `${BASE}/admin/api/markets/PH`;
let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;
let mid: number; let brandId: number; let support: number;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  mock = await startMockLiveChat(4068);
  server = await buildServer();
  await server.listen({ port: 3048, host: '127.0.0.1' });
  const conn = await db();
  mid = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code='PH'`)).rows[0]!.id;
  await conn.query(`INSERT INTO brands (market_id, code, name) VALUES ($1, 'csf-test', 'CsfBrand') ON CONFLICT DO NOTHING`, [mid]);
  brandId = (await conn.query<{ id: number }>(`SELECT id FROM brands WHERE code='csf-test'`)).rows[0]!.id;
  support = (await conn.query<{ id: number }>(`INSERT INTO team_groups (market_id, name) VALUES ($1, 'Support') RETURNING id`, [mid])).rows[0]!.id;
  await conn.query(`UPDATE brands SET assigned_team_group_id=$1 WHERE id=$2`, [support, brandId]);
  await createUser('boss', 'pw-boss', 'owner');
  // Nobody accepting → every handoff lands in the queue.
  for (const [name, group] of [['ana', support], ['carl', null]] as const) {
    const u = await createUser(name, 'pw-' + name, 'agent');
    const a = (await conn.query<{ id: number }>(`INSERT INTO team_agents (market_id, name, group_id, status, admin_user_id) VALUES ($1, $2, $3, 'not_accepting', $4) RETURNING id`, [mid, name, group, u.id])).rows[0]!.id;
    if (group) await conn.query('INSERT INTO team_agent_groups (agent_id, group_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [a, group]);
  }
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function login(user: string): Promise<string> {
  const r = await fetch(`${BASE}/admin/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user, password: 'pw-' + user }) });
  expect(r.status).toBe(200);
  return r.headers.get('set-cookie')!.split(';')[0]!;
}
async function sendText(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch(`${BASE}/livechat/webhook/PH`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ webhook_id: 'wh', secret_key: 'cs-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'message', author_id: 'cust-uuid', created_at: new Date().toISOString(), text, visibility: 'all' } } }),
  });
  await flushQueue();
}
/** A customer chat on CsfBrand that asked for a human. */
async function handedOffChat(chatId: string): Promise<number> {
  await sendText('hi', chatId, `${chatId}-e0`);
  const conn = await db();
  const id = (await conn.query<{ id: number }>(`UPDATE conversations SET brand_id=$1, reply_lang='en' WHERE livechat_chat_id=$2 RETURNING id`, [brandId, chatId])).rows[0]!.id;
  await sendText('please connect me to a human agent', chatId, `${chatId}-e1`);
  return id;
}
const botTexts = async (convId: number): Promise<string[]> =>
  (await (await db()).query<{ text: string }>(`SELECT text FROM messages WHERE conversation_id=$1 AND role <> 'customer' ORDER BY id`, [convId])).rows.map((r) => r.text ?? '');
const json = async (r: Response): Promise<any> => r.json();
const put = (cookie: string, path: string, body: unknown) => fetch(`${M}${path}`, { method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const post = (cookie: string, path: string, body?: unknown) => fetch(`${M}${path}`, { method: 'POST', headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });

/** Today's weekday in Jakarta, and a schedule open only on another day. */
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const todayJkt = DAYS[new Date(Date.now() + 7 * 3_600_000).getUTCDay()]!;
const otherDay = DAYS[(DAYS.indexOf(todayJkt) + 3) % 7]!;
const ALL_DAY = { open: '00:00', close: '23:59' };

let ticketChat: number;

test('business hours: closed notice outside hours, brand override, off = unchanged', async () => {
  const boss = await login('boss');
  // Validation
  expect((await put(boss, '/business-hours', { enabled: true, timezone: 'Mars/Base', days: { mon: ALL_DAY } })).status).toBe(400);
  expect((await put(boss, '/business-hours', { enabled: true, timezone: 'Asia/Jakarta', days: { mon: { open: '18:00', close: '09:00' } } })).status).toBe(400);
  // An agent cannot change it
  expect((await put(await login('ana'), '/business-hours', { enabled: false, timezone: 'Asia/Jakarta', days: {} })).status).toBe(403);

  // Market: open only on another day → closed now
  let r = await json(await put(boss, '/business-hours', { enabled: true, timezone: 'Asia/Jakarta', days: { [otherDay]: { open: '09:00', close: '18:00' } } }));
  expect(r.ok).toBe(true);
  expect(r.openNow).toBe(false);

  ticketChat = await handedOffChat('bh-1');
  const texts = await botTexts(ticketChat);
  const closedIdx = texts.findIndex((t) => /outside working hours/.test(t));
  expect(closedIdx).toBeGreaterThanOrEqual(0);
  // The queue card still follows (keeps "Continue with AI").
  expect(texts.slice(closedIdx + 1).some((t) => /in line for the next available teammate/.test(t))).toBe(true);

  // Brand's own schedule (open all week) beats the market's closed one
  const conn = await db();
  await conn.query(`INSERT INTO companies (market_id, name) VALUES ($1, 'CsfBrand') ON CONFLICT DO NOTHING`, [mid]);
  const allWeek = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, ALL_DAY]));
  expect((await put(boss, '/companies/CsfBrand/business-hours', { hours: { enabled: true, timezone: 'Asia/Jakarta', days: allWeek } })).status).toBe(200);
  expect((await json(await fetch(`${M}/companies/CsfBrand/business-hours`, { headers: { cookie: boss } }))).inherit).toBe(false);
  const open = await handedOffChat('bh-2');
  expect((await botTexts(open)).some((t) => /outside working hours/.test(t))).toBe(false);

  // Back to the market's schedule, then the schedule off → no notice
  expect((await put(boss, '/companies/CsfBrand/business-hours', { inherit: true })).status).toBe(200);
  expect((await put(boss, '/business-hours', { enabled: false, timezone: 'Asia/Jakarta', days: {} })).status).toBe(200);
  const off = await handedOffChat('bh-3');
  const offTexts = await botTexts(off);
  expect(offTexts.some((t) => /outside working hours/.test(t))).toBe(false);
  expect(offTexts.some((t) => /in line for the next available teammate/.test(t))).toBe(true);
}, 90_000);

test('support tickets: notify on create, comments, SLA / overdue, Resolved notifies once, no-chat ticket', async () => {
  const boss = await login('boss'); const ana = await login('ana');

  // SLA: owner only; custom hours apply to new tickets
  expect((await put(ana, '/support-tickets/sla', { urgent: 1, high: 2, normal: 3, low: 4 })).status).toBe(403);
  expect((await put(boss, '/support-tickets/sla', { urgent: 0, high: 2, normal: 3, low: 4 })).status).toBe(400);
  expect((await put(boss, '/support-tickets/sla', { urgent: 1, high: 2, normal: 3, low: 4 })).status).toBe(200);
  expect((await json(await fetch(`${M}/support-tickets/meta`, { headers: { cookie: boss } }))).sla).toEqual({ urgent: 1, high: 2, normal: 3, low: 4 });

  let r = await post(boss, '/support-tickets', { conversationId: ticketChat, title: 'Order belum sampai', category: 'Order / Pengiriman', priority: 'urgent', description: 'Customer menunggu 5 hari', groupId: support });
  const created = await json(r);
  expect(r.status).toBe(200);
  expect(created.notified).toBe(true);
  const ref = created.ref as string;
  expect((await botTexts(ticketChat)).some((t) => t.includes(ref) && /ticket number/.test(t))).toBe(true);

  let d = (await json(await fetch(`${M}/support-tickets/${ref}`, { headers: { cookie: ana } }))).ticket;
  const due = Date.parse(d.dueAt) - Date.parse(d.createdAt);
  expect(due).toBeGreaterThan(3_590_000); expect(due).toBeLessThan(3_610_000); // urgent = 1 h
  expect(d.overdue).toBe(false);
  expect(d.events.map((e: { kind: string }) => e.kind)).toEqual(['created', 'notify']);

  // Comment (multipart, with a file)
  const fd = new FormData();
  fd.append('comment', JSON.stringify({ body: 'Sudah cek ke kurir, paket tertahan di gudang.' }));
  fd.append('file', new Blob([Buffer.from('%PDF-1.4 test')], { type: 'application/pdf' }), 'resi.pdf');
  r = await fetch(`${M}/support-tickets/${ref}/comments`, { method: 'POST', headers: { cookie: ana }, body: fd });
  expect(r.status).toBe(200);
  d = (await json(await fetch(`${M}/support-tickets/${ref}`, { headers: { cookie: boss } }))).ticket;
  expect(d.comments).toHaveLength(1);
  expect(d.comments[0].author).toBe('ana');
  expect(d.comments[0].files.map((f: { name: string }) => f.name)).toEqual(['resi.pdf']);
  expect(d.files).toEqual([]); // comment files are not ticket files
  expect(d.commentCount).toBe(1);

  // Overdue
  await (await db()).query(`UPDATE support_tickets SET due_at = NOW() - interval '1 minute' WHERE ref = $1`, [ref]);
  let list = await json(await fetch(`${M}/support-tickets?overdue=1`, { headers: { cookie: boss } }));
  expect(list.tickets.map((t: { ref: string }) => t.ref)).toEqual([ref]);
  expect(list.tickets[0].overdue).toBe(true);
  // Priority change recomputes the due time from creation (low = 4 h → not overdue)
  expect((await put(boss, `/support-tickets/${ref}`, {})).status).toBe(404); // PUT isn't a route
  r = await fetch(`${M}/support-tickets/${ref}`, { method: 'PATCH', headers: { cookie: boss, 'content-type': 'application/json' }, body: JSON.stringify({ priority: 'low' }) });
  expect(r.status).toBe(200);
  list = await json(await fetch(`${M}/support-tickets?overdue=1`, { headers: { cookie: boss } }));
  expect(list.tickets).toEqual([]);

  // Resolved → customer told once
  const patch = (body: unknown) => fetch(`${M}/support-tickets/${ref}`, { method: 'PATCH', headers: { cookie: ana, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect((await json(await patch({ status: 'resolved' }))).notified).toBe(true);
  const resolvedMsgs = () => botTexts(ticketChat).then((ts) => ts.filter((t) => t.includes(ref) && /has been resolved/.test(t)));
  expect(await resolvedMsgs()).toHaveLength(1);
  await patch({ status: 'in_progress' });
  expect((await json(await patch({ status: 'resolved' }))).notified).toBeUndefined();
  expect(await resolvedMsgs()).toHaveLength(1);

  // No notification when unticked
  r = await post(boss, '/support-tickets', { conversationId: ticketChat, title: 'Cek refund', category: 'Lainnya', priority: 'normal', description: 'x', groupId: support, notifyCustomer: false });
  const quiet = await json(r);
  expect(quiet.notified).toBe(false);
  expect((await botTexts(ticketChat)).some((t) => t.includes(quiet.ref))).toBe(false);

  // Without a chat — an agent may raise one from the page
  r = await post(ana, '/support-tickets', { title: 'Printer kasir rusak', category: 'Teknis / Bug', priority: 'high', description: 'Tidak bisa cetak struk', groupId: support });
  const noChat = await json(r);
  expect(r.status).toBe(200);
  expect(noChat.notified).toBe(false);
  d = (await json(await fetch(`${M}/support-tickets/${noChat.ref}`, { headers: { cookie: ana } }))).ticket;
  expect(d.conversationId).toBeNull();
}, 90_000);

test('Saran AI: grounded draft for someone on the chat, none without KB', async () => {
  const boss = await login('boss'); const carl = await login('carl');
  // carl neither handles nor supervises this chat
  expect((await post(carl, `/conversation/${ticketChat}/suggest-reply`)).status).toBe(403);

  let r = await json(await post(boss, `/conversation/${ticketChat}/suggest-reply`));
  expect(r.ok).toBe(true);
  expect(r.suggestion).toBeNull();
  expect(r.reason).toMatch(/Knowledge Base/);

  await upsertChunks(mid, [{ intent: null, lang: 'en', company: null, heading: 'Talking to a human agent', text: 'Talking to a human agent\nTo talk to a human agent, type "agent" and a teammate will join during working hours.', sourceFile: 'human.md', category: 'faq' }]);
  r = await json(await post(boss, `/conversation/${ticketChat}/suggest-reply`));
  expect(r.ok).toBe(true);
  expect(r.suggestion).toMatch(/^Saran: Talking to a human agent/);
  // Nothing was sent to the customer
  expect((await botTexts(ticketChat)).some((t) => t.startsWith('Saran:'))).toBe(false);
}, 60_000);

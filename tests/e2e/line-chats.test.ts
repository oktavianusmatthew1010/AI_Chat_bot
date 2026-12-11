// LINE Chat menu (owner 2026-11-13, staging): every LINE user of the market is
// captured by the webhook — friends who never wrote too — with their LINE
// name + picture, and listed with their latest chat. Only markets with LINE.
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import http from 'node:http';
import { createHmac } from 'node:crypto';

process.env.NODE_ENV = 'test';
process.env.PORT = '3018';
process.env.DATABASE_URL = ''; // pglite in-memory
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.LINE_API_BASE_TEST = 'http://127.0.0.1:4050';

const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { flushQueue } = await import('../../src/queue/index.js');
const { listLineChats, marketHasLine } = await import('../../src/admin/line-chats.js');

const SECRET = '0123456789abcdef0123456789abcdef';
const TOKEN = 'test-line-channel-access-token-0123456789abcdefghij';
let mock: http.Server;
let server: FastifyInstance;
let thbId: number;
let co: number;
let profileCalls = 0;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  const conn = await db();
  thbId = (await conn.query<{ id: number }>(`INSERT INTO markets (code, name, default_lang, ai_market) VALUES ('THB', 'THB', 'en', 'PH') RETURNING id`)).rows[0]!.id;
  await conn.query(`INSERT INTO brands (market_id, code, name) VALUES ($1, 'jai88', 'JAI88')`, [thbId]);
  co = (await conn.query<{ id: number }>(`INSERT INTO companies (market_id, name, line_channel_secret, line_channel_token, line_enabled) VALUES ($1, 'JAI88', $2, $3, TRUE) RETURNING id`, [thbId, SECRET, TOKEN])).rows[0]!.id;
  mock = await new Promise<http.Server>((resolve) => {
    const srv = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        const path = req.url ?? '';
        res.writeHead(200, { 'content-type': 'application/json' });
        const m = /^\/v2\/bot\/profile\/(U\w+)$/.exec(path);
        if (m) { profileCalls++; return res.end(JSON.stringify({ userId: m[1], displayName: `Khun ${m[1]!.slice(1, 5)}`, pictureUrl: `https://profile.line-scdn.net/${m[1]}` })); }
        res.end('{}');
      });
    });
    srv.listen(4050, '127.0.0.1', () => resolve(srv));
  });
  server = await buildServer();
  await server.listen({ port: 3018, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await new Promise((r) => mock?.close(r));
  await (await db()).close();
});

let seq = 0;
async function post(events: unknown[]): Promise<void> {
  const body = JSON.stringify({ destination: 'Ubot', events });
  const sig = createHmac('sha256', SECRET).update(body).digest('base64');
  const r = await fetch(`http://127.0.0.1:3018/line/webhook/c/${co}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-line-signature': sig }, body });
  expect(r.status).toBe(200);
  await flushQueue();
  await new Promise((res) => setTimeout(res, 300)); // the contact is recorded without await
}
const ev = (user: string, type: string, extra: Record<string, unknown> = {}) => ({
  type, mode: 'active', timestamp: Date.now(), source: { type: 'user', userId: user }, webhookEventId: `ev-${++seq}`, replyToken: `rt-${seq}`, ...extra,
});

test('a friend who never wrote is captured with their LINE name + picture', async () => {
  await post([ev('Ufriend01', 'follow')]);
  const r = (await listLineChats('THB', {}))!;
  const row = r.rows.find((x) => x.chatKey === `line:${thbId}:${co}:Ufriend01`)!;
  expect(row).toMatchObject({ name: 'Khun frie', pictureUrl: 'https://profile.line-scdn.net/Ufriend01', brand: 'JAI88', following: true });
  expect(['none', 'ai']).toContain(row.status); // follow opens a greeting chat on some setups
});

test('a member who writes is listed with their latest chat and message; the profile is fetched once', async () => {
  const before = profileCalls;
  await post([ev('Uwriter01', 'message', { message: { id: `m${seq}`, type: 'text', text: 'ถอนเงินยังไม่เข้าค่ะ' } })]);
  await post([ev('Uwriter01', 'message', { message: { id: `m${seq}`, type: 'text', text: 'ช่วยด้วยค่ะ' } })]);
  expect(profileCalls - before).toBe(1);
  const r = (await listLineChats('THB', { q: 'Khun writ' }))!;
  expect(r.rows).toHaveLength(1);
  const row = r.rows[0]!;
  expect(row.conversationId).toBeGreaterThan(0);
  expect(row.status).not.toBe('none');
  expect(row.lastText).toBeTruthy();
  expect(r.companies).toEqual(['JAI88']);
});

test('blocking the OA (unfollow) is shown; following again clears it', async () => {
  await post([ev('Ublock01', 'follow')]);
  await post([{ type: 'unfollow', mode: 'active', timestamp: Date.now(), source: { type: 'user', userId: 'Ublock01' }, webhookEventId: `ev-${++seq}` }]);
  let row = (await listLineChats('THB', { q: 'Ublock01' }))!.rows[0]!;
  expect(row.following).toBe(false);
  await post([ev('Ublock01', 'follow')]);
  row = (await listLineChats('THB', { q: 'Ublock01' }))!.rows[0]!;
  expect(row.following).toBe(true);
});

test('status filter and the market check', async () => {
  const none = (await listLineChats('THB', { status: 'closed' }))!;
  expect(none.rows.every((x) => x.status === 'closed')).toBe(true);
  expect(await marketHasLine('THB')).toBe(true);
  expect(await marketHasLine('PH')).toBe(false);
});

test('the menu endpoints answer only signed-in users', async () => {
  const r = await fetch('http://127.0.0.1:3018/admin/api/markets/THB/line-chats');
  expect(r.status).toBe(401);
});

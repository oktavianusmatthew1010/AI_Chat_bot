// LINE replies through chat.line.biz (owner 2026-11-13, staging): once a
// member's chat is linked, AI and agent TEXT replies go through the LINE OA
// Manager send request (free) instead of Messaging API push (counts against
// the quota). Buttons / images and any failure use the official API.
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import http from 'node:http';
import { createHmac } from 'node:crypto';

process.env.NODE_ENV = 'test';
process.env.PORT = '3017';
process.env.DATABASE_URL = ''; // pglite in-memory
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.LINE_API_BASE_TEST = 'http://127.0.0.1:4049';

const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { flushQueue } = await import('../../src/queue/index.js');
const { sendAgentReplyToConversation } = await import('../../src/admin/conversation-reply.js');
const { _resetLineState } = await import('../../src/connectors/line/client.js');
const { _clearLineConfigCache } = await import('../../src/connectors/line/config.js');
const { _setOaBase } = await import('../../src/connectors/line/oa-manager.js');
const { listCompanyLines, saveCompanyLine, setOaChatLink, getOaChatLink } = await import('../../src/admin/line-channel.js');

const SECRET = '0123456789abcdef0123456789abcdef';
const TOKEN = 'test-line-channel-access-token-0123456789abcdefghij';
const BOT = 'U57028e9403db4020fe3b64869a9c5046';
const OTHER_BOT = 'U00000000000000000000000000000000';
const OA_CHAT = 'Ub434c46411bf0730e2a9379a4bc3ebdf';
const COOKIE = 'ses=test-session; __Host-chat-ses=test-session; XSRF-TOKEN=x';

let mock: http.Server;
let server: FastifyInstance;
let thbId: number;
let co: number;
let oaStatus = 200;
const calls: Array<{ path: string; body: any; cookie?: string; auth?: string }> = [];

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  const conn = await db();
  thbId = (await conn.query<{ id: number }>(`INSERT INTO markets (code, name, default_lang, ai_market) VALUES ('THB', 'THB', 'en', 'PH') RETURNING id`)).rows[0]!.id;
  await conn.query(`INSERT INTO brands (market_id, code, name) VALUES ($1, 'jai88', 'JAI88')`, [thbId]);
  co = (await conn.query<{ id: number }>(`INSERT INTO companies (market_id, name, line_channel_secret, line_channel_token, line_enabled) VALUES ($1, 'JAI88', $2, $3, TRUE) RETURNING id`, [thbId, SECRET, TOKEN])).rows[0]!.id;
  mock = await new Promise<http.Server>((resolve) => {
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const path = req.url ?? '';
        calls.push({ path, body: raw ? JSON.parse(raw) : undefined, cookie: req.headers.cookie, auth: req.headers.authorization });
        if (path.startsWith('/api/v1/bots/')) { res.writeHead(oaStatus, { 'content-type': 'application/json' }); return res.end(oaStatus === 200 ? '{}' : '{"message":"unauthorized"}'); }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
      });
    });
    srv.listen(4049, '127.0.0.1', () => resolve(srv));
  });
  _setOaBase('http://127.0.0.1:4049');
  server = await buildServer();
  await server.listen({ port: 3017, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await new Promise((r) => mock?.close(r));
  await (await db()).close();
});
beforeEach(async () => {
  calls.length = 0; oaStatus = 200; _resetLineState(); _clearLineConfigCache();
  await (await db()).query(`UPDATE companies SET line_oa_enabled = TRUE, line_oa_bot_id = $2, line_oa_cookie = $3, line_oa_failed_at = NULL, line_oa_error = NULL WHERE id = $1`, [co, BOT, COOKIE]);
});

let seq = 0;
async function post(events: unknown[]): Promise<void> {
  const body = JSON.stringify({ destination: 'Ubot', events });
  const sig = createHmac('sha256', SECRET).update(body).digest('base64');
  await fetch(`http://127.0.0.1:3017/line/webhook/c/${co}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-line-signature': sig }, body });
  await flushQueue();
}
const textEvent = (user: string, text: string, replyToken: string | undefined = `rt-${++seq}`) => ({
  type: 'message', mode: 'active', timestamp: Date.now(), source: { type: 'user', userId: user },
  webhookEventId: `ev-${++seq}`, ...(replyToken ? { replyToken } : {}), message: { id: `m-${seq}`, type: 'text', text },
});
const oaSends = () => calls.filter((c) => c.path.startsWith('/api/v1/bots/'));
const pushes = () => calls.filter((c) => c.path === '/v2/bot/message/push');
const replies = () => calls.filter((c) => c.path === '/v2/bot/message/reply');
async function convOf(user: string): Promise<number> {
  return (await (await db()).query<{ id: number }>(`SELECT id FROM conversations WHERE livechat_chat_id = $1`, [`line:${thbId}:${co}:${user}`])).rows[0]!.id;
}
async function openChat(user: string, link = true): Promise<number> {
  await post([textEvent(user, 'สวัสดีค่ะ')]);
  const id = await convOf(user);
  if (link) expect((await setOaChatLink('THB', id, `https://chat.line.biz/${BOT}/chat/${OA_CHAT}`, 'agent1')).ok).toBe(true);
  calls.length = 0;
  return id;
}

test('agent reply to a linked chat goes through chat.line.biz with the cookie — no push', async () => {
  const id = await openChat('Ulinked');
  const r = await sendAgentReplyToConversation('THB', id, 'สวัสดีค่ะ ยินดีให้บริการค่ะ', 'agent1');
  expect(r.ok).toBe(true);
  expect(pushes()).toHaveLength(0);
  const s = oaSends();
  expect(s).toHaveLength(1);
  expect(s[0]!.path).toBe(`/api/v1/bots/${BOT}/chats/${OA_CHAT}/messages/send`);
  expect(s[0]!.cookie).toBe(COOKIE);
  expect(s[0]!.auth).toBeUndefined(); // never the channel token
  expect(s[0]!.body).toMatchObject({ id: '', type: 'textV2', text: 'สวัสดีค่ะ ยินดีให้บริการค่ะ' });
  expect(s[0]!.body.sendId).toMatch(new RegExp(`^${OA_CHAT}_\\d{13}_\\d{8}$`));
  const n = (await (await db()).query(`SELECT 1 FROM metrics_events WHERE kind = 'line.oa_send'`)).rows.length;
  expect(n).toBeGreaterThan(0);
});

test('every message gets a new sendId', async () => {
  const id = await openChat('Usendid');
  await sendAgentReplyToConversation('THB', id, 'one', 'agent1');
  await sendAgentReplyToConversation('THB', id, 'two', 'agent1');
  const ids = oaSends().map((c) => c.body.sendId);
  expect(ids).toHaveLength(2);
  expect(new Set(ids).size).toBe(2);
});

test('the AI reply to a linked chat goes through chat.line.biz too', async () => {
  const id = await openChat('Uaibot');
  await post([textEvent('Uaibot', 'ถอนเงินยังไม่เข้าค่ะ')]);
  const bot = (await (await db()).query<{ text: string }>(`SELECT text FROM messages WHERE conversation_id = $1 AND role = 'bot' ORDER BY id DESC LIMIT 1`, [id])).rows[0];
  expect(bot?.text).toBeTruthy();
  expect(oaSends().length).toBeGreaterThan(0);
  expect(oaSends().map((c) => c.body.text).join('\n')).toContain(bot!.text.slice(0, 20));
  expect(pushes()).toHaveLength(0);
});

test('not linked → the official API, exactly as before (push for an agent reply)', async () => {
  const id = await openChat('Unolink', false);
  await sendAgentReplyToConversation('THB', id, 'hello', 'agent1');
  expect(oaSends()).toHaveLength(0);
  expect(pushes()).toHaveLength(1);
});

test('setting Not active → push, even for a linked chat', async () => {
  const id = await openChat('Uoff');
  await (await db()).query(`UPDATE companies SET line_oa_enabled = FALSE WHERE id = $1`, [co]);
  await sendAgentReplyToConversation('THB', id, 'hello', 'agent1');
  expect(oaSends()).toHaveLength(0);
  expect(pushes()).toHaveLength(1);
});

test('expired login (401) → the member still gets it by push; the company is marked failed', async () => {
  const id = await openChat('Uexpired');
  oaStatus = 401;
  const r = await sendAgentReplyToConversation('THB', id, 'hello', 'agent1');
  expect(r.ok).toBe(true);
  expect(oaSends()).toHaveLength(1); // tried once, never retried
  expect(pushes()).toHaveLength(1);
  expect(pushes()[0]!.body.messages[0].text).toBe('hello');
  const row = (await (await db()).query<{ line_oa_failed_at: Date | null; line_oa_error: string | null }>(`SELECT line_oa_failed_at, line_oa_error FROM companies WHERE id = $1`, [co])).rows[0]!;
  expect(row.line_oa_failed_at).not.toBeNull();
  expect(row.line_oa_error).toMatch(/^login expired/);
});

test('linking: a chat of another LINE account is refused; a bare id and unlink work', async () => {
  const id = await openChat('Ulinking', false);
  const bad = await setOaChatLink('THB', id, `https://chat.line.biz/${OTHER_BOT}/chat/${OA_CHAT}`, 'agent1');
  expect(bad.ok).toBe(false);
  expect((await setOaChatLink('THB', id, 'not a link', 'agent1')).ok).toBe(false);
  expect((await setOaChatLink('THB', id, OA_CHAT, 'agent1')).ok).toBe(true);
  expect((await getOaChatLink('THB', id)).oaChatId).toBe(OA_CHAT);
  expect((await setOaChatLink('THB', id, null, 'agent1')).ok).toBe(true);
  expect((await getOaChatLink('THB', id)).oaChatId).toBeNull();
});

test('settings: the cookie is write-only; Active needs the account id + cookie', async () => {
  const line = (await listCompanyLines('THB'))!;
  const c = line.companies.find((x) => x.id === co)!;
  expect(c.oa).toMatchObject({ enabled: true, botId: BOT, hasCookie: true });
  expect(JSON.stringify(line)).not.toContain('test-session');
  await (await db()).query(`UPDATE companies SET line_oa_enabled = FALSE, line_oa_cookie = NULL WHERE id = $1`, [co]);
  _clearLineConfigCache();
  expect((await saveCompanyLine('THB', co, { oaEnabled: true })).ok).toBe(false);
  expect((await saveCompanyLine('THB', co, { oaCookie: 'garbage' })).ok).toBe(false);
  expect((await saveCompanyLine('THB', co, { oaCookie: `Cookie: ${COOKIE}` })).ok).toBe(true);
  expect((await saveCompanyLine('THB', co, { oaBotId: `https://chat.line.biz/${BOT}/chat/${OA_CHAT}` })).ok).toBe(true);
  expect((await saveCompanyLine('THB', co, { oaEnabled: true })).ok).toBe(true);
  const row = (await (await db()).query<{ line_oa_cookie: string; line_oa_bot_id: string }>(`SELECT line_oa_cookie, line_oa_bot_id FROM companies WHERE id = $1`, [co])).rows[0]!;
  expect(row).toEqual({ line_oa_cookie: COOKIE, line_oa_bot_id: BOT });
});

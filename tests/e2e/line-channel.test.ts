// LINE channel for the Thailand (THB) market, end to end through the real
// server + pipeline against a stand-in LINE API (owner 2026-11-11, staging).
// One LINE account PER COMPANY: THTEST and JAI88 each have their own secret,
// token and webhook /line/webhook/c/<id>.
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';
import http from 'node:http';
import { createHmac } from 'node:crypto';

process.env.NODE_ENV = 'test';
process.env.PORT = '3016';
process.env.DATABASE_URL = ''; // pglite in-memory
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.LINE_API_BASE_TEST = 'http://127.0.0.1:4046';
process.env.LINE_PUBLIC_BASE_URL = 'https://line.test';

const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { flushQueue } = await import('../../src/queue/index.js');
const { sendAgentReplyToConversation } = await import('../../src/admin/conversation-reply.js');
const { LineBotClient, _resetLineState } = await import('../../src/connectors/line/client.js');
const { _clearLineConfigCache } = await import('../../src/connectors/line/config.js');
const { listCompanyLines, saveCompanyLine } = await import('../../src/admin/line-channel.js');

const SECRET = '0123456789abcdef0123456789abcdef';
const TOKEN = 'test-line-channel-access-token-0123456789abcdefghij';
const SECRET2 = 'fedcba9876543210fedcba9876543210';
const TOKEN2 = 'test-line-channel-access-token-jai88-0123456789abcdef';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a7e40000000049454e44ae426082', 'hex');

let mock: http.Server;
let server: FastifyInstance;
let thbId: number;
let coA: number; // THTEST
let coB: number; // JAI88
const calls: Array<{ path: string; body: any; auth?: string }> = [];
const copies: Array<{ raw: string; sig?: string }> = []; // what the owner's worker received

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  const conn = await db();
  thbId = (await conn.query<{ id: number }>(`INSERT INTO markets (code, name, default_lang, ai_market) VALUES ('THB', 'THB', 'en', 'PH') RETURNING id`)).rows[0]!.id;
  await conn.query(`INSERT INTO brands (market_id, code, name) VALUES ($1, 'th-test', 'THTEST')`, [thbId]);
  coA = (await conn.query<{ id: number }>(`INSERT INTO companies (market_id, name, line_channel_secret, line_channel_token, line_enabled) VALUES ($1, 'THTEST', $2, $3, TRUE) RETURNING id`, [thbId, SECRET, TOKEN])).rows[0]!.id;
  coB = (await conn.query<{ id: number }>(`INSERT INTO companies (market_id, name, line_channel_secret, line_channel_token, line_enabled) VALUES ($1, 'JAI88', $2, $3, TRUE) RETURNING id`, [thbId, SECRET2, TOKEN2])).rows[0]!.id;
  mock = await new Promise<http.Server>((resolve) => {
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const path = req.url ?? '';
        if (path === '/worker/JAI88') { copies.push({ raw, sig: req.headers['x-line-signature'] as string | undefined }); res.writeHead(200); return res.end('ok'); }
        calls.push({ path, body: raw ? JSON.parse(raw) : undefined, auth: req.headers.authorization });
        if (/\/v2\/bot\/message\/[^/]+\/content$/.test(path)) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG); }
        res.writeHead(200, { 'content-type': 'application/json' });
        // Each token is its own OA: the bot user id comes from the token.
        if (path === '/v2/bot/info') { const t = String(req.headers.authorization ?? '').slice(-6); return res.end(JSON.stringify({ userId: `Ubot-${t}`, basicId: `@${t}`, displayName: `OA ${t}` })); }
        res.end('{}');
      });
    });
    srv.listen(4046, '127.0.0.1', () => resolve(srv));
  });
  server = await buildServer();
  await server.listen({ port: 3016, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await new Promise((r) => mock?.close(r));
  await (await db()).close();
});
beforeEach(() => { calls.length = 0; _resetLineState(); _clearLineConfigCache(); });

let seq = 0;
async function post(events: unknown[], opts: { badSig?: boolean; company?: 'A' | 'B'; secret?: string } = {}): Promise<number> {
  const body = JSON.stringify({ destination: 'Ubot', events });
  const secret = opts.secret ?? (opts.company === 'B' ? SECRET2 : SECRET);
  const sig = createHmac('sha256', secret).update(opts.badSig ? `${body}x` : body).digest('base64');
  const res = await fetch(`http://127.0.0.1:3016/line/webhook/c/${opts.company === 'B' ? coB : coA}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-line-signature': sig }, body });
  await flushQueue();
  return res.status;
}
const textEvent = (user: string, text: string, replyToken = `rt-${++seq}`) => ({
  type: 'message', mode: 'active', timestamp: Date.now(), source: { type: 'user', userId: user },
  webhookEventId: `ev-${++seq}`, replyToken, message: { id: `m-${seq}`, type: 'text', text },
});
const sends = () => calls.filter((c) => /\/v2\/bot\/message\/(reply|push)$/.test(c.path));

test('a forged webhook (bad signature) is refused and never reaches the AI', async () => {
  expect(await post([textEvent('Uforged', 'สวัสดีค่ะ')], { badSig: true })).toBe(401);
  const n = (await (await db()).query(`SELECT 1 FROM conversations WHERE livechat_chat_id = $1`, [`line:${thbId}:${coA}:Uforged`])).rows.length;
  expect(n).toBe(0);
  expect(sends()).toHaveLength(0);
});

test("LINE's Verify ping (no events) is acknowledged", async () => {
  expect(await post([])).toBe(200);
});

test('a Thai message: filed under THB with the fixed brand, answered with the free reply token', async () => {
  expect(await post([textEvent('Uthai1', 'ถอนเงินยังไม่เข้าค่ะ', 'rt-thai-1')])).toBe(200);
  const conn = await db();
  const conv = (await conn.query<{ id: number; market_id: number; channel: string; brand: string | null }>(
    `SELECT c.id, c.market_id, c.channel, b.name brand FROM conversations c LEFT JOIN brands b ON b.id = c.brand_id WHERE c.livechat_chat_id = $1`,
    [`line:${thbId}:${coA}:Uthai1`])).rows[0]!;
  expect(conv).toMatchObject({ market_id: thbId, channel: 'line', brand: 'THTEST' });
  const customer = (await conn.query<{ text: string; sent_via: string }>(`SELECT text, sent_via FROM messages WHERE conversation_id = $1 AND role = 'customer'`, [conv.id])).rows;
  expect(customer).toEqual([{ text: 'ถอนเงินยังไม่เข้าค่ะ', sent_via: 'line' }]);
  const bot = (await conn.query<{ sent_via: string }>(`SELECT sent_via FROM messages WHERE conversation_id = $1 AND role = 'bot'`, [conv.id])).rows;
  expect(bot.length).toBeGreaterThan(0);
  expect(bot.every((r) => r.sent_via === 'line')).toBe(true);
  const s = sends();
  expect(s[0]!.path).toBe('/v2/bot/message/reply');
  expect(s[0]!.body.replyToken).toBe('rt-thai-1');
  expect(s[0]!.body.messages.length).toBeLessThanOrEqual(5);
  expect(s[0]!.auth).toBe(`Bearer ${TOKEN}`);
  // Every bot message of the turn went out, in at most one reply + pushes.
  expect(s.filter((c) => c.path.endsWith('/reply'))).toHaveLength(1);
  const sentTexts = s.flatMap((c) => c.body.messages).length;
  expect(sentTexts).toBeGreaterThanOrEqual(bot.length);
  // The loading animation was shown while the AI worked.
  expect(calls.some((c) => c.path === '/v2/bot/chat/loading/start' && c.body.chatId === 'Uthai1')).toBe(true);
  const m = (await conn.query<{ n: number }>(`SELECT count(*)::int n FROM metrics_events WHERE kind = 'line.reply' AND market_id = $1`, [thbId])).rows[0]!;
  expect(m.n).toBeGreaterThan(0);
});

test('a member image is downloaded with the token and stored as a data URI (never the LINE URL)', async () => {
  const ev = { ...textEvent('Uimg', ''), message: { id: 'img-1', type: 'image' } };
  expect(await post([ev])).toBe(200);
  expect(calls.some((c) => c.path === '/v2/bot/message/img-1/content')).toBe(true);
  const row = (await (await db()).query<{ attachment_meta: Array<{ url: string }> }>(
    `SELECT m.attachment_meta FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.livechat_chat_id = $1 AND m.role = 'customer'`,
    [`line:${thbId}:${coA}:Uimg`])).rows[0]!;
  expect(row.attachment_meta[0]!.url.startsWith('data:image/png;base64,')).toBe(true);
});

test('no fresh reply token (an agent reply later) → push, and the console reply is recorded', async () => {
  await post([textEvent('Uagent', 'สวัสดีค่ะ')]);
  const conn = await db();
  const convId = (await conn.query<{ id: number }>(`SELECT id FROM conversations WHERE livechat_chat_id = $1`, [`line:${thbId}:${coA}:Uagent`])).rows[0]!.id;
  calls.length = 0;
  const r = await sendAgentReplyToConversation('THB', convId, 'สวัสดีค่ะ ดิฉันเจ้าหน้าที่ยินดีให้บริการค่ะ', 'agent1');
  expect(r.ok).toBe(true);
  const s = sends();
  expect(s).toHaveLength(1);
  expect(s[0]!.path).toBe('/v2/bot/message/push');
  expect(s[0]!.body).toMatchObject({ to: 'Uagent', messages: [{ type: 'text', text: 'สวัสดีค่ะ ดิฉันเจ้าหน้าที่ยินดีให้บริการค่ะ' }] });
  const agent = (await conn.query<{ sent_via: string }>(`SELECT sent_via FROM messages WHERE conversation_id = $1 AND role = 'agent'`, [convId])).rows;
  expect(agent).toEqual([{ sent_via: 'line-admin' }]);
});

test('an image the bot sends is served from /line/media/<token> (LINE fetches images by URL)', async () => {
  const client = new LineBotClient(thbId, TOKEN);
  const sent = await client.sendImage(`line:${thbId}:${coA}:Umedia`, PNG, 'guide.png', 'image/png', 'How to Withdraw');
  expect(sent).not.toBeNull();
  // The (English) caption is not sent as an extra message — only the image.
  expect(sends()[0]!.body.messages).toHaveLength(1);
  const img = sends()[0]!.body.messages[0];
  expect(img.type).toBe('image');
  expect(img.originalContentUrl).toMatch(/^https:\/\/line\.test\/line\/media\/[0-9a-f]{64}$/);
  const token = img.originalContentUrl.split('/').pop();
  const res = await fetch(`http://127.0.0.1:3016/line/media/${token}`);
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('image/png');
  expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
  expect((await fetch('http://127.0.0.1:3016/line/media/' + '0'.repeat(64))).status).toBe(404);
  // GIF / WebP can't be sent on LINE → skipped, never thrown.
  expect(await client.sendImage(`line:${thbId}:${coA}:Umedia`, PNG, 'x.gif', 'image/gif')).toBeNull();
});

test('"Talk to a human" tapped on LINE → the chat goes to a human', async () => {
  await post([textEvent('Uhuman', 'สวัสดีค่ะ')]);
  const conn = await db();
  const convId = (await conn.query<{ id: number }>(`SELECT id FROM conversations WHERE livechat_chat_id = $1`, [`line:${thbId}:${coA}:Uhuman`])).rows[0]!.id;
  expect(await post([{ type: 'postback', timestamp: Date.now(), source: { type: 'user', userId: 'Uhuman' }, webhookEventId: `pb-${++seq}`, replyToken: 'rt-pb', postback: { data: `talk_to_human:${convId}` } }])).toBe(200);
  const c = (await conn.query<{ ai_paused: boolean }>(`SELECT ai_paused FROM conversations WHERE id = $1`, [convId])).rows[0]!;
  expect(c.ai_paused).toBe(true);
});

test('LINE switched off → acknowledged, not answered', async () => {
  const conn = await db();
  await conn.query(`UPDATE companies SET line_enabled = FALSE WHERE id = $1`, [coA]);
  _clearLineConfigCache();
  try {
    expect(await post([textEvent('Uoff', 'สวัสดีค่ะ')])).toBe(200);
    expect((await conn.query(`SELECT 1 FROM conversations WHERE livechat_chat_id = $1`, [`line:${thbId}:${coA}:Uoff`])).rows.length).toBe(0);
    expect(sends()).toHaveLength(0);
  } finally {
    await conn.query(`UPDATE companies SET line_enabled = TRUE WHERE id = $1`, [coA]);
  }
});

test('a THB chat never answers from PH knowledge, even while THB has none', async () => {
  const { knowledgeMarketId } = await import('../../src/retrieval/pgvector.js');
  const conn = await db();
  expect((await conn.query(`SELECT 1 FROM sop_chunks WHERE market_id = $1`, [thbId])).rows.length).toBe(0);
  expect(await knowledgeMarketId('PH', 'JAI88')).toBe(thbId);
  // A PH company still uses PH.
  const ph = (await conn.query<{ id: number }>(`SELECT id FROM markets WHERE code = 'PH'`)).rows[0]!.id;
  expect(await knowledgeMarketId('PH', 'NOT-A-THB-COMPANY')).toBe(ph);
});

test('each brand has its own LINE account: the other brand\'s secret is refused; the same user gets one chat per brand', async () => {
  // JAI88's secret on THTEST's webhook → forged.
  expect(await post([textEvent('Uboth', 'สวัสดีค่ะ')], { company: 'A', secret: SECRET2 })).toBe(401);
  // The same LINE user writes to both brands → two chats, each filed with its brand, each answered with its own token.
  expect(await post([textEvent('Uboth', 'สวัสดีค่ะ')], { company: 'A' })).toBe(200);
  expect(await post([textEvent('Uboth', 'สวัสดีค่ะ')], { company: 'B' })).toBe(200);
  const conn = await db();
  const rows = (await conn.query<{ livechat_chat_id: string; brand: string | null }>(
    `SELECT c.livechat_chat_id, b.name brand FROM conversations c LEFT JOIN brands b ON b.id = c.brand_id WHERE c.livechat_chat_id LIKE '%:Uboth' ORDER BY c.id`)).rows;
  expect(rows.map((r) => r.livechat_chat_id)).toEqual([`line:${thbId}:${coA}:Uboth`, `line:${thbId}:${coB}:Uboth`]);
  const auths = sends().map((c) => c.auth);
  expect(auths).toContain(`Bearer ${TOKEN}`);
  expect(auths).toContain(`Bearer ${TOKEN2}`);
});

test('Team → LINE: one row per company of the market; one LINE account can never serve two brands', async () => {
  const st = await listCompanyLines('THB');
  expect(st!.companies.map((c) => c.name)).toEqual(['JAI88', 'THTEST']);
  expect(st!.companies.find((c) => c.name === 'JAI88')).toMatchObject({ hasSecret: true, hasToken: true, enabled: true, endpointPath: `/line/webhook/c/${coB}`, forwardUrl: null });
  expect(JSON.stringify(st)).not.toContain(SECRET2);
  expect(JSON.stringify(st)).not.toContain(TOKEN2);
  // Re-saving JAI88's token records its OA; putting the same token on THTEST is refused.
  expect(await saveCompanyLine('THB', coB, { token: TOKEN2, endpointUrl: `https://chat.test/line/webhook/c/${coB}` })).toEqual({ ok: true });
  expect(await saveCompanyLine('THB', coA, { token: TOKEN2, endpointUrl: `https://chat.test/line/webhook/c/${coA}` })).toMatchObject({ ok: false, reason: expect.stringMatching(/already linked to JAI88/) });
  // A company of another market is refused.
  const ph = (await (await db()).query<{ id: number }>(`SELECT c.id FROM companies c JOIN markets m ON m.id = c.market_id WHERE m.code = 'PH' LIMIT 1`)).rows[0];
  if (ph) expect(await saveCompanyLine('THB', ph.id, { enabled: true })).toMatchObject({ ok: false });
});

test('LINE calls AICS and the owner\'s worker gets an exact copy (body + signature); forged requests are never copied', async () => {
  const conn = await db();
  // Validation through the admin save: https only, never our own endpoint.
  expect(await saveCompanyLine('THB', coB, { forwardUrl: 'http://not-https.example' })).toMatchObject({ ok: false });
  expect(await saveCompanyLine('THB', coB, { forwardUrl: `https://x.test/line/webhook/c/${coB}` })).toMatchObject({ ok: false });
  expect(await saveCompanyLine('THB', coB, { forwardUrl: 'https://line-webhook-worker.example.workers.dev/webhook/JAI88/JAI88_ADMIN' })).toEqual({ ok: true });
  // The test worker listens on plain http locally.
  await conn.query(`UPDATE companies SET line_forward_url = 'http://127.0.0.1:4046/worker/JAI88' WHERE id = $1`, [coB]);
  _clearLineConfigCache();
  copies.length = 0;
  const events = [textEvent('Ucopy', 'ถอนเงินยังไงคะ')];
  const body = JSON.stringify({ destination: 'Ubot', events });
  const sig = createHmac('sha256', SECRET2).update(body).digest('base64');
  const res = await fetch(`http://127.0.0.1:3016/line/webhook/c/${coB}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-line-signature': sig }, body });
  expect(res.status).toBe(200);
  await flushQueue();
  for (let i = 0; i < 20 && !copies.length; i++) await new Promise((r) => setTimeout(r, 50));
  expect(copies).toEqual([{ raw: body, sig }]); // byte-for-byte, LINE's own signature
  // …and AI CS handled it too: the chat is in Traffic for JAI88.
  expect((await conn.query(`SELECT 1 FROM conversations WHERE livechat_chat_id = $1`, [`line:${thbId}:${coB}:Ucopy`])).rows.length).toBe(1);
  // A forged request is refused and NOT copied.
  copies.length = 0;
  expect(await post([textEvent('Ucopy', 'hi')], { company: 'B', badSig: true })).toBe(401);
  await new Promise((r) => setTimeout(r, 200));
  expect(copies).toHaveLength(0);
  // AI switched off for JAI88: the worker still gets every message (data sync), the AI doesn't answer.
  await conn.query(`UPDATE companies SET line_enabled = FALSE WHERE id = $1`, [coB]);
  _clearLineConfigCache();
  calls.length = 0;
  expect(await post([textEvent('Uoffcopy', 'สวัสดีค่ะ')], { company: 'B' })).toBe(200);
  for (let i = 0; i < 20 && !copies.length; i++) await new Promise((r) => setTimeout(r, 50));
  expect(copies).toHaveLength(1);
  expect(sends()).toHaveLength(0);
  await conn.query(`UPDATE companies SET line_enabled = TRUE, line_forward_url = NULL WHERE id = $1`, [coB]);
});

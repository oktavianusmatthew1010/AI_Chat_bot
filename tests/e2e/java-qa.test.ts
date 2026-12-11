import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
process.env.MARKET_CODE = 'JAVA';
process.env.ADMIN_SESSION_SECRET = 'java-qa-test';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';

const { buildServer } = await import('../../src/server.js');
const { db } = await import('../../src/db/pool.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { createUser } = await import('../../src/admin/users.js');
const { sandboxKey } = await import('../../src/pipeline/simulate.js');
const { setConfig } = await import('../../src/config/store.js');

let app: FastifyInstance;
let marketId: number;
let cookie: string;
const base = '/admin/api/markets/JAVA';

beforeAll(async () => {
  await runMigrations();
  const conn = await db();
  await conn.query("INSERT INTO markets (code, name, default_lang) VALUES ('JAVA', 'JavaFX', 'id') ON CONFLICT (code) DO NOTHING");
  marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='JAVA'")).rows[0]!.id;
  await createUser('java-qa-owner', 'java-qa-password', 'owner');
  app = await buildServer();
  const login = await app.inject({ method: 'POST', url: '/admin/api/login', payload: { user: 'java-qa-owner', password: 'java-qa-password' } });
  expect(login.statusCode).toBe(200);
  cookie = login.cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
}, 60_000);

afterAll(async () => {
  await app?.close();
  await (await db()).close();
});

test('idle endpoint records the nudge once and closes only after the configured delay', async () => {
  const conn = await db();
  const sessionId = 'f214f2bc-7022-4568-8a1a-bdf9caf77308';
  const key = sandboxKey('JAVA', null, sessionId);
  const id = (await conn.query<{ id: number }>('INSERT INTO conversations (market_id,livechat_chat_id) VALUES ($1,$2) RETURNING id', [marketId, key])).rows[0]!.id;
  await conn.query("INSERT INTO messages (conversation_id,livechat_event_id,role,text,created_at) VALUES ($1,'widget-idle-turn','bot','Apa yang bisa saya bantu?',NOW() - INTERVAL '6 minutes')", [id]);
  const idle = async (action: string) => (await app.inject({ method: 'POST', url: '/chatbot/idle', payload: { market: 'JAVA', sessionId, action } })).json();
  expect(await idle('nudge')).toMatchObject({ recorded: true });
  expect(await idle('nudge')).toMatchObject({ recorded: true });
  expect((await conn.query("SELECT id FROM messages WHERE conversation_id=$1 AND sent_via='widget-idle'", [id])).rows).toHaveLength(1);
  expect(await idle('close')).toMatchObject({ recorded: false });
  await conn.query("UPDATE messages SET created_at=NOW() - INTERVAL '31 minutes' WHERE conversation_id=$1 AND sent_via='widget-idle'", [id]);
  expect(await idle('close')).toMatchObject({ recorded: true });
  expect((await conn.query('SELECT close_reason FROM conversations WHERE id=$1', [id])).rows[0]).toMatchObject({ close_reason: 'idle_closed' });
});

test('live support off blocks takeover of an AI chat and handover rejects agents who are not accepting', async () => {
  const conn = await db();
  const id = (await conn.query<{ id: number }>("INSERT INTO conversations (market_id,livechat_chat_id) VALUES ($1,'java-takeover') RETURNING id", [marketId])).rows[0]!.id;
  const agents = (await conn.query<{ id: number }>("INSERT INTO team_agents (market_id,name,status) VALUES ($1,'Ready','accepting'),($1,'Away','not_accepting') RETURNING id", [marketId])).rows;
  const [ready, away] = agents.map((agent) => agent.id);
  const send = (what: string, payload: object) => app.inject({ method: 'POST', url: `${base}/conversation/${id}/${what}`, headers: { cookie }, payload });
  await setConfig('JAVA', 'live_support_enabled', false, 'test');
  expect((await send('takeover', {})).statusCode).toBe(409);
  await setConfig('JAVA', 'live_support_enabled', true, 'test');
  expect((await send('handover', { agentId: away })).statusCode).toBe(409);
  expect((await send('handover', { agentId: ready })).statusCode).toBe(200);
});

test('Resume bot delivers an asynchronous widget message and releases the handler', async () => {
  const conn = await db();
  const id = (await conn.query<{ id: number }>(
    "INSERT INTO conversations (market_id,livechat_chat_id,ai_paused,identity_status) VALUES ($1,$2,TRUE,'awaiting_human') RETURNING id",
    [marketId, sandboxKey('JAVA', null, 'd5bd8dea-dee1-4bfb-808d-b38575424f4f')])).rows[0]!.id;
  const resumed = await app.inject({ method: 'POST', url: `${base}/conversation/${id}/resume-bot`, headers: { cookie } });
  expect(resumed.statusCode).toBe(200);
  const state = (await conn.query('SELECT ai_paused, identity_status FROM conversations WHERE id=$1', [id])).rows[0];
  expect(state).toMatchObject({ ai_paused: false, identity_status: 'none' });
  const notice = (await conn.query("SELECT text FROM messages WHERE conversation_id=$1 AND starts_with(livechat_event_id, '__async__:')", [id])).rows[0];
  expect(notice).toMatchObject({ text: expect.stringContaining('Saya kembali membantu Anda') });
});

test('exposes the review workflow on the authenticated admin entry point', async () => {
  const url = `${base}/knowledge/review`;
  const payload = { action: 'create', kind: 'Event', title: 'Jadwal acara', answer: 'Buka halaman acara resmi untuk melihat jadwal.' };
  expect((await app.inject({ method: 'POST', url, payload })).statusCode).toBe(401);
  expect((await app.inject({ method: 'POST', url, payload, headers: { cookie } })).statusCode).toBe(200);
  const list = await app.inject({ method: 'GET', url, headers: { cookie } });
  expect(list.json().items[0].document.current).toMatchObject({ status: 'Draft', kind: 'Event' });
});

test('competition FAQ handles a balance paraphrase and a policy inquiry from approved answers', async () => {
  const conn = await db();
  const approved = [
    ['Berapa Saldo Virtual yang diberikan?', 'Saldo Virtual untuk babak mingguan adalah USD 2,500.'],
    ['Bisakah mengajukan keberatan atas hasil kompetisi?', 'Keberatan dapat diajukan melalui layanan resmi JAVA.'],
  ];
  const { normalizeQuestion, clearFaqCache } = await import('../../src/retrieval/faq.js');
  for (const [question, answer] of approved) {
    await conn.query(
      "INSERT INTO faq_entries (market_id, source_file, question, question_norm, answer, lang) VALUES ($1,'java-test.csv',$2,$3,$4,'id')",
      [marketId, question, normalizeQuestion(question!), answer]);
  }
  clearFaqCache();
  for (const text of ['Saldo virtualnya dapat berapa ya?', 'Bolehkah mengajukan keberatan atas hasil kompetisi?']) {
    const { randomUUID } = await import('node:crypto');
    const result = await app.inject({ method: 'POST', url: '/chatbot/simulate', payload: { market: 'JAVA', sessionId: randomUUID(), text } });
    expect(result.statusCode).toBe(200);
    const { result: reply } = result.json();
    expect(reply.reply).toMatch(/USD 2,500|layanan resmi JAVA/i);
    expect(reply.handedOff ?? reply.transferred ?? false).toBe(false);
  }
});

test('feedback date range uses WIB and reports totals beyond the transcript list limit', async () => {
  const conn = await db();
  await conn.query(`
    WITH chats AS (
      INSERT INTO conversations (market_id, livechat_chat_id)
      SELECT $1, 'java-feedback-' || n FROM generate_series(1, 202) n
      RETURNING id, market_id, livechat_chat_id
    ), human AS (
      INSERT INTO messages (conversation_id, livechat_event_id, role, text)
      SELECT id, 'java-feedback-agent-' || id, 'agent', 'Terima kasih.' FROM chats
    )
    INSERT INTO feedback_responses (market_id, conversation_id, overall_rating, resolved, submitted_at)
    SELECT market_id, id, 'excellent', TRUE,
      CASE WHEN livechat_chat_id = 'java-feedback-202' THEN '2026-12-11 17:00:00+00'::timestamptz
      ELSE '2026-12-10 17:00:00+00'::timestamptz END
    FROM chats`, [marketId]);
  const params = 'from=2026-12-11&to=2026-12-11';
  const summary = await app.inject({ url: `${base}/feedback/summary?${params}`, headers: { cookie } });
  expect(summary.statusCode).toBe(200);
  expect(summary.json().byHandler.cs).toMatchObject({ count: 201, ratings: { excellent: 201 }, resolvedPct: 100 });
  const list = await app.inject({ url: `${base}/feedback?${params}&limit=200`, headers: { cookie } });
  expect(list.statusCode).toBe(200);
  expect(list.json().feedback).toHaveLength(200);
});

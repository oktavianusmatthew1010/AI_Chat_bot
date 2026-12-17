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

test('live support off: a manager may still take over an AI chat; handover rejects agents who are not accepting', async () => {
  const conn = await db();
  const id = (await conn.query<{ id: number }>("INSERT INTO conversations (market_id,livechat_chat_id) VALUES ($1,'java-takeover') RETURNING id", [marketId])).rows[0]!.id;
  const agents = (await conn.query<{ id: number }>("INSERT INTO team_agents (market_id,name,status) VALUES ($1,'Ready','accepting'),($1,'Away','not_accepting') RETURNING id", [marketId])).rows;
  const [ready, away] = agents.map((agent) => agent.id);
  const send = (what: string, payload: object) => app.inject({ method: 'POST', url: `${base}/conversation/${id}/${what}`, headers: { cookie }, payload });
  await setConfig('JAVA', 'live_support_enabled', false, 'test');
  const detail = (await app.inject({ url: `${base}/conversation/${id}`, headers: { cookie } })).json();
  expect(detail.conversation.canTakeOver).toBe(true); // QA ADM-050
  expect((await send('auto-assign', {})).json()).toMatchObject({ ok: false, reason: expect.stringContaining('Live support') });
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

const say = async (sessionId: string, text: string) => {
  const res = await app.inject({ method: 'POST', url: '/chatbot/simulate', payload: { market: 'JAVA', sessionId, text, locked: true } });
  expect(res.statusCode).toBe(200);
  return res.json().result as { reply: string; ended: boolean; humanShortcutClose: string | null; conversationId: number };
};
const newChat = async (sessionId: string, extra = '') => (await (await db()).query<{ id: number }>(
  `INSERT INTO conversations (market_id, livechat_chat_id, ai_paused) VALUES ($1, $2, ${extra || 'FALSE'}) RETURNING id`, [marketId, sandboxKey('JAVA', null, sessionId)])).rows[0]!.id;
const stateOf = async (id: number) => (await (await db()).query<{ state: string; ai_paused: boolean }>('SELECT state, ai_paused FROM conversations WHERE id = $1', [id])).rows[0]!;
let seq = 0;
const addMsg = async (id: number, role: string, text: string, ago = '0 minutes', sentVia: string | null = null) => {
  await (await db()).query(`INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via, created_at) VALUES ($1, $2, $3, $4, $5, NOW() - $6::interval)`, [id, `java-t-${seq += 1}`, role, text, sentVia, ago]);
};
const escalate = async (id: number, ago: string, risk: string | null) => {
  await (await db()).query("INSERT INTO handoff_audit (conversation_id, reason, risk_category, created_at) VALUES ($1, 'test', $2, NOW() - $3::interval)", [id, risk, ago]);
};

test('after Resume bot the customer can close a chat that was once escalated (ADM-047)', async () => {
  const { randomUUID } = await import('node:crypto');
  const sid = randomUUID();
  const id = await newChat(sid);
  await escalate(id, '10 minutes', 'dispute');
  await addMsg(id, 'customer', 'halo', '11 minutes');
  // No human has answered yet: kept open, and said so.
  const held = await say(sid, 'sudah cukup, saya mau selesai chat');
  expect(held.reply).toContain('tetap terbuka');
  expect(held.ended).toBe(false);
  await addMsg(id, 'agent', 'Sudah kami bantu ya.');
  const done = await say(sid, 'sudah cukup, saya mau selesai chat');
  expect(done.ended).toBe(true);
  expect(done.reply).toContain('Terima kasih');
  expect((await stateOf(id)).state).toBe('closed');
});

test('a customer queued for CS is told once, and can end the chat by typing (CLI-035)', async () => {
  const { randomUUID } = await import('node:crypto');
  const sid = randomUUID();
  const id = await newChat(sid, 'TRUE');
  await escalate(id, '1 minute', null);
  expect((await say(sid, 'Apa hadiah untuk Top 3 Kompetisi Bulanan?')).reply).toContain('menunggu tim CS');
  expect((await say(sid, 'halo?')).reply).not.toContain('menunggu tim CS');
  expect((await say(sid, 'oke tutup chat')).ended).toBe(true);
  expect((await stateOf(id)).state).toBe('closed');
});

test('"hubungi cs" while live support is off gets the notice, not an AI answer (ADM-008)', async () => {
  const { randomUUID } = await import('node:crypto');
  await setConfig('JAVA', 'live_support_enabled', false, 'test');
  const r = await say(randomUUID(), 'saya mau terhubung dengan CS');
  expect(r.reply).toContain('sedang tidak tersedia');
  expect((await stateOf(r.conversationId)).ai_paused).toBe(false);
  await setConfig('JAVA', 'live_support_enabled', true, 'test');
});

test('"oke aman" shows the close card (ADM-048)', async () => {
  const { randomUUID } = await import('node:crypto');
  const sid = randomUUID();
  const id = await newChat(sid);
  await addMsg(id, 'bot', 'Terima kasih sudah menunggu! Saya kembali membantu Anda — ada yang bisa saya bantu?');
  const r = await say(sid, 'oke aman');
  expect(r.humanShortcutClose).toBe('Tidak, tutup chat');
  expect(r.reply).toBe('');
});

test('"hadiah kompetisi" lists the approved prizes of every stage (CLI-061)', async () => {
  const { randomUUID } = await import('node:crypto');
  const { normalizeQuestion, clearFaqCache } = await import('../../src/retrieval/faq.js');
  for (const [q, a] of [['Apa hadiah untuk Top 5 Babak Mingguan?', 'Juara 1: Rp500.000'], ['Apa hadiah untuk Top 3 Kompetisi Bulanan?', 'Juara 1: Rp2.000.000'], ['Apa hadiah untuk Top 3 Babak Final?', 'Juara 1: 20 gram']]) {
    await (await db()).query("INSERT INTO faq_entries (market_id, source_file, question, question_norm, answer, lang) VALUES ($1,'java-test.csv',$2,$3,$4,'id')", [marketId, q, normalizeQuestion(q!), a]);
  }
  clearFaqCache();
  const r = await say(randomUUID(), 'hadiah kompetisi');
  for (const part of ['Rp500.000', 'Rp2.000.000', '20 gram']) expect(r.reply).toContain(part);
});

test('WhatsApp: idle nudge once, then auto-close; old, paused and unanswered risk chats are left alone (ADMWA-023)', async () => {
  const conn = await db();
  const { runWaIdle } = await import('../../src/connectors/whatsapp/wa-idle.js');
  await setConfig('JAVA', 'idle_followup_minutes', 1, 'test');
  await setConfig('JAVA', 'idle_close_after_minutes', 5, 'test');
  const wa = async (n: string, paused = false) => (await conn.query<{ id: number }>("INSERT INTO conversations (market_id, livechat_chat_id, channel, ai_paused) VALUES ($1, $2, 'whatsapp', $3) RETURNING id", [marketId, `wa:${marketId}:1:n1:${n}@lid`, paused])).rows[0]!.id;
  const [idle, old, paused, risk] = [await wa('1'), await wa('2'), await wa('3', true), await wa('4')];
  await addMsg(idle, 'bot', 'Jawaban', '3 minutes'); await addMsg(old, 'bot', 'Jawaban', '3 days');
  await addMsg(paused, 'bot', 'Jawaban', '3 minutes'); await addMsg(risk, 'bot', 'Jawaban', '3 minutes'); await escalate(risk, '4 minutes', 'dispute');
  const sent: string[] = [];
  const send = async (chat: string) => { sent.push(chat); };
  expect(await runWaIdle('JAVA', send)).toEqual({ nudged: 1, closed: 0 });
  expect(await runWaIdle('JAVA', send)).toEqual({ nudged: 0, closed: 0 });
  expect(sent).toEqual([`wa:${marketId}:1:n1:1@lid`]);
  await conn.query("UPDATE messages SET created_at = NOW() - interval '20 minutes' WHERE conversation_id = $1", [idle]);
  expect(await runWaIdle('JAVA', send)).toEqual({ nudged: 0, closed: 1 });
  expect((await stateOf(idle)).state).toBe('closed');
  for (const id of [old, paused, risk]) expect((await stateOf(id)).state).toBe('open');
});

test('WhatsApp: a returning customer keeps their details; CS can correct them (ADMWA-026)', async () => {
  const conn = await db();
  const { waContactStep } = await import('../../src/pipeline/index.js');
  const key = `wa:${marketId}:1:n1:628111@c.us`;
  await setConfig('JAVA', 'wa_ask_contact', false, 'test');
  await conn.query("INSERT INTO conversations (market_id, livechat_chat_id, channel, state, member_username, visitor_info) VALUES ($1, $2, 'whatsapp', 'closed', 'budi88', $3)", [marketId, key, JSON.stringify({ name: 'Budi', email: 'budi@example.com', accountNo: '123456', contactAsked: true })]);
  const id = (await conn.query<{ id: number }>("INSERT INTO conversations (market_id, livechat_chat_id, channel) VALUES ($1, $2, 'whatsapp') RETURNING id", [marketId, key])).rows[0]!.id;
  await waContactStep(key).catch(() => {});
  const read = async () => (await conn.query<{ member_username: string; visitor_info: Record<string, unknown> }>('SELECT member_username, visitor_info FROM conversations WHERE id = $1', [id])).rows[0]!;
  expect(await read()).toMatchObject({ member_username: 'budi88', visitor_info: { name: 'Budi', email: 'budi@example.com', accountNo: '123456' } });
  const put = (payload: object) => app.inject({ method: 'PUT', url: `${base}/conversation/${id}/visitor`, headers: { cookie }, payload });
  expect((await put({ name: 'Budi', email: 'salah' })).statusCode).toBe(400);
  expect((await put({ name: 'Budi S', email: 'budi@example.com', accountNo: '' })).statusCode).toBe(200);
  await waContactStep(key).catch(() => {});
  expect((await read()).visitor_info).toMatchObject({ name: 'Budi S' });
  expect((await read()).visitor_info.accountNo).toBeUndefined();
});

test('WhatsApp: a CS reply typed on the phone pauses the AI (ADMWA-025)', async () => {
  const { recordPhoneReply } = await import('../../src/connectors/whatsapp/phone-reply.js');
  const id = (await (await db()).query<{ id: number }>("INSERT INTO conversations (market_id, livechat_chat_id, channel) VALUES ($1, $2, 'whatsapp') RETURNING id", [marketId, `wa:${marketId}:1:n1:77@lid`])).rows[0]!.id;
  const p = { id: 'true_77', from: 'me@c.us', to: '77@lid', fromMe: true, body: 'Saya bantu ya' };
  expect(await recordPhoneReply({ ...p, source: 'api' }, marketId, 1, 1)).toBe(false);
  expect((await stateOf(id)).ai_paused).toBe(false);
  expect(await recordPhoneReply({ ...p, source: 'app' }, marketId, 1, 1)).toBe(true);
  expect((await stateOf(id)).ai_paused).toBe(true);
});

test('a CS changes their own password only with the current one (ADM-013)', async () => {
  await createUser('java-qa-cs', 'old-password-1', 'agent');
  const login = (password: string) => app.inject({ method: 'POST', url: '/admin/api/login', payload: { user: 'java-qa-cs', password } });
  const mine = (await login('old-password-1')).cookies.map(({ name, value }) => `${name}=${value}`).join('; ');
  const change = (payload: object, c = mine) => app.inject({ method: 'POST', url: '/admin/api/me/password', headers: { cookie: c }, payload });
  expect((await change({ current: 'x', next: 'new-password-1' }, '')).statusCode).toBe(401);
  expect((await change({ current: 'wrong', next: 'new-password-1' })).statusCode).toBe(400);
  expect((await change({ current: 'old-password-1', next: 'short' })).statusCode).toBe(400);
  expect((await change({ current: 'old-password-1', next: 'new-password-1' })).statusCode).toBe(200);
  expect((await login('old-password-1')).statusCode).toBe(401);
  expect((await login('new-password-1')).statusCode).toBe(200);
});

// ReqAI tickets worked 2026-10-30 (batch): replays of the reported chats.
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3094';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'rb-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4094/v3.6';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory — '' not delete
process.env.REQAI_LOGIN_EMAIL = '';
process.env.REQAI_LOGIN_PASSWORD = '';

const { startMockLiveChat } = await import('../../scripts/simulate-livechat-server.js');
const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { flushQueue } = await import('../../src/queue/index.js');
const { createUser } = await import('../../src/admin/users.js');

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;
beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  const conn = await db();
  const mid = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  await conn.query("INSERT INTO companies (market_id, name) VALUES ($1, 'Winmaya'), ($1, 'Luckon'), ($1, 'LuckPH'), ($1, 'YesPH'), ($1, 'ProPH'), ($1, 'BayPH'), ($1, 'RollPH') ON CONFLICT DO NOTHING", [mid]);
  await conn.query(`INSERT INTO sop_chunks (market_id, intent, lang, company, heading, chunk_text, embedding, source_file, category)
    VALUES ($1, NULL, 'en', NULL, 'ACCOUNT — WITHDRAWAL — ENG', 'Based on our review, your withdrawal has been successfully sent to the GCash number registered to your account. Since it has already been sent to your account, the withdrawal cannot be canceled or resent.', '[]', 'codary:account', 'template')`, [mid]);
  mock = await startMockLiveChat(4094);
  server = await buildServer();
  await server.listen({ port: 3094, host: '127.0.0.1' });
});
afterAll(async () => { await server?.close(); await mock?.app?.close(); await (await db()).close(); });

async function widget(sessionId: string, text: string, company = 'Winmaya'): Promise<string> {
  const res = await fetch('http://127.0.0.1:3094/chatbot/simulate', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ market: 'PH', company, sessionId, text, locked: true }),
  });
  return ((await res.json()) as { result: { reply: string } }).result?.reply ?? '';
}
async function lcImage(chatId: string, url: string): Promise<string> {
  await fetch('http://127.0.0.1:3094/livechat/webhook/PH', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ webhook_id: 'wh', secret_key: 'rb-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: chatId + '-img', type: 'file', url, content_type: 'image/png', name: 'shot.png', text: '', author_id: 'c@x', created_at: new Date().toISOString(), visibility: 'all' } } }),
  });
  await flushQueue();
  return (await (await db()).query<{ text: string }>("SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id DESC LIMIT 1", [chatId])).rows[0]?.text ?? '';
}
const reason = async (like: string): Promise<string | undefined> => (await (await db()).query<{ reason: string }>(
  `SELECT h.reason FROM handoff_audit h JOIN conversations c ON c.id = h.conversation_id WHERE c.livechat_chat_id LIKE $1 ORDER BY h.id DESC LIMIT 1`, [like])).rows[0]?.reason;

test('TKT-0467 "I did not receive my OTP." → purpose; "For logging on" → the login screenshot ask, never the name + phone ask', async () => {
  await widget('rb-0467', 'I did not receive my OTP.', 'BayPH');
  const b = await widget('rb-0467', 'For logging on', 'BayPH');
  expect(b).toMatch(/screenshot while you're requesting the OTP|screenshot habang nagre-request/i);
  expect(b).not.toMatch(/full name|buong pangalan/i);
}, 60_000);

test('TKT-0463 "How to download" → Android or iOS?', async () => {
  expect(await widget('rb-0463', 'How to download', 'Luckon')).toMatch(/Android|iOS|iPhone/);
}, 60_000);

test('TKT-0479 "nag deposit … wala pa po akong natatanggap na bunos" → the bonus username ask, no deposit receipt', async () => {
  const a = await widget('rb-0479', 'Meron na po nag deposit tapos register bakit wala pa po akong natatanggap na bunos', 'LuckPH');
  expect(a).not.toMatch(/receipt|resibo/i); // (the mock's identity reader may pick a word as a username — prod reads none)
  const intent = (await (await db()).query<{ intent: string | null }>("SELECT m.intent FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.livechat_chat_id LIKE '%rb-0479' AND m.role = 'customer' ORDER BY m.id LIMIT 1")).rows[0]?.intent;
  expect(intent).toBe('bonus_not_credited');
}, 60_000);

test('TKT-0449 a bonus won then lost to "loading" → apology + screenshot ask; again → the re-ask', async () => {
  const a = await widget('rb-0449', 'Tang ina na kuha ko bonus 7,000 plus tapos loading almost lang sino pinag loloko nyo');
  expect(a).toMatch(/screenshot/i);
  expect(a).not.toMatch(/Daily Free|888/);
  const b = await widget('rb-0449', 'Nakuha ko 7,000 tapos nag log pag tingin ko try next time');
  expect(b).toMatch(/screenshot/i);
}, 60_000);

test('TKT-0445 "bkt ayaw mag padeposit" → the owner\'s screenshot-of-the-issue ask, not the username', async () => {
  const a = await widget('rb-0445', 'bkt ayaw mag padeposit', 'YesPH');
  expect(a).toMatch(/screenshot/i);
  expect(a).not.toMatch(/username/i);
}, 60_000);

test('TKT-0456 "Group chat game" → the owner\'s probe, no Pumpkin Patch guess', async () => {
  const a = await widget('rb-0456', 'Group chat game');
  expect(a).toMatch(/group chat game/i);
  expect(a).not.toMatch(/Pumpkin/i);
}, 60_000);

test('TKT-0446 "wala" after the Secret Code screenshot ask → the re-ask; again → a teammate', async () => {
  await widget('rb-0446', 'Secret code', 'Luckon');
  const b = await widget('rb-0446', 'wala', 'Luckon');
  expect(b).toMatch(/still need a screenshot|kailangan pa rin po namin ang screenshot/);
  await widget('rb-0446', 'wala', 'Luckon');
  expect(await reason('%rb-0446')).toBe('free-code-no-screenshot');
}, 60_000);

test('TKT-0452 "which code?" answered "from log in" → the login screenshot ask at once', async () => {
  await widget('rb-0452', 'code', 'LuckPH');
  const b = await widget('rb-0452', 'from log in', 'LuckPH');
  expect(b).toMatch(/screenshot while you're requesting the OTP|screenshot habang nagre-request/i);
}, 60_000);

test('TKT-0444 a login screenshot alone → "are you having trouble logging in?" with the username read', async () => {
  const r = await lcImage('rb-0444', 'http://example.test/login-screen.png');
  expect(r).toMatch(/trouble logging in|Nahihirapan po ba kayong mag-log in/);
  expect(r).toMatch(/09753719586/);
  expect(r).not.toMatch(/password/i);
}, 60_000);

test('TKT-0462 "Why deposit dialy please deposit is give" → the deposit probe, no Daily Free answer or deposit steps', async () => {
  const a = await widget('rb-0462', 'Why deposit dialy please deposit is give', 'YesPH');
  expect(a).toMatch(/May I know more detailed information about your concern|mas detalyadong impormasyon/);
  expect(a).not.toMatch(/Daily Free|PayMaya|username/i);
}, 60_000);

// ── Owner decisions 2026-10-30 ──────────────────────────────────────────────
test('TKT-0475 an agent who logs in starts as Not accepting', async () => {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const u = await createUser('rb-agent', 'pw-rb-agent', 'agent');
  await conn.query("INSERT INTO team_agents (market_id, name, status, admin_user_id) VALUES ($1, 'rb-agent', 'off_duty', $2)", [mid, u.id]);
  const r = await fetch('http://127.0.0.1:3094/admin/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user: 'rb-agent', password: 'pw-rb-agent' }) });
  expect(r.status).toBe(200);
  expect((await conn.query<{ status: string }>("SELECT status FROM team_agents WHERE name = 'rb-agent'")).rows[0]?.status).toBe('not_accepting');
}, 60_000);

test('TKT-0470 money "vanished" after the deposit-or-withdrawal re-ask → which game? (owner rule kept), never a deposit guess', async () => {
  await widget('rb-0470', 'Nawala po Yung Pera ko sa acc', 'Luckon');
  await widget('rb-0470', 'Pano po Yun?', 'Luckon');
  const c = await widget('rb-0470', 'Nawala po bigla', 'Luckon');
  expect(c).toMatch(/game|laro/i);
  expect(c).not.toMatch(/receipt|resibo|username/i);
}, 60_000);

test('TKT-0459 a site floating on our page → a screenshot of it first', async () => {
  const a = await widget('rb-0459', 'what was the site winmaya was promoting? The one floating at the bottom right');
  expect(a).toMatch(/screenshot of the site you see floating|screenshot ng site na nakikita ninyong nakalutang/);
}, 60_000);

test('TKT-0480 "cancel … cash out … ibalik sa account" → the withdrawal check; completed → the Codary "cannot be canceled" text, no deposit guides', async () => {
  const a = await widget('rb-0480', 'cancel nyo yng cash out na 500 ibalik NYO SA account', 'Winmaya');
  expect(a).toMatch(/username/i);
  expect(a).not.toMatch(/receipt|resibo/i);
  const b = await widget('rb-0480', 'juandelacruz', 'Winmaya');
  expect(b).toMatch(/cannot be canceled/);
}, 60_000);

async function lcSay(chatId: string, id: string, text: string): Promise<string[]> {
  await fetch('http://127.0.0.1:3094/livechat/webhook/PH', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ webhook_id: 'wh', secret_key: 'rb-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id, type: 'message', text, author_id: 'c@x', created_at: new Date().toISOString(), visibility: 'all' } } }),
  });
  await flushQueue();
  return (await (await db()).query<{ text: string }>("SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id", [chatId])).rows.map((r) => r.text);
}

test('TKT-0482 a wrong screenshot with the wallet unknown → "GCash or PayMaya?", never both guides; "gcash" → only the GCash guide', async () => {
  await lcSay('rb-0482', 'rb-0482-1', "My deposit hasn't come through yet.");
  await lcSay('rb-0482', 'rb-0482-2', 'juandelacruz');
  await lcImage('rb-0482', 'http://example.test/lobby.png');
  const after = (await (await db()).query<{ text: string }>("SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id='rb-0482') ORDER BY id")).rows.map((r) => r.text);
  const all = after.join('\n');
  expect(all).toMatch(/GCash or PayMaya\?|GCash o PayMaya\?/);
  expect(all).not.toMatch(/PayMaya deposit transaction receipt/);
  const before = after.length;
  const b = (await lcSay('rb-0482', 'rb-0482-3', 'gcash po')).slice(before).join('\n');
  expect(b).toMatch(/GCash/);
  expect(b).not.toMatch(/PayMaya/);
}, 60_000);

test('TKT-0483 "anong oras nakakabalik yng 410 SA kridito" → the withdrawal check (username), never cashback times', async () => {
  const a = await widget('rb-0483', 'cherry anong oras nakakabalik yng 410 SA kridito', 'Winmaya');
  expect(a).toMatch(/username/i);
  expect(a).not.toMatch(/cashback/i);
}, 60_000);

test('TKT-0483 replay: a claimed username equal to a bot name is dropped', async () => {
  const { dropBotNames } = await import('../../src/pipeline/index.js');
  const names = new Set(['cherry', 'gloria']);
  expect(dropBotNames({ username: 'Cherry' }, names).username).toBeUndefined();
  expect(dropBotNames({ username: 'cherry ', fullName: 'Gloria' }, names)).toEqual({ username: undefined, fullName: undefined });
  expect(dropBotNames({ username: 'cherry88' }, names).username).toBe('cherry88');
});

test('TKT-0487 "Hi what is a promotion code" → no promo list; "Give me a code" → never "which code?"', async () => {
  const a = await widget('rb-0487', 'Hi what is a promotion code', 'BayPH');
  expect(a).not.toMatch(/Current promotion|Daily Free – Daily Free credit|promotion called/i);
  const b = await widget('rb-0487', 'Give me a code', 'BayPH');
  expect(b).not.toMatch(/which code you are referring to|OTP code \(for logging in/i);
  const q = (await (await db()).query<{ n: number }>("SELECT count(*)::int n FROM metrics_events WHERE kind = 'pipeline.promo_code_question'")).rows[0]!.n;
  expect(q).toBeGreaterThanOrEqual(2);
}, 60_000);

test('TKT-0491 "my win in baccarat is not come yet … money not increasing" → the username ask; the username → a teammate checks the game record', async () => {
  const a = await widget('rb-0491', 'Hi why my win in baccarat is not come yet?I bet 40 2 times exact amount total of 154 cuz it has comission and I won but my money not increasing yet', 'Luckon');
  expect(a).toMatch(/username/i);
  expect(a).not.toMatch(/turnover/i);
  await widget('rb-0491', 'juandelacruz', 'Luckon');
  expect(await reason('%rb-0491')).toBe('account-username-receipt');
}, 60_000);

// Reopened 2026-10-30 (requester re-tests #90919, #90982/#90984, #91010, #91017).
const RED_ENVELOPE_AD = '🤩🤩🤩 ➖➖[EVENT] RED ENVELOPE RAIN - TOTAL PRIZE 5 MILLION ➖➖ 🪶Daily winning opportunities for all members: 🚈After installing the app on your device, you can participate in the Red Envelope Rain promotion. The number of prizes depends on each person\'s luck. There are 12 prizes being given away daily, so don\'t miss out on this exciting opportunity! 🍲 00:00-01:00 🍲 02:00-03:00 🍲 04:00-05:00 Register now at GXGX.VIP and claim your share of the 5 million prize pool!';
const UNRELATED = /You are now connected with the Customer Support service of|nakakonekta na sa Customer Support service ng/;

test('TKT-0441 re-test: the Red Envelope advert as text only → the unrelated template naming gxgx.vip, never "Android or iOS?"', async () => {
  const r = await widget('rb-0441-text', RED_ENVELOPE_AD, 'BayPH');
  expect(r).toMatch(UNRELATED);
  expect(r).toMatch(/gxgx\.vip/i);
  expect(r).not.toMatch(/Android or iOS/i);
}, 60_000);

test('TKT-0441 re-test: a screenshot of a promo none of our brands has → the unrelated template, not the promo-screen username ask', async () => {
  const r = await lcImage('rb-0441-img', 'http://example.test/red-envelope.png');
  expect(r).toMatch(UNRELATED);
  expect(r).not.toMatch(/username/i);
}, 60_000);

test('TKT-0436 re-test: a screenshot of a spam software / IPTV post → the unrelated template', async () => {
  const r = await lcImage('rb-0436-img', 'http://example.test/spam-ad.png');
  expect(r).toMatch(UNRELATED);
  expect(r).not.toMatch(/username/i);
}, 60_000);

test('our own promo screenshot (Pumpkin Patch) still gets the promo-screen username ask', async () => {
  const r = await lcImage('rb-own-promo', 'http://example.test/promo-screen.png');
  expect(r).toMatch(/promotion details, may I kindly have your username|detalye ng promotion/);
}, 60_000);

test('TKT-0469 (owner 2026-10-30): login trouble → a screenshot of the issue first; the screenshot → a teammate', async () => {
  const first = await lcSay('rb-0469', 'rb-0469-e1', 'My account number hinde maka log in');
  expect(first.join('\n')).toMatch(/may I kindly request that you provide a screenshot of the issue|magpadala kayo ng screenshot ng problemang nararanasan/);
  expect(first.join('\n')).not.toMatch(/username/i);
  const r = await lcImage('rb-0469', 'http://example.test/login-error.png');
  expect(r).toMatch(/Thank you for the screenshot!.*teammate|Salamat po sa screenshot!.*teammate/);
  expect(await reason('rb-0469')).toBe('login-trouble-screenshot');
}, 60_000);

test('TKT-0469: text instead of the screenshot → the username ask as before', async () => {
  await lcSay('rb-0469b', 'rb-0469b-e1', 'hindi ako maka log in');
  const r = await lcSay('rb-0469b', 'rb-0469b-e2', 'hindi po ako maka log in');
  expect(r[r.length - 1]).toMatch(/username/i);
  expect(r.filter((t) => /screenshot ng problemang nararanasan|screenshot of the issue you are encountering/.test(t))).toHaveLength(1);
}, 60_000);

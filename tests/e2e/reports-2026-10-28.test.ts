import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test'; // → mock LLM (mock vision always returns a GCash-receipt-shaped description) + mock BO
process.env.PORT = '3093';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'r28-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4093/v3.6';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory for test. MUST be '' not `delete` —
// dotenv/config (imported inside config/env.ts) re-populates a DELETED key from .env
// the moment anything first imports env.ts, silently undoing the isolation and
// hitting production. An empty string survives: dotenv only fills in ABSENT keys.

const { startMockLiveChat } = await import('../../scripts/simulate-livechat-server.js');
const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { flushQueue } = await import('../../src/queue/index.js');

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  await (await db()).query("INSERT INTO companies (market_id, name) SELECT id, 'BigPH' FROM markets WHERE code = 'PH' ON CONFLICT DO NOTHING");
  // Codary's Free Ball "How much the bonus?" lines, as on prod (#84562).
  await (await db()).query(
    `INSERT INTO sop_chunks (market_id, intent, lang, company, heading, chunk_text, embedding, source_file, category)
     SELECT id, NULL, 'en', NULL, 'WHAT IS FREE BALL ? — How much the bonus ? — ENG', 'WHAT IS FREE BALL ? — How much the bonus ? — ENG The bonus amount from the Refer Ball promotion is randomized and depends on each member’s luck. The maximum bonus you may receive from this promotion is up to PHP 188.', '[]', 'codary:what-is-free-ball', 'template' FROM markets WHERE code = 'PH'
     UNION ALL
     SELECT id, NULL, 'tl', NULL, 'WHAT IS FREE BALL ? — How much the bonus ? — TAG', 'Ang halaga ng bonus mula sa promosyon ng Free Ball ay randomized at depende sa suwerte ng bawat miyembro. Ang maximum na bonus na maaari mong matanggap mula sa promosyon na ito ay hanggang PHP 188.', '[]', 'codary:what-is-free-ball', 'template' FROM markets WHERE code = 'PH'`);
  mock = await startMockLiveChat(4093);
  server = await buildServer();
  await server.listen({ port: 3093, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function sendText(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3093/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'r28-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } },
    }),
  });
  await flushQueue();
}

async function sendImage(chatId: string, eventId: string, text = '', url = 'http://example.test/receipt.png'): Promise<void> {
  await fetch('http://127.0.0.1:3093/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'r28-secret', action: 'incoming_event', organization_id: 'o',
      payload: {
        chat_id: chatId, thread_id: chatId + '-t',
        event: {
          id: eventId, type: 'file', author_id: 'c@x', created_at: new Date().toISOString(), visibility: 'all',
          url, content_type: 'image/png', name: 'receipt.png', text,
        },
      },
    }),
  });
  await flushQueue();
}

async function botTexts(chatId: string): Promise<string[]> {
  return (await (await db()).query<{ text: string }>(
    `SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id`, [chatId],
  )).rows.map((r) => r.text);
}
async function newBotTexts(chatId: string, before: number): Promise<string> {
  return (await botTexts(chatId)).slice(before).join('\n');
}


const last = async (chatId: string) => { const t = await botTexts(chatId); return t[t.length - 1] ?? ''; };

// Owner reports of 2026-10-28 — each test replays the reported chat and fails
// if the original wrong reply comes back.

test('#80892 "How to download your app?" → Android or iOS first; "android" → the Android steps', async () => {
  const chatId = 'r28-dl';
  await sendText('How to download your app?', chatId, chatId + '-e1');
  expect(await last(chatId)).toMatch(/what kind of device you use\? Android or iOS/i);
  expect(await last(chatId)).not.toMatch(/click "add"/i);
  await sendText('android', chatId, chatId + '-e2');
  expect(await last(chatId)).not.toMatch(/Android or iOS/i);
}, 40_000);

test('#83096 "What is my secret code?" → Promotion page screenshot; asked again → the re-ask', async () => {
  const chatId = 'r28-code';
  await sendText('What is my secret code?', chatId, chatId + '-e1');
  expect(await last(chatId)).toMatch(/screenshot of your Promotion page/i);
  expect(await last(chatId)).not.toMatch(/Redeem Free Code|unique code assigned/i);
  await sendText('What is my code?', chatId, chatId + '-e2');
  expect(await last(chatId)).toMatch(/we still need a screenshot of your Promotion page/i);
}, 40_000);

test('#83050 "Too many pending deposits … Or contact CS" → wait 5–10 minutes, not the receipt guides', async () => {
  const chatId = 'r28-pend';
  await sendText('Too many pending deposits. Please try again in a few minutes. Or contact CS.', chatId, chatId + '-e1');
  const t = (await botTexts(chatId)).join('\n');
  expect(t).toMatch(/too many pending deposit attempts|Too Many Deposit Request/i); // wait spiel first (owner 2026-11-06, TKT-0818)
  expect(t).toMatch(/5–10 minutes/);
  expect(t).not.toMatch(/How to Get Receipt|To get a receipt|not your deposit receipt/i);
}, 40_000);

test('#82997 "Cash back? 0.01? Huh? Ano yan?" → the owner\'s acknowledgement, not the types-and-rates text', async () => {
  const chatId = 'r28-cb';
  await sendText('Cash back? 0.01? Huh? Ano yan?', chatId, chatId + '-e1');
  expect(await last(chatId)).toMatch(/nakadepende sa inyong kabuuang valid turnover/i);
  expect(await last(chatId)).not.toMatch(/4 types|Instant, Daily, Weekly|0\.2%/i);
}, 40_000);

test('#80876 "may patunay nako" stays Tagalog', async () => {
  const chatId = 'r28-lang';
  await sendText('wala parin po', chatId, chatId + '-e1');
  await sendText('may patunay nako', chatId, chatId + '-e2');
  const r = (await (await db()).query<{ lang_detected: string | null }>(
    `SELECT lang_detected FROM messages WHERE role='customer' AND text='may patunay nako' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1)`, [chatId])).rows[0];
  expect(r?.lang_detected).toBe('tl');
}, 40_000);

test('#83659 "Unlideadspin … sinaglit lang deposit ko" + a long curse → loss empathy, never deposit checks', async () => {
  const chatId = 'r28-loss';
  const DEPOSIT_TALK = /whole numbers|chine-?check|vine-?verify|relevant team|being (checked|verified)|username|resibo|receipt|screenshot/i;
  await sendText('Unlideadspin putang Ina sinaglit lang deposit ko', chatId, chatId + '-e1');
  const first = await last(chatId);
  expect(first).toMatch(/independiyenteng kinalabasan|independent outcome/i);
  expect(first).not.toMatch(DEPOSIT_TALK);
  const n = (await botTexts(chatId)).length;
  await sendText('Sa operator nito ngayon putang Ina mo kupal ka pakisabi sa mga magulang mo mga putang Ina nila Kasi nag anak Sila Ng kagaya mong puta', chatId, chatId + '-e2');
  expect(await newBotTexts(chatId, n)).not.toMatch(DEPOSIT_TALK);
  const r = (await (await db()).query<{ value: { route?: string } }>(
    `SELECT value FROM metrics_events WHERE kind='pipeline.template_reply' ORDER BY id DESC LIMIT 1`)).rows[0];
  expect(r?.value.route).toMatch(/^loss_/);
}, 40_000);

async function widget(sessionId: string, text: string): Promise<{ reply: string }> {
  const res = await fetch('http://127.0.0.1:3093/chatbot/simulate', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ market: 'PH', company: 'BigPH', sessionId, text, locked: true }),
  });
  return ((await res.json()) as { result: { reply: string } }).result;
}

test('#83900 a link to another site ("…fexaro628.com… PH117.COM") → the BIGPH redirect, not questions about that site; "yes" → how can we help', async () => {
  const r1 = await widget('r28-site', 'https://d2mf.fexaro628.com/?a=NN3R3HA PH117.COM');
  expect(r1.reply).toBe('The content you shared is from d2mf.fexaro628.com, which is not related to BIGPH. You are now connected with the Customer Support service of BIGPH. May I kindly ask if you are already familiar with the BIGPH platform?');
  const r2 = await widget('r28-site', 'yes');
  expect(r2.reply).toMatch(/How can I help you with BIGPH today/);
  const r3 = await widget('r28-site2', 'hb888.jl9090.com - New member first deposit maximum bonus: ₱258');
  expect(r3.reply).toMatch(/connected with the Customer Support service of BIGPH/);
  // Our own site and an e-mail address are not "another site".
  const r4 = await widget('r28-site3', 'https://www.bigphv2.net/r/ffb8bfb2');
  expect(r4.reply).not.toMatch(/connected with the Customer Support service/);
  const r5 = await widget('r28-site4', 'heinjiuckung@gmail.com');
  expect(r5.reply).not.toMatch(/connected with the Customer Support service/);
}, 60_000);

test('staging #2686 "where is my money ???????" → deposit or withdrawal first; "yes" → asked again; "withdrawal" → the withdrawal flow, no handoff', async () => {
  const chatId = 'r28-money';
  await sendText('where is my money ???????', chatId, chatId + '-e1');
  expect(await last(chatId)).toMatch(/deposit \(Cash-in\) or a withdrawal \(Cash-out\)/i); // requester wording (TKT-0839)
  await sendText('yes', chatId, chatId + '-e2');
  expect(await last(chatId)).toMatch(/deposit \(cash in\) or a withdrawal \(cash out\)/i);
  await sendText('withdrawal', chatId, chatId + '-e3');
  const t = await last(chatId);
  expect(t).not.toMatch(/deposit or a withdrawal|teammate/i);
  expect(t).toMatch(/withdrawal/i);
  const ho = (await (await db()).query<{ n: number }>(
    `SELECT count(*)::int n FROM handoff_audit WHERE conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1)`, [chatId])).rows[0]!.n;
  expect(ho).toBe(0);
}, 60_000);

test('"where is my money" → "deposit" → the deposit flow (its username ask), not the generic account ask', async () => {
  const chatId = 'r28-money2';
  await sendText('where is my money?', chatId, chatId + '-e1');
  expect(await last(chatId)).toMatch(/deposit \(Cash-in\) or a withdrawal/i);
  await sendText('deposit po', chatId, chatId + '-e2');
  expect(await last(chatId)).toMatch(/username/i);
  expect(await last(chatId)).toMatch(/deposit concern/i);
  expect(await last(chatId)).not.toMatch(/teammate/i);
}, 60_000);

test('#85086 "What is my secret code?" → Promotion page ask; the "Redeem Free Code" screenshot → the owner\'s friend-code answer, not "I don\'t see a receipt"', async () => {
  const chatId = 'r28-fc';
  await sendText('What is my secret code?', chatId, chatId + '-e1');
  expect(await last(chatId)).toMatch(/screenshot of your Promotion page/i);
  await sendImage(chatId, chatId + '-e2', '', 'http://example.test/free-code-receiver.png');
  const t = await last(chatId);
  // Reopened TKT-0458 (2026-10-30): a redeem screen while the code ask is open → a teammate.
  expect(t).toMatch(/teammate/i);
  expect(t).not.toMatch(/don't see a receipt|wala akong nakitang resibo/i);
}, 60_000);

test('the "Redeem Free Code" screenshot alone, no ask before it → the same answer', async () => {
  const chatId = 'r28-fc2';
  await sendImage(chatId, chatId + '-e1', '', 'http://example.test/free-code-receiver.png');
  expect(await last(chatId)).toMatch(/from a friend who is eligible to receive this offer/);
}, 60_000);

test('after the Promotion page ask, another screen (the sharer page) → a teammate checks it, never the "no receipt" reply', async () => {
  const chatId = 'r28-fc3';
  await sendText('What is my secret code?', chatId, chatId + '-e1');
  await sendImage(chatId, chatId + '-e2', '', 'http://example.test/free-code-share.png');
  expect((await botTexts(chatId)).join('\n')).not.toMatch(/don't see a receipt|from a friend who is eligible/i);
  const r = (await (await db()).query<{ reason: string }>(
    `SELECT reason FROM handoff_audit WHERE conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1)`, [chatId])).rows;
  expect(r.map((x) => x.reason)).toContain('free-code-screenshot');
}, 60_000);

test('#85069 "Pang deposito po" → the owner\'s probe, not the deposit steps; the details next → the deposit flow', async () => {
  const chatId = 'r28-probe';
  await sendText('Hello...', chatId, chatId + '-e0');
  await sendText('Pang deposito po', chatId, chatId + '-e1');
  expect(await last(chatId)).toBe('Upang mas mabigyan po kayo ng maayos na tulong, maaari ko po bang malaman ang mas detalyadong impormasyon tungkol sa inyong concern sa deposito?');
  expect((await botTexts(chatId)).join('\n')).not.toMatch(/Pumunta sa Deposit|Minimum deposit/i);
  await sendText('hindi pumasok ang deposit ko', chatId, chatId + '-e2');
  expect(await last(chatId)).not.toMatch(/detalyadong impormasyon/);
  expect(await last(chatId)).toMatch(/username/i);
}, 60_000);

test('"deposit" answering OUR "deposit or withdrawal?" question is never probed', async () => {
  const chatId = 'r28-probe2';
  await sendText('where is my money?', chatId, chatId + '-e1');
  await sendText('deposit', chatId, chatId + '-e2');
  expect(await last(chatId)).not.toMatch(/detailed information about your concern|detalyadong impormasyon/);
  expect(await last(chatId)).toMatch(/deposit concern/i);
}, 60_000);

test('#84562 "Kahit sa free balls niyo sa promotion sinasadya na tumama sa butata…" → the Free Ball answer (random, up to PHP 188), never "we don\'t have that promotion"', async () => {
  const chatId = 'r28-fb';
  await sendText('Kahit sa free balls niyo sa promotion sinasadya na tumama sa butata mga putang ina kayong lahat', chatId, chatId + '-e1');
  const t = await last(chatId);
  expect(t).toMatch(/randomized at depende sa suwerte|randomized and depends on each member/);
  expect(t).not.toMatch(/wala po kaming promotion|we don't have/i);
  await sendText('my free balls is always 0', chatId + '2', chatId + '2-e1');
  expect(await last(chatId + '2')).toMatch(/randomized/);
}, 60_000);

test('#85041 "mam pwd po ba Kasi Hindi Ako maka pag laro" → the game-issue screenshot ask, never the password reset steps', async () => {
  const chatId = 'r28-play';
  await sendText('mam pwd po ba  Kasi  Hindi Ako maka pag laro', chatId, chatId + '-e1');
  const t = await last(chatId);
  expect(t).toMatch(/screenshot/i);
  expect(t).not.toMatch(/Forgot Password|reset/i);
}, 60_000);

test('#85352 "Every end of the month po may bunos poba" → a screenshot of that bonus, in Tagalog; asked again → the ask once more, still Tagalog; the screenshot → a teammate', async () => {
  const chatId = 'r28-bonus';
  await sendText('Hellow po may tatanong lng po akohehe', chatId, chatId + '-e0');
  await sendText('Every end of the month po may bunos poba', chatId, chatId + '-e1');
  expect(await last(chatId)).toMatch(/mag-send kayo ng screenshot ng bonus o promotion/);
  expect(await last(chatId)).not.toMatch(/Daily Free|Hot Promos/i);
  await sendText('I mean if end of the month may tig 100 bunos poba', chatId, chatId + '-e2');
  expect(await last(chatId)).toMatch(/kailangan pa rin po namin ang screenshot/);
  expect((await botTexts(chatId)).join('\n')).not.toMatch(/Our site offers|Current promotion/);
  await sendImage(chatId, chatId + '-e3', '', 'http://example.test/lobby.png');
  const r = (await (await db()).query<{ reason: string }>(
    `SELECT reason FROM handoff_audit WHERE conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1)`, [chatId])).rows;
  expect(r.map((x) => x.reason)).toContain('bonus-screenshot');
}, 60_000);

test('"iba po tinutukoy ko" right after the promo list → the bonus screenshot ask', async () => {
  const { rejectsPromoList } = await import('../../src/pipeline/stages/conversation.js');
  const list = 'Hot Promos Para Sa’yo: 1. Daily Free – … 2. Cashback – … 5. Free Spin – …';
  expect(rejectsPromoList('Iba po tinutukoy ko', list)).toBe(true);
  expect(rejectsPromoList('Iba po tinutukoy ko', 'Hello po!')).toBe(false);
  expect(rejectsPromoList('cashback po', list)).toBe(false);
});

test('#86322 "Secret code" → the owner\'s Secret Code screenshot ask, not "which code?"; the Redeem Free Code screenshot → the friend-code answer', async () => {
  const chatId = 'r29-sc';
  await sendText('HEY', chatId, chatId + '-e0');
  await sendText('Secret code', chatId, chatId + '-e1');
  expect(await last(chatId)).toMatch(/Secret Code.*Promotion page/); // either reply language
  await sendImage(chatId, chatId + '-e2', '', 'http://example.test/free-code-receiver.png');
  expect(await last(chatId)).toMatch(/teammate/i); // reopened TKT-0458 (2026-10-30)
}, 60_000);

test('"Free code" → the Promotion page ask; a real Secret Code question keeps its own answer', async () => {
  await sendText('Free code', 'r29-fc', 'r29-fc-e1');
  expect(await last('r29-fc')).toMatch(/screenshot of your Promotion page|screenshot ng inyong Promotion page/); // either reply language
  await sendText('Paano magiging eligible sa secret code', 'r29-el', 'r29-el-e1');
  // Later rule (ReqAI TKT-0531, 2026-10-31): an eligibility question also gets the Promotion page screenshot ask.
  expect(await last('r29-el')).toMatch(/Promotion page/);
}, 60_000);

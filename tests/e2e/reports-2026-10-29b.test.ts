// Owner reports 2026-10-29 (b).
// WINMAYA #87885: "King inang flatform to scammer report na
// to para mahuli na kayo mga gahaman" got only the bare complaint probe
// ("Maaari ko bang hilingin… ang mga paghihirap…"). A scam accusation gets an
// apology, a calm reassurance and a request for details.
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test'; // → mock LLM + mock BO
process.env.PORT = '3096';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'scam-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4096/v3.6';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory — '' not delete (see reports-2026-10-28.test.ts)

const { startMockLiveChat } = await import('../../scripts/simulate-livechat-server.js');
const { buildServer } = await import('../../src/server.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { scamConcernReply } = await import('../../src/pipeline/stages/gate.js');

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  const conn = await db();
  const mid = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  await conn.query("INSERT INTO companies (market_id, name) VALUES ($1, 'Winmaya'), ($1, 'BayPH'), ($1, 'ProPH'), ($1, 'YesPH'), ($1, 'Luckon'), ($1, 'SpinHQ'), ($1, 'LuckPH'), ($1, 'BigPH') ON CONFLICT DO NOTHING", [mid]);
  await conn.query(
    `INSERT INTO sop_chunks (market_id, intent, lang, company, heading, chunk_text, embedding, source_file, category)
     VALUES ($1, NULL, 'en', NULL, 'COMPLAINT PROBING — COMPLAINT PROBING — ENG', 'May I kindly ask you to share with me the difficulties you are currently experiencing?', '[]', 'codary:complaint-probing', 'template'),
            ($1, NULL, 'tl', NULL, 'COMPLAINT PROBING — COMPLAINT PROBING — TAG', 'Maaari ko bang hilingin sa iyo na ibahagi sa akin ang mga paghihirap na kasalukuyang nararanasan mo?', '[]', 'codary:complaint-probing', 'template')`,
    [mid],
  );
  mock = await startMockLiveChat(4096);
  server = await buildServer();
  await server.listen({ port: 3096, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function widget(sessionId: string, text: string, company = 'Winmaya'): Promise<string> {
  const res = await fetch('http://127.0.0.1:3096/chatbot/simulate', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ market: 'PH', company, sessionId, text, locked: true }),
  });
  return ((await res.json()) as { result: { reply: string } }).result.reply;
}

test('#87885 a Tagalog scam accusation → apology + reassurance + "what happened?", not the bare probe', async () => {
  const r = await widget('scam-87885', 'King inang flatform to scammer report na to para mahuli na kayo mga gahaman');
  expect(r).toBe(scamConcernReply('tl'));
}, 60_000);

test('an English one too; a plain vent still gets the usual probe', async () => {
  expect(await widget('scam-en', 'you are all scammers, worst service')).toBe(scamConcernReply('en'));
  // the bare word "scam" (how the live translator renders #87885) is a vent, not a win-rate question
  expect(await widget('scam-en2', 'This platform is a scam, I will report you so you get caught')).toBe(scamConcernReply('en'));
  const plain = await widget('scam-plain', 'worst service ever');
  expect(plain).not.toBe(scamConcernReply('en'));
  expect(plain).toMatch(/what happened or what issue|ibahagi sa akin ang mga paghihirap|detalye/); // a probe (reply language follows the running language)
}, 60_000);

// BAYPH #87856: a pasted software / IPTV advert whose product names are glued
// to other words ("IPTVone", "AtlasVPN", "BRABO-TV_IPTV") got a generated
// "I can't help with software… our promotions instead" — it gets the
// "Unrelated to Website" template; a named source site is mentioned first.
const AD_87856 = `Wise Care 365 v8.0
Over 200 Million Downloads Worldwide
Easily clean up your Windows PC and fix registry issues—for free. Protect your privacy, boost your security, and enjoy a faster, more optimized computer experience.
💥S💥A💥V💥E💥
 ART TV, Nude Art TV HD, Jasmin TV)🌴🌴
Full package (1000+ channels, 2500+ including channels from other countries) FREE subscription for a month only on our channel!!!
🎁🎁Lots of repacks-release in our channel🎁🎁
 💥IObit Launches Advanced SystemCare 19-PRO💥
IPTVone+VPNboost_Unlimited
💥BRABO-TV_IPTV💥
💥KMSauto Net10-11_Office💥
💥AtlasVPN+IPTVPlayer💥
💥Driver Booster 13 PRO for a full year💥
💥IPTVone+VPNboost_Unlimited💥
🎁🎁Discount🎁🎁
Supports Windows 11/10/8/7/Vista/XP
🔥🔥Discount$!2026!$🔥🔥🔥`;

test('#87856 the software / IPTV advert → the BAYPH "Unrelated to Website" template, no promo list', async () => {
  const r = await widget('ad-87856', AD_87856, 'BayPH');
  expect(r).toBe('You are now connected with the Customer Support service of BAYPH. May I kindly ask if you are already familiar with the BAYPH platform?');
}, 60_000);

test('the same advert with its site link → that site is named before the template', async () => {
  const r = await widget('ad-87856-site', AD_87856 + '\nJoin: https://www.softdeals-iptv.net/promo', 'BayPH');
  expect(r).toBe('The content you shared is from softdeals-iptv.net, which is not related to BAYPH. You are now connected with the Customer Support service of BAYPH. May I kindly ask if you are already familiar with the BAYPH platform?');
}, 60_000);

// WINMAYA #82288: "Pakipasok po ng deposit ko 100" went to a human
// (intent-not-allowlisted) — it is the deposit flow: the username ask.
test('#82288 "Pakipasok po ng deposit ko 100" → the deposit flow (username ask), no handoff', async () => {
  const r = await widget('dep-82288', 'Pakipasok po ng deposit ko 100');
  expect(r).toMatch(/username/i);
  const conn = await db();
  const n = (await conn.query<{ n: number }>("SELECT count(*)::int n FROM handoff_audit h JOIN conversations c ON c.id = h.conversation_id WHERE c.livechat_chat_id LIKE '%dep-82288'")).rows[0]!.n;
  expect(n).toBe(0);
}, 60_000);

// ── Owner reports 2026-10-29 (c) ────────────────────────────────────────────
test('#82222 a withdrawal ask is open, then "I made a deposit but it has not been credited" → the deposit flow, not the withdrawal status', async () => {
  const w1 = await widget('sw-82222', 'my withdrawal is not received yet', 'ProPH');
  expect(w1).toMatch(/username/i);
  const w2 = await widget('sw-82222', 'I made a deposit but it has not been credited to my account.', 'ProPH');
  expect(w2).not.toMatch(/withdrawal/i);
  expect(w2).toMatch(/deposit/i);
}, 60_000);

test('#87846 "Open my account" → register or existing?; "2" → the account-access screenshot ask, not the registration steps', async () => {
  const a = await widget('oa-87846', 'Open my account', 'ProPH');
  expect(a).toMatch(/Register a new account[\s\S]*existing account/);
  const b = await widget('oa-87846', '2', 'ProPH');
  expect(b).not.toMatch(/Register a new account/);
  expect(b).not.toMatch(/tap\/Register|Fill in the required details/i);
  expect(b).toMatch(/screenshot/i);
}, 60_000);

test('#87927 after the code was explained, "wala akong nakuha na free 64" → username + redeem-screen screenshot ask, not the code steps again', async () => {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const cid = (await conn.query<{ id: number }>("INSERT INTO conversations (market_id, livechat_chat_id) VALUES ($1, '__sandbox__:PH:Winmaya:code-87927') RETURNING id", [mid])).rows[0]!.id;
  await conn.query("INSERT INTO messages (conversation_id, livechat_event_id, role, text, created_at) VALUES ($1, 'c1', 'customer', 'di ko nakuha ang share free code', now() - interval '2 minutes'), ($1, 'c2', 'bot', 'Makakakuha po kayo ng secret code para sa promotion na ito mula sa isang kaibigan na eligible para sa offer na ito.', now() - interval '1 minute')", [cid]);
  const r = await widget('code-87927', 'nilagay ko code ng kaibigan ko wala akong nakuha na free 64');
  expect(r).toMatch(/username/);
  expect(r).toMatch(/screenshot/);
  expect(r).not.toMatch(/mula sa isang kaibigan/);
}, 60_000);

test('#87895 a completed withdrawal → "completed, please check your e-wallet" for the amount given, no AI ticket yet; still not received → the Missing WD ticket + hold (owner 2026-11-11)', async () => {
  const a = await widget('wd-87895', 'my withdrawal of 500 is not received yet', 'YesPH'); // the prod Taglish wording is in the unit test; the mock classifier needs English
  expect(a).toMatch(/username/i);
  const b = await widget('wd-87895', 'wdmissing01', 'YesPH');
  expect(b).toMatch(/^Thank you for waiting! I have checked your account: your withdrawal of ₱500 .*"Completed"[\s\S]*Please check your GCash\/PayMaya/);
  expect(b).not.toMatch(/ticket|amount of the withdrawal you have not received/i);
  const conn = await db();
  const cid = (await conn.query<{ id: number }>("SELECT id FROM conversations WHERE livechat_chat_id LIKE '%wd-87895'")).rows[0]!.id;
  expect((await conn.query<{ n: number }>("SELECT count(*)::int n FROM wd_tickets WHERE conversation_id = $1", [cid])).rows[0]!.n).toBe(0);
  expect(b).toMatch(/I'll ask our payment team to check it/);
  const c = await widget('wd-87895', 'hindi ko pa rin natanggap', 'YesPH');
  // The Missing WD ticket to Payment for that withdrawal, and the hold message with its number.
  expect(c).toMatch(/payment team|ticket/i);
  expect((await conn.query<{ n: number }>("SELECT count(*)::int n FROM wd_tickets WHERE conversation_id = $1 AND query_type = 'missing_wd' AND mwd_state = 'waiting'", [cid])).rows[0]!.n).toBe(1);
}, 60_000);

test('#87895 an amount with no completed withdrawal of it → a teammate checks (no ticket, no "completed")', async () => {
  await widget('wd-87895b', 'my withdrawal of 777 is not received yet', 'YesPH');
  const b = await widget('wd-87895b', 'wdmissing01', 'YesPH');
  expect(b).not.toMatch(/Completed/);
  const r = (await (await db()).query<{ reason: string }>("SELECT h.reason FROM handoff_audit h JOIN conversations c ON c.id = h.conversation_id WHERE c.livechat_chat_id LIKE '%wd-87895b' ORDER BY h.id DESC LIMIT 1")).rows[0]?.reason;
  expect(r).toBe('wd-completed-amount-mismatch');
}, 60_000);

async function lcImage(chatId: string, url: string): Promise<void> {
  await fetch('http://127.0.0.1:3096/livechat/webhook/PH', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ webhook_id: 'wh', secret_key: 'scam-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: chatId + '-img', type: 'file', url, content_type: 'image/png', name: 'shot.png', text: '', author_id: 'c@x', created_at: new Date().toISOString(), visibility: 'all' } } }),
  });
  const { flushQueue } = await import('../../src/queue/index.js');
  await flushQueue();
}
test('#87848 a promotion / reward screenshot on its own → thanked + the username asked, not "I don\'t see a receipt"', async () => {
  await lcImage('promo-87848', 'http://example.test/promo-screen.png');
  const r = (await (await db()).query<{ text: string }>("SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id='promo-87848') ORDER BY id DESC LIMIT 1")).rows[0]?.text ?? '';
  // Later ReqAI rule (promotion screenshot alone → the concern first, TKT-0786 / PROMO_PAGE_CONCERN_ASK).
  expect(r).toMatch(/username|specific concern|concern/i);
  expect(r).not.toMatch(/don't see a receipt|Wala akong nakitang resibo/);
}, 60_000);

// LUCKON #88150: "nag cash in ulit ako kainin nyo ulit" (I cashed in again — eat
// it again) is a loss vent: empathy + the owner's loss reply, never the deposit
// username ask.
test('#88150 "nag cash in ulit ako kainin nyo ulit" → the loss reply, not the deposit username ask', async () => {
  const r = await widget('loss-88150', 'nag cash in ulit ako kainin nyo ulit', 'Luckon');
  expect(r).not.toMatch(/username/i);
  const route = (await (await db()).query<{ value: { route?: string } }>(
    "SELECT value FROM metrics_events WHERE kind='pipeline.template_reply' ORDER BY id DESC LIMIT 1")).rows[0]?.value.route;
  expect(route).toMatch(/^loss_/);
}, 60_000);

// YESPH #87942: during the Missing WD hold, a history screenshot (another row,
// a timed-out deposit) gets the holding reply — never "your ₱1,000 withdrawal
// is Completed" or the deposit Timeout explainer.
test('#87942 a screenshot during the Missing WD hold → thanked + "still getting the proof (ticket …)"', async () => {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const cid = (await conn.query<{ id: number }>("INSERT INTO conversations (market_id, livechat_chat_id) VALUES ($1, 'hold-87942') RETURNING id", [mid])).rows[0]!.id;
  await conn.query("INSERT INTO wd_tickets (order_ref, ticket_ref, conversation_id, member_username, query_type, mwd_state, amount) VALUES ('o-hold', 'TKHOLD87942', $1, 'ferzival', 'missing_wd', 'waiting', 2000)", [cid]);
  await lcImage('hold-87942', 'http://example.test/wd-history.png');
  const r = (await conn.query<{ text: string }>("SELECT text FROM messages WHERE role='bot' AND conversation_id=$1 ORDER BY id DESC LIMIT 1", [cid])).rows[0]?.text ?? '';
  expect(r).toMatch(/TKHOLD87942/);
  expect(r).toMatch(/^(Thank you for the screenshot|Salamat po sa screenshot)/);
  expect(r).not.toMatch(/Completed|Timeout/);
}, 60_000);

// ── Owner reports 2026-10-30 ────────────────────────────────────────────────
test('#89609 "Didn\'t get my bonus" → the username only (no receipt); the username → a teammate checks the (referral) bonus', async () => {
  const a = await widget('bonus-89609', "Didn't get my bonus");
  // Later ReqAI rule (bare "didn't get my bonus" → which bonus first, BONUS_WHICH_ASK).
  expect(a).toMatch(/username|which bonus/i);
  expect(a).not.toMatch(/receipt|slip|screenshot/i);
  if (/which bonus/i.test(a)) return;
  const b = await widget('bonus-89609', 'juandelacruz'); // a mock-BO member (prod: par4kito)
  expect(b).not.toMatch(/receipt|slip|screenshot/i);
  const h = (await (await db()).query<{ reason: string }>("SELECT h.reason FROM handoff_audit h JOIN conversations c ON c.id = h.conversation_id WHERE c.livechat_chat_id LIKE '%bonus-89609' ORDER BY h.id DESC LIMIT 1")).rows[0]?.reason;
  expect(h).toBe('account-username-receipt');
}, 60_000);

test('#88291 on SpinHQ, "Sa Inyo din ba so LuckyPH" and "Nagdeposit ako Kay LuckyPH bigla nawala" → the other-website template, not our promos / deposit flow', async () => {
  const OTHER = /cannot assist you with concerns related to other websites|hindi po namin kayo matutulungan sa mga concern na may kinalaman sa ibang website/;
  expect(await widget('other-88291', 'Sa Inyo din ba so LuckyPH', 'SpinHQ')).toMatch(OTHER);
  const b = await widget('other-88291b', 'Nagdeposit ako Kay LuckyPH bigla nawala', 'SpinHQ');
  expect(b).toMatch(OTHER);
  expect(b).not.toMatch(/username/i);
}, 60_000);

test('#88391 a screenshot with no text and no open ask → the owner\'s "how can I help you regarding the picture?"', async () => {
  await lcImage('img-88391', 'http://example.test/lobby.png');
  const r = (await (await db()).query<{ text: string }>("SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id='img-88391') ORDER BY id DESC LIMIT 1")).rows[0]?.text ?? '';
  expect(r).toMatch(/^(Thank you for the attachment you shared\. May I know how I can help you regarding the picture you sent\?|Salamat po sa attachment na ibinahagi ninyo)/);
}, 60_000);

// ── Owner reports 2026-10-30 (b) ────────────────────────────────────────────
test('#89443 "Yung 200 na with drawal nd pumasok sa account ko" after the username ask → the username asked again, never the how-to-withdraw steps', async () => {
  const a = await widget('wd-89443', 'Nasaan na yung with drawal ko 200 nd pumasok sa account ko', 'YesPH');
  expect(a).toMatch(/username/i);
  const b = await widget('wd-89443', 'Yung 200 na with drawal nd pumasok sa account ko yawa mo', 'YesPH');
  expect(b).not.toMatch(/withdrawal amount|piliin ang .Withdraw|GCash o Paymaya na gusto/i); // the how-to-withdraw steps (prod reply)
  expect(b).toMatch(/username/i);
}, 60_000);

test('#89591 a ticket number on the chat, then "di padin po pumapasok" → "your ticket is still being checked and monitored", no username; again → a teammate', async () => {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const cid = (await conn.query<{ id: number }>("INSERT INTO conversations (market_id, livechat_chat_id) VALUES ($1, '__sandbox__:PH:Winmaya:tk-89591') RETURNING id", [mid])).rows[0]!.id;
  await conn.query("INSERT INTO messages (conversation_id, livechat_event_id, role, text, created_at) VALUES ($1, 't1', 'customer', 'TK2610300581', now() - interval '2 minutes'), ($1, 't2', 'bot', 'Na-check ko na po ang inyong deposit ticket TK2610300581: kasalukuyan pa po itong chine-check ng aming team.', now() - interval '1 minute')", [cid]);
  const a = await widget('tk-89591', 'di padin po pumapasok');
  expect(a).toMatch(/TK2610300581/);
  expect(a).toMatch(/mino-monitor|monitor/);
  expect(a).not.toMatch(/username/i);
  const b = await widget('tk-89591', 'di padin po pumapasok');
  expect(b).toMatch(/teammate/);
  expect((await conn.query<{ reason: string }>('SELECT reason FROM handoff_audit WHERE conversation_id = $1 ORDER BY id DESC LIMIT 1', [cid])).rows[0]?.reason).toBe('ticket-still-not-received');
}, 60_000);

test('#88716 a ticket an agent already gave this member for the same deposit (another chat) is found; an unrelated member\'s is not', async () => {
  const { priorTicketFor } = await import('../../src/pipeline/index.js');
  const conn = await db();
  const mid = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const earlier = (await conn.query<{ id: number }>("INSERT INTO conversations (market_id, livechat_chat_id, stated_username) VALUES ($1, '__sandbox__:PH:RollPH:dup-a', 'gfyjjho') RETURNING id", [mid])).rows[0]!.id;
  await conn.query("INSERT INTO messages (conversation_id, livechat_event_id, role, text, created_at) VALUES ($1, 'd1', 'customer', 'I made a deposit but it has not been credited to my account.', now() - interval '15 minutes'), ($1, 'd2', 'agent', 'And here is the ticket number related to your concern: TK2610291717 This serves as a reference.', now() - interval '12 minutes')", [earlier]);
  const now = (await conn.query<{ id: number }>("INSERT INTO conversations (market_id, livechat_chat_id, stated_username) VALUES ($1, '__sandbox__:PH:RollPH:dup-b', 'gfyjjho') RETURNING id", [mid])).rows[0]!.id;
  expect(await priorTicketFor(now, 'gfyjjho', 'deposit', 100)).toEqual({ ref: 'TK2610291717', by: 'agent' });
  expect(await priorTicketFor(now, 'gfyjjho', 'withdraw', 100)).toBeNull(); // a deposit ticket is not a withdrawal one
  expect(await priorTicketFor(now, 'someoneelse', 'deposit', 100)).toBeNull();
  // a ticket an agent raised from the admin (raised_by set) for the same member + amount counts too
  await conn.query("INSERT INTO wd_tickets (order_ref, ticket_ref, conversation_id, member_username, query_type, amount, raised_by) VALUES ('dpnc:x', 'TK2610290001', $1, 'otherdup', 'dp_not_credited', 250, 'agent-bea')", [earlier]);
  expect(await priorTicketFor(now, 'otherdup', 'deposit', 250)).toEqual({ ref: 'TK2610290001', by: 'agent' });
  expect(await priorTicketFor(now, 'otherdup', 'deposit', 999)).toBeNull();
  // the AI's own earlier ticket is reused by its key instead — not "another ticket"
  await conn.query("INSERT INTO wd_tickets (order_ref, ticket_ref, conversation_id, member_username, query_type, amount) VALUES ('dpnc:y', 'TK2610290002', $1, 'aidup', 'dp_not_credited', 300)", [earlier]);
  expect(await priorTicketFor(now, 'aidup', 'deposit', 300)).toBeNull();
}, 60_000);

test('#88323 a history screenshot with a DEPOSIT Processing (and a withdrawal Completed) → "a delay in your deposit? + username", never "your ₱600 withdrawal is still Processing"', async () => {
  await lcImage('hist-88323', 'http://example.test/history-dep-processing.png');
  const r = (await (await db()).query<{ text: string }>("SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id='hist-88323') ORDER BY id DESC LIMIT 1")).rows[0]?.text ?? '';
  expect(r).toMatch(/delay in your deposit|pagkaantala sa inyong deposit/);
  expect(r).toMatch(/username/);
  expect(r).not.toMatch(/withdrawal is still Processing|600/);
}, 60_000);

// ReqAI TKT-0443 / #88223 (LUCKON): the site's pre-filled message carries the
// username — it is kept, the too-many-deposits answer is given, and the deposit
// question that follows never asks for the username again.
test('TKT-0443 "too many deposit requests … Username: X" → the too-many-deposits answer, username kept; the deposit question → the receipt ask, not the username', async () => {
  const a = await widget('tk443', '"Hi. I have too many deposit requests. Please assist me."\n\nUsername: juandelacruz', 'Luckon');
  expect(a).toMatch(/too many pending deposit attempts|5–10 minutes/);
  expect(a).not.toMatch(/username/i);
  const b = await widget('tk443', 'I made a deposit but it has not been credited to my account.', 'Luckon');
  expect(b).not.toMatch(/may I kindly have your username|username first/i);
  const u = (await (await db()).query<{ u: string | null }>("SELECT stated_username u FROM conversations WHERE livechat_chat_id LIKE '%tk443'")).rows[0]?.u;
  expect(u).toBe('juandelacruz');
}, 60_000);

// ReqAI TKT-0454 / #87942 (YESPH): the member's ₱2,000 of Oct 24 already had a
// ticket (TK2610250558); on Oct 29 the AI raised another for an Oct 28 ₱2,000.
// A completed withdrawal with an earlier ticket of this member and amount (the
// AI's own too, 14 days) → "already being handled under TK…" + a teammate; a
// written date that matches no completed withdrawal of that amount → a teammate.
test('TKT-0454 completed withdrawal + an earlier ticket for that amount → the existing ticket and a teammate, no "completed"', async () => {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const old = (await conn.query<{ id: number }>("INSERT INTO conversations (market_id, livechat_chat_id) VALUES ($1, '__sandbox__:PH:YesPH:tk454-old') RETURNING id", [mid])).rows[0]!.id;
  await conn.query("INSERT INTO wd_tickets (order_ref, ticket_ref, conversation_id, member_username, query_type, amount, created_at) VALUES ('mwd:tk454', 'TK2610250558', $1, 'wdmissing01', 'missing_wd', 500, now() - interval '4 days')", [old]);
  await widget('tk454', 'my withdrawal of 500 is not received yet', 'YesPH');
  const b = await widget('tk454', 'wdmissing01', 'YesPH');
  expect(b).toMatch(/already being handled by our team under ticket TK2610250558/);
  expect(b).not.toMatch(/"Completed"/);
  const cid = (await conn.query<{ id: number }>("SELECT id FROM conversations WHERE livechat_chat_id LIKE '%tk454'")).rows[0]!.id;
  expect((await conn.query<{ reason: string }>('SELECT reason FROM handoff_audit WHERE conversation_id = $1 ORDER BY id DESC LIMIT 1', [cid])).rows[0]?.reason).toBe('existing-ticket');
  expect((await conn.query<{ n: number }>('SELECT count(*)::int n FROM wd_tickets WHERE conversation_id = $1', [cid])).rows[0]!.n).toBe(0);
  await conn.query("DELETE FROM wd_tickets WHERE order_ref = 'mwd:tk454'");
}, 60_000);

test('TKT-0454 a written date that matches no completed withdrawal of that amount → a teammate, never another withdrawal\'s "completed"', async () => {
  await widget('tk454b', 'my withdrawal of 1200 on Oct 2 is not received yet', 'YesPH');
  const b = await widget('tk454b', 'wdmissing01', 'YesPH');
  expect(b).not.toMatch(/"Completed"/);
  const r = (await (await db()).query<{ reason: string }>("SELECT h.reason FROM handoff_audit h JOIN conversations c ON c.id = h.conversation_id WHERE c.livechat_chat_id LIKE '%tk454b' ORDER BY h.id DESC LIMIT 1")).rows[0]?.reason;
  expect(r).toBe('wd-completed-amount-mismatch');
}, 60_000);

// ── ReqAI TKT-1008 / #145962 (WINMAYA, 2026-11-11) ──────────────────────────
// Right after "your ₱379 withdrawal is Completed … tell me if it still hasn't
// arrived", the member sent the site's withdrawal form with ₱85 (below the
// ₱100 minimum). The AI raised a Missing WD ticket for the ₱379. A new
// withdrawal attempt is not a non-receipt report (TKT-1002 acceptance) → the
// minimum answer; typing "not received" still raises the ticket.
async function lcText(chatId: string, text: string): Promise<void> {
  await fetch('http://127.0.0.1:3096/livechat/webhook/PH', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ webhook_id: 'wh', secret_key: 'scam-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: `${chatId}-${Math.random().toString(36).slice(2)}`, type: 'message', text, author_id: 'c@x', created_at: new Date().toISOString(), visibility: 'all' } } }),
  });
  const { flushQueue } = await import('../../src/queue/index.js');
  await flushQueue();
}
test('TKT-1008 #145962 a below-minimum withdrawal form after the "Completed" answer → the ₱100 minimum, no Missing WD ticket; typed "not received" → the ticket', async () => {
  const conn = await db();
  const lastBot = async () => (await conn.query<{ text: string }>("SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id='wd-145962') ORDER BY id DESC LIMIT 1")).rows[0]?.text ?? '';
  const tickets = async () => (await conn.query<{ n: number }>("SELECT count(*)::int n FROM wd_tickets WHERE conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id='wd-145962') AND query_type='missing_wd'")).rows[0]!.n;
  await lcText('wd-145962', 'my withdrawal of 1200 is not received yet');
  await lcText('wd-145962', 'wdmissing01');
  expect(await lastBot()).toMatch(/"Completed"[\s\S]*I'll ask our payment team to check it/);
  await lcImage('wd-145962', 'http://example.test/wd-below-min.png');
  const r = await lastBot();
  expect(r).toMatch(/below the minimum withdrawal of ₱100|mas mababa sa minimum withdrawal na ₱100/);
  expect(r).toMatch(/₱85/);
  expect(await tickets()).toBe(0);
  await lcText('wd-145962', 'but my 1200 withdrawal is still not received');
  // The ticket path is taken (this LiveChat test chat has no brand, so the mock ticketing system can't file it → 'missing-wd-ticket-failed'), never the old 'wd-completed-not-received' teammate.
  const reason = (await conn.query<{ reason: string }>("SELECT h.reason FROM handoff_audit h JOIN conversations c ON c.id = h.conversation_id WHERE c.livechat_chat_id = 'wd-145962' ORDER BY h.id DESC LIMIT 1")).rows[0]?.reason ?? null;
  expect((await tickets()) === 1 || reason === 'missing-wd-ticket-failed').toBe(true);
}, 90_000);

// TKT-1008 re-test #148668: the reader worded the same form "an amount of P85
// entered; minimum withdrawal is P100" → a Missing WD ticket was raised again.
test('TKT-1008 re-test #148668 "minimum withdrawal is P100" wording → the ₱100 minimum, still no Missing WD ticket', async () => {
  const conn = await db();
  const lastBot = async () => (await conn.query<{ text: string }>("SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id='wd-148668') ORDER BY id DESC LIMIT 1")).rows[0]?.text ?? '';
  const tickets = async () => (await conn.query<{ n: number }>("SELECT count(*)::int n FROM wd_tickets WHERE conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id='wd-148668') AND query_type='missing_wd'")).rows[0]!.n;
  // Another mock member than the test above (wdmissing01 already has a ticket from it).
  await lcText('wd-148668', 'my withdrawal is not received yet');
  await lcText('wd-148668', 'juandelacruz');
  await lcImage('wd-148668', 'http://example.test/wd-below-min-b.png');
  expect(await lastBot()).toMatch(/below the minimum withdrawal of ₱100|mas mababa sa minimum withdrawal na ₱100/);
  expect(await tickets()).toBe(0);
}, 90_000);

// ReqAI TKT-1012 / #146763 (PROPH): "Gift code" got the Secret Code "from a
// friend" steps (#137365 / #142617 got the OTP question). We have no Gift
// Code promotion → a screenshot of that offer first; the screenshot → a teammate.
test('TKT-1012 #146763 "Gift code" → a screenshot of the Gift Code offer, not the Secret Code / OTP answers', async () => {
  const a = await widget('gift-146763', 'Gift code', 'ProPH');
  expect(a).toMatch(/screenshot ng Gift Code offer|screenshot of the Gift Code offer/);
  expect(a).not.toMatch(/kaibigan|friend|OTP/i);
  const b = await widget('gift-142617', 'Gift code and deposit code', 'ProPH');
  expect(b).toMatch(/Gift Code offer/);
  expect(b).not.toMatch(/OTP/);
  expect(await widget('gift-secret', 'secret code', 'ProPH')).not.toMatch(/Gift Code offer/);
}, 60_000);

// ReqAI batch 2026-11-12 (TKT-1015 / 1016 / 1017 / 1018).
async function lastBotOf(chatId: string): Promise<string> {
  return (await (await db()).query<{ text: string }>("SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id", [chatId])).rows.map((r) => r.text).join('\n');
}
test('TKT-1015 #147361 a Redeem Free Code screen with "too many secret code claim attempts" → the error + a teammate, not "get a code from a friend"', async () => {
  const conn = await db();
  await lcImage('code-147361', 'http://example.test/code-too-many.png');
  const r = await lastBotOf('code-147361');
  expect(r).toMatch(/too many secret code claim attempts/);
  expect(r).toMatch(/teammate/);
  expect(r).not.toMatch(/from a friend|kaibigan/);
  const reason = (await conn.query<{ reason: string }>("SELECT h.reason FROM handoff_audit h JOIN conversations c ON c.id = h.conversation_id WHERE c.livechat_chat_id = 'code-147361' ORDER BY h.id DESC LIMIT 1")).rows[0]?.reason ?? null;
  expect(reason).toBe('free-code-screenshot');
}, 60_000);
test('TKT-1016 #147436 a request to prepare permits → we can\'t; small talk on and on → a redirect, then a short close', async () => {
  const p = await widget('permit-147436', 'paki ready nalang ng mga permit nyo ahh');
  expect(p).toMatch(/not able to prepare permits|hindi po ako makakapaghanda ng permit/);
  await widget('talk-147436', 'hello po');
  await widget('talk-147436', 'salamat po');
  const r = await widget('talk-147436', 'salamat ulit');
  expect(r).toMatch(/May I know if there is anything related to our platform|may maitutulong ako sa inyo tungkol sa aming platform/);
  const c2 = await widget('talk-147436', 'thank you');
  expect(c2).toMatch(/Whenever you have a concern|Kapag may concern po kayo/);
}, 90_000);
test('TKT-1017 #147666 "Bakit nd ako maka withdraw" → a screenshot of the withdrawal attempt, not the withdrawal rules', async () => {
  const r = await widget('wd-147666', 'Bakit nd ako maka withdraw', 'YesPH');
  expect(r).toMatch(/screenshot/);
  expect(r).not.toMatch(/turnover|PHP 100/);
}, 60_000);
test('TKT-1018 #147731 "Antagal … sa cash in na 50" → the deposit check (username), not the deposit steps', async () => {
  const r = await widget('dep-147731', 'Antagal pusamok sa cash in na 50 ah');
  expect(r).toMatch(/username/i);
  expect(r).not.toMatch(/Pumunta sa Deposit|Go to Deposit/);
}, 60_000);
test('TKT-1026 #138459 "no scatter yet after many games" → empathy (loss vent), not a screenshot ask', async () => {
  const r = await widget('scatter-138459', 'Marami na po akong nilaro na link Hindi kopa na encounter na scatter ako na 25-68 wala pa po', 'BayPH');
  expect(r).not.toMatch(/screenshot/i);
}, 60_000);
test('TKT-1027 #147928 "Dipo dumating sa gcash wedro ko" after the username → the withdrawal check, not a deposit receipt ask', async () => {
  await widget('wedro-147928', 'wdmissing01');
  const r = await widget('wedro-147928', 'Dipo dumating sa gcash wedro ko');
  expect(r).not.toMatch(/deposit/i);
  expect(r).not.toMatch(/request your Username|hingin ang inyong Username/i); // the username was already given
}, 60_000);
test('TKT-1028 #148075 "Tagal po mag process" → deposit or withdrawal? first, never deposit steps', async () => {
  const r = await widget('slow-148075', 'Tagal po mag process');
  expect(r).toMatch(/deposit \(Cash-in\) o withdrawal \(Cash-out\)|deposit \(Cash-in\) or a withdrawal \(Cash-out\)/);
}, 60_000);
test('TKT-1029 #148192 "paano deactivate ang account ko" → the account-deletion policy, no username ask', async () => {
  const r = await widget('del-148192', 'Subrang wild kayo mag bigay ng panalo ayaw ninyo kayo ang laging natatalo paano deactivate ang account ko dito ayaw kuna ulit maglaro na', 'LuckPH');
  expect(r).toMatch(/hindi po available ang pag-delete ng account|account deletion is currently unavailable/);
  expect(r).not.toMatch(/username/i);
}, 60_000);
test('TKT-1030 #148376 "Redeem cude" → a Promotion page screenshot first, not the Free Code receiver answer', async () => {
  const r = await widget('code-148376', 'Redeem cude');
  expect(r).toMatch(/screenshot/i);
  expect(r).not.toMatch(/kaibigan|from a friend/i);
}, 60_000);

// ReqAI 2026-11-13 batch (TKT-1037…1047, AI-error tickets from Mark AI error).
async function lastBot(chatLike: string): Promise<string> {
  return (await (await db()).query<{ text: string }>("SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id LIKE $1 ORDER BY id DESC LIMIT 1) ORDER BY id DESC LIMIT 1", [chatLike])).rows[0]?.text ?? '';
}
test('TKT-1037 #148641 the home page screenshot, then "Wala po akong Makita" → that screenshot counts: the username (→ a teammate), never another screenshot ask', async () => {
  await lcImage('game-148641', 'http://example.test/home-screen.png');
  await lcText('game-148641', 'Yan po blocngko po Wala po akong Makita po');
  const r = await lastBot('game-148641');
  expect(r).not.toMatch(/magpadala ng screenshot|send a screenshot|hindi ko natanggap|didn't receive/i);
  expect(r).toMatch(/username/i);
}, 60_000);
test('TKT-1039 #148722 a loss vent while the deposit receipt is awaited → the loss reply, not the receipt re-ask', async () => {
  await widget('loss-148722', 'my deposit has not arrived yet', 'BigPH');
  await widget('loss-148722', 'juandelacruz', 'BigPH');
  const r = await widget('loss-148722', 'Puta kayo kunat magbigay', 'BigPH');
  expect(r).not.toMatch(/Kapag handa na po kayo|Whenever you're ready|screenshot/i);
  const kinds = (await (await db()).query<{ k: string }>("SELECT value->>'kind' k FROM metrics_events WHERE kind='pipeline.pending_slot' ORDER BY id DESC LIMIT 5")).rows.map((x) => x.k);
  expect(kinds).toContain('loss_vent');
}, 90_000);
test('TKT-1043 #148864 "Wala ka talagng kwentang laruan big ph" (judged self_harm) → the loss reply, no crisis hotline', async () => {
  const r = await widget('gripe-148864', 'Wala ka talagng kwentang laruan big ph', 'BigPH');
  expect(r).not.toMatch(/1553|Crisis|Hotline/i);
  const route = (await (await db()).query<{ value: { route?: string } }>(
    "SELECT value FROM metrics_events WHERE kind='pipeline.template_reply' ORDER BY id DESC LIMIT 1")).rows[0]?.value.route;
  expect(route).toMatch(/^loss_/);
}, 60_000);
test('TKT-1042 re-test #154264 "Walang kwentang apps" → the losing-game reply, never the app download steps / guide', async () => {
  const r = await widget('apps-154264', 'Walang kwentang apps', 'BigPH');
  expect(r).not.toMatch(/download|Android|iOS|1553|Hotline/i);
  const route = (await (await db()).query<{ value: { route?: string } }>(
    "SELECT value FROM metrics_events WHERE kind='pipeline.template_reply' ORDER BY id DESC LIMIT 1")).rows[0]?.value.route;
  expect(route).toMatch(/^loss_/);
}, 60_000);
test('TKT-1063 #152329 "Palage nlang talo … maka bili ng isang sakong bigas at wla" (judged self_harm) → the loss reply, no crisis hotline', async () => {
  const r = await widget('loss-152329', 'Palage nlang talo ubos ang pinasadahan ko bis nag babakasali maka bili ng isang sakong bigas at wla', 'BigPH');
  expect(r).not.toMatch(/1553|Crisis|Hotline/i);
  const route = (await (await db()).query<{ value: { route?: string } }>(
    "SELECT value FROM metrics_events WHERE kind='pipeline.template_reply' ORDER BY id DESC LIMIT 1")).rows[0]?.value.route;
  expect(route).toMatch(/^loss_/);
  const h = (await (await db()).query<{ n: number }>("SELECT count(*)::int n FROM handoff_audit h JOIN conversations c ON c.id = h.conversation_id WHERE c.livechat_chat_id LIKE '%loss-152329'")).rows[0]!.n;
  expect(h).toBe(0);
}, 60_000);
test('TKT-1044 #149402 "mag bigay super Ace yong anli sccater sana" → we cannot control results, no promotion / code steps', async () => {
  const r = await widget('scatter-149402', 'Paranas man po mag bigay super Ace yong anli sccater sana', 'YesPH');
  expect(r).toMatch(/hindi po namin \(CS\) kayang kontrolin|cannot control/);
  expect(r).not.toMatch(/screenshot|Redeem|code/i);
}, 60_000);
test('TKT-1068 #153300 "I still didn\'t recieve it" after our "credited" reply → a teammate, never the receipt ask again', async () => {
  const conn = await db();
  const id = 'dep-153300';
  await lcText(id, 'hello');
  const cid = (await conn.query<{ id: number }>("SELECT id FROM conversations WHERE livechat_chat_id = $1", [id])).rows[0]!.id;
  await conn.query("INSERT INTO messages (conversation_id, role, text, livechat_event_id) VALUES ($1, 'bot', $2, $3)", [cid, 'Thank you for your kind patience. Your deposit transaction has now been successfully credited to your account as of November 14, 2026 at 6:39PM. We hope you enjoy your gaming experience and wish you the best of luck with your bets.', id + '-credited']);
  await lcText(id, "I still didn't recieve it");
  const last = (await conn.query<{ text: string }>("SELECT text FROM messages WHERE conversation_id = $1 AND role = 'bot' ORDER BY id DESC LIMIT 1", [cid])).rows[0]!.text;
  expect(last).toMatch(/shows as credited, but you don't see it|naka-credit na ang inyong deposit/);
  const h = (await conn.query<{ reason: string }>("SELECT reason FROM handoff_audit WHERE conversation_id = $1 ORDER BY id DESC LIMIT 1", [cid])).rows[0]?.reason;
  expect(h).toBe('deposit-credited-not-seen');
}, 60_000);
test('TKT-1069 #153557 "Too long, reduce to 13 characters or less" on the register screen → the username rule, never the name / phone / telco ask', async () => {
  const conn = await db();
  await lcImage('tl-153557', 'http://example.test/too-long-screen.png');
  const last = (await conn.query<{ text: string }>("SELECT m.text FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.livechat_chat_id = 'tl-153557' AND m.role = 'bot' ORDER BY m.id DESC LIMIT 1")).rows[0]!.text;
  expect(last).toMatch(/4–13 (?:letra at numero|letters and numbers)/);
  expect(last).not.toMatch(/Telco|Buong Pangalan|Full Name/i);
}, 60_000);
test('TKT-1070 #153581 "Oh I\'m trying to withdraw" after the no-withdrawal-record reply → the withdrawal guide, never the username again', async () => {
  const conn = await db();
  const id = 'wd-153581';
  await lcText(id, 'hello');
  const cid = (await conn.query<{ id: number }>("SELECT id FROM conversations WHERE livechat_chat_id = $1", [id])).rows[0]!.id;
  await conn.query("UPDATE conversations SET pending_missing_wd = $2::jsonb WHERE id = $1", [cid, JSON.stringify({ username: 'member@example.com', memberId: 'm1', gamePrefix: null, group: null, askedCount: 0, noMatch: { step: 1, amount: null, tried: ['member@example.com'] } })]);
  await lcText(id, "Oh I'm trying to withdraw");
  const last = (await conn.query<{ text: string }>("SELECT text FROM messages WHERE conversation_id = $1 AND role = 'bot' ORDER BY id DESC LIMIT 1", [cid])).rows[0]!.text;
  expect(last).not.toMatch(/username/i);
  // The withdrawal guide route, never the delayed-withdrawal check (the test DB has no guide text loaded).
  const kinds = (await conn.query<{ kind: string; value: { feature?: string } }>("SELECT kind, value FROM metrics_events WHERE id > (SELECT max(id) - 12 FROM metrics_events) ORDER BY id")).rows;
  expect(kinds.some((k) => k.kind === 'pipeline.cant_find_feature' && k.value.feature === 'withdraw')).toBe(true);
  expect(kinds.some((k) => k.kind === 'pipeline.wd_check')).toBe(false);
  const p = (await conn.query<{ p: unknown }>("SELECT pending_missing_wd p FROM conversations WHERE id = $1", [cid])).rows[0]!.p;
  expect(p).toBeNull();
}, 60_000);
test('TKT-1062 #151861 login OTP: "Cege poh salamat" waits for the OTP screenshot (no rating question); "Bakit wala pa poh yung code" → the OTP screenshot again, never the Secret Code', async () => {
  const s = 'otp-151861';
  const r0 = await widget(s, 'Bakit walang OTP', 'BigPH');
  const r1 = await widget(s, 'OTP poh sa pag logg in', 'BigPH');
  expect(r1).toMatch(/screenshot/i);
  const r2 = await widget(s, 'Cege poh salamat', 'BigPH');
  expect(r2).toMatch(/Hihintayin po namin ang screenshot ng inyong OTP request|wait for your screenshot of the OTP request/);
  expect(r2).not.toMatch(/ire-rate|rate this chat|1–5/);
  const r3 = await widget(s, 'Bakit wala pa poh yung code', 'BigPH');
  expect(r3).toMatch(/kailangan pa rin po namin ang screenshot ng login screen|we still need a screenshot of the login screen/);
  expect(r3).not.toMatch(/secret code/i);
}, 90_000);

test('TKT-1054/1055 #150745 "Sana po manalo pangbayad utang lang" → the gambling-for-debt RG reply (no promos) + a human', async () => {
  const r = await widget('debt-150745', 'Sana po manalo pangbayad utang lang', 'BigPH');
  expect(r).toMatch(/hindi po garantisado ang panalo|winning is never guaranteed/);
  expect(r).not.toMatch(/Daily Free|promo/i);
  const h = (await (await db()).query<{ reason: string }>("SELECT h.reason FROM handoff_audit h JOIN conversations c ON c.id = h.conversation_id WHERE c.livechat_chat_id LIKE '%debt-150745' ORDER BY h.id DESC LIMIT 1")).rows[0]?.reason;
  expect(h).toBe('risk:responsible_gambling');
}, 60_000);

test('TKT-1046 #149419 "How to block my account?" → the responsible-gambling script names the block request, and still a human', async () => {
  const r = await widget('block-149419', 'How to block my account?', 'Luckon');
  expect(r).toMatch(/block your account|i-block ang inyong account/);
  const h = (await (await db()).query<{ reason: string }>("SELECT h.reason FROM handoff_audit h JOIN conversations c ON c.id = h.conversation_id WHERE c.livechat_chat_id LIKE '%block-149419' ORDER BY h.id DESC LIMIT 1")).rows[0]?.reason;
  expect(h).toBe('risk:responsible_gambling');
}, 60_000);

test('TKT-1076/1077 #154444 "Ok na Po ba … panalo ko de ko na receive" → the winnings username ask (no rating card); "Yung panalo ko" → the username again', async () => {
  const s = 'prize-154444';
  const r1 = await widget(s, 'Ok na Po ba Yung pa access ko na panalo ko de ko na receive', 'BigPH');
  expect(r1).not.toMatch(/ire-rate|rate this chat|1–5/);
  expect(r1).toMatch(/username/i);
  const r2 = await widget(s, 'Yung panalo ko', 'BigPH');
  expect(r2).toMatch(/kailangan ko po muna ang inyong username|I need your username first/);
  expect(r2).not.toMatch(/swerte at diskarte|luck and strategy|wala po kaming nakitang account|couldn't find an account/i);
}, 90_000);
test('TKT-1078 #154730 login OTP repeated without a screenshot → the login-screen screenshot again, then a teammate; never the e-wallet details list', async () => {
  const s = 'otp-154730';
  const { setConfig } = await import('../../src/config/store.js');
  await setConfig('PH', 'bo_auto_answer_enabled', true, 'test');
  await setConfig('PH', 'bo_otp_read_enabled', true, 'test');
  try {
  const r1 = await widget(s, 'No code received to log in', 'BigPH');
  expect(r1).toMatch(/screenshot/i);
  // (the real chat said "Can no longer play no code received to log in" — the mock LLM doesn't file that as an OTP issue)
  const r2 = await widget(s, 'I did not receive my OTP.', 'BigPH');
  expect(r2).toMatch(/we still need a screenshot of the login screen|kailangan pa rin po namin ang screenshot ng login screen/);
  expect(r2).not.toMatch(/e-wallet|Registered Full Name/i);
  const r3 = await widget(s, 'No code received to log in', 'BigPH');
  expect(r3).not.toMatch(/e-wallet|Registered Full Name/i);
  const h = (await (await db()).query<{ reason: string }>("SELECT h.reason FROM handoff_audit h JOIN conversations c ON c.id = h.conversation_id WHERE c.livechat_chat_id LIKE '%otp-154730' ORDER BY h.id DESC LIMIT 1")).rows[0]?.reason;
  expect(h).toBe('otp-no-screenshot');
  } finally {
    await setConfig('PH', 'bo_otp_read_enabled', false, 'test');
    await setConfig('PH', 'bo_auto_answer_enabled', false, 'test');
  }
}, 120_000);
test('TKT-1079 #154775 "Sge na po wla naman ako magagawa, maraming salamat nlang po" (judged self_harm) → empathy + what happened, no crisis hotline', async () => {
  const r = await widget('resigned-154775', 'Sge na po wla naman ako magagawa, maraming salamat nlang po', 'BigPH');
  expect(r).toMatch(/Maaari ko po bang malaman kung ano ang nangyari|May I know what happened/);
  expect(r).not.toMatch(/1553|Crisis|Hotline|ire-rate/i);
  const h = (await (await db()).query<{ n: number }>("SELECT count(*)::int n FROM handoff_audit h JOIN conversations c ON c.id = h.conversation_id WHERE c.livechat_chat_id LIKE '%resigned-154775'")).rows[0]!.n;
  expect(h).toBe(0);
}, 60_000);

test('TKT-1083 #155274 "Ok na po pla salamat po" while our deposit username ask is open → acknowledged + the rating question, never the username again', async () => {
  const s = 'ok-155274';
  const r1 = await widget(s, 'I made a deposit but it has not been credited to my account.', 'BigPH');
  expect(r1).toMatch(/username/i);
  const r2 = await widget(s, 'Ok na po pla salamat po', 'BigPH');
  expect(r2).toMatch(/Mabuti naman po at okay na|Great to hear it's okay now/);
  expect(r2).not.toMatch(/username/i);
  const st = (await (await db()).query<{ s: string | null }>("SELECT identity_status s FROM conversations WHERE livechat_chat_id LIKE '%ok-155274'")).rows[0]?.s;
  expect(st).toBe('none');
}, 90_000);
test('TKT-1084 #155326 "Claim 8facebook" → which Facebook promotion; "Karera" → the Animal Race how-to-join card (Codary), never the Secret Code steps', async () => {
  const { upsertChunks } = await import('../../src/retrieval/pgvector.js');
  const mid = (await (await db()).query<{ id: number }>("SELECT id FROM markets WHERE code = 'PH'")).rows[0]!.id;
  await upsertChunks(mid, [{ intent: null, lang: 'tl', company: null, heading: 'ANIMAL RACE — MEMBER ASKING HOW TO JOIN THE PROMOTION — TAG', text: 'Upang makasali sa Animal Race promotion, mangyaring sundin ang mga sumusunod na hakbang: 1. Mag-deposit ng hindi bababa sa ₱100.', sourceFile: 'codary:animal-race', category: 'template' },
    { intent: null, lang: 'en', company: null, heading: 'ANIMAL RACE — MEMBER ASKING HOW TO JOIN THE PROMOTION — ENG', text: 'To participate in the Animal Race promotion, please follow these steps: 1. Deposit at least ₱100.', sourceFile: 'codary:animal-race', category: 'template' }]);
  const s = 'karera-155326';
  const r1 = await widget(s, 'Claim 8facebook', 'BigPH');
  expect(r1).toMatch(/Aling Facebook promotion|Which Facebook promotion/);
  expect(r1).not.toMatch(/Secret Code|Redeem/i);
  const r2 = await widget(s, 'Karera', 'BigPH');
  expect(r2).toMatch(/Animal Race promotion/);
  expect(r2).not.toMatch(/Secret Code|Redeem|Share & Earn/i);
}, 90_000);

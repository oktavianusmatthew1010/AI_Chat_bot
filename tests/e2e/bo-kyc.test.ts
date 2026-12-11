import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test'; // → mock LLM + mock BO
process.env.PORT = '3012';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'kyc-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4042/v3.6';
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
const { setConfig } = await import('../../src/config/store.js');

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  // BO self-service is default-OFF; enable both switches for the account tests.
  await setConfig('PH', 'bo_auto_answer_enabled', true, 'test');
  await setConfig('PH', 'bo_otp_read_enabled', true, 'test');
  mock = await startMockLiveChat(4042);
  server = await buildServer();
  await server.listen({ port: 3012, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function send(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3012/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'kyc-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } },
    }),
  });
  await flushQueue();
}
async function sendImage(url: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3012/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'kyc-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'file', author_id: 'c@x', created_at: new Date().toISOString(), visibility: 'all', url, content_type: 'image/png', name: 'shot.png', text: '' } },
    }),
  });
  await flushQueue();
}
async function identityStatus(chatId: string): Promise<string | null> {
  const conn = await db();
  return (await conn.query<{ s: string }>('SELECT identity_status s FROM conversations WHERE livechat_chat_id=$1', [chatId])).rows[0]?.s ?? null;
}
async function botTexts(chatId: string): Promise<string[]> {
  const conn = await db();
  const r = await conn.query<{ text: string }>(
    "SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id",
    [chatId],
  );
  return r.rows.map((x) => x.text);
}
async function handoffReason(chatId: string): Promise<string | null> {
  const conn = await db();
  return (await conn.query<{ reason: string }>('SELECT reason FROM handoff_audit WHERE conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id DESC LIMIT 1', [chatId])).rows[0]?.reason ?? null;
}

// Owner decision 2026-07-31 (see src/pipeline/index.ts, runAccountUsernameHandoff):
// balance/deposit/withdrawal questions are NEVER self-answered by the AI. It
// asks for a username + receipt, then a human verifies and resolves — there is
// no phone/email self-KYC and no BO data is ever revealed in this branch.
test('account-specific with no identifiers → asks for username, reveals nothing', async () => {
  await send('what is my balance?', 'KYC-noid', 'EV-noid-1');
  expect(await identityStatus('KYC-noid')).toBe('awaiting_id');
  const texts = await botTexts('KYC-noid');
  expect(texts.some((t) => /username/i.test(t))).toBe(true);
  // No balance figure leaked.
  expect(texts.join(' ')).not.toMatch(/1520|PHP/);
});

// Withdrawal delay (owner flow 2026-10-06): the username is confirmed in the
// BO; every verified case except bank limit / invalid details gets "wait
// 10–30 minutes" + a ticket. juandelacruz's latest mock withdrawal is
// COMPLETED → "forwarded to our payment team" wording (never "being
// processed"); these e2e chats carry no brand, so no ticket can be raised and
// a teammate raises it. Still never any balance/amount in the chat.
test('username given → BO withdrawal check; completed withdrawal → "completed, please check your e-wallet" (no AI ticket yet); still not received → the Missing WD ticket (no brand here → a teammate raises it); no balance shown', async () => {
  // Owner 2026-11-11 (replaces 2026-10-30 #87895): told "Completed" and still
  // not received → the Missing WD ticket to Payment for that withdrawal. These
  // e2e chats carry no brand, so the ticket can't be raised → a teammate.
  await send('my withdrawal is delayed. username juandelacruz', 'KYC-ok', 'EV-ok-1');
  const t1 = (await botTexts('KYC-ok')).join(' ');
  expect(t1).toMatch(/your withdrawal of ₱500 .*"Completed"/);
  expect(t1).not.toMatch(/amount of the withdrawal you have not received|ticket/i);
  expect(await handoffReason('KYC-ok')).toBeNull();
  await send('I still have not received it', 'KYC-ok', 'EV-ok-2');
  expect(await handoffReason('KYC-ok')).toMatch(/^(missing-wd-ticket-failed|wd-ticket-failed)$/);
  expect((await botTexts('KYC-ok')).join(' ')).not.toMatch(/1520/);
});

test('a withdrawal amount with no completed withdrawal of it in the BO → a teammate checks (owner 2026-10-30)', async () => {
  await send('i did not receive my withdrawal of ₱999. username juandelacruz', 'KYC-mwd2', 'EV-mwd2-1');
  expect((await botTexts('KYC-mwd2')).join(' ')).not.toMatch(/"Completed"/);
  expect(await handoffReason('KYC-mwd2')).toBe('wd-completed-amount-mismatch');
});

test('withdrawal check OFF → the old ask-username-then-teammate handoff', async () => {
  await setConfig('PH', 'bo_withdrawal_check_enabled', false, 'test');
  try {
    await send('my withdrawal is delayed. username juandelacruz', 'KYC-wdoff', 'EV-wdoff-1');
    expect(await identityStatus('KYC-wdoff')).toBe('awaiting_human');
    expect(await handoffReason('KYC-wdoff')).toBe('account-username-receipt');
  } finally {
    await setConfig('PH', 'bo_withdrawal_check_enabled', true, 'test');
  }
});

test('withdrawal check: pending → wait 10–30 minutes; no brand on the chat → no ticket, a teammate raises it', async () => {
  // These e2e chats come in with no company/brand, and the ticketing system
  // needs a Brand — so the member is told to wait and a teammate raises the
  // WD DELAY ticket by hand. (The branded path with a ticket number is in
  // tests/unit/withdrawal-check.test.ts + the pipeline sim.)
  await send('my withdrawal is delayed. username wdpending01', 'KYC-wdpend', 'EV-wdpend-1');
  expect((await botTexts('KYC-wdpend')).join(' ')).toMatch(/10–30 minutes/);
  expect(await handoffReason('KYC-wdpend')).toBe('wd-ticket-failed');
});

test('withdrawal check: bank limit / invalid details → Codary script, then a teammate', async () => {
  await send('my withdrawal is delayed. username wdlimit01', 'KYC-wdlim', 'EV-wdlim-1');
  expect(await handoffReason('KYC-wdlim')).toBe('wd-check-bank_limit');
  expect((await botTexts('KYC-wdlim')).join(' ')).toMatch(/daily\/monthly limit[\s\S]*registered under your own name/);
  await send('my withdrawal is delayed. username wdinvalid01', 'KYC-wdinv', 'EV-wdinv-1');
  expect(await handoffReason('KYC-wdinv')).toBe('wd-check-invalid');
  expect((await botTexts('KYC-wdinv')).join(' ')).toMatch(/invalid or incorrect/);
});

test('username + a phone number in the same message → still just handed off, no self-KYC', async () => {
  await send('balance check. username juandelacruz phone +639990000000', 'KYC-bad', 'EV-bad-1');
  expect(await identityStatus('KYC-bad')).toBe('awaiting_human');
  expect(await handoffReason('KYC-bad')).toBe('account-username-receipt');
  expect((await botTexts('KYC-bad')).join(' ')).not.toMatch(/1520/);
});

// Confirmed live 2026-09-05 (QA report): after the AI correctly asked for the
// username only, a customer's NEXT message with JUST the bare username (no
// surrounding phrasing) was not recognized — the AI thanked them for it and
// then asked for it again in the same reply, because a bare token carries no
// account keyword of its own, so a fresh intent classification of THAT
// message alone no longer reads as account-specific and the turn never
// reached the KYC handler that would have recognized it. pending_kyc_intent
// (persisted alongside identity_status='awaiting_id') fixes this by routing
// a reply sent while awaiting_id back into the SAME handler regardless of
// what a context-blind classification of the reply alone says.
test('a bare username reply while awaiting_id is recognized, not re-asked (context retention)', async () => {
  await send('please check my withdraw', 'KYC-context', 'EV-context-1');
  expect(await identityStatus('KYC-context')).toBe('awaiting_id');

  // The bare username is taken as the answer (never re-asked) and checked in
  // the BO — wdpending01 has a pending withdrawal → the delay answer.
  await send('wdpending01', 'KYC-context', 'EV-context-2');
  expect(await handoffReason('KYC-context')).toBe('wd-ticket-failed'); // no brand → teammate raises the ticket
  const texts = await botTexts('KYC-context');
  expect(texts[texts.length - 1]).toMatch(/10–30 minutes/);
});

// Owner 2026-10-19 (prod #46689, LuckPH): the WD username ask answered with a
// Profile screenshot showing the username → the BO withdrawal check runs on it
// (not "I don't see a receipt, what can I help you with?").
test('WD delay: a Profile screenshot answering the username ask runs the BO withdrawal check', async () => {
  await send('my withdrawal is delayed, hindi pa pumasok', 'KYC-wdshot1', 'EV-wdshot1-1');
  expect(await identityStatus('KYC-wdshot1')).toBe('awaiting_id');
  await sendImage('http://example.test/profile-username.png', 'KYC-wdshot1', 'EV-wdshot1-2');
  const t = (await botTexts('KYC-wdshot1')).join(' ');
  expect(t).not.toMatch(/don't see a receipt|Wala akong nakitang resibo|how I can help you regarding the picture|tungkol sa larawang ipinadala/);
  expect(t).toMatch(/10–30 minut/);
  expect(await handoffReason('KYC-wdshot1')).toBe('wd-ticket-failed'); // no brand in e2e → a teammate raises the ticket
}, 30_000);

// Prod #46659: the site's Transaction History (Withdraw ₱100 Processing) with
// no username yet → what we read + the username ask; the username → BO check.
test('WD delay: a Transaction History screenshot with a Processing withdrawal → amount read back, username asked, then the BO check', async () => {
  await send('hello po', 'KYC-wdshot2', 'EV-wdshot2-1');
  await sendImage('http://example.test/wd-history.png', 'KYC-wdshot2', 'EV-wdshot2-2');
  let t = await botTexts('KYC-wdshot2');
  expect(t[t.length - 1]).toMatch(/₱100\.00 (withdrawal is still Processing|na Processing pa)/);
  expect(await identityStatus('KYC-wdshot2')).toBe('awaiting_id');
  await send('wdpending01', 'KYC-wdshot2', 'EV-wdshot2-3');
  t = await botTexts('KYC-wdshot2');
  expect(t.join(' ')).toMatch(/10–30 minut/);
}, 30_000);

// Owner flow 2026-10-15 / 2026-10-19: double-check → how to find it (Profile →
// Personal Information) → log in with the phone number + OTP → a teammate.
test('withdrawal check: username not in the BO → double-check, the Profile guide, the phone-number login, then a teammate', async () => {
  await send('please check my withdraw', 'KYC-wdnf', 'EV-wdnf-1');
  await send('kitzman123', 'KYC-wdnf', 'EV-wdnf-2');
  expect(await identityStatus('KYC-wdnf')).toBe('awaiting_id');
  let t = await botTexts('KYC-wdnf');
  expect(t[t.length - 1]).toBe('I can’t find an account with this username. Could you please double-check and resend your username? 😊');
  await send('kitzman124', 'KYC-wdnf', 'EV-wdnf-3');
  expect(await identityStatus('KYC-wdnf')).toBe('awaiting_id');
  t = await botTexts('KYC-wdnf');
  // No guide screenshot uploaded in the test DB → the no-image wording.
  expect(t[t.length - 1]).toMatch(/^To check your Login Username or Login ID, you may go to the “Profile” page and select “Personal Information”\./);
  expect(t[t.length - 1]).not.toMatch(/image above/);
  await send('kitzman125', 'KYC-wdnf', 'EV-wdnf-4');
  expect(await identityStatus('KYC-wdnf')).toBe('awaiting_id');
  t = await botTexts('KYC-wdnf');
  // No Codary script in the test DB → the fallback wording.
  expect(t[t.length - 1]).toMatch(/^Thank you for waiting\. In that case, I recommend that you log in to your account using your phone number\./);
  expect(await handoffReason('KYC-wdnf')).toBeNull();
  await send('kitzman126', 'KYC-wdnf', 'EV-wdnf-5');
  expect(await handoffReason('KYC-wdnf')).toBe('wd-username-not-found');
  t = await botTexts('KYC-wdnf');
  expect(t[t.length - 1]).toBe('I’ll connect you now with a teammate who will do further verification. Please wait a moment. 🙏');
}, 30_000);

test('withdrawal check: after the phone-number login step, a member who can\'t follow it goes to a teammate', async () => {
  await send('please check my withdraw', 'KYC-wdnfc', 'EV-wdnfc-1');
  await send('kitzman123', 'KYC-wdnfc', 'EV-wdnfc-2');
  await send('kitzman124', 'KYC-wdnfc', 'EV-wdnfc-3');
  await send('kitzman125', 'KYC-wdnfc', 'EV-wdnfc-4');
  await send('hindi ko po magawa wala na po yung number ko', 'KYC-wdnfc', 'EV-wdnfc-5');
  expect(await handoffReason('KYC-wdnfc')).toBe('username-not-found-phone-login');
  const t = await botTexts('KYC-wdnfc');
  // (the empathy layer may put an apology first for a frustrated member)
  expect(t[t.length - 1]).toMatch(/(I’ll connect you now with a teammate|Iko-connect ko na po kayo sa isang teammate)/);
}, 30_000);

test('withdrawal check: with the guide screenshot uploaded, it goes first and the text says "image above"', async () => {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  await conn.query("INSERT INTO knowledge_media (market_id, source_file, heading, ord, mime, data_b64) VALUES ($1, 'owner:check-username-guide', 'Profile → Personal Information', 1, 'image/png', $2)",
    [mid, 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==']);
  await send('please check my withdraw', 'KYC-wdnfi', 'EV-wdnfi-1');
  await send('kitzman123', 'KYC-wdnfi', 'EV-wdnfi-2');
  await send('kitzman124', 'KYC-wdnfi', 'EV-wdnfi-3');
  const t = await botTexts('KYC-wdnfi');
  expect(t[t.length - 1]).toMatch(/Please refer to the image above\. Your Login ID is the same as your Username\./);
  await conn.query("DELETE FROM knowledge_media WHERE source_file = 'owner:check-username-guide'");
}, 30_000);

// Owner report 2026-10-14 (BayPH): "09368440227 eto po" answering the username
// ask was read as a phone only, so the bot asked for the username again.
test('withdrawal check: a phone number given as the username is checked in the BO and accepted', async () => {
  await send('please check my withdraw', 'KYC-phoneu', 'EV-phoneu-1');
  expect(await identityStatus('KYC-phoneu')).toBe('awaiting_id');
  await send('09171230206 eto po', 'KYC-phoneu', 'EV-phoneu-2');
  const texts = await botTexts('KYC-phoneu');
  expect(texts.length).toBe(2);
  expect(texts[1]).toMatch(/10–30 minut/);
  expect(texts[1]).not.toMatch(/username/i);
});

test('withdrawal check: a phone number that is NOT a username in the BO → asked for the username again (not accepted)', async () => {
  await send('please check my withdraw', 'KYC-phonenf', 'EV-phonenf-1');
  await send('09179999999 eto po', 'KYC-phonenf', 'EV-phonenf-2');
  expect(await identityStatus('KYC-phonenf')).toBe('awaiting_id');
  const texts = await botTexts('KYC-phonenf');
  expect(texts[texts.length - 1]).toMatch(/username/i);
});

// Confirmed live 2026-09-12 (conversation 6236): a 3-day-old 'bonus_not_credited'
// awaiting_id ask (no expiry existed) silently hijacked a later, completely
// unrelated "how can I join a promotion" question, answering it as if it were
// still about the old topic — and the customer explicitly saying "No need for
// username" still got the same stale reply. identity_status_at now lets the
// replay expire past the market's session-gap, and a content-shape check (does
// THIS message itself look like it's providing an identifier?) declines the
// replay even within the window when it doesn't.
test('stale awaiting_id ask (backdated past the session gap) does not hijack a fresh unrelated question', async () => {
  await send('please check my withdraw', 'KYC-stale', 'EV-stale-1');
  expect(await identityStatus('KYC-stale')).toBe('awaiting_id');
  const conn = await db();
  await conn.query(
    "UPDATE conversations SET identity_status_at = NOW() - INTERVAL '2 hours' WHERE livechat_chat_id = $1",
    ['KYC-stale'],
  );
  await send('can we chat now po', 'KYC-stale', 'EV-stale-2');
  expect(await handoffReason('KYC-stale')).not.toBe('account-username-receipt');
  // The FIRST reply (the original ask) legitimately says "username" — only the
  // newest reply (to the unrelated follow-up) must not.
  const stateTexts = await botTexts('KYC-stale');
  expect(stateTexts[stateTexts.length - 1]).not.toMatch(/username/i);
  expect(await identityStatus('KYC-stale')).toBe('none');
});

test('same-session off-topic reply (not expired) still declines the stale ask, via the content-shape check alone', async () => {
  await send('please check my withdraw', 'KYC-shape', 'EV-shape-1');
  expect(await identityStatus('KYC-shape')).toBe('awaiting_id');
  await send('can we chat now po', 'KYC-shape', 'EV-shape-2');
  expect(await handoffReason('KYC-shape')).not.toBe('account-username-receipt');
  const shapeTexts = await botTexts('KYC-shape');
  expect(shapeTexts[shapeTexts.length - 1]).not.toMatch(/username/i);
});

async function otpDisclosures(memberId: string): Promise<number> {
  const conn = await db();
  return Number((await conn.query<{ n: string }>('SELECT count(*) n FROM otp_disclosure_audit WHERE member_id=$1', [memberId])).rows[0]?.n ?? 0);
}

// Owner decision 2026-09-29: an OTP for a REGISTERED phone is how a password
// gets reset, so the AI hands it to a human even when the name matches.
test('OTP: registered phone (name matches) → no code, human handoff, reply does not reveal the number is registered', async () => {
  const before = await otpDisclosures('M1001');
  await send('i didnt get my otp. phone 09171234567 name is Juan Dela Cruz', 'OTP-reg', 'EV-otpreg-1');
  const txt = (await botTexts('OTP-reg')).join(' ');
  expect(txt).not.toMatch(/457821/);
  expect(txt).not.toMatch(/registered|already have an account|exists/i);
  expect(await handoffReason('OTP-reg')).toBe('otp-registered-member');
  expect(await identityStatus('OTP-reg')).toBe('awaiting_human');
  expect(await otpDisclosures('M1001')).toBe(before);
});

test('OTP: bypass otp_registered_member_auto_enabled=true restores phone + name auto-disclosure', async () => {
  await setConfig('PH', 'otp_registered_member_auto_enabled', true, 'test');
  try {
    await send('i didnt get my otp. phone 09171234567 name is Juan Dela Cruz', 'OTP-ok', 'EV-otpok-1');
    expect(await identityStatus('OTP-ok')).toBe('verified');
    expect((await botTexts('OTP-ok')).join(' ')).toMatch(/457821/);
    expect(await otpDisclosures('M1001')).toBeGreaterThanOrEqual(1);
  } finally {
    await setConfig('PH', 'otp_registered_member_auto_enabled', false, 'test');
  }
});

test('OTP: phone NOT registered but a sign-up OTP is waiting → gives that OTP', async () => {
  await send('i didnt receive the otp when i register. phone 09990001111 name is Ana Santos', 'OTP-signup', 'EV-otpsignup-1');
  expect((await botTexts('OTP-signup')).join(' ')).toMatch(/118822/);
  expect(await identityStatus('OTP-signup')).toBe('verified');
});

test('OTP: missing name/phone → asks for the verification details (no code)', async () => {
  await send('i didnt receive my otp', 'OTP-ask', 'EV-otpask-1');
  expect(await identityStatus('OTP-ask')).toBe('awaiting_id');
  const txt = (await botTexts('OTP-ask')).join(' ');
  expect(txt).toMatch(/full name|phone/i);
  expect(txt).not.toMatch(/457821/);
});

test('OTP: registered phone with a WRONG name → no code, same human handoff', async () => {
  await send('otp not received. phone 09171234567 name is Pedro Penduko', 'OTP-badname', 'EV-otpbad-1');
  expect((await botTexts('OTP-badname')).join(' ')).not.toMatch(/457821/);
  expect(await handoffReason('OTP-badname')).toBe('otp-registered-member');
});

// Confirmed live 2026-09-12: a customer typo that drops BOTH the apostrophe
// and the trailing "t" of "didn't" ("i didn receive otp when register")
// slipped past the isGeneralOtpQuestion negation check in intent.ts, so the
// classifier's otp_not_received got downgraded to the general faq_how_to
// path. That path answered from a stale pre-AI human-agent SOP macro asking
// for a screenshot, instead of routing to this identity-verified OTP flow
// (which asks for name + phone, never a screenshot).
test('OTP: "didn receive" typo (dropped apostrophe+t) still routes to the identity-verified flow, not a screenshot ask', async () => {
  await send('i didn receive otp when register', 'OTP-typo', 'EV-otptypo-1');
  expect(await identityStatus('OTP-typo')).toBe('awaiting_id');
  const txt = (await botTexts('OTP-typo')).join(' ');
  expect(txt).toMatch(/full name|phone/i);
  expect(txt).not.toMatch(/screenshot/i);
});

test('OTP: read disabled → no code, handoff (otp-disabled)', async () => {
  await setConfig('PH', 'bo_otp_read_enabled', false, 'test');
  await send('otp not received. phone 09171234567 name is Juan Dela Cruz', 'OTP-off', 'EV-otpoff-1');
  expect((await botTexts('OTP-off')).join(' ')).not.toMatch(/457821/);
  expect(await handoffReason('OTP-off')).toBe('otp-disabled');
  await setConfig('PH', 'bo_otp_read_enabled', true, 'test');
});

async function txDisclosures(memberId: string): Promise<number> {
  const conn = await db();
  return Number((await conn.query<{ n: string }>('SELECT count(*) n FROM transaction_disclosure_audit WHERE member_id=$1', [memberId])).rows[0]?.n ?? 0);
}

// transaction_inquiry: default-OFF (bo_transaction_auto_answer_enabled), so
// "what was my last transaction" falls straight through to the same
// username+receipt+human path as balance/deposit above — never self-answered
// until an operator explicitly turns the toggle on.
test('transaction inquiry, toggle off (default) → falls to username-ask, no data', async () => {
  await send('what was my last transaction?', 'TX-off', 'EV-txoff-1');
  expect(await identityStatus('TX-off')).toBe('awaiting_id');
  expect((await botTexts('TX-off')).join(' ')).not.toMatch(/300|withdraw/i);
});

test('transaction inquiry, toggle on + phone+name match → discloses last transaction + audits it', async () => {
  await setConfig('PH', 'bo_transaction_auto_answer_enabled', true, 'test');
  // mock fixture juandelacruz (M1001): lastTransaction = withdraw 300 GCash FW240901
  await send('what was my last transaction? phone 09171234567 name is Juan Dela Cruz', 'TX-ok', 'EV-txok-1');
  expect(await identityStatus('TX-ok')).toBe('verified');
  expect((await botTexts('TX-ok')).join(' ')).toMatch(/300/);
  expect(await txDisclosures('M1001')).toBeGreaterThanOrEqual(1);
  await setConfig('PH', 'bo_transaction_auto_answer_enabled', false, 'test'); // restore
});

test('transaction inquiry, toggle on + wrong name → no data, handoff', async () => {
  await setConfig('PH', 'bo_transaction_auto_answer_enabled', true, 'test');
  await send('what was my last transaction? phone 09171234567 name is Pedro Penduko', 'TX-bad', 'EV-txbad-1');
  expect(await identityStatus('TX-bad')).toBe('failed');
  expect(await handoffReason('TX-bad')).toBe('transaction-identity-mismatch');
  expect((await botTexts('TX-bad')).join(' ')).not.toMatch(/300/);
  await setConfig('PH', 'bo_transaction_auto_answer_enabled', false, 'test'); // restore
});

test('transaction inquiry: capability toggle on but MASTER switch off → still falls to username-ask, no data', async () => {
  await setConfig('PH', 'bo_auto_answer_enabled', false, 'test');
  await setConfig('PH', 'bo_transaction_auto_answer_enabled', true, 'test');
  await send('what was my last transaction? phone 09171234567 name is Juan Dela Cruz', 'TX-master-off', 'EV-txmaster-1');
  expect(await identityStatus('TX-master-off')).toBe('awaiting_id');
  expect((await botTexts('TX-master-off')).join(' ')).not.toMatch(/300/);
  await setConfig('PH', 'bo_auto_answer_enabled', true, 'test'); // restore
  await setConfig('PH', 'bo_transaction_auto_answer_enabled', false, 'test'); // restore
});

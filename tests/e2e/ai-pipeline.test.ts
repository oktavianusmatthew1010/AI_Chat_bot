import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test';
process.env.PORT = '3011';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'ai-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4041/v3.6';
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
const { upsertChunks } = await import('../../src/retrieval/pgvector.js');

let server: FastifyInstance;
let mock: Awaited<ReturnType<typeof startMockLiveChat>>;

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  // Seed one FAQ chunk so retrieval is non-empty for the auto-send case.
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  await upsertChunks(marketId, [
    {
      intent: 'faq_how_to',
      lang: 'en',
      heading: 'How deposits work',
      text: 'How deposits work\nTo deposit, log in, tap Deposit, choose GCash/Maya/bank, enter amount. Deposits usually credit within 5 minutes.',
      sourceFile: 'deposit.md',
    },
  ]);
  mock = await startMockLiveChat(4041);
  server = await buildServer();
  await server.listen({ port: 3011, host: '127.0.0.1' });
});

afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function send(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3011/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'ai-secret', action: 'incoming_event', organization_id: 'o',
      payload: {
        chat_id: chatId, thread_id: chatId + '-t',
        event: { id: eventId, type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' },
      },
    }),
  });
  await flushQueue();
}

async function handoffReason(chatId: string): Promise<string | null> {
  const conn = await db();
  const r = await conn.query<{ reason: string }>(
    `SELECT reason FROM handoff_audit WHERE conversation_id = (SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id DESC LIMIT 1`,
    [chatId],
  );
  return r.rows[0]?.reason ?? null;
}
async function riskCategory(chatId: string): Promise<string | null> {
  const conn = await db();
  const r = await conn.query<{ risk_category: string | null }>(
    `SELECT risk_category FROM handoff_audit WHERE conversation_id = (SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id DESC LIMIT 1`,
    [chatId],
  );
  return r.rows[0]?.risk_category ?? null;
}
async function autoSent(chatId: string): Promise<boolean> {
  const conn = await db();
  const r = await conn.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM messages WHERE role='bot' AND auto_sent=true AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1)`,
    [chatId],
  );
  return (r.rows[0]?.c ?? 0) > 0;
}

test('RISK GATE: regulator mention escalates with risk_category, never auto-sends', async () => {
  await send('I will report you to PAGCOR', 'CHAT-risk', 'EV-risk-1');
  expect(await riskCategory('CHAT-risk')).toBe('regulator');
  expect(await handoffReason('CHAT-risk')).toBe('risk:regulator');
  expect(await autoSent('CHAT-risk')).toBe(false);
});

test('after handoff the AI stays silent until explicitly resumed', async () => {
  const chatId = 'CHAT-pause';
  await send('I will report you to PAGCOR', chatId, 'EV-pause-1');
  expect(await riskCategory(chatId)).toBe('regulator');
  const conn = await db();
  const convId = (await conn.query<{ id: number }>(
    'SELECT id FROM conversations WHERE livechat_chat_id=$1', [chatId],
  )).rows[0]!.id;
  const pausedAfterHandoff = (await conn.query<{ ai_paused: boolean }>(
    'SELECT ai_paused FROM conversations WHERE id=$1', [convId],
  )).rows[0]?.ai_paused;
  expect(pausedAfterHandoff).toBe(true);

  // A plain, groundable FAQ follow-up must NOT get an AI answer while paused —
  // this is the exact shape of message decide.ts would otherwise auto_send.
  await send('how do I deposit using GCash?', chatId, 'EV-pause-2');
  expect(await autoSent(chatId)).toBe(false);

  const { resumeBot } = await import('../../src/admin/reports.js');
  expect(await resumeBot('PH', convId)).toBe(true);
  const pausedAfterResume = (await conn.query<{ ai_paused: boolean }>(
    'SELECT ai_paused FROM conversations WHERE id=$1', [convId],
  )).rows[0]?.ai_paused;
  expect(pausedAfterResume).toBe(false);

  // Same question, same conversation — now answered normally.
  await send('how do I deposit using GCash?', chatId, 'EV-pause-3');
  expect(await autoSent(chatId)).toBe(true);
});

test('RISK GATE: Tagalog chargeback threat escalates', async () => {
  await send('isusumbong ko sa bangko, chargeback', 'CHAT-cb', 'EV-cb-1');
  expect(await riskCategory('CHAT-cb')).toBe('chargeback');
  expect(await autoSent('CHAT-cb')).toBe(false);
});

test('account-specific intent without identifiers → identity branch (no auto-send, no data)', async () => {
  // Phase 3: account-specific intents enter the identity branch. With no
  // username/phone in the message, the bot asks for ID — it does NOT
  // auto-send any account data.
  await send('my deposit was not credited, ref FA123', 'CHAT-dep', 'EV-dep-1');
  expect(await autoSent('CHAT-dep')).toBe(false);
  const conn = await db();
  const s = (await conn.query<{ s: string }>("SELECT identity_status s FROM conversations WHERE livechat_chat_id='CHAT-dep'")).rows[0]?.s;
  expect(s).toBe('awaiting_id');
});

test('FAQ how-to with grounding → auto-send', async () => {
  await send('how do I deposit using GCash?', 'CHAT-faq', 'EV-faq-1');
  expect(await autoSent('CHAT-faq')).toBe(true);
  // No handoff row for an auto-sent FAQ.
  expect(await handoffReason('CHAT-faq')).toBeNull();
});

test('opening a chat (incoming_chat, no message yet) sends a proactive greeting', async () => {
  const chatId = 'CHAT-open';
  await fetch('http://127.0.0.1:3011/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'ai-secret', action: 'incoming_chat', organization_id: 'o',
      payload: { chat: { id: chatId, users: [], properties: {}, thread: { id: chatId + '-t' } } },
    }),
  });
  await flushQueue();
  const conn = await db();
  const bot = (await conn.query<{ text: string; auto_sent: boolean }>(
    `SELECT text, auto_sent FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1)`,
    [chatId],
  )).rows[0];
  expect(bot?.text).toBeTruthy();
  expect(bot?.auto_sent).toBe(true);
  // Redelivering the same incoming_chat event must NOT send a second greeting.
  await fetch('http://127.0.0.1:3011/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'ai-secret', action: 'incoming_chat', organization_id: 'o',
      payload: { chat: { id: chatId, users: [], properties: {}, thread: { id: chatId + '-t' } } },
    }),
  });
  await flushQueue();
  const count = (await conn.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1)`,
    [chatId],
  )).rows[0]?.c;
  expect(count).toBe(1);
});

test('bare greeting ("halo") is answered with zero LLM calls', async () => {
  const chatId = 'CHAT-baregreet';
  await send('halo', chatId, 'EV-baregreet-1');
  const conn = await db();
  const convId = (await conn.query<{ id: number }>(
    'SELECT id FROM conversations WHERE livechat_chat_id=$1', [chatId],
  )).rows[0]?.id;
  expect(await autoSent(chatId)).toBe(true);
  const llmCalls = (await conn.query<{ c: number }>(
    'SELECT count(*)::int AS c FROM llm_calls WHERE conversation_id=$1', [convId],
  )).rows[0]?.c;
  expect(llmCalls).toBe(0);
});

test('greeting WITH a real question ("hi, how do i deposit?") still gets answered, not just greeted', async () => {
  await send('hi, how do I deposit?', 'CHAT-greetplus', 'EV-greetplus-1');
  expect(await handoffReason('CHAT-greetplus')).toBeNull();
  const conn = await db();
  const reply = (await conn.query<{ text: string }>(
    `SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id='CHAT-greetplus')`,
  )).rows[0]?.text;
  expect(reply?.toLowerCase()).toContain('deposit');
});

test('budget exceeded → degrade to handoff', async () => {
  // Force the cap to 0 by inserting a large prior spend for today, attributed
  // to a real PH conversation — assertWithinBudget now joins llm_calls through
  // conversations→markets so spend only counts against the market it actually
  // belongs to (a conversation_id=NULL row can never match that join and is
  // silently ignored, which is the point: see incident below). This is a
  // synthetic row, not a real LLM call — remove it in a finally so a run
  // against a real (misconfigured) DATABASE_URL never leaves a permanent
  // fake charge behind that poisons the live budget guard (see incident:
  // two leaked rows inflated PH's daily spend to ~$20k and blocked every
  // chat with budget-exceeded until found and deleted by hand).
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const conv = await conn.query<{ id: number }>(
    `INSERT INTO conversations (market_id, livechat_chat_id)
     VALUES ($1, 'CHAT-budget')
     ON CONFLICT (livechat_chat_id) WHERE state = 'open' DO UPDATE SET livechat_chat_id = EXCLUDED.livechat_chat_id
     RETURNING id`,
    [marketId],
  );
  const seeded = await conn.query<{ id: number }>(
    `INSERT INTO llm_calls (conversation_id, stage, model, input_tokens, output_tokens, cost_usd)
     VALUES ($1, 'seed', 'mock', 0, 0, 9999) RETURNING id`,
    [conv.rows[0]!.id],
  );
  try {
    await send('how do I deposit?', 'CHAT-budget', 'EV-budget-1');
    expect(await handoffReason('CHAT-budget')).toBe('budget-exceeded');
    expect(await autoSent('CHAT-budget')).toBe(false);
  } finally {
    await conn.query(`DELETE FROM llm_calls WHERE id = $1`, [seeded.rows[0]!.id]);
  }
});

test('rescueTopicChunks: a heading match rescues a real scenario the reranker crowded out, company-scoped', async () => {
  // Confirmed live 2026-08-22: the reranker (a probabilistic LLM judge) can
  // legitimately drop a real scenario from the final top-K on any given call
  // when near-duplicate templates score close to it — namedTopicOutOfRange
  // then wrongly hands off a question the KB genuinely answers. This is the
  // deterministic, rerank-independent safety net that catches that.
  const { rescueTopicChunks } = await import('../../src/pipeline/stages/gate.js');
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  const heading = `OUR GAMES — SLOT RESCUE TEST — ${Date.now()}`;
  await conn.query(
    `INSERT INTO sop_chunks (market_id, intent, lang, company, heading, chunk_text, embedding, source_file, category)
     VALUES ($1, NULL, 'en', 'Winmaya', $2, 'We recommend Slot Games such as Pragmatic Play.', '[]', 'rescue-test', 'template')`,
    [marketId, heading],
  );
  try {
    const forWinmaya = await rescueTopicChunks(marketId, 'slot', 'Winmaya');
    expect(forWinmaya.some((r) => r.heading === heading)).toBe(true);

    const forYesPH = await rescueTopicChunks(marketId, 'slot', 'YesPH');
    expect(forYesPH.some((r) => r.heading === heading)).toBe(false); // brand-specific, never leaks

    const forUnknownTopic = await rescueTopicChunks(marketId, 'arcade', 'Winmaya');
    expect(forUnknownTopic.length).toBe(0); // genuinely no coverage → no false rescue
  } finally {
    await conn.query(`DELETE FROM sop_chunks WHERE heading = $1`, [heading]);
  }
});

test('owner-fix vague punt is never sent verbatim, even when no Codary template is visible this turn', async () => {
  // Confirmed live 2026-09-17: "got welcome bonus" got Codary's real First
  // Deposit Bonus answer, then the identical question one minute later in the
  // SAME conversation got "May I kindly confirm which bonus you're referring
  // to?" (an owner `fix:` punt). The vague-punt veto on the owner-training
  // path was gated on `!!top` — it only skipped the punt when Codary's own
  // template happened to survive THAT turn's LLM rerank into retrieval.hits.
  // The reranker is a probabilistic per-call judge, so the same question can
  // keep the template on one call and drop it on the next; when it dropped,
  // `top` was undefined and the punt sailed through. Here no template exists
  // at all (the deterministic equivalent of "reranked out"), so `top` is
  // guaranteed undefined — the punt must still be skipped.
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  // "cashback promo" keeps the mock intent classifier on the non-account
  // promo path (a bare "bonus" would be classed account-specific and never
  // reach retrieval). Not "first deposit bonus": that promo has ended and
  // gets the fixed "promotion has ended" reply before retrieval.
  const trigger = `cashback promo zzvaguepunt${Date.now()}`;
  const sourceFile = `fix: ${trigger}`;
  await upsertChunks(marketId, [
    { intent: null, lang: 'en', heading: trigger, text: `${trigger}\nCould you explain more clearly which bonus you mean?`, sourceFile },
  ]);
  try {
    await send(trigger, 'CHAT-vague-punt', 'EV-vague-punt-1');
    const bot = (await conn.query<{ text: string; confidence: number | null }>(
      `SELECT text, confidence FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id DESC LIMIT 1`,
      ['CHAT-vague-punt'],
    )).rows[0];
    // The punt text itself must never reach the customer as the reply.
    expect(bot?.text ?? '').not.toMatch(/explain more clearly|referring to/i);
    // The owner-training path stamps every send with a fixed 0.97 confidence;
    // with no template hit the only other route is generate/decide, so a
    // 0.97 here would mean the punt branch fired.
    expect(bot?.confidence).not.toBe(0.97);
  } finally {
    await conn.query(`DELETE FROM sop_chunks WHERE source_file = $1`, [sourceFile]);
  }
});

test('template hit selection prefers the sibling matching the named topic, not just rank order', async () => {
  // Confirmed live 2026-08-22: resolveTemplateDelivery's discriminator-based
  // sibling redirect only fires for pages with a GATE_RE-matching gate
  // (payment-method disambiguation), which "OUR GAMES" is not — so whichever
  // sibling heading ranked first got delivered verbatim, unchanged, even when
  // it named a different game entirely ("do you have this game?" instead of
  // the slot recommendation). Hit selection has to do the steering instead.
  const { namedTopic, headingMatchesTopic } = await import('../../src/pipeline/stages/gate.js');
  const msg = 'what About Available Slot Games';
  const topic = namedTopic(msg);
  expect(topic).toBe('slot');

  // Same shape as pipeline/index.ts's _tmplHits — the wrong sibling ranked
  // first (as the reranker did live), the right one further back.
  const tmplHits = [
    { heading: 'OUR GAMES — DO YOU HAVE THIS GAME? — ENG', category: 'template', score: 0.56 },
    { heading: 'OUR GAMES — CRASH — ENG', category: 'template', score: 0.53 },
    { heading: 'OUR GAMES — SLOT — ENG', category: 'template', score: 0.50 },
  ];
  const topicHit = topic ? tmplHits.find((h) => headingMatchesTopic(h.heading, topic)) : undefined;
  const rankOrderHit = tmplHits.find((h) => /\b(ENG|English)\b/i.test(h.heading));

  expect(rankOrderHit?.heading).toBe('OUR GAMES — DO YOU HAVE THIS GAME? — ENG'); // what rank order alone would pick — the bug
  expect(topicHit?.heading).toBe('OUR GAMES — SLOT — ENG'); // what topic-preference actually picks — the fix
});

test('OTP flow: name given in one turn, phone in the next, still verifies and delivers the OTP', async () => {
  // Confirmed live 2026-08-23: a customer split their name and phone number
  // across two messages. The window that gathers identity details for
  // verification anchored on ANY customer message mentioning "otp" — which
  // the follow-up naturally does too — so it collapsed to the just-sent
  // message every turn and silently dropped the name given one turn earlier.
  // The bot asked for ID again forever. Fixed by anchoring on identity_status
  // ('awaiting_id') instead of re-matching complaint keywords.
  const { setConfig } = await import('../../src/config/store.js');
  await setConfig('PH', 'bo_auto_answer_enabled', true, 'test');
  await setConfig('PH', 'bo_otp_read_enabled', true, 'test');
  // This test is about gathering name + phone across turns, so it runs with
  // the registered-member bypass on (by default a registered phone goes to a
  // human — see bo-kyc.test.ts).
  await setConfig('PH', 'otp_registered_member_auto_enabled', true, 'test');
  try {
    const chatId = 'CHAT-otp-split';
    await send('i did not receive the otp code, my name is Juan Dela Cruz.', chatId, 'EV-otp-split-1');
    const conn = await db();
    const statusAfterFirst = (await conn.query<{ s: string }>(
      "SELECT identity_status s FROM conversations WHERE livechat_chat_id=$1", [chatId],
    )).rows[0]?.s;
    expect(statusAfterFirst).toBe('awaiting_id'); // name alone isn't enough yet — still needs phone

    await send('here is my phone +639171234567, still no otp', chatId, 'EV-otp-split-2');
    const conn2 = await db();
    const reply = (await conn2.query<{ text: string }>(
      `SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id DESC LIMIT 1`,
      [chatId],
    )).rows[0]?.text;
    expect(reply).toContain('457821'); // the mock fixture's latestOtp code for this phone
    expect(await autoSent(chatId)).toBe(true);
  } finally {
    await setConfig('PH', 'bo_auto_answer_enabled', false, 'test');
    await setConfig('PH', 'bo_otp_read_enabled', false, 'test');
    await setConfig('PH', 'otp_registered_member_auto_enabled', false, 'test');
  }
});

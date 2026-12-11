import { afterAll, beforeAll, expect, test } from 'vitest';
import type { FastifyInstance } from 'fastify';

process.env.NODE_ENV = 'test'; // → mock LLM (mock vision always returns a GCash-receipt-shaped description) + mock BO
process.env.PORT = '3019';
process.env.LIVECHAT_WEBHOOK_SECRET_PH = 'receipt-secret';
process.env.LIVECHAT_API_BASE_TEST = 'http://127.0.0.1:4046/v3.6';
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
  mock = await startMockLiveChat(4046);
  server = await buildServer();
  await server.listen({ port: 3019, host: '127.0.0.1' });
});
afterAll(async () => {
  await server?.close();
  await mock?.app?.close();
  await (await db()).close();
});

async function sendText(text: string, chatId: string, eventId: string): Promise<void> {
  await fetch('http://127.0.0.1:3019/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'receipt-secret', action: 'incoming_event', organization_id: 'o',
      payload: { chat_id: chatId, thread_id: chatId + '-t', event: { id: eventId, type: 'message', author_id: 'c@x', created_at: new Date().toISOString(), text, visibility: 'all' } },
    }),
  });
  await flushQueue();
}

async function sendImage(chatId: string, eventId: string, url = 'http://example.test/receipt.png', text = ''): Promise<void> {
  await fetch('http://127.0.0.1:3019/livechat/webhook/PH', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      webhook_id: 'wh', secret_key: 'receipt-secret', action: 'incoming_event', organization_id: 'o',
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

async function lastBotText(chatId: string): Promise<string | null> {
  const conn = await db();
  const r = await conn.query<{ text: string }>(
    `SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id DESC LIMIT 1`,
    [chatId],
  );
  return r.rows[0]?.text ?? null;
}
async function pendingReceipt(chatId: string): Promise<unknown> {
  const conn = await db();
  return (await conn.query<{ pending_receipt: unknown }>(
    `SELECT pending_receipt FROM conversations WHERE livechat_chat_id=$1`, [chatId],
  )).rows[0]?.pending_receipt ?? null;
}
async function pendingImageClarify(chatId: string): Promise<unknown> {
  const conn = await db();
  return (await conn.query<{ pending_image_clarify: unknown }>(
    `SELECT pending_image_clarify FROM conversations WHERE livechat_chat_id=$1`, [chatId],
  )).rows[0]?.pending_image_clarify ?? null;
}
async function botTurnCount(chatId: string): Promise<number> {
  const conn = await db();
  return (await conn.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1)`,
    [chatId],
  )).rows[0]?.c ?? 0;
}
async function handoffReason(chatId: string): Promise<string | null> {
  const conn = await db();
  return (await conn.query<{ reason: string }>(
    `SELECT reason FROM handoff_audit WHERE conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id DESC LIMIT 1`,
    [chatId],
  )).rows[0]?.reason ?? null;
}

test('a receipt-shaped screenshot asks the customer to confirm before doing anything else', async () => {
  const chatId = 'chat-receipt-1';
  await sendImage(chatId, chatId + '-e1');
  expect(await pendingReceipt(chatId)).toMatchObject({ transactionRef: 'ABC123', askedCount: 1 });
  const reply = await lastBotText(chatId);
  expect(reply).toMatch(/ABC123/);
  expect(reply).toMatch(/500/);
  expect(reply?.toLowerCase()).toMatch(/yes.*no|correct/i);
  // Exactly one bot turn so far — no intent classification / generation ran this turn.
  expect(await botTurnCount(chatId)).toBe(1);
});

// Confirming used to let the normal pipeline continue on the confirmed
// message, but retrieval has no way to know the question was already
// answered — confirmed live 2026-09-15: a customer who answered YES to the
// read-back GCash details was then asked to "send a screenshot of your
// GCash receipt... QR code..." right back, the exact screenshot just
// confirmed. A confirmed receipt needs a human to check the back office
// anyway, so it now hands off directly instead of re-engaging the AI.
test('confirming "yes" clears the pending state and hands off to a human instead of re-engaging the AI', async () => {
  const chatId = 'chat-receipt-2';
  await sendImage(chatId, chatId + '-e1');
  expect(await pendingReceipt(chatId)).not.toBeNull();
  await sendText('yes', chatId, chatId + '-e2');
  expect(await pendingReceipt(chatId)).toBeNull();
  expect(await handoffReason(chatId)).toBe('receipt-confirmed');
  // A second bot turn was produced (the handoff's own ack), but it must not
  // re-ask for anything — the customer already gave and confirmed it.
  expect(await botTurnCount(chatId)).toBe(2);
  const reply = await lastBotText(chatId);
  expect(reply).not.toMatch(/screenshot|receipt/i);
});

test('answering "no" clears state and asks what is wrong, without handing off', async () => {
  const chatId = 'chat-receipt-3';
  await sendImage(chatId, chatId + '-e1');
  await sendText('no', chatId, chatId + '-e2');
  expect(await pendingReceipt(chatId)).toBeNull();
  const reply = await lastBotText(chatId);
  expect(reply).toMatch(/wrong|clearer screenshot/i);
  expect(await handoffReason(chatId)).toBeNull();
});

test('an outgoing ("sent to") screenshot surfaces the counterparty to the customer and flags it for the agent', async () => {
  const chatId = 'chat-receipt-5';
  await sendImage(chatId, chatId + '-e1', 'http://example.test/sent-receipt.png');
  expect(await pendingReceipt(chatId)).toMatchObject({
    transactionRef: 'XYZ999', direction: 'sent', counterparty: '+639322582641',
  });
  // Customer confirmation text shows who the money went to, same as ref/amount.
  const reply = await lastBotText(chatId);
  expect(reply).toMatch(/To: \+639322582641/);

  mock.recorded.length = 0;
  await sendText('yes', chatId, chatId + '-e2');
  // The internal agent-only note carries the direction + a caution to verify
  // the recipient before treating this as deposit proof — the pipeline never
  // decides that itself (see src/pipeline/index.ts postReceiptConfirmedNote).
  const noteCall = mock.recorded.find((r) => r.action === 'send_event');
  const noteText = (noteCall?.body as { event?: { text?: string } })?.event?.text ?? '';
  expect(noteText).toMatch(/Direction: Sent \(outgoing\) — to \+639322582641/);
  expect(noteText).toMatch(/authorized collection account/i);
});

test('a non-receipt image sent with no accompanying text is verified first and asked about, not guessed at via RAG', async () => {
  const chatId = 'chat-receipt-6';
  await sendImage(chatId, chatId + '-e1', 'http://example.test/lobby.png');
  expect(await pendingReceipt(chatId)).toBeNull(); // never treated as a receipt
  const reply = await lastBotText(chatId);
  expect(reply).toMatch(/how I can help|what can I help|matutulungan|maitutulong/i);
  // One bot turn only — short-circuited before intent classification / RAG.
  expect(await botTurnCount(chatId)).toBe(1);
});

test('an image sent in the SAME event as real text is not short-circuited — the text runs the normal pipeline', async () => {
  const chatId = 'chat-receipt-7';
  await sendImage(chatId, chatId + '-e1', 'http://example.test/lobby.png', 'how do I deposit using GCash?');
  // The image-with-text turn must not be swallowed by the non-receipt-image
  // ask — it should reach the mock's general-reply path instead (proving
  // intent/RAG ran on the actual question rather than short-circuiting).
  const reply = await lastBotText(chatId);
  expect(reply).toBe('Sige po! Maitutulong ko po kayo dyan. 🙂');
  expect(await botTurnCount(chatId)).toBe(1);
});

test('two ambiguous replies in a row hand off instead of asking forever', async () => {
  const chatId = 'chat-receipt-4';
  await sendImage(chatId, chatId + '-e1');
  await sendText('what does that mean', chatId, chatId + '-e2'); // ambiguous #1 → re-ask
  expect(await pendingReceipt(chatId)).toMatchObject({ askedCount: 2 });
  await sendText('still not sure', chatId, chatId + '-e3'); // ambiguous #2 → hand off
  expect(await pendingReceipt(chatId)).toBeNull();
  expect(await handoffReason(chatId)).toBe('receipt-confirm-unclear');
});

// Regression for a live report (owner, 2026-09-21): the AI would repeat the
// exact same "I don't see a receipt" line every time an unrelated screenshot
// (a lobby page, a promo banner, a game error) came in with no text, forever
// — confirmed live in conversation 9749, the same line 4 times in a row with
// no escalation. Same two-strikes-then-handoff convention as pendingReceipt's
// own "two ambiguous replies in a row" test above: the image that triggers
// the FIRST ask sets askedCount=1, so it takes two MORE unclear images
// (askedCount 2, then the handoff check) before escalating.
test('repeated non-receipt images (no text) hand off instead of repeating the same ask forever', async () => {
  const chatId = 'chat-receipt-8';
  await sendImage(chatId, chatId + '-e1', 'http://example.test/lobby.png');
  expect(await pendingImageClarify(chatId)).toMatchObject({ askedCount: 1 });
  const reply1 = await lastBotText(chatId);
  expect(reply1).toMatch(/how I can help|what can I help|matutulungan|maitutulong/i);
  expect(await handoffReason(chatId)).toBeNull();

  await sendImage(chatId, chatId + '-e2', 'http://example.test/game-error.png');
  expect(await pendingImageClarify(chatId)).toMatchObject({ askedCount: 2 });
  expect(await handoffReason(chatId)).toBeNull();

  await sendImage(chatId, chatId + '-e3', 'http://example.test/game-error.png');
  expect(await pendingImageClarify(chatId)).toBeNull();
  expect(await handoffReason(chatId)).toBe('image-unclear');
});

// Regression for the same live report: vision itself can fail to read an
// image at all (no vision model, an LLM error, a blank result) — previously
// this fell through silently, leaving inbound.text unchanged (empty for an
// image-only message), so the rest of the pipeline ran on a blank message as
// if no screenshot had been sent. It must instead say so and, if it keeps
// happening, hand off rather than guess.
test('an image vision cannot read at all is acknowledged, not silently dropped, and escalates if it keeps failing', async () => {
  const chatId = 'chat-receipt-9';
  await sendImage(chatId, chatId + '-e1', 'http://example.test/unreadable.png');
  expect(await pendingImageClarify(chatId)).toMatchObject({ askedCount: 1 });
  const reply1 = await lastBotText(chatId);
  expect(reply1).toMatch(/trouble reading|hindi ko po masyadong nabasa/i);
  expect(await handoffReason(chatId)).toBeNull();

  await sendImage(chatId, chatId + '-e2', 'http://example.test/unreadable.png');
  expect(await pendingImageClarify(chatId)).toMatchObject({ askedCount: 2 });
  expect(await handoffReason(chatId)).toBeNull();

  await sendImage(chatId, chatId + '-e3', 'http://example.test/unreadable.png');
  expect(await pendingImageClarify(chatId)).toBeNull();
  expect(await handoffReason(chatId)).toBe('image-unreadable');
});

// A picture sent alongside real text must never be short-circuited by the
// unclear-image gate, even right after an earlier unclear image — the text
// carries the actual question and the AI should just answer it.
test('real text alongside a new image clears any prior unclear-image streak and runs normally', async () => {
  const chatId = 'chat-receipt-10';
  await sendImage(chatId, chatId + '-e1', 'http://example.test/lobby.png');
  expect(await pendingImageClarify(chatId)).toMatchObject({ askedCount: 1 });

  await sendImage(chatId, chatId + '-e2', 'http://example.test/lobby.png', 'how do I deposit using GCash?');
  expect(await pendingImageClarify(chatId)).toBeNull();
  expect(await handoffReason(chatId)).toBeNull();
});

test('GCash "Transaction Details" screen: told it is the wrong receipt, no read-back; third one → teammate (owner 2026-10-13)', async () => {
  const chat = 'RC-TXNDETAILS';
  await sendImage(chat, 'td-1', 'http://example.test/txn-details.png');
  const conn = await db();
  const texts = (await conn.query<{ text: string }>(
    `SELECT text FROM messages WHERE role='bot' AND conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1) ORDER BY id`, [chat],
  )).rows.map((r) => r.text).join('\n');
  expect(texts).toMatch(/not the correct deposit receipt|hindi po ang tamang resibo/);
  expect(texts).not.toMatch(/Is this correct\?/);
  expect(texts).not.toMatch(/PayMaya|Maya/); // a GCash screen gets only the GCash guide (QA 2026-10-14)
  expect(await pendingReceipt(chat)).toBeNull();
  await sendImage(chat, 'td-2', 'http://example.test/txn-details.png');
  await sendImage(chat, 'td-3', 'http://example.test/txn-details.png');
  const ho = (await conn.query<{ reason: string }>(`SELECT reason FROM handoff_audit WHERE conversation_id=(SELECT id FROM conversations WHERE livechat_chat_id=$1)`, [chat])).rows.map((r) => r.reason);
  expect(ho).toContain('receipt-wrong-screen');
});

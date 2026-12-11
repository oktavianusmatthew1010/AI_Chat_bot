// Owner flow 2026-11-11: the member left the chat during the Missing WD hold →
// the ticket is still watched; Payment's receipt (amount matching) is sent in
// the member's next chat once the AI has answered there; never twice; a
// receipt of another amount is not sent; nothing waits past 24 h.
import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { sweepMissingWd } = await import('../../src/pipeline/index.js');
const { _mockTicketReceipt } = await import('../../src/connectors/ticketing/client.js');
const { CapturingLiveChatClient, _setLiveChatClient } = await import('../../src/connectors/livechat/client.js');

const lc = new CapturingLiveChatClient();
let marketId: number;
let seq = 0;
beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  marketId = (await (await db()).query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  _setLiveChatClient(lc);
});
afterAll(async () => { _setLiveChatClient(null); await (await db()).close(); });

async function chat(chatId: string, opts: { state?: string; username?: string; lastRole?: string; ageMin?: number; aiPaused?: boolean } = {}): Promise<number> {
  const conn = await db();
  const id = (await conn.query<{ id: number }>(
    `INSERT INTO conversations (market_id, livechat_chat_id, state, channel, member_username, reply_lang, ai_paused) VALUES ($1, $2, $3, 'livechat', $4, 'en', $5) RETURNING id`,
    [marketId, chatId, opts.state ?? 'open', opts.username ?? null, opts.aiPaused ?? false],
  )).rows[0]!.id;
  await conn.query(`INSERT INTO messages (conversation_id, livechat_event_id, role, text, created_at) VALUES ($1, $2, $3, 'x', NOW() - make_interval(mins => $4))`,
    [id, `seed-${++seq}`, opts.lastRole ?? 'bot', opts.ageMin ?? 1]);
  return id;
}
async function mwd(ref: string, convId: number, opts: { amount?: number; ageHours?: number; username?: string } = {}): Promise<void> {
  await (await db()).query(
    `INSERT INTO wd_tickets (order_ref, ticket_ref, conversation_id, member_username, query_type, mwd_state, amount, lang, hold_until, created_at)
     VALUES ($1, $2, $3, $4, 'missing_wd', 'waiting', $5, 'en', NOW() + INTERVAL '5 minutes', NOW() - make_interval(hours => $6))`,
    [`o-${ref}`, ref, convId, opts.username ?? 'wdmissing01', opts.amount ?? 500, opts.ageHours ?? 0],
  );
}
const state = async (ref: string) => (await (await db()).query<{ mwd_state: string; conversation_id: number }>(
  'SELECT mwd_state, conversation_id FROM wd_tickets WHERE ticket_ref = $1', [ref])).rows[0]!;
const bot = async (convId: number) => (await (await db()).query<{ text: string; attachment_meta: unknown }>(
  "SELECT text, attachment_meta FROM messages WHERE conversation_id = $1 AND role = 'bot' AND text <> 'x' ORDER BY id", [convId])).rows;

test('left during the hold → receipt kept → sent in the next chat (same username), once', async () => {
  const old = await chat('lc-mwd-ret-1', { state: 'closed', username: 'wdmissing01' });
  await mwd('TKRET1', old);
  await sweepMissingWd(); // no receipt yet: the chat ended → keep watching
  expect((await state('TKRET1')).mwd_state).toBe('return_wait');
  _mockTicketReceipt('TKRET1', Buffer.from('MOCKRECEIPT:500'), 'image/png');
  await sweepMissingWd(); // receipt arrives, amount matches → waits for the member
  expect((await state('TKRET1')).mwd_state).toBe('return_ready');
  expect(await bot(old)).toHaveLength(0);
  const back = await chat('lc-mwd-ret-1b', { username: 'wdmissing01', lastRole: 'bot' });
  await sweepMissingWd();
  const sent = await bot(back);
  expect(sent.length).toBe(2); // the script, then the receipt image
  expect(JSON.stringify(sent[1]!.attachment_meta)).toMatch(/receipt-TKRET1/);
  expect(await state('TKRET1')).toMatchObject({ mwd_state: 'sent', conversation_id: back });
  await sweepMissingWd();
  expect(await bot(back)).toHaveLength(2); // never twice
});

test('the member writes in the new chat and the AI has not answered yet → wait', async () => {
  const old = await chat('lc-mwd-ret-2', { state: 'closed', username: 'wdret02' });
  await mwd('TKRET2', old, { username: 'wdret02' });
  _mockTicketReceipt('TKRET2', Buffer.from('MOCKRECEIPT:500'), 'image/png');
  await sweepMissingWd(); await sweepMissingWd();
  expect((await state('TKRET2')).mwd_state).toBe('return_ready');
  const back = await chat('lc-mwd-ret-2b', { username: 'wdret02', lastRole: 'customer' });
  await sweepMissingWd();
  expect(await bot(back)).toHaveLength(0);
  expect((await state('TKRET2')).mwd_state).toBe('return_ready');
});

test('a receipt of another amount is never sent after the member left', async () => {
  const old = await chat('lc-mwd-ret-3', { state: 'closed', username: 'wdret03' });
  await mwd('TKRET3', old, { username: 'wdret03', amount: 500 });
  _mockTicketReceipt('TKRET3', Buffer.from('MOCKRECEIPT:900'), 'image/png');
  await sweepMissingWd(); await sweepMissingWd();
  expect((await state('TKRET3')).mwd_state).toBe('mismatch');
});

test('nothing waits past 24 hours', async () => {
  const old = await chat('lc-mwd-ret-4', { state: 'closed', username: 'wdret04' });
  await mwd('TKRET4', old, { username: 'wdret04', ageHours: 25 });
  await (await db()).query("UPDATE wd_tickets SET mwd_state = 'return_wait' WHERE ticket_ref = 'TKRET4'");
  await sweepMissingWd();
  expect((await state('TKRET4')).mwd_state).toBe('expired');
});

// ReqAI TKT-1002: during the hold the AI keeps checking the ticket and updates
// the member every 2 minutes (nothing else sent meanwhile); never into a
// teammate's chat; the hold still ends at 5 minutes.
test('TKT-1002 hold update every 2 minutes while Payment\'s receipt is awaited', async () => {
  const quiet = await chat('lc-mwd-upd-1', { ageMin: 3 });
  await mwd('TKUPD1', quiet);
  await sweepMissingWd();
  let sent = await bot(quiet);
  expect(sent).toHaveLength(1);
  expect(sent[0]!.text).toMatch(/still getting the proof of your withdrawal \(ticket TKUPD1\)/);
  await sweepMissingWd(); // just updated → not again within 2 minutes
  expect(await bot(quiet)).toHaveLength(1);
  expect((await state('TKUPD1')).mwd_state).toBe('waiting');

  const recent = await chat('lc-mwd-upd-2', { ageMin: 1 });
  await mwd('TKUPD2', recent);
  await sweepMissingWd();
  expect(await bot(recent)).toHaveLength(0);

  const human = await chat('lc-mwd-upd-3', { ageMin: 3, aiPaused: true });
  await mwd('TKUPD3', human);
  await sweepMissingWd();
  expect(await bot(human)).toHaveLength(0);
});

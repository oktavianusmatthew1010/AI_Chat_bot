// Ticket closed → member notice (ticketing-integration.md §6c).
import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory (must be '' — see complaint-probing.test.ts)

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { sweepTicketClosures } = await import('../../src/pipeline/index.js');
const { _mockTicketStatus, _mockTicketComments } = await import('../../src/connectors/ticketing/client.js');
const { CapturingLiveChatClient, _setLiveChatClient } = await import('../../src/connectors/livechat/client.js');
const { _setTelegramClient } = await import('../../src/connectors/telegram/client.js');
const { ticketCloseKind } = await import('../../src/pipeline/stages/ticket-closure.js');

const lc = new CapturingLiveChatClient();
const tg = new CapturingLiveChatClient();
let marketId: number;
let seq = 0;
beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  marketId = (await (await db()).query<{ id: number }>("SELECT id FROM markets WHERE code='PH'")).rows[0]!.id;
  _setLiveChatClient(lc);
  _setTelegramClient(tg as never);
});
afterAll(async () => { _setLiveChatClient(null); _setTelegramClient(null); await (await db()).close(); });

async function chat(chatId: string, opts: { state?: string; channel?: string; username?: string; paused?: boolean; lastRole?: string; lang?: string } = {}): Promise<number> {
  const conn = await db();
  const id = (await conn.query<{ id: number }>(
    `INSERT INTO conversations (market_id, livechat_chat_id, state, channel, member_username, ai_paused, reply_lang)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [marketId, chatId, opts.state ?? 'open', opts.channel ?? 'livechat', opts.username ?? null, !!opts.paused, opts.lang ?? 'en'],
  )).rows[0]!.id;
  await conn.query(
    `INSERT INTO messages (conversation_id, livechat_event_id, role, text, created_at) VALUES ($1, $2, $3, 'x', NOW() - INTERVAL '1 minute')`,
    [id, `seed-${++seq}`, opts.lastRole ?? 'bot'],
  );
  return id;
}
async function ticket(ref: string, convId: number, opts: { queryType?: string; username?: string; mwdState?: string; ageDays?: number } = {}): Promise<void> {
  await (await db()).query(
    `INSERT INTO wd_tickets (order_ref, ticket_ref, conversation_id, member_username, query_type, mwd_state, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW() - make_interval(days => $7))`,
    [`o-${ref}`, ref, convId, opts.username ?? null, opts.queryType ?? 'wd_delay', opts.mwdState ?? null, opts.ageDays ?? 0],
  );
}
const notify = async (ref: string) => (await (await db()).query<{ close_notify: string | null; close_status: string | null }>(
  'SELECT close_notify, close_status FROM wd_tickets WHERE ticket_ref = $1', [ref])).rows[0]!;
const botTexts = async (convId: number) => (await (await db()).query<{ text: string }>(
  "SELECT text FROM messages WHERE conversation_id = $1 AND role = 'bot' AND text <> 'x' ORDER BY id", [convId])).rows.map((r) => r.text);
const recheckAll = () => db().then((c) => c.query('UPDATE wd_tickets SET close_checked_at = NULL'));

test('status classes: solved/closed → resolved; VOID/UNSOLVED → unresolved; the rest still open', () => {
  for (const s of ['SOLVED', 'PYM_SOLVED', 'COMP_TEAM_SOLVED', 'ONSITE_TEAM_DONE', 'CLOSED']) expect(ticketCloseKind(s)).toBe('resolved');
  for (const s of ['X_VOID_TICKET', 'UNSOLVED_TICKET']) expect(ticketCloseKind(s)).toBe('unresolved');
  for (const s of ['OPEN', 'IN_PROGRESS', 'PYM_TO_FOLLOW_UP', 'under_monitoring', null]) expect(ticketCloseKind(s)).toBe('open');
});

test('open chat: nothing while the ticket is in progress; "resolved and closed" once it is solved — exactly once', async () => {
  const c = await chat('lc-open');
  await ticket('TKC0001', c);
  _mockTicketStatus('TKC0001', 'IN_PROGRESS');
  await sweepTicketClosures('PH');
  expect(await notify('TKC0001')).toEqual({ close_notify: null, close_status: null });
  expect(await botTexts(c)).toEqual([]);

  _mockTicketStatus('TKC0001', 'PYM_SOLVED');
  await recheckAll();
  await sweepTicketClosures('PH');
  expect(await notify('TKC0001')).toEqual({ close_notify: 'sent', close_status: 'PYM_SOLVED' });
  const texts = await botTexts(c);
  expect(texts).toHaveLength(1);
  expect(texts[0]).toContain('withdrawal ticket TKC0001');
  expect(texts[0]).toContain('closed');

  await recheckAll();
  await sweepTicketClosures('PH');
  expect(await botTexts(c)).toHaveLength(1);
});

test('Tagalog chat gets the Tagalog notice; deposit ticket says deposit', async () => {
  const c = await chat('lc-tl', { lang: 'tl' });
  await ticket('TKC0002', c, { queryType: 'dp_not_credited' });
  _mockTicketStatus('TKC0002', 'CLOSED');
  await sweepTicketClosures('PH');
  expect((await botTexts(c))[0]).toMatch(/^Update po sa inyong deposit ticket TKC0002: na-resolve na po/);
});

test('ended LiveChat chat → waits; told in the next chat (same chat key) once the AI has replied there', async () => {
  const old = await chat('lc-back', { state: 'closed', username: 'juan01' });
  await ticket('TKC0003', old, { username: 'juan01' });
  _mockTicketStatus('TKC0003', 'SOLVED');
  await sweepTicketClosures('PH');
  expect((await notify('TKC0003')).close_notify).toBe('pending_return');
  expect(await botTexts(old)).toEqual([]);

  // Member is back, but the AI hasn't answered their message yet → not yet.
  const next = await chat('lc-back', { lastRole: 'customer' });
  await sweepTicketClosures('PH');
  expect((await notify('TKC0003')).close_notify).toBe('pending_return');

  await (await db()).query(`INSERT INTO messages (conversation_id, livechat_event_id, role, text, created_at) VALUES ($1, 'back-reply', 'bot', 'x', NOW() - INTERVAL '10 seconds')`, [next]);
  await sweepTicketClosures('PH');
  expect((await notify('TKC0003')).close_notify).toBe('sent');
  expect((await botTexts(next))[0]).toContain('TKC0003');
  expect(await botTexts(old)).toEqual([]);
});

test('returning member found by username in a new web chat; a chat a teammate holds is never interrupted', async () => {
  const old = await chat('__sandbox__:a', { state: 'closed', username: 'maria22' });
  await ticket('TKC0004', old, { username: 'maria22' });
  _mockTicketStatus('TKC0004', 'COMP_TEAM_SOLVED');
  await sweepTicketClosures('PH');
  expect((await notify('TKC0004')).close_notify).toBe('pending_return');

  const humanChat = await chat('__sandbox__:b', { username: 'maria22', paused: true });
  await sweepTicketClosures('PH');
  expect((await notify('TKC0004')).close_notify).toBe('pending_return');
  expect(await botTexts(humanChat)).toEqual([]);

  await (await db()).query('UPDATE conversations SET ai_paused = FALSE WHERE id = $1', [humanChat]);
  await sweepTicketClosures('PH');
  expect((await notify('TKC0004')).close_notify).toBe('sent');
  expect((await botTexts(humanChat))[0]).toContain('TKC0004');
});

test('ended Telegram chat → pushed right away', async () => {
  const before = tg.events.length;
  const c = await chat('telegram:555', { state: 'closed', channel: 'telegram' });
  await ticket('TKC0005', c);
  _mockTicketStatus('TKC0005', 'SOLVED');
  await sweepTicketClosures('PH');
  expect((await notify('TKC0005')).close_notify).toBe('sent');
  expect(tg.events.slice(before).some((e) => e.kind === 'message' && e.text?.includes('TKC0005'))).toBe(true);
});

test('VOID / UNSOLVED → alerted, member not told; Missing WD with receipt already sent → skipped; hold in progress → untouched', async () => {
  const c = await chat('lc-void');
  await ticket('TKC0006', c);
  _mockTicketStatus('TKC0006', 'X_VOID_TICKET');
  const c2 = await chat('lc-mwd');
  await ticket('TKC0007', c2, { queryType: 'missing_wd', mwdState: 'sent' });
  _mockTicketStatus('TKC0007', 'PYM_SOLVED');
  const c3 = await chat('lc-hold');
  await ticket('TKC0008', c3, { queryType: 'missing_wd', mwdState: 'waiting' });
  _mockTicketStatus('TKC0008', 'PYM_SOLVED');
  await sweepTicketClosures('PH');
  expect(await notify('TKC0006')).toEqual({ close_notify: 'alerted', close_status: 'X_VOID_TICKET' });
  expect((await notify('TKC0007')).close_notify).toBe('skipped');
  expect((await notify('TKC0008')).close_notify).toBeNull();
  for (const id of [c, c2, c3]) expect(await botTexts(id)).toEqual([]);
});

test('tickets older than the watch window are not polled', async () => {
  const c = await chat('lc-old');
  await ticket('TKC0009', c, { ageDays: 20 });
  _mockTicketStatus('TKC0009', 'SOLVED');
  await sweepTicketClosures('PH');
  expect((await notify('TKC0009')).close_notify).toBeNull();
  expect(await botTexts(c)).toEqual([]);
});

// Prod #42063 (owner 2026-10-16): solved a minute after it was raised, with
// Payment's reason in a comment — the member hears the reason, in the open
// chat, on the next 1-minute pass (not 5).
test('fresh ticket in an open chat: checked again within a minute; the notice says Payment\'s outcome, no staff names', async () => {
  const c = await chat('lc-outcome');
  await ticket('TKC0101', c);
  _mockTicketStatus('TKC0101', 'IN_PROGRESS');
  await sweepTicketClosures('PH');
  _mockTicketStatus('TKC0101', 'PYM_SOLVED');
  _mockTicketComments('TKC0101', [
    { author: 'Benton', body: 'Hi Team,Your inquiry has been received. Please allow us some time to process it.', at: '2026-10-15T04:22:28Z' },
    { author: 'Benton', body: 'Hello team the withdraw has been cancel due to member account invalid.', at: '2026-10-15T04:23:39Z' },
  ]);
  await (await db()).query(`UPDATE wd_tickets SET close_checked_at = NOW() - INTERVAL '55 seconds' WHERE ticket_ref = 'TKC0101'`);
  await sweepTicketClosures('PH');
  expect(await notify('TKC0101')).toEqual({ close_notify: 'sent', close_status: 'PYM_SOLVED' });
  const [text] = await botTexts(c);
  expect(text).toMatch(/^Update on your withdrawal ticket TKC0101: your withdrawal was cancelled .* The ticket is now closed\./);
  expect(text).not.toMatch(/Benton|Hi Team|Hello team/i);
});

test('an older ticket is still checked only every 5 minutes; only an acknowledgement → the generic notice', async () => {
  const c = await chat('lc-old-5min');
  await ticket('TKC0102', c);
  await (await db()).query(`UPDATE wd_tickets SET created_at = NOW() - INTERVAL '2 hours', close_checked_at = NOW() - INTERVAL '2 minutes' WHERE ticket_ref = 'TKC0102'`);
  _mockTicketStatus('TKC0102', 'SOLVED');
  _mockTicketComments('TKC0102', [{ author: 'Benton', body: 'Hi Team, your inquiry has been received.', at: '2026-10-15T04:22:28Z' }]);
  await sweepTicketClosures('PH');
  expect((await notify('TKC0102')).close_notify).toBeNull();
  await recheckAll();
  await sweepTicketClosures('PH');
  expect((await botTexts(c))[0]).toContain('our team has resolved it and the ticket is now closed');
});

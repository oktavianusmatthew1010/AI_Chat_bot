// Prod #42153 (owner 2026-10-15; the mock reads "my withdrawal is delayed" for "help my wd"): a WD → WD username ask → the bare
// username, which the classifier read as transaction_inquiry, got a receipt
// ask. The open ask must win: BO check → pending → WD DELAY ticket → the
// owner's "escalated … ticket number" reply. Ticketing is mocked (TKMOCK).
import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test'; // mock LLM + mock BO + mock ticketing
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory — '' not delete (see admin.test.ts)

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { simulateReply, clearSandbox } = await import('../../src/pipeline/simulate.js');

beforeAll(async () => { await runMigrations(); await reconcileMarketsToDb(); });
afterAll(async () => { await (await db()).close(); });

const say = async (sid: string, text: string): Promise<string> => String((await simulateReply('PH', text, 'auto', 'BayPH', null, sid)).reply ?? '');

test('a bare username answering the WD ask goes to the BO check, even when read as transaction_inquiry', async () => {
  const sid = 'wdp-1';
  await clearSandbox('PH', 'BayPH', sid);
  expect(await say(sid, 'my withdrawal is delayed')).toMatch(/kindly request your Username/);
  const reply = await say(sid, 'winmae02799567b19');
  expect(reply).not.toMatch(/screenshot|receipt/i);
  expect(reply).toMatch(/^Thank you for your patience\. I sincerely apologize for the inconvenience regarding your withdrawal process\. I have escalated your request to our relevant team to expedite the processing\.\n\nAnd here is the ticket number related to your concern: TK\S+\n\nThis serves as a reference to help you easily follow up with us regarding your issue\. Thank you for your understanding\.$/);
}, 30_000);

test('a lone topic word while the ask is open is not taken as the username', async () => {
  const sid = 'wdp-2';
  await clearSandbox('PH', 'BayPH', sid);
  await say(sid, 'my withdrawal is delayed');
  expect(await say(sid, 'otp')).not.toMatch(/ticket number/);
}, 30_000);

// Prod #42063 (owner 2026-10-16): WD DELAY ticket raised, Payment solved it a
// minute later ("cancel due to member account invalid"), and the member's
// "Okay, any update?" was handed off with no answer. It now checks the ticket.
test('"any update?" after the WD ticket: still open → "still working"; solved → Payment\'s outcome, politely', async () => {
  const { _mockTicketStatus, _mockTicketComments } = await import('../../src/connectors/ticketing/client.js');
  const sid = 'wdp-3';
  await clearSandbox('PH', 'BayPH', sid);
  await say(sid, 'my withdrawal is delayed');
  const ref = (await say(sid, 'winmae02799567b19')).match(/ticket number related to your concern: (TK\S+)/)?.[1] ?? '';
  expect(ref).toMatch(/^TK/);

  _mockTicketStatus(ref, 'IN_PROGRESS');
  const open = await say(sid, 'Okay, any update?');
  expect(open).toContain(`I've checked your withdrawal ticket ${ref}: our team is still working on it.`);

  _mockTicketStatus(ref, 'PYM_SOLVED');
  _mockTicketComments(ref, [
    { author: 'Benton', body: 'Hi Team,Your inquiry has been received. Please allow us some time to process it.', at: '2026-10-15T04:22:28Z' },
    { author: 'Benton', body: 'Hello team the withdraw has been cancel due to member account invalid.', at: '2026-10-15T04:23:39Z' },
  ]);
  const solved = await say(sid, 'any update po?');
  expect(solved).toContain(`withdrawal ticket ${ref}: your withdrawal was cancelled`);
  expect(solved).toContain('The ticket is now closed.');
  expect(solved).not.toMatch(/Benton|Hi Team|Hello team/i);
  expect(solved).not.toMatch(/teammate/);
  _mockTicketComments(ref, null); _mockTicketStatus(ref, null);
}, 30_000);

test('"any update?" in a chat with no AI ticket is not taken as a ticket check', async () => {
  const sid = 'wdp-4';
  await clearSandbox('PH', 'BayPH', sid);
  expect(await say(sid, 'any update?')).not.toMatch(/I've checked your .*ticket/);
}, 30_000);

// Prod #43093 (owner 2026-10-16): ticket number given, then "Ok ill wait after
// 5-30minutes" got the receipt ask again and the member had to repeat the
// concern. An acknowledgement right after the ticket → "thank you for waiting".
test('"ok I\'ll wait" right after the ticket number → thank you for waiting, anything else', async () => {
  const sid = 'wdp-5';
  await clearSandbox('PH', 'BayPH', sid);
  await say(sid, 'my withdrawal is delayed');
  expect(await say(sid, 'winmae02799567b19')).toMatch(/ticket number related to your concern: TK/);
  const ack = await say(sid, 'Ok ill wait after 5-30minutes');
  expect(ack).toBe('Thank you for waiting! 😊 Is there anything else I can help you with?');
  expect(ack).not.toMatch(/screenshot|receipt|username/i);
}, 30_000);

test('"thanks" in a chat with no ticket number just given is not the ticket ack', async () => {
  const sid = 'wdp-6';
  await clearSandbox('PH', 'BayPH', sid);
  expect(await say(sid, 'thanks')).not.toMatch(/Thank you for waiting/);
}, 30_000);

// Owner 2026-10-16/17: the follow-up's time is the ticket's Deposit Completed
// field (deposit_completed), shown in market time; none → no time, as before.
test('solved ticket with Deposit Completed → the follow-up says when, in Manila time', async () => {
  const { _mockTicketStatus, _mockTicketDepositCompleted } = await import('../../src/connectors/ticketing/client.js');
  const sid = 'wdp-7';
  await clearSandbox('PH', 'BayPH', sid);
  await say(sid, 'my withdrawal is delayed');
  const ref = (await say(sid, 'winmae02799567b19')).match(/ticket number related to your concern: (TK\S+)/)?.[1] ?? '';
  expect(ref).toMatch(/^TK/);
  _mockTicketStatus(ref, 'SOLVED');
  _mockTicketDepositCompleted(ref, '2026-10-17T05:57:06.833Z');
  expect(await say(sid, `status of ${ref}?`)).toContain('ticket is now closed. ✅ Your deposit was completed on October 17, 2026 at 1:57PM.');
  _mockTicketDepositCompleted(ref, null); _mockTicketStatus(ref, null);
}, 30_000);

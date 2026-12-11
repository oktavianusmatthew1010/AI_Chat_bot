// Owner 2026-10-19 (sandbox #45973): "I can't deposit" got the crypto training
// answer. It now gets the owner's GENERAL TEMPLATE screenshot ask, word for word.
import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test'; // mock LLM + mock BO + mock LiveChat
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory — '' not delete (see admin.test.ts)

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { simulateReply, clearSandbox } = await import('../../src/pipeline/simulate.js');

beforeAll(async () => { await runMigrations(); await reconcileMarketsToDb(); });
afterAll(async () => { await (await db()).close(); });

const say = async (sid: string, text: string): Promise<string> => String((await simulateReply('PH', text, 'auto', 'BayPH', null, sid)).reply ?? '');
const EN = 'In order to assist you more effectively, may I kindly request that you provide a screenshot of the issue you are encountering?';
const TL = 'Upang matulungan ka nang mas epektibo, maaari ko bang hilingin na magbigay ka ng screenshot ng isyu na iyong nararanasan?';

test('"I can\'t deposit" → the screenshot ask (EN), not crypto / methods', async () => {
  await clearSandbox('PH', 'BayPH', 'cd-1');
  const r = await say('cd-1', "I can't deposit");
  expect(r).toContain(EN);
  expect(r).not.toMatch(/crypto|bitcoin/i);
}, 30_000);

test('Tagalog → the Tagalog template', async () => {
  await clearSandbox('PH', 'BayPH', 'cd-2');
  expect(await say('cd-2', 'hindi po ako makapag deposit')).toContain(TL);
}, 30_000);

test('"not credited" still goes to the deposit flow, not the screenshot ask', async () => {
  await clearSandbox('PH', 'BayPH', 'cd-3');
  const r = await say('cd-3', 'I made a deposit but it has not been credited to my account.');
  expect(r).not.toContain(EN);
}, 30_000);

// Staging #1416 (owner 2026-10-19): the method question was asked first
// ("which Deposit method…? GCash or Paymaya?") → "GCASH" → the screenshot ask.
const seed = async (sid: string, rows: Array<[string, string]>) => {
  const conn = await db();
  const id = (await conn.query<{ id: number }>(`SELECT id FROM conversations WHERE livechat_chat_id LIKE $1 ORDER BY id DESC LIMIT 1`, [`%${sid}%`])).rows[0]!.id;
  for (const [role, text] of rows) await conn.query(`INSERT INTO messages (conversation_id, livechat_event_id, role, text) VALUES ($1, $2, $3, $4)`, [id, `seed-${sid}-${Math.random()}`, role, text]);
};
const METHOD_Q = 'To better assist you, may I know which Deposit method you would like to use? GCash or Paymaya?';

test('method question already asked for a failing deposit → "GCASH" gets the screenshot ask', async () => {
  await clearSandbox('PH', 'BayPH', 'cd-4');
  await say('cd-4', 'hello');
  await seed('cd-4', [['customer', "good morning, I can't deposit since this morning, it keeps showing something on my phone every time"], ['bot', METHOD_Q]]);
  expect(await say('cd-4', 'GCASH')).toContain(EN);
}, 30_000);

test('"gcash" after the method question for a plain "how to deposit" is not the screenshot ask', async () => {
  await clearSandbox('PH', 'BayPH', 'cd-5');
  await say('cd-5', 'hello');
  await seed('cd-5', [['customer', 'how to deposit'], ['bot', METHOD_Q]]);
  expect(await say('cd-5', 'gcash')).not.toContain(EN);
}, 30_000);

// ReqAI TKT-1065/1066 #152335: "mkapag" shorthand got "being checked by our team", then the username + receipt ask.
test('"Bakit hndi ako mkapag deposit" → the screenshot ask, never "being checked" or a username ask', async () => {
  await clearSandbox('PH', 'BayPH', 'cd-152335');
  const r = await say('cd-152335', 'Bakit hndi ako mkapag deposit');
  expect(r).toContain(TL);
  expect(r).not.toMatch(/chine-check|username/i);
}, 30_000);

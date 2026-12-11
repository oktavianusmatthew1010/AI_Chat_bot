// ReqAI TKT-0919 (#135575): a name with a space for the username → the requester's
// "couldn't find the username X — please send the correct one" (mock BO: not found).
import { afterAll, beforeAll, expect, test } from 'vitest';
process.env.NODE_ENV = 'test'; process.env.AICS_ALLOW_EMPTY_AUDIT = '1'; process.env.DATABASE_URL = '';
const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { simulateReply, clearSandbox } = await import('../../src/pipeline/simulate.js');
beforeAll(async () => { await runMigrations(); await reconcileMarketsToDb(); });
afterAll(async () => { await (await db()).close(); });
const say = async (sid: string, text: string): Promise<string> => String((await simulateReply('PH', text, 'auto', 'WINMAYA', null, sid)).reply ?? '');
test('"Yoyong pogi" answering the deposit username ask → not found + the correct username asked', async () => {
  const sid = 'nfu-1';
  await clearSandbox('PH', 'WINMAYA', sid);
  expect(await say(sid, 'I made a deposit but it has not been credited to my account.')).toMatch(/username/i);
  const r = await say(sid, 'Yoyong pogi');
  expect(r).toMatch(/couldn't find an account with the username "Yoyong pogi"|wala po kaming nakitang account na may username "Yoyong pogi"/);
}, 180_000);

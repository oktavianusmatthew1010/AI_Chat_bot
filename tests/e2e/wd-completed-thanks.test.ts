// ReqAI TKT-0815 re-test (#131663 / #131670, 2026-11-06): after the AI's
// "withdrawal shows Completed — please check your e-wallet" answer, "thank you"
// was handed to an agent. An acceptance must get the polite closing; a
// "still not received" still goes to a teammate.
import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = '';

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { simulateReply, clearSandbox } = await import('../../src/pipeline/simulate.js');

beforeAll(async () => { await runMigrations(); await reconcileMarketsToDb(); });
afterAll(async () => { await (await db()).close(); });

const say = async (sid: string, text: string): Promise<string> => String((await simulateReply('PH', text, 'auto', 'ROLLPH', null, sid)).reply ?? '');

for (const thanks of ['thank you', "thank you, it's okay na"]) {
  test(`"${thanks}" after the Completed answer → polite closing, no transfer`, async () => {
    const sid = `wdc-${thanks.length}`;
    await clearSandbox('PH', 'ROLLPH', sid);
    await say(sid, 'my withdrawal is delayed');
    const done = await say(sid, 'juandelacruz');
    expect(done).toMatch(/Completed/);
    const reply = await say(sid, thanks);
    expect(reply).toMatch(/^You're welcome!|^Walang anuman po!/);
    expect(reply).not.toMatch(/teammate/i);
  }, 60_000);
}

test('"not received yet" after the Completed answer still goes to a teammate', async () => {
  const sid = 'wdc-nr';
  await clearSandbox('PH', 'ROLLPH', sid);
  await say(sid, 'my withdrawal is delayed');
  expect(await say(sid, 'juandelacruz')).toMatch(/Completed/);
  expect(await say(sid, 'wala pa po sa gcash ko')).toMatch(/teammate/i);
}, 60_000);

// ReqAI TKT-0914 (#124387): "Ok po" right after the Promotion-page screenshot ask
// → the bot waits for the screenshot, never the Secret Code answer.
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

const say = async (sid: string, text: string): Promise<string> => String((await simulateReply('PH', text, 'auto', 'PROPH', null, sid)).reply ?? '');

test('"Ok po" after the Secret Code screenshot ask → wait for the screenshot', async () => {
  const sid = 'csa-1';
  await clearSandbox('PH', 'PROPH', sid);
  expect(await say(sid, 'Redemption code po')).toMatch(/screenshot/i);
  const r = await say(sid, 'Ok po');
  expect(r).toMatch(/hihintayin ko po ang inyong screenshot|I'll wait for your screenshot/);
  expect(r).not.toMatch(/kaibigan na eligible|friend who is eligible/);
}, 120_000);

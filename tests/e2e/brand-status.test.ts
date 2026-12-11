// Team > Chatbots status per brand (owner 2026-11-16, staging): inactive /
// disabled → the first message goes to a human; active → the AI answers.
// A BDT / MYR brand's status is saved under its own market and must be read
// there (BDJOY / ACE33 set inactive kept answering — only the PH copy was read).
import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { getBrandStatusByName } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');

let ph = 0;
beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  const conn = await db();
  ph = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code = 'PH'")).rows[0]!.id;
  const bdt = (await conn.query<{ id: number }>("INSERT INTO markets (code, name, default_lang, ai_market) VALUES ('BDT', 'BDT', 'en', 'PH') RETURNING id")).rows[0]!.id;
  await conn.query("INSERT INTO companies (market_id, name) VALUES ($1, 'BDJOY'), ($1, 'GOLDBD'), ($2, 'LuckPH')", [bdt, ph]);
  // A Codary copy of BDJOY under PH (active) and the BDT company's own row (inactive).
  await conn.query(`INSERT INTO brands (market_id, code, name, status) VALUES
    ($1, 'codary-26', 'BDJOY', 'active'), ($2, 'company-bdjoy', 'BDJOY', 'inactive'),
    ($2, 'company-goldbd', 'GOLDBD', 'active'), ($2, 'codary-154', 'GOLDBD', 'disabled'),
    ($1, 'codary-45', 'LUCKPH', 'inactive')`, [ph, bdt]);
});
afterAll(async () => { await (await db()).close(); });

test('a borrowing market\'s brand is read in its own market', async () => {
  expect(await getBrandStatusByName(ph, 'BDJOY')).toBe('inactive');
});
test('either row of a brand listed twice in its market turns the AI off', async () => {
  expect(await getBrandStatusByName(ph, 'GOLDBD')).toBe('disabled');
});
test('case does not matter ("LuckPH" chat, "LUCKPH" brand)', async () => {
  expect(await getBrandStatusByName(ph, 'LuckPH')).toBe('inactive');
});
test('unknown brand → no gate', async () => {
  expect(await getBrandStatusByName(ph, 'NOPE')).toBeNull();
});

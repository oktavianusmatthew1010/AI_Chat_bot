// ReqAI TKT-1102: the chat's brand is "BAYPH", the Codary row's company
// "BayPH" — the case-sensitive match dropped the Slothack part for every brand.
import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';
process.env.DATABASE_URL = ''; // pglite in-memory

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { brandHasSlothack } = await import('../../src/pipeline/stages/loss-reply.js');
const { db } = await import('../../src/db/pool.js');

let ph = 0;
beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
  const conn = await db();
  ph = (await conn.query<{ id: number }>("SELECT id FROM markets WHERE code = 'PH'")).rows[0]!.id;
  await conn.query("INSERT INTO sop_chunks (market_id, lang, company, heading, chunk_text, embedding, source_file, category) VALUES ($1, 'tl', 'BayPH', 'What is SLOTHACK? — How to Access / Open Slothack? — TAG', 'x', '[]', 'codary:what-is-slothack', 'template')", [ph]);
});
afterAll(async () => { await (await db()).close(); });

test('the brand matches its content row in any case', async () => {
  expect(await brandHasSlothack(ph, 'BAYPH')).toBe(true);
  expect(await brandHasSlothack(ph, 'BayPH')).toBe(true);
});
test('a brand without Slothack content stays without it', async () => {
  expect(await brandHasSlothack(ph, 'NOPEPH')).toBe(false);
});

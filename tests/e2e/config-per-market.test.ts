import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
process.env.MARKET_CODE = 'PH';
process.env.AICS_ALLOW_EMPTY_AUDIT = '1';

const { db } = await import('../../src/db/pool.js');
const { runMigrations } = await import('../../src/db/migrate.js');
const { setConfig, getConfig, runWithConfigMarket, getAutoSendRate } = await import('../../src/config/store.js');

beforeAll(async () => {
  await runMigrations();
  await setConfig('PH', 'auto_send_rate', 1, 'test');
  await setConfig('PH', 'reply_style', 'concise', 'test');
  await setConfig('PH', 'business_description', 'RRFX, a futures and forex brokerage', 'test');
  await setConfig('TLY', 'auto_send_rate', 0.5, 'test');
}, 60_000);
afterAll(async () => { await (await db()).close(); });

// Owner 2026-12-13: each market keeps its own settings; Tally chats used to read PH's.
test("inside a borrowing market's turn, its own value wins over the AI market's", async () => {
  expect(await runWithConfigMarket('TLY', 'PH', () => getAutoSendRate('PH'))).toBe(0.5);
});

test("a key the own market never set falls back to the AI market's", async () => {
  expect(await runWithConfigMarket('TLY', 'PH', () => getConfig('PH', 'reply_style'))).toBe('concise');
});

test('a business description never falls back to another market', async () => {
  expect(await runWithConfigMarket('TLY', 'PH', () => getConfig('PH', 'business_description'))).toBeNull();
});

test('outside a turn, and for the AI market itself, reads are unchanged', async () => {
  expect(await getAutoSendRate('PH')).toBe(1);
  expect(await runWithConfigMarket('PH', 'PH', () => getAutoSendRate('PH'))).toBe(1);
  expect(await runWithConfigMarket(null, 'PH', () => getConfig('PH', 'business_description'))).toBe('RRFX, a futures and forex brokerage');
});

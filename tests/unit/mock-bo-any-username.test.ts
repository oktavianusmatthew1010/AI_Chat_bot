import { beforeEach, expect, test, vi } from 'vitest';

// Staging: BO_MOCK_ANY_USERNAME lets testers use any username so the deposit /
// withdrawal ticket flows run (owner 2026-10-13). Off by default.
const flags = { BO_MOCK_ANY_USERNAME: false, NODE_ENV: 'production' };
vi.mock('../../src/config/env.js', () => ({ env: () => flags }));

const { MockBoAdapter } = await import('../../src/adapters/bo/mock.js');
const { matchDeposit, isPendingDeposit } = await import('../../src/pipeline/stages/deposit-check.js');
const { classifyWithdrawal } = await import('../../src/pipeline/stages/withdrawal-check.js');

beforeEach(() => { flags.BO_MOCK_ANY_USERNAME = false; });

test('flag off: an unknown username is not found (default, prod/tests)', async () => {
  expect(await new MockBoAdapter().getMember({ username: 'ferrari' })).toEqual({ supported: false, reason: 'member not found' });
});

test('flag on: any username is a member with a PROCESSING deposit of the receipt amount', async () => {
  flags.BO_MOCK_ANY_USERNAME = true;
  const bo = new MockBoAdapter();
  const m = await bo.getMember({ username: 'ferrari' });
  expect(m.supported).toBe(true);
  if (!m.supported) return;
  expect(m.data.username).toBe('ferrari');
  const d = await bo.getRecentDeposits(m.data.id);
  expect(d.supported).toBe(true);
  if (!d.supported) return;
  const hit = matchDeposit(d.data, 200);
  expect(hit && isPendingDeposit(hit.d.status)).toBe(true);
  expect(matchDeposit(d.data, 437)).toBeNull(); // odd amount → no request → QR → ticket
});

test('flag on: any username has a PENDING withdrawal (→ WD DELAY ticket)', async () => {
  flags.BO_MOCK_ANY_USERNAME = true;
  const bo = new MockBoAdapter();
  const m = await bo.getMember({ username: 'cairn' });
  if (!m.supported) throw new Error('expected member');
  const w = await bo.getRecentWithdrawals(m.data.id);
  if (!w.supported) throw new Error('expected withdrawals');
  expect(classifyWithdrawal(w.data).outcome).toBe('delay');
});

test('flag on: fixtures unchanged, and "notfound…" stays not found', async () => {
  flags.BO_MOCK_ANY_USERNAME = true;
  const bo = new MockBoAdapter();
  const m = await bo.getMember({ username: 'depok01' });
  expect(m.supported && m.data.id).toBe('M205');
  expect((await bo.getMember({ username: 'notfound123' })).supported).toBe(false);
});

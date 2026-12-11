import { describe, it, expect } from 'vitest';
import { fundsStillNotReceived, mwdAskHistoryReply, mwdHistoryHandoffReply } from '../../src/pipeline/stages/withdrawal-check.js';

// #79308 (LUCKON): after the Missing WD receipt, "still not received" asks for
// the e-wallet transaction history — never a deposit receipt.
describe('fundsStillNotReceived', () => {
  it.each([
    'wla paring akong na tanggap na pondo',
    'wla paring tumatimg na pondo',
    'wala pa rin pong pumapasok',
    'hindi ko pa natatanggap',
    'wla naman pasok sa gcash ko',
    "I still haven't received it",
    'not received yet',
    'no funds came in',
  ])('%s → true', (t) => expect(fundsStillNotReceived(t)).toBe(true));

  it.each([
    'natanggap ko na po, salamat',
    'received na po',
    'ok po',
    'no',
    'paano mag deposit',
    '',
  ])('%s → false', (t) => expect(fundsStillNotReceived(t)).toBe(false));
});

describe('mwdAskHistoryReply', () => {
  it('asks for the transaction history, not a deposit receipt', () => {
    for (const lang of ['tl', 'en']) {
      const r = mwdAskHistoryReply(lang, 2000);
      expect(r).toMatch(/transaction history/);
      expect(r).toContain('₱2,000');
      expect(r).not.toMatch(/deposit|resibo/i);
    }
  });
  it('leaves the amount out when unknown', () => {
    expect(mwdAskHistoryReply('en', null)).not.toMatch(/₱/);
  });
});

describe('mwdHistoryHandoffReply', () => {
  it('thanks for the history when an image came', () => {
    expect(mwdHistoryHandoffReply('tl', true)).toMatch(/transaction history/);
    expect(mwdHistoryHandoffReply('en', false)).toMatch(/teammate/);
  });
});

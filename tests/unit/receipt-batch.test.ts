import { describe, it, expect } from 'vitest';
import { sameReceipt, multiReceiptQuestion, multiReceiptSummary } from '../../src/pipeline/stages/deposit-check.js';

describe('multi-receipt batch (#48590)', () => {
  it('same ref + same amount is the same receipt', () => {
    expect(sameReceipt({ transactionRef: '7001 223 445566', amount: '300' }, { transactionRef: '7001223445566', amount: '300' })).toBe(true);
  });
  it('different amounts are different receipts even when the ref matches', () => {
    expect(sameReceipt({ transactionRef: '9012', amount: '300' }, { transactionRef: '9012', amount: '500' })).toBe(false);
  });
  it('different refs are different receipts', () => {
    expect(sameReceipt({ transactionRef: 'A1', amount: '300' }, { transactionRef: 'B2', amount: '300' })).toBe(false);
  });
  it('no refs: same amount is the same receipt', () => {
    expect(sameReceipt({ amount: '300' }, { amount: '300' })).toBe(true);
  });
  it('question lists every receipt and asks YES/NO', () => {
    const q = multiReceiptQuestion('en', [{ transactionRef: 'A1', amount: '300' }, { transactionRef: 'B2', amount: '500' }]);
    expect(q).toMatch(/2 different deposit receipts/);
    expect(q).toMatch(/₱300\.00/);
    expect(q).toMatch(/₱500\.00/);
    expect(q).toMatch(/one by one/);
  });
  it('summary has one line per receipt with its ticket', () => {
    const s = multiReceiptSummary('en', [
      { receipt: { transactionRef: 'A1', amount: '300' }, out: { kind: 'pending', ref: 'TK1' } },
      { receipt: { transactionRef: 'B2', amount: '500' }, out: { kind: 'approved' } },
    ]);
    expect(s).toMatch(/1\. ₱300\.00.*TK1/);
    expect(s).toMatch(/2\. ₱500\.00.*credited/);
  });
});

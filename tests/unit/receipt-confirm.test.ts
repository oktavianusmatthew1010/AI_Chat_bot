import { expect, test } from 'vitest';
import { isAffirmativeReply, isNegativeReply } from '../../src/pipeline/stages/detect.js';

// extractReceiptDetails (src/pipeline/stages/receipt.ts) is covered end-to-end
// by tests/e2e/receipt-confirm.test.ts instead — it calls recordLlmCall, which
// writes a row keyed on a real conversation_id (FK-enforced), so it needs the
// same DB-backed fixture setup every other classify()-based stage's coverage
// uses, not a standalone unit test.

test('isAffirmativeReply/isNegativeReply read a short yes/no answer, EN + Taglish', () => {
  for (const c of ['yes', 'Yes!', 'correct', 'tama', 'oo', 'opo', 'yes correct']) {
    expect(isAffirmativeReply(c), c).toBe(true);
    expect(isNegativeReply(c), c).toBe(false);
  }
  for (const c of ['no', 'wrong', 'mali', 'hindi', 'no wrong', 'no that is wrong']) {
    expect(isNegativeReply(c), c).toBe(true);
    expect(isAffirmativeReply(c), c).toBe(false);
  }
  // Neither: a real question, a full sentence, or an unrelated message must
  // not be misread as a short yes/no answer (same "≤4 words after stripping
  // filler, ALL remaining words in the set" discipline as the existing
  // isOnlyAffirmation).
  for (const c of ['what is the minimum deposit?', 'thanks', 'the amount should be 600 not 500']) {
    expect(isAffirmativeReply(c), c).toBe(false);
    expect(isNegativeReply(c), c).toBe(false);
  }
});

test('receiptAmountText never doubles the currency ("PHP ₱200.00")', async () => {
  const { receiptAmountText: f } = await import('../../src/pipeline/index.js');
  expect(f({ amount: '₱200.00', currency: 'PHP' })).toBe('₱200.00');
  expect(f({ amount: '200.00', currency: 'PHP' })).toBe('PHP 200.00');
  expect(f({ amount: '-2,000.00', currency: 'PHP' })).toBe('PHP -2,000.00');
  expect(f({ amount: '2,000.00' })).toBe('2,000.00');
});

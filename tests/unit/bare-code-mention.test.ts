import { expect, test } from 'vitest';
import { isBareCodeMention } from '../../src/pipeline/index.js';

// Regression for an owner report: "code" alone is heavily overloaded in this
// domain (promo/redeem code, referral code, bonus code, verification/OTP
// code) and, as the FIRST message of a chat, had no clarification mechanism
// at all — contextualizeQuery explicitly skips itself with no history.
test('a bare "code" mention, with common filler stripped, is recognized', () => {
  for (const t of ['code', 'code?', 'code po', 'ano yung code', 'may code po ba', 'CODE', '  code  ']) {
    expect(isBareCodeMention(t), t).toBe(true);
  }
});

test('a message that names something more than just "code" is not treated as bare', () => {
  for (const t of ['redeem code', 'where i can find the redeem code?', 'secret code', 'my code is not working', '']) {
    expect(isBareCodeMention(t), t).toBe(false);
  }
});

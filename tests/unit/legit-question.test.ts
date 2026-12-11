import { expect, test } from 'vitest';
import { asksIfLegit } from '../../src/pipeline/stages/gate.js';

// 2026-09-26: "re you scam" got the generic complaint probe instead of the
// owner-approved ABOUT WEBSITE — LEGIT answer.
test.each([
  're you scam', 'are you scam', 'are you scammer?', 'r u scam', 'u scam', 'you are scammer',
  'is your site legit?', 'Is this game legit?', 'is this app safe', 'are you legit',
  'legit ba kayo?', 'legit ba', 'scam ba kayo', 'scam?', 'lehitimo ba kayo',
  // 2026-09-26 owner decision (§10 #16): licence questions get the same answer.
  'is fully licensed', 'is fully licensed?', 'are you licensed?', 'is your site licensed',
  'licensed ba kayo?', 'do you have a license?', 'what license do you have', 'lisensyado ba kayo?',
  'may lisensya ba kayo',
])('"%s" is a legitimacy question', (t) => {
  expect(asksIfLegit(t)).toBe(true);
});

// Known false-positive shapes: game-fairness complaints (RTP answer), promo
// "free credit … scam" (its own Codary answer), long vents (their own fixes).
test.each([
  'this game is rigged', 'i got free credit sms is it scam', 'is the bonus legit',
  "Your app is trash. I already lose a lot here. You're just a scam.",
  'scam site, i lost 5000 pesos today and i want refund now', 'how to deposit', 'i lose',
  "can i use my driver's license for verification", 'my license is expired',
])('"%s" is not', (t) => {
  expect(asksIfLegit(t)).toBe(false);
});

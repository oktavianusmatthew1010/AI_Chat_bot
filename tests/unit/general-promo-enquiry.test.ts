import { expect, test } from 'vitest';
import { isGeneralPromoEnquiry } from '../../src/pipeline/stages/gate.js';

// Confirmed live 2026-09-17: "you have welcome bonus" got a one-line non-answer
// ("Our site offers easy-to-claim promotions with exciting rewards!" — no
// list) instead of Codary's full promo list. SPECIFIC_PROMO treated "welcome"
// as naming a real scenario to route to, so this general enquiry check
// returned false and the message fell through past the deterministic promo
// list to a stale owner correction ("fix: what bonus u have") whose body had
// been truncated down to just the list's opening sentence. The KB has no
// dedicated welcome-bonus content at all — "welcome" is not a scenario name
// here, so a welcome-bonus question IS a general enquiry and must get the
// full list (which doubles as "we don't have a dedicated one, here's what we
// do offer").
test('a welcome-bonus question is a general promo enquiry (no dedicated welcome scenario exists)', () => {
  expect(isGeneralPromoEnquiry('you have welcome bonus')).toBe(true);
  expect(isGeneralPromoEnquiry('got welcome bonus')).toBe(true);
  expect(isGeneralPromoEnquiry('do you have a welcome bonus?')).toBe(true);
});

// A question naming an ACTUAL scenario still routes to that scenario, not the
// list — unchanged by the welcome fix above.
test('a question naming a real promo scenario is not a general enquiry', () => {
  expect(isGeneralPromoEnquiry('what is the cashback promotion?')).toBe(false);
  expect(isGeneralPromoEnquiry('how to claim daily free')).toBe(false);
  expect(isGeneralPromoEnquiry('do you have a first deposit bonus?')).toBe(false);
});

test('a bare "what bonus do you have" is a general enquiry', () => {
  expect(isGeneralPromoEnquiry('what bonus u have')).toBe(true);
  expect(isGeneralPromoEnquiry('anong promo meron kayo?')).toBe(true);
});

import { expect, test } from 'vitest';
import { fixTriggerEligible, isVagueClarifyReply, isDanglingOffer } from '../../src/pipeline/stages/gate.js';

// Regression for the 2026-08-27 incident: a "fix:" correction trained on the
// bare domain "winmayav1.com" (a guard against confirming a lookalike/old
// domain) was hijacking any generic "what's your website" question, because
// the owner-training ladder in pipeline/index.ts only gated on embedding
// score, not on whether the customer actually named that domain.
test('a bare-domain fix trigger only stays eligible when the customer names that domain', () => {
  expect(fixTriggerEligible('winmayav1.com', 'hi what is your website link')).toBe(false);
  expect(fixTriggerEligible('winmayav1.com', 'what is your website?')).toBe(false);
  expect(fixTriggerEligible('winmayav1.com', 'is winmayav1.com your real site?')).toBe(true);
  expect(fixTriggerEligible('winmayav1.com', 'WINMAYAV1.COM keeps asking for my password')).toBe(true);
});

test('a normal (non-domain) fix trigger heading is unaffected', () => {
  expect(fixTriggerEligible('What is the WINMAYA website?', 'hi what is your website link')).toBe(true);
  expect(fixTriggerEligible('i keep losing', 'why do i keep losing')).toBe(true);
  expect(fixTriggerEligible(null, 'anything')).toBe(true);
  expect(fixTriggerEligible(undefined, 'anything')).toBe(true);
});

// Regression for 2026-09-15: a correction trained on "What is the minimum
// withdrawal amount?" was hijacking "What is the minimum deposit amount?"
// (and vice versa) because the two questions share the same scaffolding and
// embed close enough to pass the score-gap check. Deposit and withdrawal are
// opposite actions, not a specificity difference, so a trigger naming one
// must not fire for a message naming only the other.
test('a deposit-trained (or withdrawal-trained) fix does not answer the opposite question', () => {
  expect(fixTriggerEligible('What is the minimum withdrawal amount?', 'What is the minimum deposit amount?')).toBe(false);
  expect(fixTriggerEligible('What is the minimum deposit amount?', 'What is the minimum withdrawal amount?')).toBe(false);
  // Still eligible for its own question, and for a message that mentions both.
  expect(fixTriggerEligible('What is the minimum withdrawal amount?', 'what is the minimum withdrawal amount?')).toBe(true);
  expect(fixTriggerEligible('What is the minimum deposit amount?', 'can I deposit and then withdraw the same day?')).toBe(true);
});

// Regression for 2026-09-16: a correction trained to answer "What is the
// Daily Free promotion?" was hijacking "how to get daily free" because both
// embed close enough on the same topic to pass OWNER_FIX_MAX_GAP — even
// though Codary itself splits the definition and the how-to steps into
// separate sections, and only the how-to section owns the scenario's
// screenshot.
test('a "what is X"-trained fix does not answer a "how to X" question, and vice versa', () => {
  expect(fixTriggerEligible('What is the Daily Free promotion?', 'how to get daily free')).toBe(false);
  expect(fixTriggerEligible('How to claim daily free?', 'what is daily free')).toBe(false);
  // Still eligible for its own question, and for a message that asks both.
  expect(fixTriggerEligible('What is the Daily Free promotion?', 'what is the daily free promotion?')).toBe(true);
  expect(fixTriggerEligible('What is the Daily Free promotion?', 'what is daily free and how do I claim it?')).toBe(true);
  // "where to claim" is the same procedural question as "how to claim"
  // (confirmed live 2026-09-17: it slipped past this split).
  expect(fixTriggerEligible('What is the Daily Free promotion?', 'where to claim daily free reward')).toBe(false);
  expect(fixTriggerEligible('What is the Daily Free promotion?', 'saan i-claim ang daily free?')).toBe(false);
  // Naming the act of claiming is procedural even without a how/where word.
  expect(fixTriggerEligible('What is the Daily Free promotion?', 'daily free claim')).toBe(false);
  expect(fixTriggerEligible('What is the Daily Free promotion?', 'steps to claim daily free')).toBe(false);
});

// Confirmed live 2026-09-17: the one-line eligibility correction "daily free
// is no need deposit?" won "how to get daily free" and "daily free claim"
// under training-always-wins, hiding Codary's HOW TO CLAIM DAILY FREE steps.
test('an eligibility/requirement-trained fix does not answer a "how to claim / get X" question', () => {
  expect(fixTriggerEligible('daily free is no need deposit?', 'how to get daily free')).toBe(false);
  expect(fixTriggerEligible('daily free is no need deposit?', 'daily free claim')).toBe(false);
  expect(fixTriggerEligible('daily free is no need deposit?', 'where to claim daily free reward')).toBe(false);
  expect(fixTriggerEligible('free balls need to deposit?', 'how do I get free balls?')).toBe(false);
  expect(fixTriggerEligible('daily free is no need deposit?', 'paano makuha ang daily free?')).toBe(false);
  // Still eligible for its own kind of question, including when the customer
  // asks about the requirement while also mentioning claiming.
  expect(fixTriggerEligible('daily free is no need deposit?', 'daily free no need deposit?')).toBe(true);
  expect(fixTriggerEligible('daily free is no need deposit?', 'can I claim daily free without deposit?')).toBe(true);
  expect(fixTriggerEligible('daily free is no need deposit?', 'is daily free really free?')).toBe(true);
  // A correction that merely mentions deposit as a method is not an
  // eligibility question and stays untouched.
  expect(fixTriggerEligible('Can I deposit using a payment method other than GCash or PayMaya?', 'how to deposit using bank transfer')).toBe(true);
});

// Regression for the follow-up request 2026-08-27: when an owner correction is
// just a vague, open-ended punt (no real options offered), Codary's own
// confident answer should win instead of bouncing the customer with nothing.
test('a vague open-ended punt is detected, a specific clarifying question is not', () => {
  expect(isVagueClarifyReply('To help you better, could you please explain more clearly how can we help you regarding our site?')).toBe(true);
  expect(isVagueClarifyReply('Sorry, I did not quite understand — could you clarify?')).toBe(true);
  expect(isVagueClarifyReply('Paki-linaw po ang inyong tanong.')).toBe(true);

  // Specific, option-offering clarifying questions must NOT be flagged — those
  // are real gates (isClarifyingQuestion), not empty punts.
  expect(isVagueClarifyReply('Which payment method would you like to use, GCash or Maya?')).toBe(false);
  expect(isVagueClarifyReply('Sure, you may use the link below to access our website.\n\nLink: https://www.winmayav3.net/')).toBe(false);
  expect(isVagueClarifyReply(null)).toBe(false);
});

// Confirmed live 2026-09-05: DANGLING_OFFER_RE was English-only, so a Tagalog
// owner-fix ending in the identical dangling-offer shape as its English
// siblings ("...Gusto mo bang malaman pa ang mga detalye tungkol sa
// Slothack?") was never caught, even though isVagueClarifyReply already
// covers Tagalog. Mirrors the English case in fix-trigger-eligible tests above.
test('a Tagalog dangling closing offer is detected like its English equivalent', () => {
  expect(isDanglingOffer('Would you like me to share more details about Slothack?')).toBe(true);
  expect(isDanglingOffer('Gusto mo bang malaman pa ang mga detalye tungkol sa Slothack?')).toBe(true);
  expect(isDanglingOffer('Gusto niyo po bang malaman pa ang tungkol dito?')).toBe(true);
  expect(isDanglingOffer('Narito po ang mga hakbang para mag-deposit gamit ang GCash.')).toBe(false);
  expect(isDanglingOffer(null)).toBe(false);
});

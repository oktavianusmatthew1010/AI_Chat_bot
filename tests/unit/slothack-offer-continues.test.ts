import { expect, test } from 'vitest';
import { customerMentionsSlothack, slothackOfferContinues } from '../../src/pipeline/stages/gate.js';

// Live incident 2026-09-13: a customer asked "any other way to win", the bot
// offered "I can share more details about Slothack", and the customer replied
// "ok" then "yes" then "yes" again — each turn just repeated the same offer
// instead of answering it. Root cause: pipeline/index.ts strips any Slothack-
// heading retrieval hit unless customerMentionsSlothack(englishText) is true,
// and a bare "ok"/"yes" never says the word, so the actual detail content kept
// getting filtered out from under a conversation that had already established
// the topic. slothackOfferContinues is the fix — it treats a bare
// continuation of a bot message that already raised Slothack as still being
// "about" Slothack.
test('a bare continuation of a Slothack offer counts as still being about Slothack', () => {
  const lastBot = 'Yes po — another way is our Slothack feature. If you want, I can share more details about Slothack po 🙂';
  expect(slothackOfferContinues(true, lastBot)).toBe(true);
});

test('a bare continuation of an UNRELATED bot message does not', () => {
  const lastBot = 'You can deposit via GCash by opening the app and scanning our QR code.';
  expect(slothackOfferContinues(true, lastBot)).toBe(false);
});

test('a non-continuation message does not, even if the last bot message mentioned Slothack', () => {
  // e.g. the customer changed the subject instead of replying to the offer —
  // bareContinuation=false means the caller already decided this message
  // names its own topic, so it must not be dragged back onto Slothack.
  const lastBot = 'I can share more details about Slothack if you want.';
  expect(slothackOfferContinues(false, lastBot)).toBe(false);
});

test('customerMentionsSlothack still catches an explicit mention on its own', () => {
  expect(customerMentionsSlothack('what is slothack')).toBe(true);
  expect(customerMentionsSlothack('tell me about slot hack')).toBe(true);
  expect(customerMentionsSlothack('ok')).toBe(false);
});

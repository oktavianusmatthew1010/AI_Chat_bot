import { expect, test } from 'vitest';
import { headingMentionedInText, hasOnTopicSibling } from '../../src/pipeline/index.js';

// Regression for 2026-09-15 (L-081): headingMentionedInText used
// words.some(...) instead of words.every(...), so a heading with a GENERIC
// distinctive word (shared with the customer's actual question) alongside a
// SPECIFIC one ("DEPOSIT GENERAL — HOW TO DEPOSIT PAYMAYA") only needed the
// generic word ("deposit") to satisfy the check — letting the PayMaya
// how-to screenshot attach to a plain "what is the minimum deposit amount?"
// question that never named PayMaya at all.
test('a multi-word heading requires ALL its distinctive words, not just one', () => {
  expect(headingMentionedInText('DEPOSIT GENERAL — HOW TO DEPOSIT PAYMAYA — TAG', 'what is the minimum deposit amount?')).toBe(false);
  expect(headingMentionedInText('DEPOSIT GENERAL — HOW TO DEPOSIT PAYMAYA — TAG', 'how do I deposit using paymaya?')).toBe(true);
  expect(headingMentionedInText('DEPOSIT GENERAL — HOW TO DEPOSIT GCASH — ENG', 'what is the minimum deposit for gcash?')).toBe(true);
});

// The original case this function was built for (L-061) has a single-word
// heading, where .some() and .every() agree — must keep working unchanged.
test('a single-word heading is unaffected (the original SlotHack case)', () => {
  expect(headingMentionedInText('What is SLOTHACK?', 'any other game?')).toBe(false);
  expect(headingMentionedInText('What is SLOTHACK?', 'what is slothack')).toBe(true);
});

test('a heading with no distinctive words never blocks (nothing to check against)', () => {
  expect(headingMentionedInText('How To', 'anything at all')).toBe(true);
  expect(headingMentionedInText(null, 'anything')).toBe(true);
});

// Regression for 2026-09-16: "What is the Cashback promotion?" and "What is
// the Free Spin promotion?" both independently matched their own "WHAT IS X"
// chunk AND its "HOW TO CLAIM X" sibling (same source_file) in the retrieval
// pool — proof the whole Codary page was on-topic — yet headingMentionedInText
// alone still stripped the sibling's screenshot because the customer's own
// phrasing never said "claim"/"bonus". hasOnTopicSibling lets a same-page
// sibling through even when the literal-word check would otherwise veto it.
test('a media candidate whose page has another hit in the pool is treated as on-topic', () => {
  const hits = [
    { source_file: 'codary:what-is-cashback' },
    { source_file: 'codary:what-is-cashback' },
  ];
  expect(hasOnTopicSibling(hits, 'codary:what-is-cashback')).toBe(true);
});

test('a media candidate whose page has NO other corroborating hit is not treated as on-topic', () => {
  // The original L-061 shape: SlotHack's own chunk only appears ONCE (as the
  // media candidate itself), name-dropped in an otherwise unrelated correction.
  const hits = [
    { source_file: 'fix: aside from slothack, you may also try daily free' },
    { source_file: 'codary:what-is-slothack' },
  ];
  expect(hasOnTopicSibling(hits, 'codary:what-is-slothack')).toBe(false);
  expect(hasOnTopicSibling(hits, null)).toBe(false);
  expect(hasOnTopicSibling(hits, undefined)).toBe(false);
});

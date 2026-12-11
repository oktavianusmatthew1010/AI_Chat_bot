import { expect, test } from 'vitest';
import { detectClosing, parseRating } from '../../src/pipeline/stages/csat.js';

test('detectClosing fires on wrap-up, not on mid-chat content', () => {
  for (const c of ['thank you po', 'salamat po', 'ok thanks bye', "that's all po", 'wala na po tanong', 'goodbye']) {
    expect(detectClosing(c, c), c).toBe(true);
  }
  for (const c of ['thanks for the bonus, how do I claim it on the cashier page exactly?', 'how do I deposit', 'what is secret code']) {
    expect(detectClosing(c, c), c).toBe(false);
  }
});

test('parseRating reads a clear 1–5 + optional comment, ignores stray digits', () => {
  expect(parseRating('5')).toEqual({ score: 5, comment: null });
  expect(parseRating('5 stars')).toEqual({ score: 5, comment: null });
  expect(parseRating('⭐⭐⭐⭐')).toEqual({ score: 4, comment: null });
  expect(parseRating('rate 5 — great service')).toMatchObject({ score: 5 });
  expect(parseRating('5 great service')).toMatchObject({ score: 5, comment: 'great service' });
  // a normal question with a stray digit is NOT a rating
  expect(parseRating('how do I make 1 deposit on the cashier page using gcash please')).toBeNull();
  expect(parseRating('thanks')).toBeNull();
});

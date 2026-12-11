import { expect, test } from 'vitest';
import { asksHowToWin, winFollowUpContinues } from '../../src/pipeline/stages/gate.js';

// Live incident 2026-09-14: "how to get daily bonus" (answered correctly) →
// "how about if i keeping lose" (answered with genuine empathy, no "win"
// wording) → "so how" got the Daily Bonus promo AGAIN instead of the honest
// win-rate/RTP explanation. Root cause: pipeline/index.ts only rescued the
// RTP content when asksHowToWin(englishText) matched the literal current
// message ("how can I win", "chance of winning", etc.) — a bare continuation
// like "so how" carries the same intent but never says "win", so the rescue
// never fired and plain vector ranking fell back on an unrelated template.
// winFollowUpContinues is the fix — same shape as slothackOfferContinues —
// treating a bare continuation of a losing/frustration reassurance reply as
// still being a "how do I win" question.
test('a bare continuation of a losing-streak reassurance counts as asking how to win', () => {
  const lastBot = 'I fully understand that losing in a game can be a very disappointing experience. '
    + 'I sincerely hope that you will remain encouraged and continue to enjoy every moment of your play.';
  expect(winFollowUpContinues(true, lastBot)).toBe(true);
});

test('a bare continuation of an UNRELATED bot message does not', () => {
  const lastBot = 'Daily Free is one of our exciting promotions where you can enjoy a free bonus of up to PHP 888 every day.';
  expect(winFollowUpContinues(true, lastBot)).toBe(false);
});

test('a non-continuation message does not, even if the last bot message was about losing', () => {
  const lastBot = 'I understand losing can be disappointing — I hope you stay encouraged.';
  expect(winFollowUpContinues(false, lastBot)).toBe(false);
});

test('asksHowToWin still catches an explicit "how can I win" on its own', () => {
  expect(asksHowToWin('how can you help me to win')).toBe(true);
  expect(asksHowToWin('so how')).toBe(false);
});

// Regression for an owner report: pure sarcasm/frustration about losing —
// with NO "win"/"rate"/"RTP" wording at all — had no intent bucket and no
// keyword to match on, so it never reached the honest RTP/luck rescue.
// Widened HOW_TO_WIN_RE to also catch these live-reported phrasings.
test('bare sarcasm/frustration about losing, with no "win"/"RTP" wording, also counts', () => {
  for (const t of [
    'this site is rigged',
    'parang scam itong site na ito',
    'sobrang lugi ko na naman',
    'wala talaga akong mapanalunan dito',
    'wala akong mapanalunan',
  ]) {
    expect(asksHowToWin(t), t).toBe(true);
  }
});

test('an unrelated message mentioning a similar word in a different sense does not falsely match', () => {
  expect(asksHowToWin('what time does the site open')).toBe(false);
  expect(asksHowToWin('how do I deposit using GCash')).toBe(false);
});

// Live incident 2026-09-22 (conversation 10054): "daily free" sent right
// after a loss-complaint reply ("...set a budget...") was hijacked into the
// RTP disclaimer instead of its own answer, purely because it's ≤15 chars —
// bareContinuation can't tell a contentless continuation ("so how") apart
// from a complete, self-contained promo name. The third (customerMsg) param
// fixes this without weakening the original 2026-09-14 "so how" rescue,
// since "so how" doesn't name a specific promo.
test('a short message that NAMES A SPECIFIC PROMO does not get hijacked, even after a loss-toned reply', () => {
  const lastBot = 'I understand losing can be frustrating — please remember to set a budget and take breaks.';
  expect(winFollowUpContinues(true, lastBot, 'daily free')).toBe(false);
  expect(winFollowUpContinues(true, lastBot, 'secret code')).toBe(false);
});

test('a genuine contentless continuation still rescues correctly even with the new param', () => {
  const lastBot = 'I fully understand that losing in a game can be a very disappointing experience.';
  expect(winFollowUpContinues(true, lastBot, 'so how')).toBe(true);
  expect(winFollowUpContinues(true, lastBot)).toBe(true); // omitted param stays backward compatible
});

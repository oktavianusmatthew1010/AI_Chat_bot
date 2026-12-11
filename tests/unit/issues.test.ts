import { expect, test } from 'vitest';
import { looksMultiIssue, isTrivialFiller, prioritizeIssues, type DetectedIssue, type PendingIssue } from '../../src/pipeline/stages/issues.js';

test('looksMultiIssue: rejects short/single-question text', () => {
  expect(looksMultiIssue('how do I deposit?')).toBe(false);
  expect(looksMultiIssue('hi')).toBe(false);
});

test('looksMultiIssue: detects two question marks', () => {
  expect(looksMultiIssue('How do I deposit? Also, what is the minimum withdrawal?')).toBe(true);
});

test('looksMultiIssue: detects a numbered list', () => {
  expect(looksMultiIssue('I have two questions:\n1) how do I deposit\n2) how do I withdraw')).toBe(true);
});

test('looksMultiIssue: detects a connector phrase on a long enough message', () => {
  expect(looksMultiIssue('My deposit is not showing up, also how do I claim the welcome bonus')).toBe(true);
  expect(looksMultiIssue('also hi')).toBe(false); // too short despite connector
});

test('isTrivialFiller: matches bare acknowledgements only', () => {
  expect(isTrivialFiller('thanks!')).toBe(true);
  expect(isTrivialFiller('salamat po')).toBe(false); // has trailing "po" not in the pattern — real msgs use word boundaries elsewhere
  expect(isTrivialFiller('ok')).toBe(true);
  expect(isTrivialFiller('how do I deposit?')).toBe(false);
  expect(isTrivialFiller('also, what is the minimum deposit?')).toBe(false);
});

test('prioritizeIssues: account-specific wins over general, regardless of mention order', () => {
  const current: DetectedIssue[] = [
    { text: 'how do I claim the bonus', accountSpecific: false },
    { text: 'my deposit is not showing', accountSpecific: true },
  ];
  const { ordered, droppedCount } = prioritizeIssues(current, [], 1000);
  expect(droppedCount).toBe(0);
  expect(ordered[0]!.text).toBe('my deposit is not showing');
  expect(ordered[1]!.text).toBe('how do I claim the bonus');
});

test('prioritizeIssues: preserves mention order among equal-priority issues', () => {
  const current: DetectedIssue[] = [
    { text: 'first question', accountSpecific: false },
    { text: 'second question', accountSpecific: false },
  ];
  const { ordered } = prioritizeIssues(current, [], 1000);
  expect(ordered.map((o) => o.text)).toEqual(['first question', 'second question']);
});

test('prioritizeIssues: an old pending issue outranks a brand-new one of equal priority', () => {
  const pending: PendingIssue[] = [{ id: 'p1', text: 'old pending question', accountSpecific: false, createdAt: 100 }];
  const current: DetectedIssue[] = [{ text: 'brand new question', accountSpecific: false }];
  const { ordered } = prioritizeIssues(current, pending, 2000);
  expect(ordered[0]!.text).toBe('old pending question');
  expect(ordered[1]!.text).toBe('brand new question');
});

test('prioritizeIssues: caps at MAX_OPEN_ISSUES and reports the drop count', () => {
  const current: DetectedIssue[] = Array.from({ length: 6 }, (_, i) => ({ text: `q${i}`, accountSpecific: false }));
  const { ordered, droppedCount } = prioritizeIssues(current, [], 1000);
  expect(ordered.length).toBe(4);
  expect(droppedCount).toBe(2);
});

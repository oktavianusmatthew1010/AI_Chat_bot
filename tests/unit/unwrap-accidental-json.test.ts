import { expect, test } from 'vitest';
import { unwrapAccidentalJson } from '../../src/pipeline/index.js';

// Regression for a live report: a prose-only llm().generate() call (used by
// renderInLang and askForDetails, neither of which JSON.parse their result)
// spontaneously wrapped its output in a single-key JSON object even though
// nothing asked for that shape, and it leaked straight to the customer:
// {"question":"Could you please confirm the email address linked to the
// account you want to delete?"} and {"translation":"Hi po! Aling exact
// promotion..."} were both sent verbatim, live.
test('a single-key JSON wrapper is unwrapped to its string value', () => {
  expect(unwrapAccidentalJson('{"question":"Which promo do you mean?"}')).toBe('Which promo do you mean?');
  expect(unwrapAccidentalJson('{"translation":"Hi po! Salamat sa pasensya."}')).toBe('Hi po! Salamat sa pasensya.');
  expect(unwrapAccidentalJson('  {"reply":"padded"}  ')).toBe('padded');
});

test('plain prose (the common case) passes through unchanged', () => {
  const prose = 'Hi! Which promo do you mean — Cashback or Daily Free?';
  expect(unwrapAccidentalJson(prose)).toBe(prose);
});

test('a real multi-field JSON reply object (grounded generate() output) is left alone', () => {
  // These callers DO parse their own result — this helper must never touch
  // a legitimate structured payload it wasn't meant for.
  const structured = '{"reply":"Here you go","confidence":0.9,"grounded":true}';
  expect(unwrapAccidentalJson(structured)).toBe(structured);
});

test('malformed / non-object text is left alone rather than throwing', () => {
  expect(unwrapAccidentalJson('{not valid json')).toBe('{not valid json');
  expect(unwrapAccidentalJson('{"a":["array","value"]}')).toBe('{"a":["array","value"]}');
  expect(unwrapAccidentalJson('')).toBe('');
});

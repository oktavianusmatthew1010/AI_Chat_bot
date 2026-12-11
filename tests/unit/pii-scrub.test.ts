import { expect, test } from 'vitest';
import { scrubDeterministic, hasResidualPii } from '../../src/ingest/pii-scrub.js';

test('redacts PH phone, email, amount, ref', () => {
  const input = 'Contact me at juan@example.com or 09171234567, deposited PHP 1,500 ref FA240808XY.';
  const { text } = scrubDeterministic(input);
  expect(text).toContain('<EMAIL>');
  expect(text).toContain('<PHONE>');
  expect(text).toContain('<AMOUNT>');
  expect(text).toContain('<REF>');
  expect(hasResidualPii(text)).toBe(false);
});

test('+63 phone form is redacted', () => {
  const { text } = scrubDeterministic('my number is +639281112233');
  expect(text).toContain('<PHONE>');
  expect(hasResidualPii(text)).toBe(false);
});

test('clean text is unchanged and has no residual PII', () => {
  const input = 'How do I deposit using GCash?';
  const { text } = scrubDeterministic(input);
  expect(text).toBe(input);
  expect(hasResidualPii(text)).toBe(false);
});

import { expect, test, afterAll } from 'vitest';
import { contextualizeQuery } from '../../src/pipeline/stages/contextualize.js';
import { MockProvider } from '../../src/llm/mock.js';
import { _setLlmForTest } from '../../src/llm/index.js';

_setLlmForTest(new MockProvider());
afterAll(() => _setLlmForTest(null));

const PROMO_LIST = [
  'Assistant: Here are our promotions:',
  '1) Daily Free / Daily Login',
  '2) Cashback',
  '3) Refer & Earn',
  '4) Share & Earn',
  '5) Free Credit',
  '6) Secret Code',
  '7) Free Spin',
].join('\n');

test('resolves a numbered follow-up to the named list item', async () => {
  const r = await contextualizeQuery(1, PROMO_LIST, 'i mean what is 6');
  expect(r.standaloneQuery).toBe('Secret Code');
  expect(r.needsClarification).toBe(false);
});

test('resolves a bare ordinal "what is 4" to the 4th item', async () => {
  const r = await contextualizeQuery(1, PROMO_LIST, 'what is 4');
  expect(r.standaloneQuery).toBe('Share & Earn');
});

test('empty history → passes the message through unchanged', async () => {
  const r = await contextualizeQuery(1, '', 'what is 6');
  expect(r.standaloneQuery).toBe('what is 6');
  expect(r.needsClarification).toBe(false);
});

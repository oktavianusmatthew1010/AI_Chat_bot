import { expect, test, afterAll } from 'vitest';
import { checkEvidenceGrounded } from '../../src/pipeline/stages/evidence-check.js';
import { MockProvider } from '../../src/llm/mock.js';
import { _setLlmForTest } from '../../src/llm/index.js';

_setLlmForTest(new MockProvider());
afterAll(() => _setLlmForTest(null));

const HITS = [{ chunk_text: 'The minimum deposit amount is 100 PHP via GCash or Maya.' }];

test('a draft repeating only facts present in the context is grounded', async () => {
  const r = await checkEvidenceGrounded(1, HITS, 'The minimum deposit amount is 100 PHP, you can use GCash or Maya.');
  expect(r.grounded).toBe(true);
});

test('a draft inventing a number absent from the context is not grounded', async () => {
  const r = await checkEvidenceGrounded(1, HITS, 'The minimum deposit amount is actually 500 PHP for new members.');
  expect(r.grounded).toBe(false);
});

test('a short reply with nothing to hallucinate is always grounded', async () => {
  const r = await checkEvidenceGrounded(1, HITS, 'Sure!');
  expect(r.grounded).toBe(true);
});

test('no retrieved hits at all → nothing to check against, grounded by default', async () => {
  const r = await checkEvidenceGrounded(1, [], 'The minimum deposit amount is 500 PHP.');
  expect(r.grounded).toBe(true);
});

import { expect, test, afterAll } from 'vitest';
import { answersTheQuestion } from '../../src/pipeline/stages/answer-check.js';
import { MockProvider } from '../../src/llm/mock.js';
import { _setLlmForTest } from '../../src/llm/index.js';
import type { ClassifyResult } from '../../src/llm/types.js';

const USAGE = { inputTokens: 1, outputTokens: 1, costUsd: 0 };

// A market code with no row in config_overrides — this DB is shared with
// production, so using the real 'PH' market here would pick up whatever the
// owner actually has answer_check_enabled set to right now instead of this
// test's own intent.
const MARKET = 'ZZ_TEST';

class TopicJudgeMock extends MockProvider {
  override async classify<T>(opts: { user: string; schemaName: string }): Promise<ClassifyResult<T>> {
    if (opts.schemaName === 'answer_check') {
      const m = opts.user.match(/DRAFT REPLY:\s*([\s\S]*)$/i);
      const draft = (m?.[1] ?? '').toLowerCase();
      // Deterministic stand-in for the real judge: a withdrawal-shaped draft
      // answering a receipt question is off-topic; anything else passes.
      const offTopic = /customer asked how to get a receipt/i.test(opts.user) && /withdraw/.test(draft);
      const data = { ok: !offTopic, why: offTopic ? 'about withdrawals, not receipts' : 'on topic' };
      return { data: data as unknown as T, usage: USAGE, model: 'mock-fast' };
    }
    return super.classify<T>(opts);
  }
}

_setLlmForTest(new TopicJudgeMock());
afterAll(() => _setLlmForTest(null));

test('an on-topic draft passes', async () => {
  const r = await answersTheQuestion(1, MARKET, 'how do I deposit using GCash?', 'You can deposit via GCash by opening the app and scanning our QR code.');
  expect(r.ok).toBe(true);
});

test('an off-topic draft (withdrawal steps for a receipt question) is rejected', async () => {
  const r = await answersTheQuestion(1, MARKET, 'customer asked how to get a receipt for their gcash transfer', 'To withdraw, go to your wallet and tap Withdraw, then choose your method.');
  expect(r.ok).toBe(false);
});

test('a very short draft is too short to judge and passes automatically', async () => {
  const r = await answersTheQuestion(1, MARKET, 'thanks!', 'Welcome!');
  expect(r.ok).toBe(true);
  expect(r.why).toContain('short');
});

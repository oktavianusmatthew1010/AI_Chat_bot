import { expect, test } from 'vitest';
import { csOffAnswerEligible, type Decision } from '../../src/pipeline/stages/decide.js';

const gate: Decision = { action: 'handoff', reason: 'intent-not-allowlisted', draft: 'x', confidence: 0.9 };
const ok = { grounded: true, hits: 3, accountSpecific: false };

// Owner 2026-12-13: with CS not active, a grounded answer goes out instead of "CS unavailable".
test('an intent-gate handoff of a grounded, non-account reply is eligible', () => {
  expect(csOffAnswerEligible(gate, ok)).toBe(true);
});

test('never for ungrounded, empty-retrieval or account-specific replies', () => {
  expect(csOffAnswerEligible(gate, { ...ok, grounded: false })).toBe(false);
  expect(csOffAnswerEligible(gate, { ...ok, hits: 0 })).toBe(false);
  expect(csOffAnswerEligible(gate, { ...ok, accountSpecific: true })).toBe(false);
});

test('never for other handoff reasons or an auto-send', () => {
  for (const reason of ['low-retrieval', 'low-confidence', 'needs-account-data']) {
    expect(csOffAnswerEligible({ ...gate, reason }, ok)).toBe(false);
  }
  expect(csOffAnswerEligible({ action: 'auto_send', reply: 'x', confidence: 1 }, ok)).toBe(false);
});

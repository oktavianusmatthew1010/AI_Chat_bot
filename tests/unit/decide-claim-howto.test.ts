import { expect, test } from 'vitest';
import { decide } from '../../src/pipeline/stages/decide.js';

const reply = { reply: 'Masuk ke menu AKUN > Pusat Akun > VIP saya.', confidence: 0.9, grounded: true };

// Tally 2026-12-13: "cara klaim BONUS VIP dimana?" was held back as intent-not-allowlisted.
test('a general claim how-to (accountSpecific=false) with a grounded draft auto-sends', () => {
  for (const intent of ['promotion_claim_specific', 'prize_claim_general', 'spin_wheel_pending', 'secret_code_redemption']) {
    expect(decide({ intent, accountSpecific: false, retrievalEmpty: false, reply }).action, intent).toBe('auto_send');
  }
});

test('a missing / not-credited reward (accountSpecific=true) still hands off', () => {
  expect(decide({ intent: 'promotion_claim_specific', accountSpecific: true, retrievalEmpty: false, reply }))
    .toMatchObject({ action: 'handoff', reason: 'needs-account-data' });
});

test('an ungrounded (evidence-gate cleared) or low-confidence claim draft still hands off', () => {
  expect(decide({ intent: 'promotion_claim_specific', accountSpecific: false, retrievalEmpty: false, reply: { ...reply, grounded: false } }).action).toBe('handoff');
  expect(decide({ intent: 'promotion_claim_specific', accountSpecific: false, retrievalEmpty: false, reply: { ...reply, confidence: 0.4 } }).action).toBe('handoff');
});

test('other account intents stay blocked', () => {
  expect(decide({ intent: 'bonus_not_credited', accountSpecific: false, retrievalEmpty: false, reply })).toMatchObject({ reason: 'intent-not-allowlisted' });
});

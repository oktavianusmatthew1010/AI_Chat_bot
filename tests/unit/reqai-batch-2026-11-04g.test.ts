import { describe, it, expect } from 'vitest';
import { bareNothingElse } from '../../src/pipeline/stages/csat.js';
import { bareOtpAsk } from '../../src/pipeline/stages/conversation.js';
import { ambiguousReferralCode, turnoverNotTheReason } from '../../src/pipeline/stages/clarify-first.js';
import { codeDepositConcern } from '../../src/pipeline/stages/secret-code.js';

describe('TKT-0761 / 0692 / 0765 (2026-11-04 batch g)', () => {
  it('0761: "Wala na ako turn over" is not a goodbye; the turnover follow-up is recognised', () => {
    expect(bareNothingElse('Wala na ako turn over')).toBe(false);
    for (const t of ['wala na po', 'Wala na po salamat', 'no more questions']) expect(bareNothingElse(t), t).toBe(true);
    expect(turnoverNotTheReason('Wala na ako turn over')).toBe(true);
    expect(turnoverNotTheReason('ano ang turnover?')).toBe(false);
  });
  it('0692 reopened: a bare "referral code" asks Refer & Earn or Secret Code first', () => {
    expect(ambiguousReferralCode('Bago acc Kasi tapos 50 Ang na cash in ko tapos may referral code ako galing sa kaibigan ko')).toBe(true);
    expect(codeDepositConcern('Bago acc Kasi tapos 50 Ang na cash in ko tapos may referral code ako galing sa kaibigan ko')).toBe(false);
    expect(ambiguousReferralCode('paano kunin ang referral link')).toBe(false);
    expect(codeDepositConcern('bakit hindi ko ma redeem ang secret code kahit nag deposit na ako')).toBe(true);
  });
  it('0765: "pls opt send" is the OTP', () => {
    expect(bareOtpAsk('pls opt send')).toBe(true);
    expect(bareOtpAsk('opt out please')).toBe(false);
  });
});

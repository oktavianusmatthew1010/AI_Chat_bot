// TKT-0623 (owner decision 2026-11-04): sample review — must-review chats + a
// fixed share of the rest; the error rate is estimated per stratum.
import { describe, it, expect } from 'vitest';
import { estimatedErrorRatePct, IN_REVIEW_SQL, MUST_REVIEW_SQL, SAMPLED_SQL, DEFAULT_REVIEW_SAMPLE_PCT } from '../../src/admin/ai-review.js';

describe('estimatedErrorRatePct', () => {
  it('weights each stratum by its size', () => {
    // must: 100 chats, all reviewed, 10 errors → 10; rest: 900 chats, 300 reviewed, 6 errors → 18; (10+18)/1000 = 2.8%
    expect(estimatedErrorRatePct({ mustTotal: 100, mustReviewed: 100, mustErrors: 10, restTotal: 900, restReviewed: 300, restErrors: 6 })).toBe(2.8);
  });
  it('null when nothing is reviewed', () => {
    expect(estimatedErrorRatePct({ mustTotal: 10, mustReviewed: 0, mustErrors: 0, restTotal: 10, restReviewed: 0, restErrors: 0 })).toBeNull();
    expect(estimatedErrorRatePct({ mustTotal: 0, mustReviewed: 0, mustErrors: 0, restTotal: 0, restReviewed: 0, restErrors: 0 })).toBeNull();
  });
  it('100% reviewed = the plain error share', () => {
    expect(estimatedErrorRatePct({ mustTotal: 50, mustReviewed: 50, mustErrors: 5, restTotal: 50, restReviewed: 50, restErrors: 0 })).toBe(5);
  });
});

describe('selection SQL', () => {
  it('must-review covers the guard list', () => {
    for (const w of ['kyc_verification', 'otp_not_received', 'complaint', 'withdrawal_delayed', 'withdrawal_rejected', 'secret_code_redemption', 'pipeline-error', 'angry-member', 'risk_category', 'csat_score', '>= 5']) expect(MUST_REVIEW_SQL).toContain(w);
  });
  it('sample is a stable hash of the chat id, OR-ed with must-review', () => {
    expect(SAMPLED_SQL('$4')).toContain("hashtext('aisample:' || c.id::text)");
    expect(IN_REVIEW_SQL('$4')).toContain(' OR ');
    expect(DEFAULT_REVIEW_SAMPLE_PCT).toBe(30);
  });
});

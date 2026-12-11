// ReqAI TKT-0894: chats with no pipeline intent no longer all land in "Other" —
// the MTD report reads the customer's own words for a topic.
import { describe, it, expect } from 'vitest';
import { textTopicKey, pickTopicKey, pickTopic } from '../../src/admin/mtd-report.js';

describe('TKT-0894 topic from the customer text', () => {
  it('classifies the common "Other" chats', () => {
    const cases: Array<[string, string]> = [
      ['hindi pa po pumapasok yung withdraw ko', 'withdrawal_delayed'],
      ['nag cash in ako 500 wala pa', 'deposit_not_credited'],
      ['ayaw ma redeem ng secret code', 'secret_code_redemption'],
      ['hindi dumating ang verification code', 'otp_not_received'],
      ['forgot password po', 'account_locked'],
      ['paano po share and earn bonus', 'promotion_claim_specific'],
      ['follow up lang po sa ticket TK1234567', 'ticket_follow_up'],
      ['ano po link ng website', 'site_link'],
      ['scam kayo', 'complaint'],
    ];
    for (const [t, k] of cases) expect(textTopicKey(t), t).toBe(k);
  });
  it('leaves greetings / thanks in Other', () => {
    for (const t of ['hi', 'hello po', 'ok thanks', 'live agent please']) expect(pickTopicKey(null, t), t).toBe('other');
  });
  it('a real intent wins over the text', () => {
    expect(pickTopicKey(['deposit_not_credited'], 'withdraw')).toBe('deposit_not_credited');
    expect(pickTopic([], 'withdraw')).not.toBe('Other');
  });
});

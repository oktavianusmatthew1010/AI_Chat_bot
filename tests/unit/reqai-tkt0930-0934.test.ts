// ReqAI TKT-0930 (#128435), TKT-0932 (#135374), TKT-0934 (#133036).
import { describe, it, expect } from 'vitest';
import { paidAfterTimeout, saysNoReceipt, TIMEOUT_PAID_RECEIPT_ASK, asksOneEwalletTwoAccounts, ONE_EWALLET_TWO_ACCOUNTS_REPLY, depositMissingAfterCredited } from '../../src/pipeline/stages/conversation.js';

describe('TKT-0934 one e-wallet on two accounts', () => {
  it('matches the question, not a plain add-e-wallet ask', () => {
    expect(asksOneEwalletTwoAccounts('i have 2 acount in LUckph. can i use one gcash acount to both of them?')).toBe(true);
    expect(asksOneEwalletTwoAccounts('pwede ba isang gcash sa dalawang account ko')).toBe(true);
    expect(asksOneEwalletTwoAccounts('can i use the same gcash o paymaya account')).toBe(false);
    expect(asksOneEwalletTwoAccounts('how to add gcash')).toBe(false);
    expect(ONE_EWALLET_TWO_ACCOUNTS_REPLY.en).toMatch(/cannot be linked to two different accounts/);
  });
});
describe('TKT-0930 paid after a Timeout deposit', () => {
  it('reads a paid / money-back message and "no receipt"', () => {
    for (const t of ["But how about my cash in can't back", 'I know how to deposit cause I always play here but now have problem like this', 'Lost my 100']) expect(paidAfterTimeout(t), t).toBe(true);
    for (const t of ['ok po', 'salamat']) expect(paidAfterTimeout(t), t).toBe(false);
    expect(saysNoReceipt('Hinanap Kuna din po. Jan sa transaction history pero Wala din receipt')).toBe(true);
    expect(TIMEOUT_PAID_RECEIPT_ASK.en).toMatch(/already have your username and your screenshot/);
  });
});
describe('TKT-0932 still not received after "credited"', () => {
  it('the detector reads it', () => {
    expect(depositMissingAfterCredited('Not received padin, po')).toBe(true);
  });
});

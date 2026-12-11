// ReqAI TKT-0911: an OTP asked for a withdrawal → none is needed (no login/register question).
import { describe, it, expect } from 'vitest';
import { otpForWithdrawal, WD_NO_OTP_REPLY } from '../../src/pipeline/stages/conversation.js';

describe('TKT-0911 OTP for withdrawal', () => {
  it('matches OTP + withdrawal, not login / register / deposit OTP', () => {
    for (const t of ['I need ah OTP for withdrawal', 'otp po para sa withdraw', 'need otp to cash out']) expect(otpForWithdrawal(t), t).toBe(true);
    for (const t of ['I did not receive my OTP.', 'otp for login', 'otp sa register', 'how to withdraw']) expect(otpForWithdrawal(t), t).toBe(false);
    expect(WD_NO_OTP_REPLY.en).toMatch(/^No OTP is needed to submit a withdrawal/);
  });
});

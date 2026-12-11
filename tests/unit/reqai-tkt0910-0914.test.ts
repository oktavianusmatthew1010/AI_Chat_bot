// ReqAI TKT-0910 re-test (registration form with the username typed in) and TKT-0914.
import { describe, it, expect } from 'vitest';
import { isRegisterOtpForm, isBareAck } from '../../src/pipeline/stages/conversation.js';

describe('TKT-0910 registration form read before the username', () => {
  it('a login/registration screen with username + phone + password is the registration form', () => {
    const v = 'This is a casino site login/registration screen: Site: LUCKON.NET / luckonv1.com. Username field: Jerone22; Phone number shown: 09158732887; a password is shown; no error message, amounts, currency, or transaction/reference number are visible.';
    expect(isRegisterOtpForm(v, false)).toBe(true);
    expect(isRegisterOtpForm('Casino login screen. Username field: abc123; a password is shown.', true)).toBe(false);
  });
});
describe('TKT-0914 "Ok po" after the code screenshot ask', () => {
  it('is a bare acknowledgement', () => {
    expect(isBareAck('Ok po')).toBe(true);
    expect(isBareAck('ok po pero wala akong code')).toBe(false);
  });
});

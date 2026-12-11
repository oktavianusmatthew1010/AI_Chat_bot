import { describe, it, expect } from 'vitest';
import { asksUsForReceipt, asksWithdrawalReceipt, isOtpRequestScreen, CODE_KIND_ASK, RECEIPT_REQUEST_HANDOFF } from '../../src/pipeline/stages/conversation.js';

describe('TKT-0655 — a bare receipt request goes to a teammate', () => {
  it.each([
    'Maaari ko po bang makuha ang resibo',
    'pahingi po resibo',
    'pwede ko po ba makuha ung resibo',
    'Need ko po ng resibo',
    'Kailangan KO nga Ng resibo',
    'send me a receipt',
    'Pahingi resibo po with reference number',
  ])('asks us for a receipt: %s', (t) => expect(asksUsForReceipt(t)).toBe(true));
  it.each([
    'how do i get a receipt from the gcash app?',
    'Knina pa ko nag send ng resibo sa inyo',
    'I send the receipt already',
    'confirmation no. i need not receipt 13 digits',
    'pahingi resibo ng deposit ko',
    'Kailangan ko po ng resibo para po sa pay out', // the payout flow (TKT-0622)
    'Hindi naman ganyan ang receipt ni gcash',
  ])('not a bare request: %s', (t) => expect(asksUsForReceipt(t)).toBe(false));
  it('the payout wording still reaches the withdrawal receipt flow', () => {
    expect(asksWithdrawalReceipt('Kailangan ko po ng resibo para po sa pay out')).toBe(true);
  });
  it('hands off in both languages', () => {
    expect(RECEIPT_REQUEST_HANDOFF.en).toMatch(/teammate/);
    expect(RECEIPT_REQUEST_HANDOFF.tl).toMatch(/teammate/);
  });
});

describe('TKT-0654 — an OTP screen answering "which code?" is the OTP', () => {
  const shot = 'This is a casino website login/OTP screen for WINMAYA, not a deposit/withdrawal receipt. It shows a phone number field, the message "OTP Code sent." and "Resend in (6:33)".';
  it('reads the login OTP screen', () => {
    expect(isOtpRequestScreen(shot, 'login')).toBe(true);
    expect(isOtpRequestScreen(shot, 'register')).toBe(false);
  });
  it('the code-kind question is a known template', () => {
    expect(CODE_KIND_ASK.en).toMatch(/which code/i);
  });
});

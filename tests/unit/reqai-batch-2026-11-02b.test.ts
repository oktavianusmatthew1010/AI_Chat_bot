import { describe, expect, it } from 'vitest';
import { statesWithdrawalAmount, wdStatedConcernAsk, isOtpRequestScreen, bareStillNothing, OTP_DETAILS_ASK } from '../../src/pipeline/stages/conversation.js';

// Synthetic members only (qa names, 0917 000 0000-style numbers).
describe('TKT-0590 — "I withraw 2000 pesis" gets a withdrawal-concern probe, not the withdrawal rules', () => {
  it('a stated withdrawal with an amount', () => {
    expect(statesWithdrawalAmount('I withraw 2000 pesis')).toBe('2,000');
    expect(statesWithdrawalAmount('nag withdraw ako 500')).toBe('500');
    expect(statesWithdrawalAmount('withdraw 1,500')).toBe('1,500');
    expect(statesWithdrawalAmount('cash out 1k')).toBe('1,000');
    expect(statesWithdrawalAmount('800 po ang na withdraw po')).toBe('800');
  });
  it('questions, "can\'t withdraw", stated concerns, IDs, dates and usernames never match', () => {
    for (const t of ['how to withdraw 2000?', 'can i withdraw 2000', 'hindi ako makawithdraw 500', 'minimum withdraw 100', 'i want to withdraw 2000',
      'My withdrawal of 5000 is pending since yesterday', 'yung withdraw kona 500 hinde pa dumadating', 'Withdraw 4000, not recieved',
      'paki cancel yng cash out KO na 410', 'Show my last withdrawal reference qatest590', 'Withdrawal 197352', 'withdraw 25-10-2026 12:19',
      '09170000000 dyan ko withdraw', 'qauser1990 withdraw Po ako', 'Bali 10 minutes ang withdraw dito ba', 'my withdrawal']) {
      expect(statesWithdrawalAmount(t), t).toBeNull();
    }
  });
  it('the probe names the amount and asks for the username, in the chat language', () => {
    expect(wdStatedConcernAsk('en', '2,000')).toMatch(/concern with your PHP 2,000 withdrawal/);
    expect(wdStatedConcernAsk('en', '2,000')).toMatch(/username/);
    expect(wdStatedConcernAsk('en', '2,000')).not.toMatch(/turnover|minimum/i);
    expect(wdStatedConcernAsk('tl', '2,000')).toMatch(/₱2,000 withdrawal/);
  });
});

describe('TKT-0591 — an OTP login screen already sent → the verification details, not the same screenshot again', () => {
  const shot = 'This is a casino login screen for **BAYPH.com**. It shows a phone number field with **09170000000**, an OTP/code entry box, and the message **“OTP Code sent.”** No recipient name is shown.';
  it('recognises the login OTP request screen', () => {
    expect(isOtpRequestScreen(shot, 'login')).toBe(true);
    expect(isOtpRequestScreen(shot, 'register')).toBe(false);
    expect(isOtpRequestScreen('Registration screen with a phone number and an OTP field', 'login')).toBe(false);
    expect(isOtpRequestScreen('Registration screen with a phone number and an OTP field', 'register')).toBe(true);
    expect(isOtpRequestScreen('GCash Express Send receipt sent via GCash, OTP not shown', 'login')).toBe(false);
    expect(isOtpRequestScreen('A GCash receipt, PHP 100.00', 'login')).toBe(false);
  });
  it('the details ask is the owner\'s list (name, phone, e-wallet, transaction, telco)', () => {
    for (const k of ['Registered Full Name', 'Phone Number', 'e-wallet details', 'E-wallet transaction details', 'Telco Provider']) expect(OTP_DETAILS_ASK.en).toContain(k);
  });
});

describe('TKT-0592 — "Wala pdn pong balance" as the opener gets the owner\'s probe', () => {
  it('a bare still-no-balance opener is vague', () => {
    for (const t of ['Wala pdn pong balance', 'wala pa rin pong balance', 'still no balance', 'wala pa rin po', 'wala pa']) expect(bareStillNothing(t), t).toBe(true);
  });
  it('a concrete sentence or a bare "wala" is not', () => {
    for (const t of ['wala', 'wala po akong balance pambayad', 'wala pa rin yung deposit ko na 500', 'wala pong balance']) expect(bareStillNothing(t), t).toBe(false);
  });
});

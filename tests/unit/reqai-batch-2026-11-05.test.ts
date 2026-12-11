// ReqAI batch 2026-11-05: TKT-0770..0775.
import { describe, it, expect } from 'vitest';
import { asksChangeWdNumber, asksRemoveEwallet, pushesBackOnAsk, confusedLine, otpPurposeAnswer, isOtpScreenAnyPurpose, codeRewardNotReceived, codeConcernRestated } from '../../src/pipeline/stages/conversation.js';
import { reportsCantWithdraw } from '../../src/pipeline/stages/clarify-first.js';
import { codeEligibilityReply } from '../../src/pipeline/stages/secret-code.js';

describe('TKT-0770 change withdrawal e-wallet number → remove/add e-wallet answer', () => {
  it('matches the member wording', () => {
    for (const t of ['How to change withdrawal because wrong number e enter', 'How to change number for withdrawal', 'paano palitan gcash ko sa withdrawal', 'Pwede po palitan number ko sa withdrawal']) expect(asksChangeWdNumber(t), t).toBe(true);
    expect(asksRemoveEwallet('How to delete number for withdrawal')).toBe(true);
  });
  it('not a phone / login change or a withdrawal sent to a wrong number', () => {
    for (const t of ['how to change my registered phone number', 'change password', 'nag withdraw ako napunta sa maling number', 'how to withdraw', '625 poh kase yon cash out ko pero mali poh number', 'Pwede po ba e refund ung withdraw ko KC mali ung withdrawal account number na nailagay ko', 'mali number ng gcash ko sa withdraw']) expect(asksChangeWdNumber(t), t).toBe(false);
  });
});

describe('TKT-0771 confused line after the deposit ask', () => {
  it('"ano batong link nyu" is a pushback', () => {
    expect(confusedLine('ano batong link nyu')).toBe(true);
    expect(pushesBackOnAsk('anong link to')).toBe(true);
    expect(confusedLine('ano po ang link ng app para ma download ko ang game sa android phone ko po')).toBe(false);
    expect(confusedLine('Ano ba yung username pno b Makita yun')).toBe(false);
  });
});

describe('TKT-0772 Secret Code eligibility asks for the Promotion page too', () => {
  it('username + Promotion page screenshot', () => {
    expect(codeEligibilityReply('en', {})).toMatch(/username and a screenshot of your Promotion page/);
    expect(codeEligibilityReply('tl', {})).toMatch(/screenshot ng inyong Promotion page/);
  });
});

describe('TKT-0773 OTP for a newly created account', () => {
  it('reads as register', () => {
    expect(otpPurposeAnswer('I did not receive an OTP for my newly created account')).toBe('register');
    expect(otpPurposeAnswer('bagong gawa na account ko walang otp')).toBe('register');
    expect(otpPurposeAnswer('kakagawa ko lang ng acc')).toBe('register');
  });
  it('"not a payment receipt" does not hide an OTP screen', () => {
    expect(isOtpScreenAnyPurpose('casino registration screen, OTP field "OTP is required. Click on Get Code", not a payment receipt')).toBe(true);
    expect(isOtpScreenAnyPurpose('GCash receipt, Express Send, ref no 123, OTP')).toBe(false);
  });
});

describe('TKT-0774 can\'t withdraw → username + screenshot first', () => {
  it('matches', () => {
    for (const t of ['Di ko po ma cash out Pera ko', 'hindi ako makapag withdraw', "can't withdraw my money", 'ayaw ma withdraw']) expect(reportsCantWithdraw(t), t).toBe(true);
  });
  it('not turnover / delay / how-to questions', () => {
    for (const t of ['di ko ma cash out kasi may turnover pa?', 'hindi pa pumapasok cash out ko', 'paano mag withdraw', 'di ko makita withdraw button', 'Bakit hindi ako maka withdraw', "I can't withdraw it says that my number is already in another account", 'hindi po withdrawal,,deposit po..']) expect(reportsCantWithdraw(t), t).toBe(false);
  });
});

describe('TKT-0775 ₱58 not received → screenshot first, restated → re-ask', () => {
  it('not-received words', () => {
    expect(codeRewardNotReceived('bakit po wala aq narcv na 58 na share ko naman po ung code')).toBe(true);
    expect(codeRewardNotReceived('hindi ko nareceive ang 58 sa secret code')).toBe(true);
    expect(codeRewardNotReceived('hindi ko natanggap otp code')).toBe(false);
  });
  it('a short code-only restatement', () => {
    expect(codeConcernRestated('ung sa code po na ishare')).toBe(true);
    expect(codeConcernRestated('yung 58 po')).toBe(true);
    expect(codeConcernRestated('nag deposit ako di pumasok')).toBe(false);
    expect(codeConcernRestated('salamat po')).toBe(false);
  });
});

// QA AI-review errors on chats after the 7 Nov fixes (#136903 … #140358).
import { describe, it, expect } from 'vitest';
import {
  codeConcernRestated, otpPurposeAnswer, otpPurposeSaid, asksHowToRegister, otpForClaim, negatesOtpPurpose,
  reportsBalanceGoneFromAccount, sarcasticCongrats, waitsToBeSelected, namesGamePlayedOnly, unclearDifferentNumber,
  looksLikeUnrelatedAd, looksLikeCasinoAdvert,
} from '../../src/pipeline/stages/conversation.js';
import { isLossComplaint } from '../../src/pipeline/stages/gate.js';

describe('a new question is not the open ask', () => {
  it('#137651 referral % is not the code concern again', () => {
    expect(codeConcernRestated('What is the referral bonus percentage?')).toBe(false);
    expect(codeConcernRestated('code po')).toBe(true);
    expect(codeConcernRestated('di ko nakuha ang 58')).toBe(true);
  });
  it('#137293 "How do I register an account?" is not an OTP purpose', () => {
    expect(asksHowToRegister('How do I register an account?')).toBe(true);
    expect(asksHowToRegister('Pano mag register boss')).toBe(true);
    expect(asksHowToRegister('di ma register otp')).toBe(false);
    expect(otpPurposeAnswer('How do I register an account?')).toBeNull();
    expect(otpPurposeAnswer('for registration po')).toBe('register');
  });
  it('#136903 registration ruled out, the OTP is for a prize claim', () => {
    const t = 'Hindi po for registration po to claim the prize po';
    expect(negatesOtpPurpose(t)).toBe(true);
    expect(otpPurposeAnswer(t)).toBeNull();
    expect(otpForClaim(t)).toBe(true);
    // the translation "Not yet—for registration…" must not win over the member's words
    expect(otpPurposeSaid([t, 'Not yet—for registration to claim the prize.'], [])).toBeNull();
    // "not log in" reports a login problem — it does not rule login out
    expect(negatesOtpPurpose('why my account not log in?')).toBe(false);
    expect(otpPurposeAnswer('why my account not log in?')).toBe('login');
  });
  it('#139109 "credited to my account" earlier is not a login purpose', () => {
    expect(otpPurposeSaid(['I did not receive my OTP.'], ['I made a deposit but it has not been credited to my account.'])).toBeNull();
    expect(otpPurposeSaid(['I did not receive my OTP.'], ['hindi ako maka login'])).toBe('login');
  });
});
describe('emotion is not a support case', () => {
  it('#137460 money that keeps disappearing → the account flow', () => {
    expect(reportsBalanceGoneFromAccount('Bakit nawawala pera namin dt')).toBe(true);
    expect(reportsBalanceGoneFromAccount('Delete ko na lng page nyo sayang ang pera nawawala')).toBe(false);
  });
  it('#139079 sarcastic congratulations', () => {
    expect(sarcasticCongrats('Congratulations cta paldo na kayo isang buwan na')).toBe(true);
    expect(sarcasticCongrats('Congrats sa akin nanalo ako')).toBe(false);
  });
  it('#139053 hoping to be selected, nothing named', () => {
    expect(waitsToBeSelected('Ok po wait ko Sana po mapili pang bili lang po bigas thank u po')).toBe(true);
    expect(waitsToBeSelected('sana mapili ako sa raffle')).toBe(false);
  });
  it('#137315 naming the game after a loss vent', () => {
    expect(namesGamePlayedOnly('Pinata Ang nilalaro ko')).toBe(true);
    expect(namesGamePlayedOnly('Pinata ayaw mag load')).toBe(false);
    expect(namesGamePlayedOnly('echeck niu po history ng laro ko po')).toBe(false);
  });
  it('#140212 a bare "Talo" is a loss vent', () => {
    for (const t of ['Talo', 'talo na naman ako', 'Natalo na ako', 'i lost']) expect(isLossComplaint(t), t).toBe(true);
  });
  it('#139037 "Ibadan po number eh" is unclear', () => {
    expect(unclearDifferentNumber('Ibadan po number eh')).toBe(true);
    expect(unclearDifferentNumber('Di ma cash out kasi Iba number')).toBe(false);
  });
});
describe('#136947 a pasted casino broadcast', () => {
  it('is an advert', () => {
    const ad = '🎁 Congratulations to our incredibly lucky member who won an amazing prize! 🎁 🚀 A premium online entertainment experience just for you — bringing together fun, convenience, and quality gaming! 💯 Diverse Gaming: Hundreds of exciting games. ❤️‍🔥 Be sure to bookmark our official website so you can easily access it anytime. 🔞 18+ | Play responsibly.';
    expect(looksLikeCasinoAdvert(ad)).toBe(true);
    expect(looksLikeUnrelatedAd(ad)).toBe(true);
    expect(looksLikeCasinoAdvert('I made a deposit but it has not been credited to my account, please play responsibly')).toBe(false);
  });
});

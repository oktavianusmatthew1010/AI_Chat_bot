// ReqAI batch 2026-11-12: TKT-1015 / TKT-1016 / TKT-1017 / TKT-1018.
import { describe, expect, it } from 'vitest';
import { codeClaimBlockedScreen, asksOffRoleTask, smallTalkLoop, cantWithdrawAttempt, asksWhyCantWithdraw, reportsSlowDeposit } from '../../src/pipeline/stages/conversation.js';
import { NO_OFF_ROLE_PROMISE } from '../../src/pipeline/stages/generate.js';

describe('TKT-1015 a blocked Secret / Free Code claim screen', () => {
  it('matches the claim-blocked errors, not "enter a valid code" or a plain redeem page', () => {
    expect(codeClaimBlockedScreen('Casino site screen: YESPH “Redeem Free Code” page. It shows the code **8N2240XZ** and an error message **“too many secret code claim attempts”**')).toBe(true);
    expect(codeClaimBlockedScreen('casino promo redeem code screen showing an error banner: “This code has reached its redemption limit.”')).toBe(true);
    expect(codeClaimBlockedScreen('Redeem Free Code page, error “Please enter a valid code”')).toBe(false);
    expect(codeClaimBlockedScreen('Redeem Free Code page with an Enter Free Code field and a Redeem button')).toBe(false);
    expect(codeClaimBlockedScreen('OTP screen: too many attempts, try again later')).toBe(false);
  });
});
describe('TKT-1016 off-role requests and small-talk loops', () => {
  it('a request to prepare permits / documents', () => {
    expect(asksOffRoleTask('paki ready nalang ng mga permit nyo ahh')).toBe(true);
    expect(asksOffRoleTask('please prepare the documents')).toBe(true);
    expect(asksOffRoleTask('what documents do I need to verify?')).toBe(false);
    expect(asksOffRoleTask('paki ready na po withdrawal ko')).toBe(false);
  });
  it('a loop only after two small-talk turns, in a small-talk-only session', () => {
    expect(smallTalkLoop('greeting', 'Okay 👌', ['greeting', 'greeting'])).toBe(true);
    expect(smallTalkLoop('greeting', 'hi', ['greeting'])).toBe(false);
    expect(smallTalkLoop('greeting', 'Ok napo, Ganon parin', ['greeting', 'greeting'])).toBe(false);
    expect(smallTalkLoop('greeting', 'ok salamat', ['thanks', 'greeting', 'deposit_not_credited'])).toBe(false);
    expect(smallTalkLoop('faq_how_to', 'ok', ['greeting', 'greeting'])).toBe(false);
  });
  it('both reply prompts forbid promising off-role tasks', () => {
    expect(NO_OFF_ROLE_PROMISE).toMatch(/permits/);
  });
});
describe('TKT-1017 "nd ako maka withdraw" = the attempt fails', () => {
  it('maka / makapag → the screenshot ask; "ma withdraw" keeps the TKT-0552 account check', () => {
    expect(cantWithdrawAttempt('Bakit nd ako maka withdraw')).toBe(true);
    expect(cantWithdrawAttempt('Hnd ako makawidraw')).toBe(true);
    expect(asksWhyCantWithdraw('Bakit nd ako maka withdraw')).toBe(false);
    expect(asksWhyCantWithdraw('Bakit Hinde ma withdraw')).toBe(true);
    expect(cantWithdrawAttempt('Bakit Hinde ma withdraw')).toBe(false);
  });
});
describe('TKT-1018 "Antagal … cash in" = a slow deposit', () => {
  it('antagal / angtagal / nd pumasok', () => {
    expect(reportsSlowDeposit('Antagal pusamok sa cash in na 50 ah')).toBe(true);
    expect(reportsSlowDeposit('Nd pumasok Yung cash in ko')).toBe(true);
    expect(reportsSlowDeposit('deposit guide in tagalog')).toBe(false);
    expect(reportsSlowDeposit('how long does a deposit take?')).toBe(false);
  });
});

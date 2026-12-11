// ReqAI TKT-0518..0550 + reopened 0500/0501/0512 (claimed 2026-10-31).
import { expect, test } from 'vitest';
import * as c from '../../src/pipeline/stages/conversation.js';
import { isLossComplaint, hasInsult } from '../../src/pipeline/stages/gate.js';
import { classifyWithdrawal, looksLikeFullName, usernameMissStep, USERNAME_NAME_HINT, USERNAME_CHECK_GUIDE } from '../../src/pipeline/stages/withdrawal-check.js';

test('OTP purpose: "Logging" = login; "Naka-register na" = an existing account (0524, 0539, 0521)', () => {
  expect(c.otpPurposeAnswer('Logging')).toBe('login');
  expect(c.otpPurposeAnswer('Naka-register napo aq dto tas bigla lang po na log in')).toBe('login');
  expect(c.otpPurposeAnswer('Wala pa akong acc nag reregister paylang ako')).toBe('register');
});
test('sign-up bonus claims → a live agent (0521, 0523), how-to questions are not', () => {
  expect(c.registrationBonusClaim('Sabi po kasi pag mag-registered may 5h')).toBe(true);
  expect(c.registrationBonusClaim('How do I register, and is there a welcome bonus for new players?')).toBe(false);
});
test('slow deposit, misspelled (0525, 0543)', () => {
  expect(c.reportsSlowDeposit('Bakit Ang tagal sumulod sa deni poset ko')).toBe(true);
  expect(c.reportsSlowDeposit('Tagal pumasuk ng deposit')).toBe(true);
  expect(c.reportsSlowDeposit('gaano katagal ang deposit')).toBe(false);
});
test('code unlock → agent; eligibility → screenshot; "eto na" → wait (0520, 0536, 0531, 0537)', () => {
  expect(c.codeUnlockConcern("i deposited but didn't unlock the redeem code")).toBe(true);
  expect(c.codeUnlockConcern('I deposit end the prize still lock')).toBe(true);
  expect(c.asksCodeEligibility('Im i eligible for secret code')).toBe(true);
  expect(c.announcesSending('Eto na yung pinapasend mo Sakin kanina')).toBe(true);
});
test('reward ask, give-back, PAGCOR (0534, 0500, 0501, 0547)', () => {
  expect(c.asksToBeGivenReward('pahinge naman ng reward')).toBe(true);
  expect(c.asksStakeReturn('ibalik nyo ang pera ko na ipinasok sa laro')).toBe(true);
  expect(c.asksLicenseDetails('Bakit walang pagcor')).toBe(true);
  expect(c.asksLicenseDetails('Now I will report this to Pagcor')).toBe(false);
});
test('links and content (0528, 0530, 0532, 0544)', () => {
  expect(c.ownLinkOnly('https://www.winmayaph.net/r/56b1d407?next=%2Fprizes', 'Winmaya')).toBe(true);
  expect(c.asksOtherWithdrawalWallet('Is there another e wallet for withdrawal')).toBe(true);
  expect(c.asksSpecificReferralBonus('Yun P300 BONUS PANU YUN MAKUHA SA NA INVITE NA FRIEND')).toBe(true);
  expect(c.asksAppLink('Link nang apps')).toBe(true);
});
test('tone (0535, 0546, 0549, 0541, 0542)', () => {
  expect(isLossComplaint('Tang ina talaga ng links nito niyo kayo lang nanalo mga hayop kayo')).toBe(true);
  expect(isLossComplaint('Ang galing ng apps ninyo 100 na Tira sa bet 1 alang scatter grabe naman salamat na lng uli')).toBe(true);
  expect(hasInsult('Kupal')).toBe(true);
  expect(c.lowDailyFreeComplaint('ayoko nya baba nakukuha wala pa sa piso', 'Kung ang tinutukoy ninyo ay Daily Free, may bonus po')).toBe(true);
});
test('profile username: the "Username:" label wins over the screen title (0529)', () => {
  expect(c.profileScreenUsername('This is a casino account “Personal Info” screen from WinMaya. It shows Username: **berna89**, Full Name: **X**')).toBe('berna89');
});
test('WD note "update bank required" is invalid details, no ticket (0550)', () => {
  const now = Date.now();
  const w = [{ memberId: 'x', status: 'cancelled', requestedAt: new Date(now - 4 * 60e3).toISOString(), note: 'Withdrawal failed, update bank required', memo: 'Failed ang withdrawal, i-update ang bank', remark: null, rejectReason: null, method: 'gcash' }];
  expect(classifyWithdrawal(w as never, now).outcome).toBe('invalid');
});
test('username miss step 3 = the name hint for a full name (0548, owner 2026-10-31)', () => {
  expect(looksLikeFullName('Danny Tambag')).toBe(true);
  expect(looksLikeFullName('danny88')).toBe(false);
  expect(usernameMissStep(USERNAME_CHECK_GUIDE.en!)).toBe(3);
  expect(usernameMissStep(USERNAME_NAME_HINT.en!)).toBe(4);
});

test('TKT-0551 delete the number in e-withdrawal = remove e-wallet; TKT-0552 why can\'t I withdraw = account check', () => {
  expect(c.asksRemoveEwallet('Paano delete Ang number SA e withdrawal')).toBe(true);
  expect(c.asksWhyCantWithdraw('Bakit Hinde ma withdraw')).toBe(true);
  expect(c.asksWhyCantWithdraw('boss bakit hindi pa dumadating yung withdraw ko? 2 oras na po')).toBe(false);
});

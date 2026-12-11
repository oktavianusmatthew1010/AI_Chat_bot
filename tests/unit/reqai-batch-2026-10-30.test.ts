// ReqAI tickets worked 2026-10-30 (batch): detectors behind each fix.
import { expect, test } from 'vitest';
import { asksPromoCode, asksFloatingSite, asksCancelWithdrawal, unclearDepositWhy, otpPurposeAnswer, asksAppDownloadNoDevice, bonusClaimGlitch, reportsLoginTrouble, reportsWdNotReceived, reportsBalanceGoneWhilePlaying, otpNotArriving, bareGroupGameMention, noScreenshotAnswer, isLoginScreenAsk, loginScreenAsk } from '../../src/pipeline/stages/conversation.js';
import { bonusNotReceived, depositNotInMeansNotCredited } from '../../src/pipeline/stages/intent.js';
import { isCantDeposit } from '../../src/pipeline/stages/deposit-check.js';
import { unknownNamedPromo, weakFixSharesTopic } from '../../src/pipeline/stages/gate.js';

test('TKT-0467 "logging in" / "log on" answer the OTP purpose', () => {
  for (const t of ['For logging on', 'Logging in', 'Log on', 'logon po']) expect(otpPurposeAnswer(t), t).toBe('login');
});
test('TKT-0463 a bare "How to download" asks the device', () => {
  for (const t of ['How to download', 'paano mag download', 'pano po mag install?']) expect(asksAppDownloadNoDevice(t), t).toBe(true);
  expect(asksAppDownloadNoDevice('how to download receipt')).toBe(false);
  expect(asksAppDownloadNoDevice('how to download on iphone')).toBe(false);
});
test('TKT-0479 a missing bonus after a deposit is a bonus question', () => {
  const t = 'Meron na po nag deposit tapos register bakit wala pa po akong natatanggap na bunos';
  expect(bonusNotReceived(t)).toBe(true);
  expect(bonusNotReceived('nag deposit ako wala pa pumasok')).toBe(false);
  expect(depositNotInMeansNotCredited('nag deposit ako wala pa pumasok')).toBe(true);
});
test('TKT-0449 a won bonus lost to a glitch', () => {
  for (const t of ['Tang ina na kuha ko bonus 7,000 plus tapos loading almost lang', 'Nakuha ko 7,000 tapos nag log pag tingin ko try next time']) expect(bonusClaimGlitch(t), t).toBe(true);
  expect(bonusClaimGlitch('how to claim the bonus')).toBe(false);
  expect(bonusClaimGlitch('nag deposit ako 500 tapos loading')).toBe(false);
});
test('TKT-0469 / 0477 / 0470 / 0452 spellings', () => {
  expect(reportsLoginTrouble('hindi maka login')).toBe(true);
  expect(reportsLoginTrouble('My account number Hindi maka log in')).toBe(true);
  expect(reportsWdNotReceived('nag withdraw po Ako bakit hindi naponta sa gcash ko')).toBe(true);
  expect(reportsWdNotReceived("my withdrawal didn't go to my gcash")).toBe(true);
  expect(reportsBalanceGoneWhilePlaying('Yung Pera sa acc ko nawala nag lalaro po Ako kanina')).toBe(true);
  expect(otpNotArriving('can’t received code')).toBe(true);
});
test('TKT-0445 "ayaw mag padeposit" is a deposit that won\'t go through', () => {
  for (const t of ['bkt ayaw mag padeposit', 'ayaw magpadeposit']) expect(isCantDeposit(t), t).toBe(true);
  expect(isCantDeposit('ayaw pumasok ng deposit ko')).toBe(false); // not credited — the deposit flow
});
test('TKT-0476 / 0462 / 0456 / 0446 / 0444', () => {
  expect(unknownNamedPromo('Puro talo ea\n\nWala pang promo code')).toBeNull();
  expect(unknownNamedPromo('how to claim the Golden Week promo')).toBe('Golden Week');
  expect(weakFixSharesTopic('daily free is no need deposit?', 'Why deposit dialy please deposit is give')).toBe(false);
  expect(weakFixSharesTopic('daily free is no need deposit?', 'is daily free need deposit')).toBe(true);
  for (const t of ['Group chat game', 'gc game po', 'laro sa gc']) expect(bareGroupGameMention(t), t).toBe(true);
  expect(bareGroupGameMention('paano manalo sa group chat game na pumpkin')).toBe(false);
  for (const t of ['wala', 'wala po', 'none', "I don't have"]) expect(noScreenshotAnswer(t), t).toBe(true);
  expect(noScreenshotAnswer('wala pa rin pumasok')).toBe(false);
  expect(isLoginScreenAsk(loginScreenAsk('tl', 'rollqa77'))).toBe(true);
  expect(loginScreenAsk('en', 'rollqa77')).not.toMatch(/password/i);
});

test('TKT-0462 an unclear "why … deposit" → the owner\'s deposit probe; clear problems keep their flows', () => {
  expect(unclearDepositWhy('Why deposit dialy please deposit is give')).toBe(true);
  for (const t of ['why my deposit not credited', 'bakit ayaw mag deposit', 'why deposit takes so long', 'why deposit 500 gcash']) expect(unclearDepositWhy(t), t).toBe(false);
});

test('TKT-0459 a site floating on our page; TKT-0480 a request to cancel a withdrawal', () => {
  expect(asksFloatingSite('what was the site winmaya was promoting? The one floating at the bottom right')).toBe(true);
  expect(asksFloatingSite('ano yung app na nakalutang sa gilid')).toBe(true);
  expect(asksFloatingSite('what is your website?')).toBe(false);
  for (const t of ['cancel nyo yng cash out na 410 ibalik NYO SA account', 'pls cancel my withdrawal', 'ibalik nyo yung withdraw ko sa account']) expect(asksCancelWithdrawal(t), t).toBe(true);
  expect(asksCancelWithdrawal('how long is the withdrawal')).toBe(false);
});

test('TKT-0483 money coming back to the game credit is a withdrawal-return request; TKT-0482 the member\'s own wallet word', async () => {
  expect(asksCancelWithdrawal('cherry anong oras nakakabalik yng 410 SA kridito')).toBe(true);
  expect(asksCancelWithdrawal('kailan babalik ang deposit ko na 500 sa credit')).toBe(false);
  const { memberWallet, isWalletWhichAsk, WALLET_WHICH_ASK } = await import('../../src/pipeline/stages/deposit-check.js');
  expect(memberWallet('gcash po')).toBe('GCASH');
  expect(memberWallet('maya')).toBe('PAYMAYA');
  expect(memberWallet('gcash or maya?')).toBeNull();
  expect(isWalletWhichAsk(WALLET_WHICH_ASK.tl)).toBe(true);
});

test('TKT-0487 "promotion code" is the Secret / Free Code, not the promo list or an OTP', async () => {
  for (const t of ['Hi what is a promotion code', 'Promo code', 'How to get promo code', 'ano ang free bonus code ngayon?']) expect(asksPromoCode(t), t).toBe(true);
  for (const t of ['what promotions do you have', 'otp code for registration', 'code']) expect(asksPromoCode(t), t).toBe(false);
  const { isGeneralPromoEnquiry } = await import('../../src/pipeline/stages/gate.js');
  expect(isGeneralPromoEnquiry('Hi what is a promotion code')).toBe(false);
  expect(isGeneralPromoEnquiry('what promotions do you have?')).toBe(true);
});

test('TKT-0491 winnings that didn\'t reach the balance are an account issue; spin / pumpkin / no-win vents are not', async () => {
  const { winningsNotCredited } = await import('../../src/pipeline/stages/intent.js');
  for (const t of ['Hi why my win in baccarat is not come yet?I bet 40 2 times and I won but my money not increasing yet', 'hello po nag bet po ako sa sports pero di pa po pumapasok yung panalo ko'])
    expect(winningsNotCredited(t), t).toBe(true);
  for (const t of ['Bakit Hindi pumasok Yung panalo ko na spin na 4500', 'nanalo po ako ng 33 sa pumpkin patch kahapon pero hindi pa pumasok', 'puro talo wala akong panalo', 'nag deposit ako di pumasok'])
    expect(winningsNotCredited(t), t).toBe(false);
});

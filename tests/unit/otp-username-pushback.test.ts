import { describe, it, expect } from 'vitest';
import { bareOtpAsk, otpPurposeAnswer, asksUsernameChange, pushesBackOnAsk, namesPromoSource, noOtherEwallet, ambiguousNumberChange, numberKindAnswer, ambiguousCodeAsk, codeKindAnswer } from '../../src/pipeline/stages/conversation.js';

// #63700 (owner 2026-10-25): a bare "0tp" asks login vs registration first.
describe('bareOtpAsk', () => {
  it.each(['0tp', 'otp', 'OTP po', 'need otp', 'otp pls', 'pahingi ng otp'])('asks for "%s"', (t) => expect(bareOtpAsk(t)).toBe(true));
  it.each(['otp not received pag register', 'my otp', 'di dumating otp ko'])('not for "%s"', (t) => expect(bareOtpAsk(t)).toBe(false));
});
describe('otpPurposeAnswer', () => {
  it.each([['for register po', 'register'], ['new account', 'register'], ['magrehistro', 'register'], ['login', 'login'], ['sa account ko', 'login'], ['existing', 'login'], ['ok', null]])('"%s" → %s', (t, want) => expect(otpPurposeAnswer(t)).toBe(want));
});

// #63480: usernames can't be changed.
describe('asksUsernameChange', () => {
  it.each(['Pano mag palet nG username', 'can i change my username', 'pwede ba palitan username ko', 'paano baguhin ang username'])('matches "%s"', (t) => expect(asksUsernameChange(t)).toBe(true));
  it.each(['what is my username', 'mali username ko juan_123 pala', 'forgot username'])('not "%s"', (t) => expect(asksUsernameChange(t)).toBe(false));
});

// #63733: "Paulit ulit lang" after the deposit ask — the ask stands.
describe('pushesBackOnAsk', () => {
  it.each(['Paulit ulit lang', 'bakit kailangan pa username', 'already sent it', 'ilang beses ko na sinabi'])('matches "%s"', (t) => expect(pushesBackOnAsk(t)).toBe(true));
  it.each(['ok po', 'gcash po', 'juan123', 'wala pa rin'])('not "%s"', (t) => expect(pushesBackOnAsk(t)).toBe(false));
});

// #64244: "Nakuwa ko share earn" during the missing-balance ask names the promo.
describe('namesPromoSource', () => {
  it.each([['Nakuwa ko share earn', 'share earn'], ['galing sa cashback', 'cashback'], ['yung bonus ko', 'bonus']])('"%s" → %s', (t, want) => expect(namesPromoSource(t)?.toLowerCase()).toBe(want));
  it.each(['juan123', 'wala pa rin'])('none in "%s"', (t) => expect(namesPromoSource(t)).toBeNull());
});

// #64286: no other e-wallet after the registered-elsewhere reply.
describe('noOtherEwallet', () => {
  it.each(['Wala p akong paymaya', 'wala po akong ibang gcash', "I don't have another e-wallet", 'wala po', 'isa lang gcash ko'])('matches "%s"', (t) => expect(noOtherEwallet(t)).toBe(true));
  it.each(['ok po', 'paano mag add ng gcash', 'salamat'])('not "%s"', (t) => expect(noOtherEwallet(t)).toBe(false));
});

// #64240: which number — phone or e-wallet?
describe('ambiguousNumberChange / numberKindAnswer', () => {
  it.each(['Can I change my number', 'pwede po ba palitan number ko'])('asks for "%s"', (t) => expect(ambiguousNumberChange(t)).toBe(true));
  it.each(['change my gcash number', 'change my phone number', 'palitan number ko 0917 123 4567', 'change username'])('not for "%s"', (t) => expect(ambiguousNumberChange(t)).toBe(false));
  it.each([['phone number', 'phone'], ['registered po', 'phone'], ['gcash po', 'ewallet'], ['yung e-wallet', 'ewallet'], ['ok', null]])('"%s" → %s', (t, want) => expect(numberKindAnswer(t)).toBe(want));
});

// #65359: which code — OTP or Secret Code?
describe('ambiguousCodeAsk / codeKindAnswer', () => {
  it.each(['mom yung code po mom pano po makoha mom', 'pahingi code', 'what is the code'])('asks for "%s"', (t) => expect(ambiguousCodeAsk(t)).toBe(true));
  it.each(['otp code', 'secret code pano makuha', 'code ko ABC12345 ayaw', 'redeem code po, hindi OTP code', 'what is the code today?'])('not for "%s"', (t) => expect(ambiguousCodeAsk(t)).toBe(false));
  it.each([['otp po', 'otp'], ['pang login', 'otp'], ['yung secret code', 'secret'], ['free code', 'secret'], ['ok', null]])('"%s" → %s', (t, want) => expect(codeKindAnswer(t)).toBe(want));
});

// #62899: a curse with no topic → the losing reply.
import { isBareInsult } from '../../src/pipeline/stages/gate.js';
describe('isBareInsult', () => {
  it.each(['Wag na puta ka', 'gago kayo', 'putangina nyo', 'tangina'])('matches "%s"', (t) => expect(isBareInsult(t)).toBe(true));
  it.each(['putangina di pumasok deposit ko', 'gago username ko juan123', 'salamat po', 'puro talo putangina ayaw ko na sa withdrawal nyo'])('not "%s"', (t) => expect(isBareInsult(t)).toBe(false));
});

// #67593: "Wala na sa gcash yon pera KO" is not a goodbye; "how do I find the screenshot".
import { bareNothingElse } from '../../src/pipeline/stages/csat.js';
import { asksWhereReceipt } from '../../src/pipeline/stages/conversation.js';
describe('bareNothingElse / asksWhereReceipt', () => {
  it.each(['wala na po', 'wala na', 'no more questions', 'wala na po salamat'])('goodbye: "%s"', (t) => expect(bareNothingElse(t)).toBe(true));
  it.each(['Wala na sa gcash yon pera KO.', 'wala na yung 50 ko', 'wala na balance ko'])('not a goodbye: "%s"', (t) => expect(bareNothingElse(t)).toBe(false));
  it.each(['Paano Makita yon deposit scrinshot.', 'saan makikita resibo', 'how to get the receipt'])('receipt question: "%s"', (t) => expect(asksWhereReceipt(t)).toBe(true));
  it.each(['paano mag deposit', 'eto po screenshot'])('not: "%s"', (t) => expect(asksWhereReceipt(t)).toBe(false));
});

// #67593: "dumAtng" (typo of dumating) is still a deposit not credited.
import { depositNotInMeansNotCredited } from '../../src/pipeline/stages/intent.js';
describe('depositNotInMeansNotCredited — typos', () => {
  it.each(['Hindi dumAtng yon 50 na deposit ko', '50 deposit KO Hindi dumAtng.', 'di pa dumting deposit ko'])('"%s"', (t) => expect(depositNotInMeansNotCredited(t)).toBe(true));
});

// #71348: a non-receipt screenshot after the deposit ask is named for what it shows.
import { nonReceiptScreen, notReceiptIntro } from '../../src/pipeline/stages/deposit-check.js';
describe('nonReceiptScreen', () => {
  it.each([
    ['This is a casino/gaming app home screen for **BAYPH**, not a payment receipt', 'your account home page'],
    ['This is a casino app “My profile” screen, not a payment receipt', 'your profile page'],
    ['This is a casino game screen (Super Ace), WIN ₱0.000, Bet ₱2', 'a game screen'],
  ])('%s → %s', (d, want) => expect(nonReceiptScreen(d).en).toBe(want));
  it('TL intro names it', () => expect(notReceiptIntro('tl', 'app home screen')).toContain('home page ng inyong account'));
});

// #71348: "eto po resibo" is not a username.
import { bareUsernameAnswer } from '../../src/pipeline/stages/ticket-closure.js';
describe('bareUsernameAnswer — receipt words', () => {
  it.each(['eto po resibo', 'ito po screenshot', 'heto receipt'])('"%s" → null', (t) => expect(bareUsernameAnswer(t)).toBeNull());
  it('a real handle still counts', () => expect(bareUsernameAnswer('juan123 po')).toBe('juan123'));
});

// #70910: a Share & Earn reward not credited is not a deposit.
import { shareEarnNotCredited } from '../../src/pipeline/stages/intent.js';
// #74309: the username on the site's "My profile" screenshot.
import { profileScreenUsername } from '../../src/pipeline/stages/conversation.js';
describe('shareEarnNotCredited / profileScreenUsername', () => {
  it.each(['bakit di pumasok Yung share and earn sa account ko eh na claim naman', "my share & earn reward wasn't credited", 'share and earn hindi pumasok'])('share & earn: "%s"', (t) => expect(shareEarnNotCredited(t)).toBe(true));
  it.each(['how does share and earn work', 'paano mag share earn', 'di pumasok deposit ko'])('not: "%s"', (t) => expect(shareEarnNotCredited(t)).toBe(false));
  it.each([
    ['This is a casino app “My profile” screen (WINMAYA/WINMAYA.NET), not a payment receipt. It shows user/account number 9063691038, Level 15', '9063691038'],
    ['This is a casino app profile screen (BayPH) showing the username **dinoy13**, **Level 9**', 'dinoy13'],
    // #78093: the vision model's "Username shown: X" wording.
    ['This is a WinMaya profile screen, not a payment receipt. Username shown: qaprofile88; Level 15', 'qaprofile88'],
    ['This is a casino app profile page. Username displayed: juan_23', 'juan_23'],
    // #72815: LUCKPH's "Personal Info" screen; the vision model merged the username and phone labels.
    ['This is a casino app “Personal Info” screen (LUCKPH), not a payment receipt. It shows Username/Phone Number: 09638592809, Full Name: Elvie, and Player ID: luckp5d3810534ad1; no transaction amount, date, or error message is shown.', '09638592809'],
    ['This is the LUCKPH app Personal Info screen. Username: 09638592809; Full Name: Elvie; Phone Number: 09638592809; Player ID: luckp5d3810534ad1', '09638592809'],
    ['A casino app account information page showing Username: maria_88 and Player ID: luckp5d3', 'maria_88'],
  ])('profile → %s', (d, want) => expect(profileScreenUsername(d)).toBe(want));
  it.each(['This is a payment-app receipt screen from **GCash**. Screen title: **"Successful Payment via QR"**', 'This is a casino/gaming app home screen for **BAYPH**, not a payment receipt'])('no username: %s', (d) => expect(profileScreenUsername(d)).toBeNull());
});

// #71642: "maghintay hanggang <time>" tells the member when — not a promise to check.
import { promisesHumanAction } from '../../src/pipeline/stages/gate.js';
describe('promisesHumanAction — waiting until a time', () => {
  it.each(['Kung manalo po kayo ng premyo, mangyaring maghintay hanggang sa nakatakdang oras ng reward distribution.', 'mangyaring maghintay hanggang 1:00 PM'])('not a promise: "%s"', (t) => expect(promisesHumanAction(t)).toBe(false));
  it.each(['Pakihintay po, titingnan ko', 'Mangyaring maghintay po habang sinusuri ko', 'Sandali lang po'])('a promise: "%s"', (t) => expect(promisesHumanAction(t)).toBe(true));
});

// #81263: the OTP isn't arriving, whatever the intent model says.
import { otpNotArriving } from '../../src/pipeline/stages/conversation.js';
describe('otpNotArriving', () => {
  it.each(['Bakit Hindi ako Maka tanggap nang OTP po?', 'Bkit Hinde nag send yong OTP', 'di dumating otp ko', "I can't receive the OTP", 'walang dumating na code'])('"%s"', (t) => expect(otpNotArriving(t)).toBe(true));
  it.each(['paano mag register', 'otp', 'what is the code today'])('not "%s"', (t) => expect(otpNotArriving(t)).toBe(false));
});

// #81050: a slow code is an OTP not arriving; "nag reregister pa lang ako" is registration.
describe('OTP — slow code, registering', () => {
  it.each(['Tagal ko ma receive Yung code', 'ang tagal dumating ng otp'])('not arriving: "%s"', (t) => expect(otpNotArriving(t)).toBe(true));
  it.each(['Wala pa akong acc nag reregister paylang ako', 'nag rerehistro pa lang ako', 'no account yet'])('register: "%s"', (t) => expect(otpPurposeAnswer(t)).toBe('register'));
});

// #80892: which device before the download steps.
import { asksAppDownloadNoDevice, appDevice } from '../../src/pipeline/stages/conversation.js';
describe('app download — device first', () => {
  it.each(['How to download your app?', 'paano mag download ng app'])('asks: "%s"', (t) => expect(asksAppDownloadNoDevice(t)).toBe(true));
  it.each(['how to download app on iphone', 'pano install apk', 'how to deposit'])('no ask: "%s"', (t) => expect(asksAppDownloadNoDevice(t)).toBe(false));
  it.each([['android po', 'android'], ['iPhone', 'ios'], ['iOS', 'ios'], ['samsung', 'android'], ['ok', null]])('"%s" → %s', (t, want) => expect(appDevice(t)).toBe(want));
});

// #83096: "What is my secret code?" → the Promotion page screenshot first.
// A code with no kind ("What is my code?", "ano po code ko") → which code? first
// (ReqAI TKT-0999 / #144637); the Secret Code answer then gets the screenshot ask.
import { asksOwnFreeCode } from '../../src/pipeline/stages/conversation.js';
describe('asksOwnFreeCode', () => {
  it.each(['What is my secret code?', 'saan ko makikita yung free code ko', 'what is my redeem code'])('asks: "%s"', (t) => expect(asksOwnFreeCode(t)).toBe(true));
  it.each(['my otp code', 'di dumating code ko', 'how to redeem code', 'what is the code today?', 'What is my code?', 'ano po code ko'])('not: "%s"', (t) => expect(asksOwnFreeCode(t)).toBe(false));
});

// #83050: the site's deposit-limit error is not a wrong receipt.
import { tooManyPendingDeposits } from '../../src/pipeline/stages/conversation.js';
describe('tooManyPendingDeposits', () => {
  it('reads the vision text', () => expect(tooManyPendingDeposits('it shows a warning, “Too many pending deposits. Please try again in a few minutes. Or contact CS.”')).toBe(true));
  it.each(['GCash receipt, Successful Payment via QR', 'pending deposit ko di pumasok'])('not: "%s"', (t) => expect(tooManyPendingDeposits(t)).toBe(false));
});

// #82997: an upset member asking about a small cashback amount.
import { questionsCashbackAmount } from '../../src/pipeline/stages/conversation.js';
describe('questionsCashbackAmount', () => {
  it.each(['Cash back? 0.01? Huh? Ano yan?', 'bakit ang liit ng cashback ko', 'cashback 2 pesos lang?'])('yes: "%s"', (t) => expect(questionsCashbackAmount(t)).toBe(true));
  it.each(['how to claim cashback', 'how much cashback for 1000 turnover?', 'ano ang cashback'])('no: "%s"', (t) => expect(questionsCashbackAmount(t)).toBe(false));
});

// #86245 (owner 2026-10-29): getting in / password / SIM = the OTP; a correction of our Secret Code answer is caught.
describe('codeKindAnswer / correctsSecretCodeAnswer (#86245)', () => {
  it('reads getting-in words as the OTP', async () => {
    const { codeKindAnswer } = await import('../../src/pipeline/stages/conversation.js');
    expect(codeKindAnswer('Yong hinihingi para maka passok sa link')).toBe('otp');
    expect(codeKindAnswer('password po')).toBe('otp');
    expect(codeKindAnswer('Hindi nag send sa sim ko po')).toBe('otp');
    expect(codeKindAnswer('secret code po')).toBe('secret');
    expect(codeKindAnswer('yung kanina po')).toBeNull();
  });
  it('a correction right after a Secret Code answer', async () => {
    const { correctsSecretCodeAnswer } = await import('../../src/pipeline/stages/conversation.js');
    const sc = 'Makakakuha po kayo ng secret code para sa promotion na ito mula sa isang kaibigan';
    expect(correctsSecretCodeAnswer('Hindi po yang sa password po', sc)).toBe(true);
    expect(correctsSecretCodeAnswer('otp po', sc)).toBe(true);
    expect(correctsSecretCodeAnswer('ok salamat', sc)).toBe(false);
    expect(correctsSecretCodeAnswer('Hindi po yang sa password po', 'Hello po!')).toBe(false);
  });
});

it('#86245: getting-in words answer the OTP purpose as login', async () => {
  const { otpPurposeAnswer } = await import('../../src/pipeline/stages/conversation.js');
  expect(otpPurposeAnswer('Yong hinihingi para maka passok sa link')).toBe('login');
  expect(otpPurposeAnswer('password po')).toBe('login');
  expect(otpPurposeAnswer('for registering a new number')).toBe('register');
});

// ReqAI TKT-0972 (#134991), 0973 (#140000), 0974 (#141275), 0975 (#141293),
// 0976 (#141527), 0977 (#141685), 0978 (#141770), 0979 (#141849), 0980
// (#141864), 0981 (#141899), 0982 (#142032), 0983 (#142075), 0984 (#142346),
// 0985 (#142484).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  looksLikeUnrelatedAd, asksOtpViaChatApp, otpSmsOnlyReply, isPromoListCorrection, namesOnePromotion,
  asksToControlGame, GAME_NOT_CONTROLLED_REPLY, bareNotYetReceived, NOT_RECEIVED_WHAT_ASK, bareRedeem, REDEEM_WHAT_ASK,
  usesOthersEwallet, wrongPlayerIdScreen, typedWrongPlayerId, wrongPlayerIdReply, memberChecksEwallet,
  otpPurposeSaid, withoutAttachmentThanks, OTP_DETAILS_ASK, OTP_REGISTER_DETAILS_ASK, asksHowToGetAmount, depositAmountReceiptAsk,
} from '../../src/pipeline/stages/conversation.js';
import { bareUsernameAnswer } from '../../src/pipeline/stages/ticket-closure.js';
import { receiptDateTooOld, receiptPaidAt } from '../../src/pipeline/stages/receipt.js';
import { chatEndLine } from '../../src/admin/chat-end.js';

describe('TKT-0972 the widget × / browser close is the member leaving', () => {
  it('both widget end paths pass the reason; it reads "Member left chat"', () => {
    const server = readFileSync(new URL('../../src/server.ts', import.meta.url), 'utf8');
    expect(server).toMatch(/runChatClosed\(\{ market, chatId: key, reason: 'customer_button' \}\)/);
    expect(server).toMatch(/runChatClosed\(\{ market, chatId: key, reason: 'customer_left' \}\)/);
    const end = { close_by: null, closed_at: '2026-11-07T00:15:55Z', archived_at: null, archived_by: null, closed: true };
    expect(chatEndLine({ ...end, close_reason: 'customer_button' })?.label).toBe('Member left chat');
    expect(chatEndLine({ ...end, close_reason: 'auto_closed' })?.label).toBe('Chat archived');
  });
});
describe('TKT-0973 another app\'s referral advert', () => {
  it('is unrelated to the site', () => {
    expect(looksLikeUnrelatedAd('Join One and grab a ₱100 bonus! Use my code 4Z2HA5: https://uno.global/referral/4Z2HA5?r=111')).toBe(true);
    expect(looksLikeUnrelatedAd('I deposited 100 using my gcash but it is not credited yet, please check my account thank you')).toBe(false);
  });
});
describe('TKT-0974 the OTP by WhatsApp', () => {
  it('SMS only, an active Philippine number', () => {
    expect(asksOtpViaChatApp('But the SIM card of the Philippine number is in the Philippine but I use the number in WhatsApp i i possible to recieve a otp in WhatsApp')).toBe(true);
    expect(asksOtpViaChatApp('I use WhatsApp')).toBe(false);
    expect(otpSmsOnlyReply('en')).toMatch(/sent by SMS \(text message\) only, so they can't be received through WhatsApp.*active Philippine mobile number/);
  });
});
describe('TKT-0975 one promotion named', () => {
  it('the promotion list correction never answers it', () => {
    expect(isPromoListCorrection('Current promotion:\n1. Daily Free – Daily Free credit up to PHP 888\n2. Cashback – Unlimited bonus from your turnover\n3. Refer & Earn – Unlimited bonus after invite friend\n')).toBe(true);
    expect(namesOnePromotion('What is the Cashback promotion?')).toBe(true);
    expect(namesOnePromotion('So what bonus you have?')).toBe(false);
    const idx = readFileSync(new URL('../../src/pipeline/index.ts', import.meta.url), 'utf8');
    expect(idx).toMatch(/!\(isPromoListCorrection\(h\.chunk_text\) && \(namesOnePromotion\(typedText\) \|\| namesOnePromotion\(englishText\)\)\)/);
  });
});
describe('TKT-0976 make the game pay out', () => {
  it('CS cannot control results; a plain wish is not', () => {
    expect(asksToControlGame('Mag deposit po Ako ng 120 sana po maka paldo Ako pls')).toBe(true);
    expect(asksToControlGame('i-set nyo naman ang laro para manalo ako')).toBe(true);
    expect(asksToControlGame('sana maka paldo ako mamaya')).toBe(false);
    expect(GAME_NOT_CONTROLLED_REPLY.en).toMatch(/cannot control, set or guarantee/);
  });
});
describe('TKT-0977 / 0978 bare openers', () => {
  it('"Not yet received" → what wasn\'t received; "Redeem" → what to redeem', () => {
    expect(bareNotYetReceived('Not yet received')).toBe(true);
    expect(bareNotYetReceived('Not yet received my withdrawal')).toBe(false);
    expect(NOT_RECEIVED_WHAT_ASK.en).toMatch(/deposit, a withdrawal, a bonus, an OTP, or something else/);
    expect(bareRedeem('Redeem')).toBe(true);
    expect(bareRedeem('Redeem code')).toBe(false);
    expect(REDEEM_WHAT_ASK.en).toMatch(/what you would like to redeem/);
  });
});
describe('TKT-0979 the username with an honorific', () => {
  it('"Amaycaliso po ma\'am" / "Amaycaliso nga po" are the username; "Cge ma\'am" is not', () => {
    expect(bareUsernameAnswer("Amaycaliso po ma'am")).toBe('Amaycaliso');
    expect(bareUsernameAnswer('Amaycaliso nga po')).toBe('Amaycaliso');
    expect(bareUsernameAnswer('Username ay vita27')).toBe('vita27');
    expect(bareUsernameAnswer("Cge ma'am")).toBeNull();
    expect(bareUsernameAnswer('Yan sir')).toBeNull();
    expect(bareUsernameAnswer('Paano po ma\'am')).toBeNull();
  });
});
describe('TKT-0980 another person\'s GCash', () => {
  it('borrowing / a parent\'s GCash', () => {
    expect(usesOthersEwallet('i have no gcash account may i barrow to other people')).toBe(true);
    expect(usesOthersEwallet('sa papa ko lang po kase ung gcash na papasukan ko ng pera')).toBe(true);
    expect(usesOthersEwallet('nag deposit ako gamit gcash')).toBe(false);
  });
});
describe('TKT-0981 too many wrong Player IDs', () => {
  it('the Login ID and the wait shown', () => {
    expect(wrongPlayerIdScreen('error message: “Too many wrong Player IDs. Please wait 4:31 and try again.”')).toBe('4:31');
    expect(wrongPlayerIdScreen('GCash receipt')).toBeNull();
    expect(typedWrongPlayerId("Wrong player I'd daw pi")).toBe(true);
    expect(wrongPlayerIdReply('en', '4:31')).toMatch(/Login ID — the username you use to log in.*not the system username.*wait the 4:31/);
  });
});
describe('TKT-0982 checking the e-wallet', () => {
  it('the member goes to look; still not in is not', () => {
    expect(memberChecksEwallet('Wait po check kulang kong pumasok na sa g cash ko salamat po')).toBe(true);
    expect(memberChecksEwallet('hindi pa pumasok sa gcash ko')).toBe(false);
  });
});
describe('TKT-0983 the OTP after "how do I register"', () => {
  it('the purpose is registration; no thanks for an attachment never sent', () => {
    expect(otpPurposeSaid(["I didn't receive my otp"], ['How do I register an account?', 'I did not receive my OTP.'])).toBe('register');
    expect(withoutAttachmentThanks(OTP_DETAILS_ASK.en!)).toMatch(/^For verification, may we kindly request/);
    expect(withoutAttachmentThanks(OTP_REGISTER_DETAILS_ASK.tl!)).not.toMatch(/attachment/);
  });
});
describe('TKT-0984 an old receipt', () => {
  it('dated before the BO window → its date; today\'s → null', () => {
    const now = Date.parse('2026-11-09T17:14:06Z');
    expect(receiptDateTooOld('Ref No.: **3046 305 467833**; Date/Time: **Oct 19, 2026 6:26 PM**.', 3, now)).toBe('Oct 19, 2026');
    expect(receiptDateTooOld('You have paid P200.00 via GCash on 11-09-26 10:42:02 PM.', 3, now)).toBeNull();
    expect(receiptPaidAt('Date/Time: **Nov 9, 2026 6:26 PM**', now)).toBe('2026-11-09T10:26:00.000Z');
  });
});
describe('TKT-0985 "pano makuha ang 50" in the deposit flow', () => {
  it('the amount; the receipt ask names it', () => {
    expect(asksHowToGetAmount('pano ma makuha ang 50')).toBe('50');
    expect(asksHowToGetAmount('pano makuha bonus')).toBeNull();
    expect(depositAmountReceiptAsk('en', '50')).toMatch(/To get your PHP 50 credited.*FULL receipt/);
  });
});

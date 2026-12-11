// ReqAI 2026-11-16 batch: TKT-1081 (#154825), TKT-1083 (#155274), TKT-1084 (#155326).
import { describe, it, expect } from 'vitest';
import { namedCodaryPromo, wantsToJoinPromo, claimFacebookUnnamed } from '../../src/pipeline/stages/conversation.js';
import { wantsBonusAmountUnnamed } from '../../src/pipeline/stages/clarify-first.js';
import { resolvedNow } from '../../src/pipeline/stages/csat.js';

describe('TKT-1081 #154825 "to get the 11.11 mystery reward" names the promotion', () => {
  it('is the 11.11 Mystery Rewards page, a join question, never a ₱11 bonus amount', () => {
    expect(namedCodaryPromo('to get the 11.11 mystery reward')?.page).toBe('11.11 MYSTERY REWARDS');
    expect(wantsToJoinPromo(['to get the 11.11 mystery reward'])).toBe(true);
    expect(wantsBonusAmountUnnamed('to get the 11.11 mystery reward')).toBeNull();
    expect(wantsBonusAmountUnnamed('paano makuha ang 88 bonus')).toBe('88');
  });
  it('a missing prize keeps the prize flows', () => {
    expect(namedCodaryPromo('hindi ko natanggap ang mystery reward')).toBeNull();
  });
});

describe('TKT-1084 #155326 "Karera" is the Facebook Animal Race', () => {
  it('karera / animal race → the Animal Race page (not horse racing)', () => {
    expect(namedCodaryPromo('Karera')?.page).toBe('ANIMAL RACE');
    expect(namedCodaryPromo('Yung sa karera po un sa Facebook')?.page).toBe('ANIMAL RACE');
    expect(namedCodaryPromo('how to join animal race')?.page).toBe('ANIMAL RACE');
    expect(namedCodaryPromo('karera ng kabayo')).toBeNull();
  });
  it('"Claim 8facebook" names no promotion → which one', () => {
    expect(claimFacebookUnnamed('Claim 8facebook')).toBe(true);
    expect(claimFacebookUnnamed('paano claim sa fb')).toBe(true);
    expect(claimFacebookUnnamed('claim karera facebook')).toBe(false);
    expect(claimFacebookUnnamed('Claim')).toBe(false);
  });
});

describe('TKT-1083 #155274 "Ok na po pla salamat po" — the issue is sorted', () => {
  it('confirmations (60-day replay wordings)', () => {
    for (const t of ['Ok na po pla salamat po', 'Ok na pala', 'Ok na po dumating na', 'Nakuha ko na po. Thank you', 'Pumasok na po Yong deposit ko', "It's already credited", 'Thank you very much I have been received it now']) expect(resolvedNow(t)).toBe(true);
  });
  it('questions, negations, hopes and checks are not', () => {
    for (const t of ['Walang pumasok na 300 po', 'WWala ngang dumating na transaction', 'Sana po pumasok na Yung withdrawal ko', 'Cge tingnan ko Po Kong pumasok na', 'pumasok na po ba?', 'Man pumasok na poh vah ung 600', 'hindi pa pumasok', 'tapos nag lagay ulit ako pumasok naman']) expect(resolvedNow(t)).toBe(false);
  });
});

import { registerDetailsAsk, screenshotPhone, OTP_REGISTER_DETAILS_ASK, OTP_REGISTER_DETAILS_ASK_NO_PHONE } from '../../src/pipeline/stages/conversation.js';
describe('TKT-1082 #154910 the register screenshot already shows the phone number', () => {
  const v = 'Site: WINMAYA. A casino registration screen with an OTP step; username field “juantest01”, phone number shown: 09171234567, and “OTP Code sent.”';
  it('verification stays (owner rule), but without asking the phone again', () => {
    expect(screenshotPhone(v)).toBe('09171234567');
    expect(registerDetailsAsk(v)).toBe(OTP_REGISTER_DETAILS_ASK_NO_PHONE);
    expect(OTP_REGISTER_DETAILS_ASK_NO_PHONE.en).toMatch(/Full Name/);
    expect(OTP_REGISTER_DETAILS_ASK_NO_PHONE.en).not.toMatch(/Phone Number/);
  });
  it('no phone on the screen → the full ask', () => {
    expect(registerDetailsAsk('A registration screen with an OTP field, no phone visible')).toBe(OTP_REGISTER_DETAILS_ASK);
  });
});

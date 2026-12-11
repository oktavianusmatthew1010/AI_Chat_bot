import { describe, expect, it } from 'vitest';
import { looksLikeUnrelatedAd, looksLikeCheatAdvert, bareUsernameOpener } from '../../src/pipeline/stages/conversation.js';

describe('TKT-0626 — another site\'s referral promo copy (no link) is an unrelated advert', () => {
  it('pasted referral / rebate copy', () => {
    expect(looksLikeUnrelatedAd('😁😊😀 🎁Invite friends & earn up to ₱400 per person! 🎉Up to 0.8% Agent Commission & 1% Rebate on Deposit. 🔥MAYA Bonus: 5% Extra + 100% Cashback! 17 red envelopes daily, win up to ₱7,777 🍀Bonus On Every Deposit! Earn Up To ₱2,888.')).toBe(true);
  });
  it('a member asking about our referral bonus is not', () => {
    for (const t of ['How can I invite friends and earn the referral bonus? I invited 2 people but did not get anything on my account yet, please check',
      'pano po mag invite friends para may bonus, nag deposit na yung friend ko pero wala pa rin pong pumasok na bonus sa account ko po']) expect(looksLikeUnrelatedAd(t), t).toBe(false);
  });
});

describe('TKT-0631 — a cheat / hack tool advert is an unrelated advert', () => {
  it('pasted cheat advert', () => {
    const t = 'Z3NH4CKS OFFICIAL CHEAT.zip Zen V2.5 Free Version! -no 10yrs ban -no 30days ban -no auto 20m/hour bans Lock 3-7 days report ban Attention! Free version is not the same as the VIP so expect less. Key: Share this channel 20 minimum and send proof';
    expect(looksLikeCheatAdvert(t)).toBe(true);
    expect(looksLikeUnrelatedAd(t)).toBe(true);
  });
  it('a member reporting a hacked account is not', () => {
    expect(looksLikeCheatAdvert('my account was hacked yesterday and someone changed my password, I cannot log in anymore, please help me recover it')).toBe(false);
  });
});

describe('TKT-0641 / TKT-0644 — a bare Player ID / username opener', () => {
  it('is recognised (→ thanked + "how can I help?" in code)', () => {
    expect(bareUsernameOpener('luckp0a0b0c0d0e0f1')).toBeTruthy();
    expect(bareUsernameOpener('qauser608')).toBeTruthy();
    expect(bareUsernameOpener('Hello')).toBeFalsy();
  });
});

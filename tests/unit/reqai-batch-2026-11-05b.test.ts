// ReqAI batch 2026-11-05 #1: TKT-0758 (reopened), 0776, 0778/0780, 0779, 0781, 0782, 0783, 0784, 0786.
import { describe, it, expect } from 'vitest';
import { codeRefused, CODE_INVALID_HANDOFF, asksCodeDepositAmount, CODE_DEPOSIT_AMOUNT_REPLY, bonusNotGotUnnamed, asksOwnFreeCode, otpNotArriving, asksWithdrawalReceipt, parseSelfIntro, BALANCE_GONE_GAME_ASK, BALANCE_GONE_GAME_ASK_KNOWN, PROMO_PAGE_CONCERN_ASK } from '../../src/pipeline/stages/conversation.js';

describe('TKT-0776 / 0782 code refused', () => {
  it('invalid → explain + teammate; not working → screenshot', () => {
    expect(codeRefused('bakit laging enter a valid code?')).toBe('invalid');
    expect(CODE_INVALID_HANDOFF.en).toMatch(/Please enter a valid code/);
    expect(codeRefused('hello luck on redeem code not working')).toBe('not_working');
    expect(codeRefused('Ayaw po gumana ang code')).toBe('not_working');
  });
  it('not an OTP, a deposit / eligibility question, or a code that did not arrive', () => {
    for (const t of ['otp code not working', 'Hindi gumagana yong secret code kahit naka deposit na', 'Ayaw lumabas ng code', 'Bakit ayaw maka tanggap ng code?', 'Ung code ayaw']) expect(codeRefused(t), t).toBeNull();
  });
});

describe('TKT-0786 how much deposit for the Secret Code', () => {
  it('requester answer', () => {
    for (const t of ['How much deposit to claim code bunos', 'If NEWBIE how much deposit to claim secret code?', 'magkano need na deposit para maka redeem nn code?']) expect(asksCodeDepositAmount(t), t).toBe(true);
    expect(asksCodeDepositAmount('mag Kano kailangan ko IPA cash in para maka kuha ng referral code')).toBe(false);
    expect(CODE_DEPOSIT_AMOUNT_REPLY.en).toMatch(/^To proceed with the Secret Code promotion, the required deposit to upgrade your account is PHP 100\./);
  });
});

describe('TKT-0781 bonus not received, none named → which bonus', () => {
  it('matches / excludes', () => {
    expect(bonusNotGotUnnamed('Bakit po hindi po akoa maka kuha ng bonus e naka depo napo ako')).toBe(true);
    expect(bonusNotGotUnnamed('wala akong natanggap na bonus')).toBe(true);
    for (const t of ['Bat d ko pa natanggap yung bonus sa pumpkin', 'I can\'t receive shared bonus', 'Code bonus cannot get', 'how to claim bonus']) expect(bonusNotGotUnnamed(t), t).toBe(false);
  });
});

describe('TKT-0783 sign-up SMS code is not the Free Code', () => {
  it('OTP, not a Free Code ask', () => {
    const t = 'bakit di ako makapag register. di nagsesend code sa cp ko';
    expect(asksOwnFreeCode(t)).toBe(false);
    expect(otpNotArriving(t)).toBe(true);
    expect(asksOwnFreeCode('ano code ko sa promo')).toBe(true);
  });
});

describe('TKT-0758 withdrawal receipt request', () => {
  it('detected (route hands to a live agent, no ticket)', () => {
    expect(asksWithdrawalReceipt('kailangan ko ng withdrawal receipt reference number')).toBe(true);
    expect(asksWithdrawalReceipt('resibo ng deposit ko')).toBe(false);
  });
});

describe('TKT-0784 "username is shown" in an image description is not a username', () => {
  it('no claim from "no recipient account/username is shown"', () => {
    const r = parseSelfIntro('payment of P500.00 to a store; no recipient account/username is shown.');
    expect(r?.kind === 'username' ? r.value : null).not.toBe('shown');
  });
});

describe('TKT-0778 / 0780 / 0779 wordings', () => {
  it('balance ask has the amount; known-username variant has no username ask', () => {
    expect(BALANCE_GONE_GAME_ASK.en).toMatch(/Missing amount/);
    expect(BALANCE_GONE_GAME_ASK_KNOWN.en).not.toMatch(/username/);
    expect(PROMO_PAGE_CONCERN_ASK.en).toBe('Thank you for the attachment you provided. May I kindly ask what your specific concern is so I can assist you further?');
  });
});

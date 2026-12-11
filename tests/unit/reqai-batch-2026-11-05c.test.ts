// ReqAI batch 2026-11-05 #2: TKT-0788, 0790, 0791, 0792, 0793, 0795, 0796.
import { describe, it, expect } from 'vitest';
import { lostCreditOnDisconnect, ewalletRemoveAtLimit, referralMechanicsQuestion, sharerBonusNotReceived, CANCEL_WD_USERNAME_ASK, BALANCE_GONE_GAME_ASK, balanceGoneReplyUsername } from '../../src/pipeline/stages/conversation.js';
import { isCantDeposit } from '../../src/pipeline/stages/deposit-check.js';
import { isBareInsult } from '../../src/pipeline/stages/gate.js';

describe('TKT-0788 tae / bulok are complaints', () => {
  it('insult opener', () => {
    for (const t of ['Tae', 'Bulok', 'Bulok kayo']) expect(isBareInsult(t), t).toBe(true);
    expect(isBareInsult('Panalo tae🤣😝')).toBe(false);
  });
});
describe('TKT-0790 remove an e-wallet at the 5 limit → live agent', () => {
  it('matches', () => {
    expect(ewalletRemoveAtLimit('ewallet transaction issues po kase e 5 limit mag dedelte mo sana ako e')).toBe(true);
    expect(ewalletRemoveAtLimit('paano mag delete ng gcash sa withdrawal')).toBe(false);
  });
});
describe('TKT-0791 referral commission mechanics → live agent', () => {
  it('matches / excludes', () => {
    expect(referralMechanicsQuestion('ilan ung valid bet at magkano ang ma dedeposit nila para ma tanggap ko ang commision?')).toBe(true);
    expect(referralMechanicsQuestion('How much commission per invite?')).toBe(true);
    expect(referralMechanicsQuestion('How can I get my referral link?')).toBe(false);
    expect(referralMechanicsQuestion('https://x.com?iCode=1 Invite a friend, get ₱5 when they deposit ₱100. No limit!')).toBe(false);
  });
});
describe('TKT-0792 sharer bonus not received → username once, then a teammate', () => {
  it('sharer, not receiver', () => {
    expect(sharerBonusNotReceived('Minimum 3 po ang ang kylangan SA share code bkt d pa po pumasok ang bunos skin')).toBe(true);
    expect(sharerBonusNotReceived('Ung pang 3 n na invite kopo nag deposit nren sya pero d pa pumasok skin')).toBe(true);
    expect(sharerBonusNotReceived('bakit wala akong nakuha sa share free code nag depo naman ako ng 100')).toBe(false);
  });
});
describe('TKT-0793 can\'t make a deposit → error screenshot', () => {
  it('matches', () => {
    for (const t of ['Paano to hnd ako makaka deposet', 'Bakit kapag pinindot ko yung paymaya para mag deposit may lumalabas na wait a few minutes tapos naka link don yung coniserver', 'Wala hnd ako makaka deposit pinipiligan ako ng system']) expect(isCantDeposit(t), t).toBe(true);
    expect(isCantDeposit('paano mag deposit sa gcash')).toBe(false);
  });
});
describe('TKT-0795 missing game credit', () => {
  it('detected; requester wording; username + details read', () => {
    expect(lostCreditOnDisconnect('Mam pano po maibalik yung pira halagang 114 pisos sa larong storm of seth2 bumili po aq ng escater nawalan aq ng cegnal')).toBe(true);
    expect(lostCreditOnDisconnect('nawalan ng signal di ma deposit 114')).toBe(false);
    expect(BALANCE_GONE_GAME_ASK.en).toBe('We sincerely apologize for the inconvenience. To check your concern about the missing credit, may we have your username and the following details:\n1. Missing amount\n2. Name of the last game you played');
    expect(balanceGoneReplyUsername('lynlyn321 114 storm of seth 2')).toBe('lynlyn321');
    expect(balanceGoneReplyUsername('Pinatawins 300')).toBeNull();
  });
});
describe('TKT-0796 cancel withdrawal wording', () => {
  it('cancellation, not "delay"', () => {
    expect(CANCEL_WD_USERNAME_ASK.en).toMatch(/cancel your withdrawal/);
    expect(CANCEL_WD_USERNAME_ASK.en).not.toMatch(/delay/);
  });
});
import { bareDidDeposit, DEPOSIT_ISSUE_CONFIRM } from '../../src/pipeline/stages/clarify-first.js';
describe('TKT-0797 a bare "nag deposit ako" → is there an issue?', () => {
  it('matches only the bare statement', () => {
    for (const t of ['Ng deposit ako ngayon', 'Ng deposit ako sa gcash', 'Nag deposit po ako 300']) expect(bareDidDeposit(t), t).toBe(true);
    for (const t of ['nag deposit ako di pumasok', 'Nag deposit ako kanina pero wala pa']) expect(bareDidDeposit(t), t).toBe(false);
    expect(DEPOSIT_ISSUE_CONFIRM.en).toBe('May I kindly confirm if you are experiencing any issues with your deposit, or is there anything else you would like us to assist you with?');
  });
});

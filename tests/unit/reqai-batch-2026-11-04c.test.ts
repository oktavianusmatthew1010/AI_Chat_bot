import { describe, it, expect } from 'vitest';
import { walletMoneyNotInNoKind, statesWithdrewNoAmount, wdDoneConcernAsk, wdCancelledNotRefunded, WD_CANCEL_USERNAME_ASK, asksRefNumberNoKind, insufficientBalanceWdScreen, insufficientBalanceReply, bareNothingOpener, promoIssueComplaint } from '../../src/pipeline/stages/clarify-first.js';
import { profileScreenUsername } from '../../src/pipeline/stages/conversation.js';

describe('TKT-0714 / TKT-0715 — money not in GCash after a withdrawal', () => {
  it('"hndi pumasok" counts as a negation', () => {
    expect(walletMoneyNotInNoKind('bat hndi pumasok sa gcash ko')).toBe(true);
    expect(walletMoneyNotInNoKind('hndi pumasok sa gcash ko ee')).toBe(true);
  });
  it('"sa gcash po ako nag withdrew" is a statement, not a how-to question', () => {
    expect(statesWithdrewNoAmount('sa gcash po ako nag withdrew hndi sa pay maya')).toBe(true);
    for (const t of ['How can I withdraw?', 'Where i withdraw', 'Hindi naman ako nagwidraw', 'Hello po diko pa nakuha yung winidraw ko po', 'someone hacked my account and withdrew my money!!! help me'])
      expect(statesWithdrewNoAmount(t), t).toBe(false);
    expect(wdDoneConcernAsk('tl')).toMatch(/username/);
  });
});

describe('TKT-0716 — withdrawal cancelled, not refunded', () => {
  it('asks the username for the BO check, then a teammate', () => {
    for (const t of ['yung withdraw ko cancel pero hindi na refund', 'Nag withdraw po Ako ng 4k , ito po ay cancelled pero Hindi po ito naibalik sa aking account'])
      expect(wdCancelledNotRefunded(t), t).toBe(true);
    expect(wdCancelledNotRefunded('paano mag cancel ng withdraw')).toBe(false);
    expect(WD_CANCEL_USERNAME_ASK.en).toMatch(/username/);
  });
});

describe('TKT-0717 — "Insufficient balance" on the withdrawal screen', () => {
  const v = 'This is a casino app withdrawal screen from **WINMAYA**. It shows a payout account **GCash · 09513641102**, withdrawal amount **₱222**, available credit **52.56**, and the error message **“Insufficient balance”**';
  it('reads the amounts and explains the error', () => {
    const x = insufficientBalanceWdScreen(v);
    expect(x).toEqual({ amount: '222', available: '52.56' });
    expect(insufficientBalanceReply('en', x!)).toMatch(/\(₱222\) is higher than the credit available in your account \(₱52\.56\)/);
    expect(insufficientBalanceWdScreen('GCash receipt, Successful Payment via QR')).toBeNull();
  });
});

describe('TKT-0718 / TKT-0720 — the bare "Ref number poo"', () => {
  it('asks which transaction', () => {
    for (const t of ['Ref number poo', 'Pede poo makuha ref number neto']) expect(asksRefNumberNoKind(t), t).toBe(true);
  });
});

describe('TKT-0719 — "wala po talaga ee" as the first message', () => {
  it('a bare "nothing"', () => {
    for (const t of ['wala po talaga ee', 'Wala parin po', 'wla']) expect(bareNothingOpener(t), t).toBe(true);
    expect(bareNothingOpener('wala pa yung withdraw ko')).toBe(false);
  });
});

describe('TKT-0721 — the username on a profile screenshot', () => {
  it('reads "the username/account “X”" and "username/account number **X**"', () => {
    expect(profileScreenUsername('Casino profile screen on bigphb.com, showing the site branding “BIGPH / BIGPH.NET” and the username/account “jhoy117”. It also shows VIP Progress')).toBe('jhoy117');
  });
});

describe('TKT-0722 — a complaint about the promo just explained', () => {
  it('screenshot for a teammate, not the rules again', () => {
    expect(promoIssueComplaint('Ang free spin NYU ...', ['Humito na .bigla nlng dumeritsu'], 'Pasensya na po')).toBe(true);
    expect(promoIssueComplaint('Anu Yan scam ...', [], 'Yan po ang Play & Spin promo 😊 Kailangan ninyong maabot ang turnover target sa “Free Spin” page')).toBe(true);
    expect(promoIssueComplaint('ano yung free spin?', [], 'Hello po!')).toBe(false);
  });
});

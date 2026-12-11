import { describe, it, expect } from 'vitest';
import { barePointer, WD_COMPLETED_ARRIVED_ASK, meaninglessLetter, asksWhichGamesWin, whichGamesWinReply, wantsBonusAmountUnnamed, namedPromoOnly, promoTopicConfirm } from '../../src/pipeline/stages/clarify-first.js';
import { reportsWdNotReceived, profileScreenUsername } from '../../src/pipeline/stages/conversation.js';
import { pickUsernameClaim } from '../../src/pipeline/stages/withdrawal-check.js';
import { receiptWallet } from '../../src/pipeline/stages/deposit-check.js';
import { codeDepositConcern } from '../../src/pipeline/stages/secret-code.js';

describe('TKT-0723..0738 (2026-11-04 batch)', () => {
  it('0723: "Winnyv po" is looked up as "Winnyv"', () => {
    expect(pickUsernameClaim({ username: 'Winnyv po' })).toBe('Winnyv');
    expect(pickUsernameClaim({ username: 'juan dela' })).toBe('juan dela');
  });
  it('0724 / 0721: the username on a "profile/account screen"', () => {
    expect(profileScreenUsername('This is a casino profile/account screen from WINMAYA (winmaya.net), not a payment receipt or error screen. It shows username/account name **winnyv**, Level 1')).toBe('winnyv');
  });
  it('0725: "Yan boss" after the Completed answer', () => {
    expect(barePointer('Yan boss')).toBe(true);
    expect(barePointer('Yan boss hindi pa pumasok')).toBe(false);
    expect(WD_COMPLETED_ARRIVED_ASK.tl).toMatch(/teammate/);
  });
  it('0726: "freee code" is the Secret Code', () => {
    expect(codeDepositConcern("I already deposited but I can't claim freee code")).toBe(true);
  });
  it('0728: the app named on the screen beats the GCash layout guess', () => {
    expect(receiptWallet(null, 'This is a payment app transaction history screen. Site/App: PayMaya; screen title: "Transaction History"; “Pay via Scanned QR” -100.00, “Cashin from PayMongo” +500.00', { historyScreen: true })).toBe('PAYMAYA');
  });
  it('0729: the promotion just named, on a Promotion-page screenshot', () => {
    expect(namedPromoOnly('VIP')).toBe('VIP');
    expect(namedPromoOnly('promption VIP')).toBe('VIP');
    expect(namedPromoOnly('how do I become VIP member this month please')).toBeNull();
    expect(promoTopicConfirm('en', 'VIP')).toMatch(/About VIP/);
  });
  it('0730: a lone letter, never "k" / "y" / "n" / "o" / "uu"', () => {
    for (const t of ['J', 'Q', 'p']) expect(meaninglessLetter(t), t).toBe(true);
    for (const t of ['K', 'k', 'y', 'N', 'o', 'Uu', 'ok']) expect(meaninglessLetter(t), t).toBe(false);
  });
  it('0733 / 0734 / 0737: misspelt "not received" withdrawals', () => {
    for (const t of ['bakit ndi pa naka rating un withdraw ko', 'Yong 250 ni wedrow KO nandon na SA transaction history..piro Hindi pa pomapasok SA gcash ko', 'withdraw konanga sa acc nyo pero diko parin na rerevieve'])
      expect(reportsWdNotReceived(t), t).toBe(true);
  });
  it('0736: "which games win?" → the requester\'s template', () => {
    expect(asksWhichGamesWin('what games are possible to win?')).toBe(true);
    expect(asksWhichGamesWin('Your games are manipulated,no chance to win')).toBe(false);
    expect(whichGamesWinReply('en', true)).toMatch(/^I completely understand your concern\. I would also like you to understand that winning in our games depends on luck and strategy, so we cannot guarantee any results\. However, I'm happy to share that our site offers a Slothack feature/);
    expect(whichGamesWinReply('en', false)).not.toMatch(/Slothack/);
  });
  it('0738: "Pare mkuwa 58" → the bonus screenshot ask', () => {
    expect(wantsBonusAmountUnnamed('Pare mkuwa 58')).toBe('58');
    expect(wantsBonusAmountUnnamed('Gusto ko lang makuha na yung balance na 450')).toBeNull();
    expect(wantsBonusAmountUnnamed('makuha ko ba deposit 500')).toBeNull();
  });
});

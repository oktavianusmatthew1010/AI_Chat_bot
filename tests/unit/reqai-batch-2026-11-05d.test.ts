// ReqAI batch 2026-11-05 #3: TKT-0799, 0800, 0801, 0804, 0810 (0802 loop guard, 0806, 0808, 0809 are route-level).
import { describe, it, expect } from 'vitest';
import { sportsBetIssue, missingAmountGone, bareMethodOnly, SPECIFIC_CONCERN_ASK, PROMO_PAGE_ACK_CONCERN_ASK } from '../../src/pipeline/stages/conversation.js';
import { asksAmountBackNoKind, amountBackKindAsk } from '../../src/pipeline/stages/clarify-first.js';

describe('TKT-0799 sports bet → live agent', () => {
  it('matches', () => {
    expect(sportsBetIssue("I bet on Dota on October 30 and until now they still haven't competed, why is that?")).toBe(true);
    expect(sportsBetIssue('bakit wala pa ang panalo ko sa parlay')).toBe(true);
    expect(sportsBetIssue('paano mag deposit')).toBe(false);
  });
});
describe('TKT-0800 an amount gone from the account → the missing-credit ask', () => {
  it('matches / excludes', () => {
    expect(missingAmountGone('Bkit nawala ung 1k q na dpt ewewedrow q')).toBe(true);
    expect(missingAmountGone('nag deposit ako 500 di pumasok')).toBe(false);
    expect(missingAmountGone('nawala bonus ko 100')).toBe(false);
  });
});
describe('TKT-0804 bare "Gcash" → the concern first', () => {
  it('matches only the bare method', () => {
    for (const t of ['Gcash', 'gcash po', 'Maya']) expect(bareMethodOnly(t), t).toBe(true);
    expect(bareMethodOnly('gcash deposit not credited')).toBe(false);
    expect(SPECIFIC_CONCERN_ASK.en).toBe('May I kindly ask what your specific concern is so I can assist you further?');
  });
});
describe('TKT-0810 "Yong 1000 po pkibalik" → deposit or withdrawal?', () => {
  it('reads the amount; the ask names both', () => {
    expect(asksAmountBackNoKind('Yong 1000 po pkibalik...salamat')).toBe('1000');
    expect(amountBackKindAsk('en', '1000')).toMatch(/deposit or a withdrawal/);
  });
});
describe('TKT-0801 Promotion page + "Ok napo" wording', () => {
  it('requester wording', () => {
    expect(PROMO_PAGE_ACK_CONCERN_ASK.en).toBe('Thank you for the screenshot of the Promotion page. May I know what your concern is regarding the promotion so we can assist you properly?');
  });
});
describe('batch 3 replay exclusions', () => {
  it('deposit / withdrawal spellings and pleasantries stay out', () => {
    for (const t of ['Nawala yung dinepo ko na 200 pesos', 'Hindi pa Ako nakapaglaro yo idinipodito 100 nawala!!!', 'Bat nawala ung 500 na winidraw ko']) expect(missingAmountGone(t), t).toBe(false);
    expect(sportsBetIssue('good luck on my bets')).toBe(false);
  });
});
import { reportsLoginTrouble } from '../../src/pipeline/stages/conversation.js';
describe('TKT-0798 "log ib" typo is a login problem', () => {
  it('matches', () => { expect(reportsLoginTrouble('i cant log ib')).toBe(true); });
});

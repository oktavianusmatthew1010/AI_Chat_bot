// ReqAI TKT-0962 (#140880), 0964 (#141417), 0965 (#140495), 0968 (#140445), 0969 (#140009).
import { describe, it, expect } from 'vitest';
import { asksWithdrawalReceipt, wantsLinkSentElsewhere, linkWhichAsk, asksDeleteHistory, bareBonusAsk, wdReceiptHandoffText, UNRELATED_REPEAT_REPLY, DELETE_HISTORY_REPLY } from '../../src/pipeline/stages/conversation.js';

describe('TKT-0962 the withdrawal receipt, misspelt', () => {
  it('"risibo ng cinash out" is a receipt request; a WD that never arrived is not', () => {
    expect(asksWithdrawalReceipt('Kunin ko po risibo ng cinash out ko salamat')).toBe(true);
    expect(asksWithdrawalReceipt('may risibo kayo na na send na Ang withdrawal ko pero walang dumating sa gcash ko')).toBe(false);
    expect(wdReceiptHandoffText('en', 'Erickalyn')).toMatch(/Thank you, Erickalyn\. I'm connecting you with a teammate who will send you the receipt of your withdrawal/);
  });
});
describe('TKT-0964 a link sent / passed on elsewhere', () => {
  it('asks which link; a past share is not a request', () => {
    expect(wantsLinkSentElsewhere('Ipapasa ko doon ng sa messenger mo ipasa sa akin pangalan ko sunshine ako niya')).toBe(true);
    expect(wantsLinkSentElsewhere('nag pasa ako ng link sa kaibigan ko wala nman lumabas na code sakin')).toBe(false);
    expect(linkWhichAsk('en', 'YESPH')).toMatch(/official YESPH website link/);
  });
});
describe('TKT-0965 a second unrelated link', () => {
  it('the requester wording', () => {
    expect(UNRELATED_REPEAT_REPLY.en).toBe('We apologize, but we can only assist with concerns related to our website. May I kindly ask if you have any website-related questions or concerns that I can help you with?');
  });
});
describe('TKT-0968 delete my history', () => {
  it('a request about our history; not a GCash inbox', () => {
    expect(asksDeleteHistory('can i delete all my transaction history and betting history')).toBe(true);
    expect(asksDeleteHistory('na delete ko nga po yung sa inbox kya sinend ko po yung sa transaction na lang')).toBe(false);
    expect(DELETE_HISTORY_REPLY.en).toMatch(/no option to delete your betting or transaction history/);
  });
});
describe('TKT-0969 "Claim po ng bonus" — which bonus?', () => {
  it('reads as a bare bonus ask', () => {
    for (const t of ['Claim po ng bonus', 'Claim bonus', 'pa claim ng bonus']) expect(bareBonusAsk(t), t).toBe(true);
    expect(bareBonusAsk('claim ng daily free bonus')).toBe(false);
  });
});

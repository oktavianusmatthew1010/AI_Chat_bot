// ReqAI batch 2026-11-05 #6: TKT-0834, 0835/0836, 0837, 0839, 0842.
import { describe, it, expect } from 'vitest';
import { reportsCheating, cheatingReportHandoff, asksWithdrawalReceipt, asksWhereMoneyNoKind, MONEY_KIND_ASK } from '../../src/pipeline/stages/conversation.js';
import { namesOtherBrand } from '../../src/pipeline/stages/other-brand.js';

describe('TKT-0834 cheating / hacker report → teammate', () => {
  it('matches the report, not vents / adverts / own hacked account', () => {
    expect(reportsCheating('Hello I want to report race event there is a hacker who can bypass deposit, the hacker always get 1st place and 388 prize')).toBe('the Race event');
    expect(cheatingReportHandoff('en', 'the Race event')).toBe("Thank you for reporting this. I'm connecting you with a teammate who will look into your report about the Race event — one moment please.");
    for (const t of ['Bat Ang daya nang promotion nyu ngayon', 'Report ko Kau mga scammer', 'Z3NH4CKS OFFICIAL CHEAT.zip Free Version! -no 10yrs ban', 'na-hack ang account ko report ko', 'your website is cheater, always cheat my money']) expect(reportsCheating(t), t).toBeNull();
  });
});
describe('TKT-0835 / 0836 withdrawal transaction number → live agent', () => {
  it('matches a request, not a sent reference', () => {
    expect(asksWithdrawalReceipt('Pwedi po maka hingi ng transaction number para ma pakita ko sa gcash')).toBe(true);
    expect(asksWithdrawalReceipt('I need reference no. of my withdrawal')).toBe(true);
    expect(asksWithdrawalReceipt('Na send na reference number pati inbox')).toBe(false);
  });
});
describe('TKT-0837 "Buyph" is BAYPH (other brand on YESPH)', () => {
  it('alias', () => {
    expect(namesOtherBrand('Buyph po hindi yes ph', 'YESPH', ['YESPH', 'BAYPH'])).toBe('BAYPH');
    expect(namesOtherBrand('Buyph po', 'BAYPH', ['YESPH', 'BAYPH'])).toBeNull();
  });
});
describe('TKT-0839 / 0842 deposit or withdrawal first', () => {
  it('amount / money back with no kind', () => {
    expect(asksWhereMoneyNoKind('San na 1k ko?')).toBe(true);
    expect(asksWhereMoneyNoKind('Anu napo mam mababalik nio b Pera ko o nd')).toBe(true);
    expect(asksWhereMoneyNoKind('san na withdraw ko 1k')).toBe(false);
    expect(MONEY_KIND_ASK.en).toMatch(/May I confirm if you're referring to a deposit \(Cash-in\) or a withdrawal \(Cash-out\) that you haven't received\?/);
  });
});

import { describe, expect, it } from 'vitest';
import { asksToBlockSite, BLOCK_SITE_EMPATHY, otpNotArriving, otpPurposeSaid } from '../../src/pipeline/stages/conversation.js';
import { wdNothingArrived, isSpecialAccountGroup } from '../../src/pipeline/stages/withdrawal-check.js';
import { creditedOtherReceipt, reportsMultipleDeposits } from '../../src/pipeline/stages/deposit-check.js';

describe('TKT-0614 — "how do I block this link?" gets empathy only', () => {
  it('blocking our site / link', () => {
    for (const t of ['panu ba eblock ito Ng link na eto', 'Ok pano kuba i block ang site na ito', 'how do I block this site']) expect(asksToBlockSite(t), t).toBe(true);
  });
  it('a scam number, a blocked account or a bare "how to block" keep their own handling', () => {
    for (const t of ['paano i-block yung number na nag text', 'na-block account ko paano', 'how to unblock my account', 'how to block']) expect(asksToBlockSite(t), t).toBe(false);
  });
  it('the reply has no blocking steps', () => {
    for (const r of Object.values(BLOCK_SITE_EMPATHY)) expect(r).not.toMatch(/browser|settings|menu|tap|i-tap/i);
  });
});

describe('TKT-0615 — "no one enter in my acc" after the withdrawal-Completed reply is "not received"', () => {
  it('nothing-arrived wording', () => {
    for (const t of ['no one enter in my acc', 'my gcash is zero balance', 'Wala pa sa gcash ko', 'walang pumasok na 300 po', '0 balance nga yan', 'nothing came in']) expect(wdNothingArrived(t), t).toBe(true);
  });
  it('other replies are not', () => {
    for (const t of ['ok thanks', 'pumasok na po salamat', 'how to withdraw', 'someone logged in to my account']) expect(wdNothingArrived(t), t).toBe(false);
  });
});

describe('TKT-0616 — "I did not receive my OTP." after the game screenshot ask → the login OTP flow', () => {
  it('the reply is an OTP issue and "di maka log in" earlier gives the login purpose', () => {
    expect(otpNotArriving('I did not receive my OTP.')).toBe(true);
    expect(otpPurposeSaid(['I did not receive my OTP.'], ['Anong gagawin ko Hindi ako Maka log in Hindi ako Maka laro sa game na ito'])).toBe('login');
  });
});

describe('TKT-0612 — special account groups go to a teammate, never an auto ticket', () => {
  it('influencer / test / marketing / streamer / blacklist groups', () => {
    for (const g of ['PH INFLUENCER SALARY', 'TEST ACCOUNT', 'MARKETING', 'LIVE STREAMER', 'BLACKLIST', 'Blacklisted']) expect(isSpecialAccountGroup(g), g).toBe(true);
  });
  it('regular groups', () => {
    for (const g of ['FTD', 'STD', 'VIP', 'SAPPHIRE VIP', 'NAR', '10TD', 'CONTEST WINNERS', null, '']) expect(isSpecialAccountGroup(g), String(g)).toBe(false);
  });
});

describe('TKT-0611 — two deposits, only one credited', () => {
  it('the member saying so', () => {
    for (const t of ["But I'll deposit twice 700", 'But how about other 1', 'My deposit last night first deposit is 6:11 and 6:17 I have a rec', 'Dalawang beses po ako nag cash-in', 'dipo pumasok yung isa kong deposit']) {
      expect(reportsMultipleDeposits(t), t).toBe(true);
    }
    for (const t of ['Yes', 'thank you', 'deposit 700 not credited', 'qauser611']) expect(reportsMultipleDeposits(t), t).toBe(false);
  });
  const readA = "Here's what I read from the screenshot you sent:\nTransaction No: 1000000001\nAmount: P700.00\nMethod: GCash\n\nIs this correct? Please reply YES or NO.";
  const credited = 'Thank you for your kind patience. Your deposit transaction has now been successfully credited to your account as of November 1, 2026 at 6:09PM.';
  it('a second receipt of the same amount is never "credited" by the same BO deposit', () => {
    expect(creditedOtherReceipt([readA, credited], 700, '1000000002')).toBe(true);
  });
  it('the same receipt again, another amount, or no earlier credit is fine', () => {
    expect(creditedOtherReceipt([readA, credited], 700, '1000000001')).toBe(false);
    expect(creditedOtherReceipt([readA, credited], 500, '1000000002')).toBe(false);
    expect(creditedOtherReceipt([readA], 700, '1000000002')).toBe(false);
  });
});

describe('TKT-0608 — "My Usename: …" (misspelled label) is the username, not a forgotten-username question', async () => {
  const { labelledUsername, parseSelfIntro } = await import('../../src/pipeline/stages/conversation.js');
  it('misspelled labels', () => {
    expect(labelledUsername('My Usename: 09170000000')).toBe('09170000000');
    expect(parseSelfIntro('My Usename: 09170000000')?.value).toBe('09170000000');
    expect(labelledUsername('Usename.qauser1222')).toBe('qauser1222');
    expect(parseSelfIntro('usernme qauser608')?.value).toBe('qauser608');
  });
});

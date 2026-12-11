// ReqAI 2026-11-07: TKT-0860 reopen, 0917, 0918, 0919, 0921, 0922, 0923.
import { describe, it, expect } from 'vitest';
import * as c from '../../src/pipeline/stages/conversation.js';

describe('TKT-0923 a QR-code deposit is not an OTP', () => {
  it('reads it as a deposit problem', () => {
    const t = 'Hi i deposited using qr code in gcash  but the money i cash in i didnt receive it yet';
    expect(c.otpNotArriving(t)).toBe(false);
    expect(c.reportsDepositProblem(t)).toBe(true);
    expect(c.otpNotArriving('I did not receive the OTP code')).toBe(true);
  });
});
describe('TKT-0922 "Di pa during deposit ko 100" is a deposit problem', () => {
  it('matches', () => { expect(c.reportsDepositProblem('Di pa during deposit ko 100')).toBe(true); });
});
describe('TKT-0921 a claim not coming through, no promotion named', () => {
  it('matches the claim complaint, not Share & Earn / referral / legal threats', () => {
    for (const t of ['tarantado ka bakit hindi ko nkuukuha yun claim ko', 'ayaw ma claim', 'why i can\'t claim this']) expect(c.claimNotGotUnnamed(t), t).toBe(true);
    for (const t of ['bakit di pumasok yung share and earn sa account ko eh na claim naman', 'mag file ako small claims pag di naayus to', 'na invate na ako nang isang friend bkit ko pa ma claim ang rewards']) expect(c.claimNotGotUnnamed(t), t).toBe(false);
  });
});
describe('TKT-0918 Animal Race prize screen', () => {
  it('names the event; Pumpkin Patch keeps its own flow', () => {
    expect(c.eventPrizeScreen('Casino game result screen from WINMAYA Animal Race. It shows “RACE RESULT,” and says “Congrats! You won ₱2. Your prize will be credited 12–1 PM.”')).toBe('Animal Race');
    expect(c.eventPrizeScreen('PH mini games Pumpkin Patch: “Happy Halloween! You won ₱8.”')).toBeNull();
    expect(c.eventPrizeUsernameAsk('en', 'Animal Race')).toMatch(/Animal Race event prize\. May I have your username/);
  });
});
describe('TKT-0919 a name for the username', () => {
  it('the requester wording names it as not found', () => {
    expect(c.nameNotFoundReply('en', 'Yoyong pogi')).toMatch(/^We're sorry, but after checking, we couldn't find an account with the username "Yoyong pogi"\./);
  });
});
describe('TKT-0917 / TKT-0910 registration form with the username', () => {
  it('is the registration form when registration or OTP was mentioned', () => {
    expect(c.isRegisterOtpForm('This is a casino login/register screen for LUCKON. Username field: jhanjhan; a password is shown; Phone number shown: 09071005024.', true)).toBe(true);
  });
});

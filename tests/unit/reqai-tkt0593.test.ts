import { describe, expect, it } from 'vitest';
import { asksIfCanWithdraw, asksHowToWithdraw, CAN_WITHDRAW_LEAD } from '../../src/pipeline/stages/conversation.js';

describe('TKT-0593 — "May I withdraw my money?" is answered before the withdraw guide', () => {
  it('a bare can / may withdraw question', () => {
    for (const t of ['Mam kamusta napo pwede napo b mawithdraw ung Pera ko po', 'May I withdraw my money?', 'can i withdraw my balance',
      'pwede po ba mag withdraw', 'Pwd mag withrawal', 'Hello po, pwede na po ba i-withdraw ang pera ko?']) {
      expect(asksIfCanWithdraw(t), t).toBe(true);
    }
  });
  it('eligibility, problems, other accounts, references and how-to keep their own answers', () => {
    for (const t of ['pwede na ba mawithdraw yung deposit ko', 'can i withdraw my bonus', 'can i withdraw now even without turnover',
      'pwede ba withdraw sa ibang gcash', 'can i withdraw 2000? it is pending', 'How can I withdraw?', 'can i withdraw to my friend account',
      'I already played 400 of it. Can I withdraw now?', 'Pwede pOH palitan number ko sa withdrawal', 'Bakit hindi pwedi i withdraw yung balance ko 300',
      'San ko pede Makita ref ng cash out ?', 'Can i remove my withdrawal accounts', 'can i withdraw to BPI?']) {
      expect(asksIfCanWithdraw(t), t).toBe(false);
    }
  });
  it('a how-to question still gets the plain guide (no "Yes, you may…")', () => {
    expect(asksHowToWithdraw('How can I withdraw?')).toBe(true);
    expect(asksIfCanWithdraw('How can I withdraw?')).toBe(false);
  });
  it('the lead is the owner\'s suggested answer', () => {
    expect(CAN_WITHDRAW_LEAD.en).toBe('Yes, you may withdraw your available account balance at any time. Here are the steps to follow when requesting a withdrawal:');
    expect(CAN_WITHDRAW_LEAD.tl).toMatch(/^Opo, maaari po ninyong i-withdraw/);
  });
});

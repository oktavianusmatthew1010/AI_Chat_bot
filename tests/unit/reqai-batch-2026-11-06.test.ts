// ReqAI batch 2026-11-06: TKT-0850..0886.
import { describe, it, expect } from 'vitest';
import * as c from '../../src/pipeline/stages/conversation.js';
import { bareDidDepositEn } from '../../src/pipeline/stages/clarify-first.js';
import { sarcasticThanks, isBareInsult } from '../../src/pipeline/stages/gate.js';
import { isBancnetP2mView, isPhoneNotificationBanner } from '../../src/pipeline/stages/receipt.js';
import { codeFollowUpAfterAnswer } from '../../src/pipeline/stages/secret-code.js';
import { fundsStillNotReceived } from '../../src/pipeline/stages/withdrawal-check.js';

describe('TKT-0850 / 0885 withdrawal spellings', () => {
  it('reads "hnd n nman pumasok … widraw" and "windraw"', () => {
    expect(c.reportsWdNotReceived(',,bkit po hnd n nman pumasok po widraw q?')).toBe(true);
    expect(c.reportsWdNotReceived('bakit hindi pa pumasok windraw ko')).toBe(true);
    expect(c.reportsWdNotReceived('paano mag withdraw')).toBe(false);
  });
  it('a stated withdrawal concern switches the flow', () => {
    expect(c.statesWithdrawalConcern('that not my concern bullshit my concern is my widrawal')).toBe(true);
    expect(c.statesWithdrawalConcern('Yung mga windraw')).toBe(true);
    expect(c.statesWithdrawalConcern('how to withdraw')).toBe(false);
    expect(c.statesWithdrawalConcern('withdrawal')).toBe(false);
    expect(c.statesWithdrawalConcern('i want to ask about withdrawal')).toBe(false);
  });
});
describe('TKT-0852 / 0882 "i deposit 1k pesos in my account" → is there an issue?', () => {
  it('matches the bare statement only', () => {
    for (const t of ['Hi , i deposit 1k pesos in my account', 'I deposited 500', 'i made a deposit of php 200 to my account', 'hello i just deposit 100 via gcash']) expect(bareDidDepositEn(t), t).toBe(true);
    for (const t of ['i deposit 1k but not credited', 'I deposited 500 where is it?', 'how do i deposit', 'i deposit 1k pesos in my account but my balance is zero']) expect(bareDidDepositEn(t), t).toBe(false);
  });
});
describe('TKT-0853 phone + home screenshot → which concern', () => {
  it('a plain home screen, not one with an error', () => {
    expect(c.plainHomeScreen('Site: luckonv2.net. This is a casino home screen with game/promotional tiles and a visible balance of 0.00; no deposit/withdrawal receipt or error message is shown.')).toBe(true);
    expect(c.plainHomeScreen('casino home screen showing an error: "Insufficient balance"')).toBe(false);
    expect(c.PHONE_SCREEN_CONCERN_ASK.en).toMatch(/what concern/);
  });
});
describe('TKT-0854 sarcastic thanks with an insult', () => {
  it('is not a closing', () => {
    expect(sarcasticThanks('Salamat hayp kayo')).toBe(true);
    expect(sarcasticThanks('Ulol salamat nalng')).toBe(true);
    expect(sarcasticThanks('salamat po')).toBe(false);
    expect(isBareInsult('hayp')).toBe(true);
  });
});
describe('TKT-0856 / 0858 Share & Earn reward not received → username', () => {
  it('matches not-received, not how-it-works', () => {
    expect(c.shareEarnNotReceived('Hindi ko po na received sa wallet yung share and earn')).toBe(true);
    expect(c.shareEarnNotReceived('Bakit hindi ko na received yung share and earn')).toBe(true);
    expect(c.shareEarnNotReceived('paano po ang share and earn')).toBe(false);
  });
});
describe('TKT-0857 "Any update po" with no topic', () => {
  it('matches a bare follow-up only', () => {
    for (const t of ['Any update po', 'update po', 'ano na po', 'any update?']) expect(c.bareUpdateAsk(t), t).toBe(true);
    for (const t of ['any update on my withdrawal', 'update sa deposit ko']) expect(c.bareUpdateAsk(t), t).toBe(false);
  });
});
describe('TKT-0859 still failing after the deposit how-to', () => {
  it('matches the short "still not working" replies', () => {
    for (const t of ['Ayaw paden', 'ayaw pa rin', 'nag error', 'still not working']) expect(c.stillCantAfterHowTo(t), t).toBe(true);
    expect(c.stillCantAfterHowTo('ayaw ko na maglaro dito')).toBe(false);
  });
});
describe('TKT-0861 "Number already registered" popup', () => {
  it('is the phone popup, not an e-wallet link', () => {
    expect(c.numberAlreadyRegisteredScreen('Site: LUCKON. It shows a personal info/phone number verification popup with the error message “Number already registered.”')).toBe(true);
    expect(c.numberAlreadyRegisteredScreen('GCash e-wallet add screen: number already registered to another account')).toBe(false);
  });
});
describe('TKT-0862 typed "already linked"', () => {
  it('needs an e-wallet in the message or the recent context', () => {
    expect(c.typedEwalletAlreadyLinked('its sees that, YOUR ACCOUNT ALRREADY LINK', 'can i use one gcash acount to both of them?')).toBe(true);
    expect(c.typedEwalletAlreadyLinked('its sees that, YOUR ACCOUNT ALRREADY LINK', 'how do i play')).toBe(false);
  });
});
describe('TKT-0863 a tiny bonus amount, promotion not named', () => {
  it('matches .05-style amounts with a bonus word', () => {
    expect(c.lowBonusAmountNoPromo('Ang laki ng lugi nmin sa inyo tapus mga putang Inang pabunos nyo na .o5 Anong silbi nyan.')).toBe(true);
    expect(c.lowBonusAmountNoPromo('bonus ko 0.05 lang')).toBe(true);
    expect(c.lowBonusAmountNoPromo('bonus ko 500')).toBe(false);
  });
});
describe('TKT-0864 / 0870 / 0873 / 0879 / 0880 registration OTP form', () => {
  it('reads the registration form', () => {
    expect(c.isRegisterOtpForm('This is a casino login/registration screen for Luckon.net. It shows the username field as mateo2024, a phone number 09307171048, and the message “OTP Code sent.”; a password is shown.')).toBe(true);
    expect(c.isRegisterOtpForm('Site: LUCKON.NET. This is a casino login/register screen showing username field “Jerone22”, a masked password, and phone number shown: 09158732887', true)).toBe(true);
    expect(c.isRegisterOtpForm('Site: LUCKON.NET. This is a casino login/register screen showing username field “Jerone22”, a masked password, and phone number shown: 09158732887', false)).toBe(false);
    expect(c.isRegisterOtpForm('casino login screen with username field and password')).toBe(false);
  });
});
describe('TKT-0865 VIP missing', () => {
  it('matches the VIP feature missing; WINMAYA names the ended Spin Wheel', () => {
    expect(c.vipFeatureMissing('Yang VIp po nawala')).toBe(true);
    expect(c.vipFeatureMissing('how to upgrade vip level')).toBe(false);
    expect(c.vipMissingHandoff('en', 'WINMAYA')).toMatch(/Spin Wheel event .* has already ended/);
    expect(c.vipMissingHandoff('en', 'LUCKON')).not.toMatch(/Spin Wheel/);
  });
});
describe('TKT-0867 / 0872 deposit for a code / promotion', () => {
  it('"how many deposit" counts; an unnamed promotion gets the which-promotion ask', () => {
    expect(c.asksCodeDepositAmount('How many deposit needed to redeem a code?')).toBe(true);
    expect(c.REDEEM_CODE_DEPOSIT_REPLY.en).toMatch(/^Before redeeming your code/);
    expect(c.depositToUnlockNoPromo('magkano ba ang required na deposit para maunlock yan??')).toBe(true);
    expect(c.depositToUnlockNoPromo('magkano minimum deposit')).toBe(false);
  });
});
describe('TKT-0868 deposited but the code still needs a deposit', () => {
  it('a long follow-up naming the code counts', () => {
    expect(codeFollowUpAfterAnswer('hindi po, sinasabi po kasi na need pa po mag deposit before ma claim yung code pero nakapag deposit na pp kasi ako', 'Para po ma-check namin ang inyong concern tungkol sa Secret Code, maaari po bang magpadala kayo ng screenshot ng inyong Promotion page?')).toBe(true);
  });
});
describe('TKT-0869 remove another withdrawal account', () => {
  it('is the remove-e-wallet question, not a linked-elsewhere one', () => {
    expect(c.asksRemoveEwallet('How to remove the other account for withdrawal')).toBe(true);
    expect(c.removeLinkedEwallet('How to remove the other account for withdrawal')).toBe(false);
    expect(c.removeLinkedEwallet('pa remove po ng gcash na naka link sa ibang account')).toBe(true);
    expect(c.asksCloseAccount('How to remove the other account for withdrawal')).toBe(false);
  });
});
describe('TKT-0851 / 0871 / 0878 not the receipt', () => {
  it('Bancnet P2M Send and the phone banner are not the Inbox receipt', () => {
    expect(isBancnetP2mView('This is a payment-app receipt/screenshot for a **Bancnet P2M Send** transfer. Amount: -500.00')).toBe(true);
    expect(isPhoneNotificationBanner('Phone notification banner: GCash • You have paid P49.99 via GCash')).toBe(true);
    expect(isPhoneNotificationBanner('GCash Inbox receipt: Successful Payment via QR')).toBe(false);
  });
});
describe('TKT-0866 "ndating" typo', () => {
  it('counts as not received', () => {
    expect(fundsStillNotReceived('Wala naman pong ndating sa g cash kobe')).toBe(true);
  });
});
describe('TKT-0874 "Username and Phone Number as X"', () => {
  it('reads the shared value', () => {
    expect(c.profileScreenUsername('This is a casino app/site profile screen from **luckphm5.com** / LuckPH showing **Personal Info**. It shows Username and Phone Number as **09324306839**, Full Name **james namoc centeno**.')).toBe('09324306839');
  });
});
describe('TKT-0876 / 0877 / 0884', () => {
  it('close a duplicate account, birthday bonus, cannot see the link', () => {
    expect(c.asksCloseAccount('May duplicate account po ako. Pakic-close na po yung vhen30 account')).toBe(true);
    expect(c.asksCloseAccount('delete ko na lang account ko')).toBe(false);
    expect(c.asksBirthdayBonus('Birthday gift')).toBe(true);
    expect(c.asksBirthdayBonus('Ano ang aking matatanggap dahil birthday ko ngaun')).toBe(true);
    expect(c.BIRTHDAY_BONUS_REPLY.en).toMatch(/^We sincerely apologize, but the birthday bonus is currently not available/);
    expect(c.cantSeeSiteLink('Hindi ko makita ang link')).toBe(true);
    expect(c.cantSeeSiteLink('hindi ko makita ang download link')).toBe(false);
  });
});
describe('TKT-0883 repeat concern reworded', () => {
  it('the reask differs from the first ask', () => {
    expect(c.CONCERN_DETAILS_REASK.tl).not.toBe(c.CONCERN_DETAILS_ASK.tl);
  });
});

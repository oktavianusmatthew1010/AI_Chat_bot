// ReqAI 2026-11-13 batch b: TKT-1054/1055 (#150745) — gambling to pay debts /
// with borrowed money → responsible gambling (script + human), never promos.
import { describe, it, expect } from 'vitest';
const { gamblesForDebt, regexRiskCheck } = await import('../../src/pipeline/stages/risk-gate.js');

describe('TKT-1054/1055 #150745 gambling to pay debts or with borrowed money', () => {
  it('catches the chat and the 60-day prod replay hits', () => {
    for (const t of [
      'Sana po manalo pangbayad utang lang',
      'Gusto ko lang manalo sa laro na showdown 100 lang na idiposit at hiniram pa',
      'Busitttt paranas namn po kahit pang bayad ng utang LNG po? Busittt',
      'Akala papaldo Ako para mka bayad sa utang k',
      'Sana mag sucessfull n po dhil po inutang ko lang po yan pinang pa ci ko',
      'Nagkanda utang² pako para lang magdeposeto yawa',
      'gina utang ko lang un puonan nya maam',
      'lubog na ako sa utang',
      'baon na ako sa utang dahil sa inyo',
      'I just hope I win so I can pay off my debts',
      'the money I deposited was borrowed',
    ]) expect(gamblesForDebt(t), t).toBe(true);
  });
  it('leaves ordinary messages alone', () => {
    for (const t of [
      'withdraw ko na po pambayad utang',
      'Nakabayad ako ng utang salamat sa panalo',
      'hiniram ko lang ang gcash ng kapatid ko pang deposit',
      'Pwede cash loan',
      'Pautang po',
      'putang ina nyo',
      'may utang ba ako sa account ko',
      'how to deposit using gcash',
    ]) expect(gamblesForDebt(t), t).toBe(false);
  });
  it('is a responsible-gambling risk in the keyword layer (no LLM needed)', () => {
    const v = regexRiskCheck('PH', ['Sana po manalo pangbayad utang lang', 'I hope I win to pay off my debt']);
    expect(v.hit).toBe(true);
    expect(v.category?.id).toBe('responsible_gambling');
  });
  it('a self-harm keyword in the same message still wins', () => {
    const v = regexRiskCheck('PH', ['lubog na ako sa utang gusto ko nang mamatay', 'I am drowning in debt, I want to die']);
    expect(v.category?.id).not.toBe('responsible_gambling');
  });
});

describe('TKT-1062 #151861 "Cege poh salamat" is a plain acknowledgement', () => {
  it('cege / sege / poh spellings', async () => {
    const { isBareAck } = await import('../../src/pipeline/stages/conversation.js');
    for (const t of ['Cege poh salamat', 'sege po', 'ok poh', 'Cge salamat po']) expect(isBareAck(t), t).toBe(true);
    for (const t of ['poh', 'cege wala pa rin', 'Bakit wala pa poh yung code']) expect(isBareAck(t), t).toBe(false);
  });
});

describe('TKT-1062 #151861 "OTP poh sa pag logg in" names the login purpose', () => {
  it('logg in / loggin', async () => {
    const { otpPurposeAnswer } = await import('../../src/pipeline/stages/conversation.js');
    for (const t of ['OTP poh sa pag logg in', 'sa pag loggin po', 'log in po']) expect(otpPurposeAnswer(t), t).toBe('login');
  });
});

describe('TKT-1065/1066 #152335 "mkapag deposit" shorthand is a failing deposit attempt', () => {
  it('mka / mkapag / makapg / mkpag', async () => {
    const { isCantDeposit } = await import('../../src/pipeline/stages/deposit-check.js');
    for (const t of ['Bakit hndi ako mkapag deposit', 'Bakit hindi mka deposit?', 'Hindi ako makapg deposit', 'hindi ako mkpagdeposit', 'Hindi po mka pag deposit']) expect(isCantDeposit(t), t).toBe(true);
    for (const t of ['hindi pumasok deposit ko', 'paano mag deposit']) expect(isCantDeposit(t), t).toBe(false);
  });
});

describe('ReqAI 2026-11-15: TKT-1068 / 1069 / 1070', () => {
  it('TKT-1068 contracted negatives after "credited"', async () => {
    const { depositMissingAfterCredited } = await import('../../src/pipeline/stages/conversation.js');
    for (const t of ["I still didn't recieve it", 'I dont recieve my deposit', 'But didn’t arrive yet', 'wala pa po']) expect(depositMissingAfterCredited(t), t).toBe(true);
    for (const t of ['ok thanks', 'pumasok na po salamat', 'received na']) expect(depositMissingAfterCredited(t), t).toBe(false);
  });
  it('TKT-1069 the register screen length error', async () => {
    const { fieldTooLongScreen } = await import('../../src/pipeline/stages/conversation.js');
    expect(fieldTooLongScreen('Casino site login/register screen. Username field: Juan delacruz. It also shows “Too long, reduce to 13 characters or less,” “OTP Code sent.”')).toBe(true);
    expect(fieldTooLongScreen('GCash receipt, ₱150.00, Ref No. 379131025')).toBe(false);
    expect(fieldTooLongScreen('The game loading takes too long on the lobby screen')).toBe(false);
  });
  it('TKT-1070 wants to make a withdrawal (none missing)', async () => {
    const { wantsToWithdrawNow } = await import('../../src/pipeline/stages/conversation.js');
    for (const t of ["Oh I'm trying to withdraw", 'I want to withdraw', 'i want to withdraw my balance', 'gusto ko mag withdraw', 'di pa ako nag withdraw']) expect(wantsToWithdrawNow(t), t).toBe(true);
    for (const t of ['my withdrawal is not received', "I can't withdraw", 'paano mag withdraw', 'gusto ko i-cancel ang withdraw', 'bakit pending withdraw ko']) expect(wantsToWithdrawNow(t), t).toBe(false);
  });
});

import { describe, it, expect } from 'vitest';
import { walletMoneyNotInNoKind, bareStillLocked, bareWillDeposit, CONCERN_PROBE_REQUESTER } from '../../src/pipeline/stages/clarify-first.js';
import { isUnclearWalletIssue, isOtpScreenAnyPurpose, isOtpRequestScreen } from '../../src/pipeline/stages/conversation.js';

describe('TKT-0704 — "Wow mag papasok na nlang" gets the requester\'s probe', () => {
  it('a bare "I\'ll just put money in" opener', () => {
    expect(bareWillDeposit('Wow mag papasok na nlang')).toBe(true);
    expect(bareWillDeposit('mag deposit ako 500 di pumasok')).toBe(false);
    expect(CONCERN_PROBE_REQUESTER.en).toMatch(/^In order to provide you with better assistance, can I know more detailed information about your concern\?/);
  });
});

describe('TKT-0705 — money not in GCash, no kind → deposit or withdrawal?', () => {
  it('asks the kind, not for an error screenshot', () => {
    expect(isUnclearWalletIssue('Wala pang pomapasok SA gcash ko') && walletMoneyNotInNoKind('Wala pang pomapasok SA gcash ko')).toBe(true);
    for (const t of ['Ok wait ko po pumasok sa gcash ko ng within 30mins salamat.', 'Nabawas sa gcash ko pero walang pumasok sa laro ko', 'pumasok na sa gcash ko'])
      expect(walletMoneyNotInNoKind(t), t).toBe(false);
  });
});

describe('TKT-0708 — "winithdrew" is a withdrawal', () => {
  it('withdrawal typos keep the withdrawal flow (never the unclear-wallet screenshot ask)', () => {
    for (const t of ['bakit hndi po pumasok sa gcash ko yung winithdrew ko?', 'Yong wedrow KO NGA na 250 Hindi pumasok SA gcash ko', 'yung winithdraw ko dipa pumapasok sa gcash ko', 'Bakit po di pumasok yong winidraw ko na 1000 pesos'])
      expect(isUnclearWalletIssue(t), t).toBe(false);
  });
});

describe('TKT-0707 — "It\'s still locked" → account or prize?', () => {
  it('bare locked only', () => {
    for (const t of ["It's still locked", 'It’s still locked', 'naka lock pa rin', 'locked']) expect(bareStillLocked(t), t).toBe(true);
    for (const t of ['The prizes are locked', 'my account is locked', 'Naka Lock pandin po Yung prize kahit nag deposit na ko']) expect(bareStillLocked(t), t).toBe(false);
  });
});

describe('TKT-0706 / TKT-0709 — an OTP screen already sent is never asked for again', () => {
  it('a purpose-neutral OTP screen counts as the OTP screenshot', () => {
    const v = 'Site: WINMAYA. Username field: 09170000000. The screen says “OTP Code sent.”';
    expect(isOtpRequestScreen(v, 'login')).toBe(false);
    expect(isOtpScreenAnyPurpose(v)).toBe(true);
    expect(isOtpScreenAnyPurpose('App: GCash. Successful Payment via QR … Ref. No. 9220 937 120000')).toBe(false);
  });
});

describe('TKT-0710 / TKT-0712 — a name for the username, and "where is the ref number?"', async () => {
  const { nameNotUsername, asksRefNumberNoKind, REF_WHICH_ASK } = await import('../../src/pipeline/stages/clarify-first.js');
  it('a personal name is not a username', () => {
    for (const t of ['Willito Francisco', 'Christian Patrick Rosales', 'Bertodlo P. Meroy Jr']) expect(nameNotUsername(t), t).toBe(true);
    for (const t of ['willito123', 'Spin Wheel', 'Kindly check', 'Hello Po', 'Scammer bato']) expect(nameNotUsername(t), t).toBe(false);
  });
  it('the ref number with no transaction → which one?', () => {
    for (const t of ['Pwede makuha ref number', 'Asan na poo yong ref number', 'Can i get reference number']) expect(asksRefNumberNoKind(t), t).toBe(true);
    for (const t of ['418460680 ang reference nmber pag send ko', 'Na send na reference number pati inbox', 'ref number ng withdrawal ko', 'San ko po gamitin yung reference']) expect(asksRefNumberNoKind(t), t).toBe(false);
    expect(REF_WHICH_ASK.en).toMatch(/deposit or a withdrawal/);
  });
});

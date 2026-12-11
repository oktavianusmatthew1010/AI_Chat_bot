import { describe, it, expect } from 'vitest';
import { reportsLoginTrouble, reportsWdNotReceived, codeKindAnswer, otpPurposeAnswer } from '../../src/pipeline/stages/conversation.js';
import { deleteGameVent, walletMoneyNotInNoKind } from '../../src/pipeline/stages/clarify-first.js';

describe('TKT-0739..0751 (2026-11-04 batch e)', () => {
  it('0739: "pagrehistro po" answers the code / purpose questions', () => {
    expect(codeKindAnswer('pagrehistro po')).toBe('otp');
    expect(otpPurposeAnswer('pagrehistro po')).toBe('register');
  });
  it('0740: "Nawithdraw … hindi pa din pumapasok" is a withdrawal not received', () => {
    expect(reportsWdNotReceived('Hello, Nawithdraw ko na yung balance ko sa account, completed na lumabas sa site pero hindi pa din pumapasok sa gcash ko')).toBe(true);
  });
  it('0742 / 0745 / 0746: Google login trouble, misspelt — but not the how-to', () => {
    for (const t of ['Google acount dimakalog inn', 'Log inn ko ayaw', 'Ayaw ma log inn google acount ko']) expect(reportsLoginTrouble(t), t).toBe(true);
    for (const t of ['how do u login using google account?', 'How to log in Google account']) expect(reportsLoginTrouble(t), t).toBe(false);
  });
  it('0748: "hindi pomadok sa gcash" (no kind) → deposit or withdrawal?', () => {
    expect(walletMoneyNotInNoKind('Akala ko Po 24hrs lang bgo mkha Yung Pera n Hindi pomadok sa gcash ko')).toBe(true);
  });
  it('0751: "delate ko nlang itong games" is a leaving vent; deleting an account is not', () => {
    expect(deleteGameVent('Emposeble Hindi mkita Yan okey lang kng Hindi mabigayYan delate ko nlang itong games na to')).toBe(true);
    for (const t of ['delate nyo account ko', 'I want to delete this account', 'paano i-delete ang app']) expect(deleteGameVent(t), t).toBe(false);
  });
});

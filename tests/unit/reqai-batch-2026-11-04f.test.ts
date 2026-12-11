import { describe, it, expect } from 'vitest';
import { walletMoneyNotInNoKind, bareNotReceived } from '../../src/pipeline/stages/clarify-first.js';
import { bareBonusAsk, asksWithdrawalReceipt } from '../../src/pipeline/stages/conversation.js';

describe('TKT-0754..0760 (2026-11-04 batch f)', () => {
  it('0754: "Wala pa po sa gcash ko" → deposit or withdrawal?, not an error screenshot', () => {
    expect(walletMoneyNotInNoKind('Wala pa po sa gcash ko')).toBe(true);
  });
  it('0755: "Bunos lng poh" / "Bonus nga poh" → which bonus?', () => {
    for (const t of ['Bunos lng poh', 'Bonus nga poh']) expect(bareBonusAsk(t), t).toBe(true);
  });
  it('0758: a withdrawal receipt request across a full stop', () => {
    expect(asksWithdrawalReceipt('Penge Ako resibo na na. Withdraw na sa gcash ko Yung 350')).toBe(true);
  });
  it('0760: "Bakit Hindi ko na receviv" → the requester\'s probe', () => {
    for (const t of ['Bakit Hindi ko na receviv', 'Hindi PA dumating', 'Hindi ko natanggap']) expect(bareNotReceived(t), t).toBe(true);
    for (const t of ['hindi ko natanggap ang otp', 'hindi pa dumating ang withdraw ko']) expect(bareNotReceived(t), t).toBe(false);
  });
});

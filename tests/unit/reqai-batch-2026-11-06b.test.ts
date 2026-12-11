// ReqAI batch 2026-11-06b: TKT-0896, 0898, 0900 (and 0899 in ai-review).
import { describe, it, expect } from 'vitest';
import { cantWithdrawAttempt, depositMethodMissing, paymentErrorScreen, depositViaPopupGone, DEPOSIT_METHOD_MISSING_HANDOFF } from '../../src/pipeline/stages/conversation.js';

describe('TKT-0900 GCash / PayMaya missing from the deposit page → teammate', () => {
  it('matches a missing method, not the how-to', () => {
    for (const t of ['Why there is no Gcash option in the deposit?', "I can't find tge gcash option in the deposit section", 'Wala nga lumalabas na gcash eh panay pay maya lng', 'No more deposit for gcash only maya in your platform']) expect(depositMethodMissing(t), t).toBe(true);
    for (const t of ['How can I deposit using GCash?', 'gcash po ang gamit ko', 'no gcash withdrawal yet']) expect(depositMethodMissing(t), t).toBe(false);
    expect(DEPOSIT_METHOD_MISSING_HANDOFF.en).toMatch(/teammate/);
  });
});
describe('TKT-0898 a payment error screenshot is not a receipt', () => {
  it('reads "unable to process" / a failed cash-in', () => {
    expect(paymentErrorScreen("This is a payment-app/message screenshot showing a failed cash-in via MariBank in InstaPay. It says: “Sorry, we're unable to process your Cash In via MariBank”")).toBe(true);
    expect(paymentErrorScreen('GCash receipt: Successful Payment via QR, Ref. No. 846756365')).toBe(false);
  });
});
describe('TKT-0896 deposit through a pop-up box that is gone', () => {
  it('matches the gone pop-up deposit', () => {
    expect(depositViaPopupGone('Nag deposit kasi ako sa lumabas na "try the new slot" yong maliit na box na lumabas kanina sa ibabang left side sa Home, hindi ko na makita pagka tapos ko mag deposit doon. Saan ko siya makikita?')).toBe(true);
    expect(depositViaPopupGone('nag deposit ako pero hindi pumasok')).toBe(false);
  });
});
describe('TKT-0901 the withdrawal attempt fails → screenshot of the attempt', () => {
  it('matches a failing attempt, not a not-arrived withdrawal', () => {
    for (const t of ['I cannot widraw.why', 'I cannot widraw the amount.why', '467 pesos but cannot widraw', 'hindi ako maka withdraw po']) expect(cantWithdrawAttempt(t), t).toBe(true);
    for (const t of ['withdrawal not received', 'how to withdraw', 'cannot withdraw because of turnover?']) expect(cantWithdrawAttempt(t), t).toBe(false);
  });
});

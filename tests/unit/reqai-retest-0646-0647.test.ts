import { describe, it, expect } from 'vitest';
import { isFreeBallsScreen, isPromoScreen, OTP_REGISTER_DETAILS_ASK, OTP_DETAILS_ASK } from '../../src/pipeline/stages/conversation.js';

describe('TKT-0646 re-test (#117308) — the Promotion overview page is not the Free Balls screen', () => {
  const overview = 'This is a casino app/web screen on LUCKON (luckonv2.com) showing the “Promotion” page with offer tiles like Daily Free, Cashback, Refer & Earn, Free Balls, Share & Earn, Free Spin, and VIP. Visible amounts include “P 17,951.37”; no receipt, transaction number, or error message is shown.';
  it('overview → a promotion screen (teammate after a vague account problem), not the Refer Ball answer', () => {
    expect(isFreeBallsScreen(overview)).toBe(false);
    expect(isPromoScreen(overview)).toBe(true);
  });
  it('the real Free Balls screen still is', () => {
    expect(isFreeBallsScreen('This is a casino game screen, not a payment receipt or ID: it shows the “Free Balls” promotion/game with a plinko-style board and a “Get More Balls” button.')).toBe(true);
  });
});

describe('TKT-0647 re-test — registration OTP uses the Registration verification template', () => {
  it('requester wording, word for word', () => {
    expect(OTP_REGISTER_DETAILS_ASK.en).toBe('Thank you for the attachment you have provided. For further verification, may we kindly request you to provide the following details first:\n\n1. Full Name:\n2. Phone Number:\n3. Telco/Network Provider: (Example: Globe)');
  });
  it('no e-wallet items (those are the Account Recovery template)', () => {
    expect(OTP_REGISTER_DETAILS_ASK.en).not.toMatch(/e-wallet/i);
    expect(OTP_DETAILS_ASK.en).toMatch(/e-wallet/i);
  });
});

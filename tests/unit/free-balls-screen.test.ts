import { describe, it, expect } from 'vitest';
import { isFreeBallsScreen, offeredFreeBallClaim } from '../../src/pipeline/stages/conversation.js';

describe('isFreeBallsScreen (owner 2026-10-22)', () => {
  it.each([
    'This is a casino game screen for “Free Balls” (a plinko-style bonus/game), not a payment receipt. It shows 0 Balls and 188, 88, 18…',
    'This is a casino game screen, specifically a “Free Balls”/promo page in the PROPH app, not a payment receipt or ID document.',
    'This is a casino game screen for **“Free Balls”** in the PROP.H app. It shows **0 Balls**, with a **“Get More Balls”** button.',
    'This is a casino/game screen, not a payment receipt: the “Free Balls” page in the PROPH app, showing a Plinko-style board with “Get More Balls,” “0 Balls,” and a balance of 1.64.',
  ])('yes: %s', (d) => expect(isFreeBallsScreen(d)).toBe(true));
  it.each([
    'GCash receipt: Successful Payment via QR, ₱100.00, Ref No. 123',
    'A deposit page with GCash and PayMaya options',
    'A game error popup: Please contact customer service.',
  ])('no: %s', (d) => expect(isFreeBallsScreen(d)).toBe(false));
  it('the claim offer is recognised (EN/TL)', () => {
    expect(offeredFreeBallClaim('In the meantime, may I kindly confirm whether you would like to know how to claim?')).toBe(true);
    expect(offeredFreeBallClaim('Sa ngayon, maaari ko bang kumpirmahin kung nais ninyo malaman kung paano ito i-claim?')).toBe(true);
  });
});

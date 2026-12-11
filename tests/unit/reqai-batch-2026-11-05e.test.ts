// ReqAI batch 2026-11-05 #4: TKT-0812/0815/0816 (Completed follow-up), 0813, 0817, 0818, 0820, 0821.
import { describe, it, expect } from 'vitest';
import { acceptsCompletedStatus, wdStillMissingReply } from '../../src/pipeline/stages/withdrawal-check.js';
import { removeLinkedEwallet, asksRemoveEwallet, tooManyPendingDeposits } from '../../src/pipeline/stages/conversation.js';

describe('after "Completed": accept → closing, otherwise → teammate', () => {
  it('acceptance (TKT-0815)', () => {
    for (const t of ['thank you so much po...god blss', 'Thanks.....', 'ok po', 'Yes', 'salamat po', 'natanggap ko na po', 'noted']) expect(acceptsCompletedStatus(t), t).toBe(true);
  });
  it('not received (TKT-0806 / 0816)', () => {
    for (const t of ['Wala sya', 'wala na po pero gusto ko po pumasuk ang winihtdraw ko gcash ko', 'Completed sa history pero wala pa sya sa gcash', 'ok pero wala pa', 'scam']) expect(acceptsCompletedStatus(t), t).toBe(false);
  });
  it('requester wording with the amount (TKT-0812)', () => {
    expect(wdStillMissingReply('en', 'PHP 600')).toBe('I understand that your PHP 600 withdrawal shows as successful, but you have not received it in your GCash account. I am sorry for the inconvenience. Our senior teammate will help you to check on this case.');
  });
});
describe('TKT-0813 remove an e-wallet linked to another account', () => {
  it('matches', () => {
    expect(removeLinkedEwallet('Paano tanggalin Ang acc Doon naka link sa Isa kung acc')).toBe(true);
    expect(removeLinkedEwallet('paano mag delete ng gcash')).toBe(false);
  });
});
describe('TKT-0821 / 0818 detectors', () => {
  it('"delete withdrawal number"; "too many deposit"', () => {
    expect(asksRemoveEwallet('How to delete withdrawal number?')).toBe(true);
    expect(tooManyPendingDeposits('Too many deposit nga')).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
import { asksHowToDeposit, unsupportedMethodReply } from '../../src/pipeline/stages/conversation.js';

// Owner request 2026-10-03: "how to make dp" got the "other bank not available"
// apology first. Every general how-to-deposit gets the GCash + PayMaya guide.
describe('asksHowToDeposit', () => {
  it.each(['how to make dp', 'how to deposit', 'how can I deposit?', 'paano mag deposit', 'pano mag depo', 'how to depo',
    'how do i top up', 'paano mag cash in', 'deposit how?', 'hw to deposite', 'how to depost', 'i dont know how to make a deposit',
    'hindi ko alam paano mag deposit', 'steps to deposit'])('%s → how-to', (t) => expect(asksHowToDeposit(t)).toBe(true));
  it.each(['how to deposit via gcash', 'how to deposit using paymaya', 'can i deposit using BDO', 'how long does deposit take',
    'my deposit is pending', 'how to deposit for first deposit bonus', 'minimum deposit', 'how to withdraw', 'deposit not credited',
    'what is dp', 'Can I deposit using a payment method other than GCash or PayMaya?'])('%s → not the general how-to', (t) => expect(asksHowToDeposit(t)).toBe(false));
});

describe('unsupportedMethodReply leads with what works', () => {
  const m = [{ name: 'GCash' }, { name: 'PayMaya' }] as any;
  it('EN starts with GCash/PayMaya, not an apology', () => {
    const r = unsupportedMethodReply(['BDO'], m, 'en', 'deposit');
    expect(r.startsWith('You can deposit')).toBe(true);
    expect(r.indexOf('GCash')).toBeLessThan(r.indexOf('BDO'));
    expect(/sorry|apolog/i.test(r)).toBe(false);
  });
  it('TL starts with GCash/PayMaya', () => {
    const r = unsupportedMethodReply(['BDO'], m, 'tl', 'deposit');
    expect(r.indexOf('GCash')).toBeLessThan(r.indexOf('BDO'));
    expect(/pasensya/i.test(r)).toBe(false);
  });
});

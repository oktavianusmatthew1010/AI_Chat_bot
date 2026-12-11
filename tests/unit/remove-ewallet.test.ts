import { describe, it, expect } from 'vitest';
import { asksRemoveEwallet, offeredAddEwallet } from '../../src/pipeline/stages/conversation.js';

describe('asksRemoveEwallet (owner 2026-10-21, #51065)', () => {
  it.each([
    'Paano tanggalin ang dating acc sa withdrawal',
    'how do I remove my old gcash account from withdrawal?',
    'pa delete po ng gcash ko',
    'alisin ang maya account ko',
    'can you unlink my e-wallet',
    'how to delete bank account',
    'Alisin ang dating acc sa withdrawal',
  ])('yes: %s', (t) => expect(asksRemoveEwallet(t)).toBe(true));
  it.each([
    'delete my account',
    'how to withdraw via gcash',
    'change my gcash number',
    'paano mag withdraw',
    'remove my bonus',
  ])('no: %s', (t) => expect(asksRemoveEwallet(t)).toBe(false));
  it('the offer at the end of the Codary answer is recognised', () => {
    expect(offeredAddEwallet('For now, would you like me to guide you on how to add a GCash/PayMaya account?')).toBe(true);
    expect(offeredAddEwallet('Sa ngayon po, gusto ninyo bang tulungan ko kayong magdagdag ng GCash/PayMaya account?')).toBe(true);
  });
});

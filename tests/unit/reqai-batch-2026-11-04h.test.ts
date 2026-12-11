import { describe, it, expect } from 'vitest';
import { asksRemoveEwallet } from '../../src/pipeline/stages/conversation.js';
import { hasInsult, isLossComplaint } from '../../src/pipeline/stages/gate.js';

describe('TKT-0768 / TKT-0769 (2026-11-04 batch h)', () => {
  it('0768: "deactivate my registered withdrawal account" is the remove-e-wallet question', () => {
    expect(asksRemoveEwallet('How can I deactivate my registered withdrawal account')).toBe(true);
    expect(asksRemoveEwallet('How can I withdraw?')).toBe(false);
  });
  it('0769: "asooo kayo", "baboy", "buwaya" are insults; "dedzpin" is a loss complaint', () => {
    for (const t of ['asooo kayo', 'Hiii mga baboy asoo', 'Mga buwaya kayo']) expect(hasInsult(t), t).toBe(true);
    expect(isLossComplaint('bakit puro LNG dedzpin asooo')).toBe(true);
    expect(hasInsult('asa po kayo')).toBe(false);
  });
});

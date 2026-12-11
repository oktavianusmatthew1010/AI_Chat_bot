// ReqAI TKT-0925: the licensed-site line never starts with "Certainly" / "Tiyak" (reads as agreeing with "Scammer").
import { describe, it, expect } from 'vitest';
import { softenLegitOpener } from '../../src/pipeline/stages/conversation.js';
describe('TKT-0925 legit-site opener', () => {
  it('rewrites the opener in both languages, keeps the rest', () => {
    expect(softenLegitOpener('I can hear how upset you are. Certainly 😊 Our website is fully licensed.')).toBe('I can hear how upset you are. We would like to assure you that our website is fully licensed.');
    expect(softenLegitOpener('Naiintindihan po namin. Tiyak 😊 Ang aming site ay ganap na lisensyado.')).toBe('Naiintindihan po namin. Nais po naming ipabatid na ang aming site ay ganap na lisensyado.');
    expect(softenLegitOpener('Certainly! You can withdraw anytime.')).toBe('Certainly! You can withdraw anytime.');
  });
});

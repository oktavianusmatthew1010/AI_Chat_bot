// MYR answers in Malay (owner 2026-11-16, staging).
import { describe, it, expect } from 'vitest';
import { localLangFor, readsAsLocal, writtenInLocal, REPLY_STYLE } from '../../src/pipeline/stages/market-lang.js';

describe('MYR → Malay', () => {
  it('the MYR / Malaysia market is Malay; the others are unchanged', () => {
    expect(localLangFor('MYR', 'MYR')).toEqual({ code: 'ms', name: 'Malay' });
    expect(localLangFor('MALAYSIA', null).code).toBe('ms');
    expect(localLangFor('MY', 'MXN').code).toBe('es'); // "MY" was Mexico's code here — the name decides
    expect(localLangFor('BDT', 'BDT').code).toBe('bn');
    expect(localLangFor('THB', 'THB').code).toBe('th');
    expect(localLangFor('PH', 'PHP').code).toBe('tl');
    expect(REPLY_STYLE.ms).toMatch(/Malay/);
  });
  it('reads a Malay message as Malay, an English one not', () => {
    for (const t of ['Saya sudah deposit tapi duit belum masuk', 'macam mana nak keluarkan duit?', 'terima kasih', 'Kenapa akaun saya tak boleh login'])
      expect(readsAsLocal(t, 'ms')).toBe(true);
    for (const t of ['I already deposited but it is not credited', 'How do I withdraw?', 'thank you'])
      expect(readsAsLocal(t, 'ms')).toBe(false);
  });
  it('a reply written in Malay counts as Malay; Tagalog does not', () => {
    expect(writtenInLocal('Terima kasih! Sila tunggu sebentar, saya akan semak akaun anda.', 'ms')).toBe(true);
    expect(writtenInLocal('Salamat po! Pakihintay lang po, iche-check ko ang account ninyo.', 'ms')).toBe(false);
  });
});

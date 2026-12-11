// Indonesian markets answer in Indonesian (owner 2026-11-17, optimark).
import { describe, it, expect } from 'vitest';
import { localLangFor, readsAsLocal, writtenInLocal, REPLY_STYLE } from '../../src/pipeline/stages/market-lang.js';

describe('Indonesian market language', () => {
  it('IDR / Indonesia market is Indonesian; the others are unchanged', () => {
    expect(localLangFor('IDR', 'IDR')).toEqual({ code: 'id', name: 'Indonesian' });
    expect(localLangFor('ID', null).code).toBe('id');
    expect(localLangFor('MYR', 'MYR').code).toBe('ms');
    expect(localLangFor('PH', 'PHP').code).toBe('tl');
    expect(REPLY_STYLE.id).toMatch(/Indonesian/);
  });
  it('markets.default_lang wins over the name/code (RRFX is filed under code PH)', () => {
    expect(localLangFor('PH', 'RRFX', 'id').code).toBe('id');
    expect(localLangFor('JAVA', 'JAVAFX', 'id').code).toBe('id');
    // 'en' / 'tl' / unknown default_lang keep the old name/code behaviour.
    expect(localLangFor('PH', 'PHP', 'en').code).toBe('en'); // chosen language wins
    expect(localLangFor('BDT', 'BDT', 'en').code).toBe('en'); // chosen language wins (owner 2026-11-17)
    expect(localLangFor('BDT', 'BDT', null).code).toBe('bn');
    expect(localLangFor('PH', 'RRFX', 'xx').code).toBe('id'); // Indonesian default (owner 2026-11-17)
    expect(localLangFor('PH', 'RRFX', null).code).toBe('id');
    expect(localLangFor('KZ', 'Kaizen', null).code).toBe('id');
  });
  it('reads an Indonesian message as Indonesian, an English one not', () => {
    for (const t of ['halo', 'Apa itu futures?', 'gimana cara tarik dana?', 'terima kasih', 'kenapa akun saya gak bisa login', 'Saya sudah setor tapi saldo belum masuk'])
      expect(readsAsLocal(t, 'id')).toBe(true);
    for (const t of ['I already deposited but it is not credited', 'How do I withdraw?', 'thank you', 'what is futures trading'])
      expect(readsAsLocal(t, 'id')).toBe(false);
  });
  it('a reply written in Indonesian counts as Indonesian; Tagalog does not', () => {
    expect(writtenInLocal('Terima kasih! Mohon tunggu sebentar, saya akan cek akun Anda.', 'id')).toBe(true);
    expect(writtenInLocal('Salamat po! Pakihintay lang po, iche-check ko ang account ninyo.', 'id')).toBe(false);
  });
});

// extra_faq_intents (owner 2026-11-17: RRFX general questions classify as 'other').
import { decide } from '../../src/pipeline/stages/decide.js';
describe('per-market extra FAQ intents', () => {
  const reply = { reply: 'x', confidence: 0.9, grounded: true } as never;
  const base = { accountSpecific: false, retrievalEmpty: false, reply };
  it("'other' auto-sends only when the market allows it", () => {
    expect(decide({ ...base, intent: 'other' }).action).toBe('handoff');
    expect(decide({ ...base, intent: 'other', extraAllowedIntents: ['other'] }).action).toBe('auto_send');
  });
  it('account / dispute intents can never be added', () => {
    for (const i of ['balance_inquiry', 'withdrawal_delayed', 'complaint', 'kyc_verification'])
      expect(decide({ ...base, intent: i, extraAllowedIntents: [i] }).action).toBe('handoff');
  });
  it('account-specific and ungrounded still hand off', () => {
    expect(decide({ ...base, intent: 'other', accountSpecific: true, extraAllowedIntents: ['other'] }).action).toBe('handoff');
    expect(decide({ ...base, intent: 'other', reply: { reply: 'x', confidence: 0.9, grounded: false } as never, extraAllowedIntents: ['other'] }).action).toBe('handoff');
  });
});

describe('English market (owner 2026-11-17: never Tagalog on a new market)', () => {
  it('a non-PH market with default_lang en is English, not Tagalog', async () => {
    const { localLangFor } = await import('../../src/pipeline/stages/market-lang.js');
    expect(localLangFor('KZ', 'Kaizen', 'en').code).toBe('en');
    expect(localLangFor('KZ', 'Kaizen', 'id').code).toBe('id');
    expect(localLangFor('KZ', 'Kaizen', 'ms').code).toBe('ms');
  });
  it('Tagalog only when chosen (or a PHP-named market without a language)', async () => {
    const { localLangFor } = await import('../../src/pipeline/stages/market-lang.js');
    expect(localLangFor('PH', 'PHP', 'en').code).toBe('en'); // chosen language wins
    expect(localLangFor('PH', 'PHP', 'tl').code).toBe('tl');
    expect(localLangFor('PH', 'RRFX', 'id').code).toBe('id');
  });
  it('Tagalog text is not "written in" an English market', async () => {
    const { writtenInLocal } = await import('../../src/pipeline/stages/market-lang.js');
    expect(writtenInLocal('Hello po! Ano po ang maitutulong ko?', 'en')).toBe(false);
    expect(writtenInLocal('Hi! How can I help you today?', 'en')).toBe(true);
  });
});

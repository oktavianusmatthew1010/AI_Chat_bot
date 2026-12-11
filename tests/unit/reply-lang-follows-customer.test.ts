// Owner 2026-12-04: "jika pertanyaan dalam bahasa indonesia, maka reply juga
// dalam bahasa indonesia, jika dalam bahasa inggris baru ke bahasa inggris".
// Live misses: conv 1707 "Ya, Live Agent" and conv 1737 "kacau sekali" were
// answered in English on Indonesian markets.
import { describe, it, expect } from 'vitest';
import { localMarketReplyLang, readsAsLocal } from '../../src/pipeline/stages/market-lang.js';
import { readsAsEnglish } from '../../src/pipeline/stages/detect.js';

const pick = (text: string, cur: string | null, local: 'id' | 'en' | 'ms' = 'id', o: { neutral?: boolean; detected?: string; req?: 'en' | null } = {}) =>
  localMarketReplyLang({ text, local, cur, req: o.req ?? null, neutral: !!o.neutral, detected: o.detected ?? 'en', readsAsEnglish });

describe('reply language follows the customer (Indonesian market)', () => {
  it.each(['Ya, Live Agent', 'kacau sekali', 'barangnya rusak', 'paket hilang', 'parah banget', 'pesanan saya belum datang', 'deposit gagal', 'tolong kembalikan uang saya', 'SPIN'])(
    'Indonesian / ambiguous "%s" → id, even after an English turn', (t) => {
      expect(pick(t, 'en')).toBe('id');
      expect(pick(t, null)).toBe('id');
    });
  it.each(['How do I withdraw?', 'I already deposited but it is not credited', 'thank you', 'can I talk to a human agent', 'my order has not arrived yet', 'withdrawal status please'])(
    'English "%s" → en', (t) => expect(pick(t, 'id')).toBe('en'));
  it('a neutral turn (ok / username / amount) keeps the running language', () => {
    expect(pick('ok', 'en', 'id', { neutral: true })).toBe('en');
    expect(pick('ok', 'id', 'id', { neutral: true })).toBe('id');
  });
  it('an explicit "english please" always wins', () => expect(pick('bisa pakai bahasa inggris? english please', 'id', 'id', { req: 'en' })).toBe('en'));
  it('English market: always English, even for Indonesian text (owner 2026-12-05)', () => {
    expect(pick('barang saya belum sampai', 'en', 'en')).toBe('en');
    expect(pick('barang saya belum sampai', 'id', 'en')).toBe('en');
    expect(pick('halo kak', null, 'en')).toBe('en');
    expect(pick('where is my order', 'id', 'en')).toBe('en');
    expect(pick('gcash maya', 'en', 'en')).toBe('en');
  });
});

describe('readsAsEnglish is strict; Indonesian markers are wider', () => {
  it.each(['kacau sekali', 'barangnya rusak', 'deposit gagal', 'spin', 'mantap'])('"%s" is not English', (t) => expect(readsAsEnglish(t)).toBe(false));
  it.each(['Live Agent', 'thanks', 'how to reset my password', 'where is my money'])('"%s" is English', (t) => expect(readsAsEnglish(t)).toBe(true));
  it.each(['Ya, Live Agent', 'kacau sekali', 'pesanan belum datang', 'paket hilang', 'barang rusak'])('"%s" reads as Indonesian', (t) => expect(readsAsLocal(t, 'id')).toBe(true));
  it.each(['How do I withdraw?', 'thank you', 'what is futures trading', 'I need help with my account'])('"%s" does not read as Indonesian', (t) => expect(readsAsLocal(t, 'id')).toBe(false));
});

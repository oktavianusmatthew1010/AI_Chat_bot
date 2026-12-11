import { describe, it, expect } from 'vitest';
import { compareKnowledge, normKb, hasKbDuplicates, sanitizeVariant, variantSource, variantTag } from '../../src/ingest/kb-dedupe.js';
import { withHouseRules, REPLY_STYLE } from '../../src/pipeline/stages/market-lang.js';

// owner 2026-12-08: same / overlapping knowledge is reported before an upload is saved.
const deposit = 'Cara deposit: buka menu Dompet, pilih Deposit, masukkan nominal minimal 100 ribu, lalu transfer ke rekening virtual yang muncul. Saldo masuk otomatis dalam 5 menit.';
const withdraw = 'Penarikan dana diproses maksimal 1x24 jam hari kerja setelah verifikasi akun selesai. Penarikan hanya ke rekening atas nama pemilik akun yang sudah terdaftar.';
const existing = [
  { id: 1, source: 'sop-deposit.pdf', heading: 'Deposit', text: deposit, category: 'sop' },
  { id: 2, source: 'faq-withdraw', heading: 'Withdraw', text: withdraw, category: 'handbook' },
];

describe('knowledge duplicate check', () => {
  it('normalises case, punctuation and URL paths', () => {
    expect(normKb('Cara DEPOSIT:  buka menu!')).toBe('cara deposit buka menu');
    expect(normKb('lihat https://x.com/a/b?c=1 ya')).toBe('lihat https x com ya');
  });
  it('identical content (other case / spacing / punctuation) → same', () => {
    const r = compareKnowledge([{ heading: null, text: deposit.toUpperCase().replace(/,/g, ' ') }], existing);
    expect(r.same).toBe(1);
    expect(r.matches[0]).toMatchObject({ source: 'sop-deposit.pdf', kind: 'same', score: 1 });
  });
  it('a lightly edited copy → similar, with the share already present', () => {
    const edited = withdraw.replace('1x24 jam hari kerja', '2x24 jam').replace('sudah terdaftar', 'terverifikasi di aplikasi');
    const r = compareKnowledge([{ heading: null, text: edited }], existing);
    expect(r.similar).toBe(1);
    expect(r.matches[0]!.score).toBeGreaterThanOrEqual(0.6);
    expect(r.matches[0]!.score).toBeLessThan(0.9);
  });
  it('a part inside a longer existing chunk → reported', () => {
    const r = compareKnowledge([{ heading: null, text: 'Penarikan dana diproses maksimal 1x24 jam hari kerja setelah verifikasi akun selesai.' }], existing);
    expect(r.same + r.similar).toBe(1);
  });
  it('new content → nothing to confirm', () => {
    const r = compareKnowledge([{ heading: null, text: 'Bonus referral diberikan 10% dari deposit pertama teman yang Anda undang, berlaku untuk 30 hari setelah pendaftaran.' }], existing);
    expect(r.same + r.similar).toBe(0);
    expect(hasKbDuplicates({ ...r, replaces: null })).toBe(false);
    expect(hasKbDuplicates({ ...r, replaces: { source: 'x', chunks: 3 } })).toBe(true);
  });
  it('short titles that only share words are not flagged; identical ones are', () => {
    const ex = [{ id: 9, source: 'web', heading: null, text: 'Waktu Terbaik untuk Trading XAUUSD', category: 'handbook' }];
    expect(compareKnowledge([{ heading: null, text: 'Waktu Terbaik untuk Trading Emas' }], ex).matches).toEqual([]);
    expect(compareKnowledge([{ heading: null, text: 'waktu terbaik untuk trading xauusd' }], ex).same).toBe(1);
  });
  it('groups matches by source', () => {
    const r = compareKnowledge([{ heading: null, text: deposit }, { heading: null, text: withdraw }, { heading: null, text: deposit }], existing);
    expect(r.parts).toBe(3);
    expect(r.bySource[0]).toMatchObject({ source: 'sop-deposit.pdf', same: 2 });
    expect(r.bySource[1]).toMatchObject({ source: 'faq-withdraw', same: 1 });
  });
});

// QA 2026-12-08: same question, different (sales) answer → "save as answer variant".
describe('answer variants', () => {
  it('needs a label; trims and caps', () => {
    expect(sanitizeVariant(null)).toBeNull();
    expect(sanitizeVariant({ label: '  ' })).toMatch(/nama varian/);
    expect(sanitizeVariant({ label: ' Sales ', when: '  customer  tertarik daftar ' })).toEqual({ label: 'Sales', when: 'customer tertarik daftar' });
    expect((sanitizeVariant({ label: 'x'.repeat(99) }) as { label: string }).label).toHaveLength(40);
  });
  it('own source name (never replaces the original) and an AI-readable tag', () => {
    expect(variantSource('faq-deposit ', { label: 'Sales' })).toBe('faq-deposit — varian Sales');
    expect(variantTag({ label: 'Sales', when: 'customer tertarik daftar' })).toBe('[Answer variant "Sales" — use when: customer tertarik daftar. Other answers to the same question exist in the knowledge base; use the one that best fits this customer\'s situation.]');
    expect(variantTag({ label: 'Sales' }).startsWith('[Answer variant "')).toBe(true);
  });
});

// QA 2026-12-08: house rules (AI Memory) must beat the built-in "Bapak/Ibu / Anda, never kamu" style.
describe('house rules over the language style', () => {
  it('no rules → style unchanged', () => {
    expect(withHouseRules(REPLY_STYLE.id, '')).toBe(REPLY_STYLE.id);
    expect(withHouseRules(REPLY_STYLE.id, null)).toBe(REPLY_STYLE.id);
  });
  it('rules → appended as overriding', () => {
    const s = withHouseRules(REPLY_STYLE.id, 'Pakai aku/kamu, jangan Anda.');
    expect(s.startsWith(REPLY_STYLE.id)).toBe(true);
    expect(s).toContain('OVERRIDE');
    expect(s).toContain('Pakai aku/kamu, jangan Anda.');
  });
});

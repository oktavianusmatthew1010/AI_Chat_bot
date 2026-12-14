// FAQ fast path (owner 2026-11-17: reply under 3 s).
import { describe, it, expect } from 'vitest';
import { extractFaqPairs, normalizeQuestion } from '../../src/retrieval/faq.js';
import { faqMatchIsConfident, rrfxFaqHeading } from '../../src/pipeline/stages/faq-fast.js';

const CSV = [
  'Category,Title,Content Update (Service),Content Update (Sales),Status',
  'About,Apa Itu RRFX?,"PT RRFX adalah pialang, berjangka.\nBaris dua.",sales text,Sudah Revisi',
  'Akun,Mengapa Akun Saya Terblokir?,,,Tidak Perlu FAQ',
  'Akun,Bagaimana Cara Mengubah Email?,ada isi,,Hold',
  'Trading,Apakah di RRFX terdapat Slippage?,ada isi tapi belum direview,,',
  'Dana,Bagaimana Cara Withdrawal?,"Login, pilih ""Withdrawal"".",x,Sudah Revisi',
].join('\n');

describe('FAQ sheet → approved pairs', () => {
  it('keeps only approved rows, uses the first answer column, keeps quoted commas/newlines', () => {
    const p = extractFaqPairs(CSV);
    expect(p.map((x) => x.question)).toEqual(['Apa Itu RRFX?', 'Bagaimana Cara Withdrawal?']);
    expect(p[0]!.answer).toBe('PT RRFX adalah pialang, berjangka.\nBaris dua.');
    expect(p[1]!.answer).toBe('Login, pilih "Withdrawal".');
    expect(p[0]!.category).toBe('About');
  });
  it('a sheet without a status column keeps every answered row; a non-FAQ sheet yields nothing', () => {
    expect(extractFaqPairs('Question,Answer\nA?,a\nB?,\nC?,c').map((x) => x.question)).toEqual(['A?', 'C?']);
    expect(extractFaqPairs('name,amount\nfoo,1')).toEqual([]);
  });
  it('a menu button text matches its question exactly after normalising', () => {
    expect(normalizeQuestion('Apa Itu RRFX?')).toBe(normalizeQuestion('apa itu rrfx'));
  });
});

describe('fast-path confidence rule', () => {
  const m = (score: number, margin: number, exact = false) => ({ entry: {} as never, score, margin, exact });
  it('exact always; close paraphrase with a clear lead; never a near-tie', () => {
    expect(faqMatchIsConfident(m(1, 1, true))).toBe(true);
    expect(faqMatchIsConfident(m(0.797, 0.162))).toBe(true);   // "cara withdraw gimana?"
    expect(faqMatchIsConfident(m(0.744, 0.018))).toBe(false);  // "berapa lama proses buka akun live?" → demo
    expect(faqMatchIsConfident(m(0.776, 0.03))).toBe(false);   // "syarat buka akun live" → wrong question
    expect(faqMatchIsConfident(m(0.666, 0.072))).toBe(false);  // "cara cancel withdrawal"
    expect(faqMatchIsConfident(null)).toBe(false);
  });
});

describe('RRFX exact SOP questions', () => {
  it('matches RRFX widgets without accepting another market, brand or question', () => {
    expect(rrfxFaqHeading('PH', 'RRFX1', 'Apa Itu RRFX?')).toBe('Apa Itu RRFX?');
    expect(rrfxFaqHeading('PH', 'RRFX', 'Apa manfaat akun demo RRFX?')).toBe('Manfaat Akun Demo');
    expect(rrfxFaqHeading('JAVA', 'RRFX1', 'Apa Itu RRFX?')).toBeUndefined();
    expect(rrfxFaqHeading('PH', 'WINMAYA', 'Apa Itu RRFX?')).toBeUndefined();
    expect(rrfxFaqHeading('PH', 'RRFX1', 'Apa itu RRFX dan berapa bonusnya?')).toBeUndefined();
  });
});

import { describe, it, expect } from 'vitest';
import { groupDuplicates, queryTerms, snippetAround, type Hit } from '../../src/ingest/kb-search.js';

const h = (id: string, source: string, title: string | null, text: string, faq = false): Hit => ({ id, source, category: 'sop', company: null, title, text, faq });
const DEP = 'Masuk ke menu Deposit di Client Area, pilih metode pembayaran, masukkan nominal minimal Rp 100.000 lalu konfirmasi dan unggah bukti transfer.';

describe('kb search', () => {
  it('terms: normalised, deduped, max 6', () => {
    expect(queryTerms('Cara DEPOSIT, deposit!')).toEqual(['cara', 'deposit']);
  });
  it('snippet centres on the first match', () => {
    const s = snippetAround('a '.repeat(300) + 'deposit minimal', ['deposit'], 60);
    expect(s).toContain('deposit');
    expect(s.startsWith('…')).toBe(true);
  });
  it('FAQ pair and its own chunk in one file = one entry, not a duplicate', () => {
    const r = groupDuplicates([h('f:1', 'faq.csv', 'Bagaimana cara deposit?', `Bagaimana cara deposit?\n${DEP}`, true), h('c:9', 'faq.csv', 'Bagaimana cara deposit?', `Bagaimana cara deposit?\n${DEP}`)]);
    expect(r.items.map((x) => x.id)).toEqual(['f:1']);
    expect(r.groups).toEqual([]);
  });
  it('FAQ pair vs a section chunk of the same file is not a duplicate', () => {
    const r = groupDuplicates([h('f:1', 'FAQ.csv', 'Bagaimana cara deposit?', `Bagaimana cara deposit?\n${DEP}`, true), h('c:9', 'FAQ.csv', 'Panduan Pemula', `## Bagaimana cara deposit?\n${DEP}`)]);
    expect(r.groups).toEqual([]);
  });
  it('same answer in two files → one "same" group', () => {
    const r = groupDuplicates([h('f:1', 'faq-a.csv', 'Bagaimana cara deposit?', `Bagaimana cara deposit?\n${DEP}`, true), h('c:5', 'sop-b.pdf', 'Deposit', DEP)]);
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0]!.kind).toBe('same');
  });
  it('same question title in two files → same', () => {
    const r = groupDuplicates([h('f:1', 'a.csv', 'Bagaimana cara deposit?', 'jawaban satu', true), h('f:2', 'b.csv', 'Bagaimana cara deposit?', 'jawaban dua yang berbeda', true)]);
    expect(r.groups[0]?.kind).toBe('same');
  });
  it('unrelated deposit topics are not grouped', () => {
    const r = groupDuplicates([h('c:1', 'a', 'Deposit', DEP), h('c:2', 'b', 'Bonus deposit', 'Bonus deposit 50% berlaku untuk deposit pertama minimal Rp 500.000 dan wajib turnover 10 kali sebelum penarikan.')]);
    expect(r.groups).toEqual([]);
  });
});

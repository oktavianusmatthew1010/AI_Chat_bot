import { describe, it, expect } from 'vitest';
import { splitQa } from '../../src/ingest/qa-split.js';
import { chunkText } from '../../src/ingest/knowledge.js';
import { dateContext, usSummerTime } from '../../src/lib/date-context.js';
import { readsAsLocal } from '../../src/pipeline/stages/market-lang.js';

describe('FAQ split per question (UAT 2026-12-02)', () => {
  const doc = '# Registrasi\n## Bagaimana cara daftar di Desktop? 1. Buka web 2. Pilih Buka Akun ## Bagaimana cara daftar di Mobile? 1. Buka app 2. Daftar ## Apa saja persyaratan registrasi? Dokumen: 1. KTP 2. Selfie';
  it('one pair per "## question", steps one per line', () => {
    const p = splitQa(doc);
    expect(p.map((x) => x.question)).toEqual(['Bagaimana cara daftar di Desktop?', 'Bagaimana cara daftar di Mobile?', 'Apa saja persyaratan registrasi?']);
    expect(p[0]!.answer).toBe('1. Buka web\n2. Pilih Buka Akun');
    expect(p[2]!.category).toBe('Registrasi');
  });
  it('chunkText cuts a FAQ per question, leaves other text alone', () => {
    expect(chunkText(doc).map((c) => c.heading)).toHaveLength(3);
    expect(chunkText('# Judul\nIsi biasa tanpa pertanyaan.\n\n## Bagian\nIsi.').length).toBeLessThanOrEqual(2);
  });
});

describe('date context (UAT QA-CLI-035)', () => {
  it('US summer time 2026: 8 Mar – 1 Nov', () => {
    const s = usSummerTime(2026);
    expect(s.start.toISOString().slice(0, 10)).toBe('2026-03-08');
    expect(s.end.toISOString().slice(0, 10)).toBe('2026-11-01');
  });
  it('names next Monday and its period', () => {
    const t = dateContext({ tz: 'Asia/Jakarta', tzLabel: 'WIB', tradingHours: true, now: new Date('2026-11-18T03:00:00Z') });
    expect(t).toContain('TODAY: Rabu, 18 November 2026');
    expect(t).toContain('Senin, 23 November 2026 = Winter Time');
  });
});

describe('Indonesian detection (UAT QA-CLI-031)', () => {
  it.each(['lupa password mt5', 'cara ganti password', 'tambah akun di hp gimana'])('%s reads as Indonesian', (t) => expect(readsAsLocal(t, 'id')).toBe(true));
});

import { expect, test } from 'vitest';
import { splitQa } from '../../src/ingest/qa-split.js';
import { chunkText } from '../../src/ingest/knowledge.js';
import { ensureCoverage, sourceLines } from '../../src/ingest/coverage.js';

// Tally "AI Chat System.xlsx" (2026-12-13): the refiner wrote simple Q&As as "# Question"
// next to "## Guide" sections; splitQa treated every "# …" as a category and dropped its answer.
const REFINED = `# Bagaimana cara login?
Untuk Login, silahkan langsung klik MASUK di website kami.

# Cara klaim BONUS VIP dimana?
Untuk klaim BONUS VIP silahkan masuk ke menu AKUN, pilih Pusat Akun dan klaim di bagian "VIP saya".

# Panduan
## Cara isi Form Deposit (Mobile)
1. Klik [DEPOSIT] di pojok kiri bawah halaman.
## Cara isi Form Penarikan (Mobile)
1. Klik [PENARIKAN].
## Cara klaim promosi (Mobile)
1. Klik [PROMO] di bagian bawah halaman.`;

test('a "# Question" with its own answer is a pair, not a category', () => {
  const pairs = splitQa(REFINED);
  expect(pairs.map((p) => p.question)).toEqual([
    'Bagaimana cara login?', 'Cara klaim BONUS VIP dimana?',
    'Cara isi Form Deposit (Mobile)', 'Cara isi Form Penarikan (Mobile)', 'Cara klaim promosi (Mobile)',
  ]);
  expect(pairs[1]!.answer).toContain('VIP saya');
  expect(pairs[2]!.category).toBe('Panduan');
});

test('chunkText keeps every question of the mixed document', () => {
  const all = chunkText(REFINED).map((c) => c.text).join('\n');
  for (const q of ['Bagaimana cara login', 'BONUS VIP', 'Form Deposit', 'Form Penarikan', 'klaim promosi']) expect(all).toContain(q);
});

test('ensureCoverage stores a dropped source line as-is and reports it', () => {
  const source = 'Questions,Answers\ncara klaim BONUS VIP dimana?,Masuk ke menu AKUN lalu Pusat Akun bagian VIP saya\nCara cek RTP?,Mobile: menu Home lalu ikon plus lalu RTP Live Slot';
  const chunks = [{ heading: null, text: 'Cara cek RTP? Mobile: pilih menu Home, klik ikon +, lalu RTP Live Slot.' }];
  const r = ensureCoverage(source, chunks, (heading, text) => ({ heading, text }));
  expect(r.coverage).toEqual({ lines: 2, recovered: 1 });
  expect(r.chunks).toHaveLength(2);
  expect(r.chunks[1]!.text).toContain('BONUS VIP');
});

test('a fully covered upload adds nothing', () => {
  const source = '# Bagaimana cara login?\nUntuk Login, silahkan langsung klik MASUK di website kami.';
  const r = ensureCoverage(source, chunkText(source), (heading, text) => ({ heading, text }));
  expect(r.coverage.recovered).toBe(0);
  expect(sourceLines(source)).toHaveLength(2);
});

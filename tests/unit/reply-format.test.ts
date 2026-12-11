import { describe, it, expect } from 'vitest';
import { formatReplyLayout, stripMarkdown } from '../../src/pipeline/stages/reply-format.js';

describe('reply layout (owner 2026-11-27)', () => {
  it('splits an inline numbered list and moves the closing sentence out', () => {
    const out = formatReplyLayout('Langkah-langkah berikut: 1. Buka aplikasi; 2. Pilih "Withdrawal"; 3. Pilih "Submit". Jika ada pertanyaan, silakan tanya! 😊');
    expect(out).toBe('Langkah-langkah berikut:\n1. Buka aplikasi\n2. Pilih "Withdrawal"\n3. Pilih "Submit".\n\nJika ada pertanyaan, silakan tanya! 😊');
  });
  it('turns ## headings into bold paragraphs and bullets into lines', () => {
    const out = formatReplyLayout('## Apa Itu Futures? Futures adalah kontrak. ## Kelebihan? Ada manfaat: 🔹 **Likuid**   Volume besar. 🔹 **Leverage**');
    expect(out).toContain('**Apa Itu Futures?**\nFutures adalah kontrak.');
    expect(out).toContain('\n\n**Kelebihan?**\n');
    expect(out).toContain('\n🔹 **Likuid**\nVolume besar.\n🔹 **Leverage**');
  });
  it('leaves numbers that are not list markers alone', () => {
    const t = 'Minimum deposit Rp 1.000.000, versi 2.5, jam 1.30 siang.';
    expect(formatReplyLayout(t)).toBe(t);
    expect(formatReplyLayout('Hanya 1. satu poin di sini.')).toBe('Hanya 1. satu poin di sini.');
  });
  it('needs the numbers in order', () => {
    const t = 'Pilih 2. lalu 1. lalu selesai';
    expect(formatReplyLayout(t)).toBe(t);
  });
  it('stripMarkdown for plain-text channels', () => {
    expect(stripMarkdown('**Judul**\n## Sub\nteks **tebal**')).toBe('Judul\nSub\nteks tebal');
  });
});

describe('reply layout — closing sentence after the last step', () => {
  it('moves any new sentence after a short last step to its own paragraph', () => {
    const out = formatReplyLayout('Langkah: 1. Buka aplikasi 2. Pilih "Withdrawal". Proses withdrawal maksimal 1 jam setelah diajukan. 😊');
    expect(out).toBe('Langkah:\n1. Buka aplikasi\n2. Pilih "Withdrawal".\n\nProses withdrawal maksimal 1 jam setelah diajukan. 😊');
  });
});

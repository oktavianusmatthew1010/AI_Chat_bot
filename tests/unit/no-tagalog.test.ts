import { describe, it, expect } from 'vitest';
import { looksTagalog } from '../../src/pipeline/stages/no-tagalog.js';

describe('looksTagalog', () => {
  it('flags Tagalog and half-translated Tagalog', () => {
    expect(looksTagalog('Sige po, tutulungan ko kayo! Alin po ang kailangan ninyo')).toBe(true);
    expect(looksTagalog('Sige Bapak/Ibu, saya akan membantu Anda! Alin yang Anda butuhkan')).toBe(true);
  });
  it('leaves Indonesian, Malay and English alone', () => {
    for (const t of [
      'Baik Bapak/Ibu, saya bantu. Mana yang Anda butuhkan: 1. Membuat akun baru 2. Masuk ke akun yang sudah ada',
      'Untuk buka akun baru, kamu bisa ikuti langkah-langkah ini. Kalau ada yang kurang jelas, tanya aja ya!',
      'Dana masuk di rekening Anda, silakan cek lagi. Kasi tau kalau belum masuk ya kak.',
      'Sila tunggu sebentar, kami sedang semak akaun anda.',
      'Sure, I can help. Which one do you need: 1. Register a new account 2. Log in to your existing account',
      'Pesanan ORD-261127-XG5PX sudah dikirim, resi JNE12131312.',
    ]) expect(looksTagalog(t)).toBe(false);
  });
});

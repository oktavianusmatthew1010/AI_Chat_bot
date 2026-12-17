import { describe, it, expect } from 'vitest';
import { languageNeutral } from '../../src/pipeline/stages/market-lang.js';

// JavaFX QA 2026-12-08 (spreadsheet "JAVA_Feedback/Review Chatbot Centralized").
describe('CLI-037: a bank-account list is sent as written, not translated', () => {
  const usd = '- BCA USD: 035-311-5585\n- Mandiri USD: 122-00-8999-8689\n- BRI USD: 0206-02-002288-30-5\n- BNI USD: 666-888-1430\n- CIMB NIAGA USD: 8002-0335-0840';
  const idr = '- BCA IDR: 035 316 4411\n- MANDIRI IDR: 122 00 9999 6889\n- BRI IDR: 0206 01 015779 30 7';
  it('lists of labels + numbers are language-neutral', () => {
    expect(languageNeutral(usd)).toBe(true);
    expect(languageNeutral(idr)).toBe(true);
    expect(languageNeutral('https://www.javafx.co.id/contact')).toBe(true);
  });
  it('real sentences are not', () => {
    expect(languageNeutral('Please transfer to the account below.\n- BCA USD: 035-311-5585')).toBe(false);
    expect(languageNeutral('Withdrawal is processed within 1 hour on weekdays.')).toBe(false);
    expect(languageNeutral('Deposit minimal 100 dolar')).toBe(false);
    expect(languageNeutral('')).toBe(false);
  });
});

import { draftSupportedByChunks, draftEvidence } from '../../src/pipeline/stages/evidence-overlap.js';
import { TONE_PRESETS } from '../../src/config/store.js';

describe('CLI-007: a draft taken from the FAQ is sent (non-casino), not asked-then-handed-off', () => {
  const chunks = [
    'Kenapa withdrawal yang saya request Jumat malam atau Sabtu belum diproses?\nWithdrawal dapat diproses 24 jam pada hari Senin–Jumat, termasuk tanggal merah. Withdrawal yang diajukan pada hari Sabtu atau Minggu akan diproses pada hari kerja berikutnya. Withdrawal diproses max 1 jam setelah submit.',
    'Kenapa withdrawal saya belum masuk ke rekening?\nWithdrawal diproses maksimal 1 jam setelah request diajukan. Jika sudah melewati waktu tersebut dan dana belum masuk, silakan hubungi Customer Service untuk dilakukan pengecekan.',
  ];
  it('the real rejected draft (handoff_audit #146) is supported', () => {
    const draft = 'Saya mengerti, dan saya mohon maaf atas ketidaknyamanan ini. Withdrawal yang diajukan pada hari Sabtu akan diproses pada hari kerja berikutnya, jadi kemungkinan besar akan diproses hari Senin. Jika sudah lebih dari satu jam setelah pengajuan dan dana belum masuk, silakan hubungi Customer Service untuk pengecekan lebih lanjut. 😊';
    expect(draftSupportedByChunks(draft, chunks)).toBe(true);
  });
  it('a number not in the knowledge blocks it', () => {
    const draft = 'Withdrawal yang diajukan pada hari Sabtu akan diproses pada hari kerja berikutnya, paling lambat 3 jam setelah submit.';
    expect(draftEvidence(draft, chunks).numbersOk).toBe(false);
    expect(draftSupportedByChunks(draft, chunks)).toBe(false);
  });
  it('an unrelated free-form draft is not supported', () => {
    expect(draftSupportedByChunks('Untuk pertanyaan tersebut, mohon hubungi tim kami melalui email agar dapat dibantu lebih lanjut ya.', chunks)).toBe(false);
  });
});

describe('CLI-007 / CLI-011: tone presets carry no Tagalog samples', () => {
  it('no "po" phrases in any preset', () => {
    for (const t of Object.values(TONE_PRESETS)) expect(t).not.toMatch(/\b(po|pong|Sige|Nandito|kababayan)\b/);
  });
});

import { plainLinks, stripMarkdown } from '../../src/pipeline/stages/reply-format.js';
import { toWhatsAppText } from '../../src/connectors/whatsapp/client.js';
describe('CLI-010 / ADMWA-012: markdown links', () => {
  const u = 'https://www.javafxpartner.com/';
  it('[url](url) → the link once', () => {
    expect(plainLinks(`Daftar di [${u}](${u})`)).toBe(`Daftar di ${u}`);
    expect(plainLinks('Lihat [javafxpartner.com](https://javafxpartner.com)')).toBe('Lihat https://javafxpartner.com');
    expect(toWhatsAppText(`Daftar di [${u}](${u})`)).toBe(`Daftar di ${u}`);
  });
  it('a real label keeps "label: link"; plain channels too', () => {
    expect(stripMarkdown('**Partner**: [Daftar IB](https://x.co/ib)')).toBe('Partner: Daftar IB: https://x.co/ib');
    expect(plainLinks('[Kontak](www.javafx.co.id/contact)')).toBe('Kontak: www.javafx.co.id/contact');
  });
});

import { idClosing, detectClosing } from '../../src/pipeline/stages/csat.js';
describe('ADM-047: Indonesian goodbyes close the chat', () => {
  it('short goodbyes count', () => {
    for (const t of ['sudah cukup, terima kasih', 'Selesai', 'oke makasih ya', 'itu saja, terima kasih min', 'cukup sekian', 'tidak ada lagi, terima kasih']) expect(idClosing(t), t).toBe(true);
    expect(detectClosing('enough, thank you', 'sudah cukup, terima kasih')).toBe(true);
  });
  it('open issues and questions do not', () => {
    for (const t of ['deposit saya belum selesai', 'terima kasih, tapi kenapa saldo belum masuk?', 'makasih, kapan withdrawal diproses', 'withdraw tidak masuk, terima kasih', 'terima kasih atas jawabannya, tapi saya mau tanya soal biaya swap untuk akun mini dan standar']) expect(idClosing(t), t).toBe(false);
  });
});

import { javaFaqQuestion } from '../../src/pipeline/stages/java-faq.js';

describe('JAVA competition FAQ aliases', () => {
  it('maps the Indonesian and English QA variants to the approved source questions', () => {
    expect(javaFaqQuestion('JAVA', 'Saldo virtualnya dapat berapa ya?')?.question).toBe('Berapa Saldo Virtual yang diberikan?');
    expect(javaFaqQuestion('JAVA', 'Can I file an objection against the competition results?')).toEqual({
      question: 'Bisakah mengajukan keberatan atas hasil kompetisi?', lang: 'en',
    });
    expect(javaFaqQuestion('JAVAFX', 'Hadiah kompetisi apa?')?.all).toContain('Apa hadiah untuk Top 3 Kompetisi Bulanan?');
  });

  it('leaves a report of an actual dispute and other markets on normal routing', () => {
    expect(javaFaqQuestion('JAVA', 'Can I file an objection against the competition results? You changed my score')).toBeUndefined();
    expect(javaFaqQuestion('PH', 'Hadiah kompetisi apa?')).toBeUndefined();
  });
});

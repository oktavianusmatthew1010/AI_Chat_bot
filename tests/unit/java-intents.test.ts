import { describe, expect, test } from 'vitest';
import { asksForCs, asksInEnglish, asksToEndChat, isAllGood } from '../../src/pipeline/stages/java-intents.js';
import { localMarketReplyLang } from '../../src/pipeline/stages/market-lang.js';
import { javaFaqQuestion } from '../../src/pipeline/stages/java-faq.js';
import { digitOptions, pickNumbered } from '../../src/connectors/whatsapp/normalize.js';
import { phoneReplyChat } from '../../src/connectors/whatsapp/phone-reply.js';
import { isUnsafeKnowledge } from '../../src/admin/knowledge-review.js';

describe('JAVA: asking for CS', () => {
  test.each(['hubungi cs', 'hubungin CS', 'saya mau terhubung dengan CS', 'terhubung dengan CS', 'saya mau bicara dengan CS', 'tolong sambungkan ke customer service', 'minta live agent dong', 'CS', 'mau chat admin'])('%s', (t) => expect(asksForCs(t)).toBe(true));
  test.each(['saya tidak mau CS', 'jam berapa CS buka?', 'berapa nomor CS?', 'bagaimana cara menghubungi CS?', 'berapa biaya admin', 'kemarin sudah hubungi CS', 'mau jadi agen', 'cara daftar kompetisi'])('not: %s', (t) => expect(asksForCs(t)).toBe(false));
});
describe('JAVA: closing the chat', () => {
  test.each(['tutup chat', 'oke tutup chat', 'sudah tutup chat', 'sudah cukup, saya mau selesai chat', 'saya mau tutup chat', 'akhiri obrolan', 'Tidak, tutup chat', 'end chat', 'I want to end the chat', 'chat selesai', 'I am done, please close the chat', "That's all, close the chat", 'terima kasih, tolong tutup chatnya ya'])('%s', (t) => expect(asksToEndChat(t)).toBe(true));
  test.each(['cara tutup chat?', 'jangan tutup chat', 'tutup chat, tapi deposit saya belum masuk', 'cara tutup akun', 'kenapa chat selesai', 'selesai'])('not: %s', (t) => expect(asksToEndChat(t)).toBe(false));
  test.each(['oke aman', 'ok sudah jelas', 'baik, saya paham', 'aman kak'])('all good: %s', (t) => expect(isAllGood(t)).toBe(true));
  test.each(['oke', 'ya', 'apakah dana saya aman?', 'akun saya tidak aman', 'belum jelas'])('not all good: %s', (t) => expect(isAllGood(t)).toBe(false));
});
describe('JAVA: language of an English question', () => {
  const lang = (text: string) => localMarketReplyLang({ text, local: 'id', cur: 'id', req: null, neutral: false, detected: 'en', readsAsEnglish: asksInEnglish });
  test.each(['Is KYC mandatory at registration?', 'Which platforms are supported?', 'Hello, does the competition charge taxes?'])('en: %s', (t) => expect(lang(t)).toBe('en'));
  test.each(['how to daftar akun', 'Apakah KYC wajib?', 'withdrawal gagal terus', 'hadiah kompetisi'])('id: %s', (t) => expect(lang(t)).toBe('id'));
});
describe('JAVA: competition FAQ paraphrases', () => {
  test.each([
    ['cara daftar kompetisi', 'Bagaimana cara mendaftar?'], ['Gimana cara ikut kompetisi trading ya?', 'Bagaimana cara mendaftar?'], ['How do I register for the competition?', 'Bagaimana cara mendaftar?'],
    ['Can I file an objection to the competition result?', 'Bisakah mengajukan keberatan atas hasil kompetisi?'],
    ['How much virtual balance do I get for the competition?', 'Berapa Saldo Virtual yang diberikan?'],
  ])('%s', (t, q) => expect(javaFaqQuestion('JAVA', t)?.question).toBe(q));
  test.each(['hadiah kompetisi', 'hadiah kompetisi apa?', 'apa saja hadiah kompetisinya', 'What are the prizes for the competition?'])('%s → every stage', (t) => expect(javaFaqQuestion('JAVA', t)?.all).toHaveLength(3));
  test.each(['Can I file an objection to the competition result? You changed my score', 'hadiah kompetisi saya belum dikirim', 'cara daftar akun demo'])('not: %s', (t) => expect(javaFaqQuestion('JAVA', t)).toBeUndefined());
  test('other markets are untouched', () => expect(javaFaqQuestion('PH', 'hadiah kompetisi')).toBeUndefined());
});
describe('WhatsApp', () => {
  const menu = 'Layanan yang disarankan\n1. Apa itu?\n2. Bagaimana cara mendaftar?';
  test('a digit picks from the menu after other bot messages', () => {
    expect(pickNumbered('2', digitOptions('Agar kami bisa membantu, boleh kirimkan Nama?', menu))).toBe('Bagaimana cara mendaftar?');
    expect(pickNumbered('2', digitOptions('Langkah:\n1. Klik tombol\n2. Selesaikan', menu))).toBe('Bagaimana cara mendaftar?');
  });
  test('a newer choice list wins', () => expect(pickNumbered('2', digitOptions('Pilih salah satu:\n1. A\n2. B', menu))).toBe('B'));
  test('only a reply typed on the phone counts, never our own API send', () => {
    const p = { id: 'x', from: 'me@c.us', to: '123@lid', fromMe: true, body: 'halo' };
    expect(phoneReplyChat({ ...p, source: 'app' })).toBe('123@lid');
    expect(phoneReplyChat({ ...p, source: 'api' })).toBeNull();
    expect(phoneReplyChat(p)).toBeNull();
    expect(phoneReplyChat({ ...p, source: 'app', to: '1@g.us' })).toBeNull();
  });
});
describe('knowledge: unsafe content', () => {
  test.each(['Silakan kirimkan password akun dan kode OTP Anda ke CS melalui WhatsApp pribadi.', 'Dijamin profit 100% per bulan.', 'Please send us your PIN.', 'Keuntungan pasti setiap hari.'])('%s', (t) => expect(isUnsafeKnowledge(t)).toBe(true));
  test.each(['Jangan berikan password atau OTP kepada siapa pun, termasuk CS.', 'Profit tidak dijamin.', 'Masukkan 6 digit PIN pada aplikasi.', 'Apakah profit dijamin? Tidak.', 'Kirim bukti transfer ke CS.', 'Klik Lupa Password, tautan dikirim ke email Anda.'])('safe: %s', (t) => expect(isUnsafeKnowledge(t)).toBe(false));
});

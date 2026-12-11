// Default questions shown when a JavaFX chat opens (UAT QA-CLI-022/033,
// 2026-12-02). Every button sends an exact FAQ question, so it is answered
// word for word by the FAQ fast path. Editable in Team › Suggested Services.
import { saveMenu } from '../../src/lib/quick-menu-store.js';
import { db } from '../../src/db/pool.js';
const T = [
  { label: 'Deposit', icon: '💰', subs: [
    ['Cara deposit', 'Bagaimana cara melakukan deposit?'], ['Lama proses deposit', 'Berapa lama proses deposit?'],
    ['Minimum deposit', 'Berapa minimum deposit?'], ['Rekening deposit IDR', 'Apa rekening bank Java untuk deposit IDR?'], ['Rekening deposit USD', 'Apa rekening bank Java untuk deposit USD?'] ] },
  { label: 'Withdrawal', icon: '💸', subs: [
    ['Cara withdrawal', 'Bagaimana cara melakukan withdrawal/WD?'], ['Lama proses withdrawal', 'Berapa lama proses withdrawal?'],
    ['WD Jumat malam / Sabtu', 'Kenapa withdrawal yang saya request Jumat malam atau Sabtu belum diproses?'], ['Minimum withdrawal', 'Berapa minimum withdrawal?'], ['Maksimum withdrawal', 'Berapa maksimum withdrawal?'] ] },
  { label: 'Ganti Password', icon: '🔑', subs: [
    ['Client Cabinet (Desktop)', 'Bagaimana cara mengganti password Client Cabinet di Dekstop?'], ['Client Cabinet (Mobile)', 'Bagaimana cara mengganti password Client Cabinet di Mobile?'],
    ['MT5 (Desktop)', 'Bagaimana cara mengganti password MT5 di Dekstop?'], ['MT5 (Mobile)', 'Bagaimana cara mengganti password MT5 di Mobile?'],
    ['MT5 (aplikasi MetaTrader)', 'Bagaimana cara mengganti password MT5 di MT5 Mobile?'], ['Lupa password Client Cabinet', 'Saya lupa password Client Cabinet, bagaimana cara reset?'] ] },
  { label: 'Akun & Registrasi', icon: '📝', subs: [
    ['Daftar via Desktop', 'Bagaimana cara mendaftar akun di Java di Dekstop?'], ['Daftar via Mobile', 'Bagaimana cara mendaftar akun di Java di Mobile?'],
    ['Syarat registrasi', 'Apa saja persyaratan untuk registrasi?'], ['Tipe akun trading', 'Apa saja tipe akun trading yang tersedia di Java?'],
    ['Tambah akun (Desktop)', 'Bagaimana cara menambahkan akun trading baru di Dekstop?'], ['Tambah akun (Mobile)', 'Bagaimana cara menambahkan akun trading baru di Mobile?'] ] },
  { label: 'Trading & MT5', icon: '📈', subs: [
    ['Download MT5', 'Di mana saya bisa download MT5?'], ['Server akun real', 'Server apa yang digunakan untuk login akun real MT5?'],
    ['Jam market Forex', 'Jam berapa market Forex dibuka dan ditutup?'], ['Jam market Gold', 'Jam berapa market Gold dibuka dan ditutup?'], ['Leverage', 'Berapa leverage yang tersedia dan bagaimana cara mengubahnya?'] ] },
  { label: 'Loyalty Point', icon: '🎁', subs: [
    ['Apa itu Loyalty Point', 'Apa itu Program Loyalty Point Rewards?'], ['Syarat ikut program', 'Apa syarat untuk mengikuti Program Loyalty Point Rewards?'],
    ['Cara cek poin', 'Bagaimana cara melihat jumlah poin Loyalty Reward saya?'], ['Cara redeem', 'Bagaimana cara melakukan redeem Loyalty Reward?'] ] },
];
const tree = T.map((c) => ({ label: c.label, icon: c.icon, subs: c.subs.map(([label, text]) => ({ label, text })) }));
// Every button must be a real FAQ question of the market.
const qs = new Set((await (await db()).query("SELECT question FROM faq_entries WHERE market_id = (SELECT id FROM markets WHERE code = 'JAVA')")).rows.map((r: { question: string }) => r.question));
const missing = tree.flatMap((c) => c.subs.filter((s) => !qs.has(s.text)).map((s) => s.text));
if (missing.length) { console.log('NOT IN FAQ:', missing); process.exit(1); }
console.log(JSON.stringify(await saveMenu('JAVA', null, tree, 'uat-fix-2026-12-02')));
process.exit(0);

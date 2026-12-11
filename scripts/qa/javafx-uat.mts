// UAT replay (feedback sheet 2026-12-02): every failed scenario's questions
// against the JavaFX bot, one fresh sandbox session per scenario.
import { simulateReply, clearSandbox } from '../../src/pipeline/simulate.js';
import { db } from '../../src/db/pool.js';
const S: Record<string, string[]> = {
  '002': ['Bagaimana cara registrasi akun melalui Desktop?', 'Kalau registrasi lewat mobile bagaimana?', 'Apa saja persyaratan registrasi?'],
  '004': ['Bagaimana cara mengganti password Client Cabinet di desktop?'],
  '005': ['Bagaimana cara mengganti password MT5 Desktop?', 'Cara mengganti password MT5 di mobile?', 'Server untuk akun real MT5 apa?', 'Di mana download MT5?', 'Cara login akun demo MT5 di desktop?', 'Cara login akun real MT5 di mobile?'],
  '006': ['Apakah deposit bisa dari rekening bank yang belum terdaftar?', 'Apakah bisa deposit saat tanggal merah?', 'Bagaimana cara melakukan deposit?', 'Berapa lama proses deposit?', 'Berapa minimum deposit?'],
  '007': ['Bagaimana cara melakukan withdrawal?', 'Kenapa withdrawal saya Jumat malam belum diproses sampai Sabtu?', 'Berapa lama proses withdrawal?', 'Berapa minimum dan maksimum withdrawal?'],
  '010': ['Bagaimana cara menjadi IB?', 'Registrasi IB saya belum di-approve, statusnya bagaimana?', 'Skema IB apa saja yang tersedia?'],
  '011': ['Apakah Java legal? minta link legalitasnya', 'Info rekening bank untuk deposit dan withdrawal ada linknya?'],
  '016': ['Apa itu Program Loyalty Point Rewards?', 'Berapa lama masa berlaku program loyalty point?', 'Loyalty point berlakunya sampai kapan?'],
  '018': ['Cara mengganti password'],
  '021': ['Apa syarat untuk mengikuti program Loyalty Point Reward?'],
  '024': ['Nomor rekening Java berapa?', 'rekening bank java apa saja?'],
  '020': ['Syarat registrasi apa saja?'],
  '013': ['Berapa minimum deposit?'],
  '025': ['Berapa leverage yang tersedia dan bagaimana cara mengubahnya?'],
  '031': ['Bagaimana cara reset password MT5?', 'lupa password mt5'],
  '034': ['Cara menambahkan akun baru di mobile', 'tambah akun di hp gimana'],
  '035': ['Untuk Senin depan, jam berapa market open?'],
};
const only = process.argv[2];
for (const [id, qs] of Object.entries(S)) {
  if (only && !only.split(',').includes(id)) continue;
  const sid = `qa-uat-${id}`;
  await clearSandbox('PH', 'JavaFX', sid).catch(() => {});
  console.log(`\n######## QA-CLI-${id}`);
  for (const q of qs) {
    const t0 = Date.now();
    try {
      const r: any = await simulateReply('PH', q, 'auto', 'JavaFX', undefined, sid, true);
      if (r.quickReplies?.length) console.log(`  BUTTONS: ${r.quickReplies.join(' | ')}`);
      console.log(`> ${q}\n  [${r.action}${r.reason ? ':' + r.reason : ''} lang=${r.lang} ${((Date.now() - t0) / 1000).toFixed(1)}s] hits: ${(r.hits || []).slice(0, 3).map((h: any) => `${(h.heading || '').slice(0, 50)}(${h.score?.toFixed?.(2)})`).join(' | ')}\n  ${String(r.reply).replace(/\n/g, '⏎').slice(0, 600)}`);
    } catch (e) { console.log(`> ${q}\n  ERROR ${String(e)}`); }
  }
  await clearSandbox('PH', 'JavaFX', sid).catch(() => {});
}
await (await db()).query("DELETE FROM conversations WHERE livechat_chat_id LIKE '__sandbox__:PH:JavaFX:qa-uat-%'").catch(() => {});
process.exit(0);

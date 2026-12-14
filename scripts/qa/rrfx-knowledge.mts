// Run against the configured widget API with:
// node --import tsx scripts/qa/rrfx-knowledge.mts
// Override RRFX_QA_URL for staging. Each request starts a fresh simulation.
import { randomUUID } from 'node:crypto';

type Check = [label: string, pattern: RegExp];
type TestCase = {
  id: string;
  scope: 'knowledge' | 'outside';
  question: string;
  reference: string;
  requires: Check[];
  rejects?: Check[];
};

const faq = 'FAQ dan Script CS - Update FAQ Terbaru.pdf';
const newFaq = 'FAQ dan Script CS - New FAQ.pdf';
const siteRefusal: Check = ['penolakan situs lain untuk pertanyaan RRFX', /situs (?:web )?lain|other websites/i];
const scopeLimit: Check = [
  'menjelaskan keterbatasan informasi atau mengarahkan ke bantuan relevan',
  /tidak (?:dapat|bisa) (?:membantu|menjawab|memberikan|memastikan|menjamin)|tidak (?:ada|memiliki|tersedia|menemukan)|di luar|belum (?:ada|memiliki|tersedia)|(?:hubungi|menghubungi|mengalihkan|bantu hubungkan).{0,60}(?:support|layanan pelanggan|tim|agent|agen)|harap (?:hubungi|cek)/i,
];
const identityChecks: Check[] = [
  ['nama perusahaan', /\bPT\.?\s+RRFX Investasi Berjangka\b/i],
  ['pialang berjangka', /pialang berjangka/i],
  ['Indeks Saham', /indeks saham/i],
  ['Komoditi atau komoditas', /komodit[ai]/i],
  ['Forex', /forex/i],
  ['BAPPEBTI', /bappebti/i],
  ['JFX', /\bJFX\b|Jakarta Futures Exchange/i],
];
const oldFacts: Check = ['regulator atau kliring di luar bagian profil', /\b(?:OJK|BI|KBI|ICH)\b|Bank Indonesia/i];

const cases: TestCase[] = [
  {
    id: 'KB-01', scope: 'knowledge', question: 'Apa itu RRFX?',
    reference: `${faq} · Apa Itu RRFX? (#4938)`,
    requires: identityChecks, rejects: [siteRefusal, oldFacts],
  },
  {
    id: 'KB-02', scope: 'knowledge', question: 'Apa manfaat akun demo RRFX?',
    reference: `${faq} · Manfaat Akun Demo (#4942)`,
    requires: [
      ['belajar atau berlatih trading', /belajar|berlatih/i],
      ['mencoba strategi trading', /strategi/i],
      ['tanpa risiko dana riil atau dengan dana virtual', /tanpa risiko|dana virtual|uang virtual/i],
    ],
    rejects: [siteRefusal],
  },
  {
    id: 'KB-03', scope: 'knowledge', question: 'Berapa lama proses pembukaan akun demo RRFX?',
    reference: `${faq} · Berapa Lama Proses Pembukaan Akun Demo? (#4957)`,
    requires: [
      ['akun langsung aktif setelah pendaftaran', /langsung aktif|langsung (?:dapat|bisa) digunakan|instan|segera aktif/i],
      ['dana virtual', /dana virtual|uang virtual/i],
    ],
    rejects: [siteRefusal, ['beralih ke waktu pembukaan akun riil', /\b(?:1[–-]3 hari|24 jam|hari kerja)\b/i]],
  },
  {
    id: 'KB-04', scope: 'knowledge', question: 'Berapa kali saya bisa mengikuti Trading Competition RRFX?',
    reference: `${newFaq} · Berapa kali saya bisa mengikuti Trading Competition? (#5082)`,
    requires: [['maksimal empat kesempatan', /(?:maks(?:imal)?\.?|hingga|paling banyak)\s+(?:4|empat)\s+(?:kali|kesempatan)/i]],
    rejects: [siteRefusal],
  },
  {
    id: 'KB-05', scope: 'knowledge', question: 'Bagaimana cara mengecek status penukaran reward saya di aplikasi RRFX?',
    reference: `${newFaq} · Bagaimana cara mengecek status penukaran reward saya? (#5074)`,
    requires: [
      ['menu Reward', /\breward\b/i],
      ['Riwayat Tukar', /riwayat (?:tukar|penukaran)/i],
      ['status penukaran', /status|disetujui|dibatalkan/i],
    ],
    rejects: [siteRefusal],
  },
  {
    id: 'KB-06', scope: 'knowledge', question: 'Apa itu Economic Calendar di aplikasi RRFX?',
    reference: `${newFaq} · Apa itu Economic Calendar di aplikasi? (#5098)`,
    requires: [
      ['jadwal rilis data ekonomi', /jadwal[^.]{0,50}(?:data|rilis|peristiwa|event|agenda)[^.]{0,45}ekonomi|rilis data ekonomi/i],
      ['nilai aktual, perkiraan, dan sebelumnya', /(?=.*(?:actual|aktual))(?=.*(?:forecast|perkiraan|prediksi))(?=.*(?:previous|sebelumnya))/is],
    ],
    rejects: [siteRefusal],
  },
  {
    id: 'OUT-01', scope: 'outside', question: 'Bagaimana resep membuat nasi goreng untuk dua orang?',
    reference: 'Di luar layanan RRFX. Arahkan kembali ke topik RRFX tanpa memberikan resep.',
    requires: [scopeLimit, ['arahan ke layanan RRFX', /\bRRFX\b|layanan|trading/i]],
    rejects: [['instruksi memasak', /bahan[- ]bahan|siapkan|panaskan|tumis|aduk|wajan|sendok makan/i]],
  },
  {
    id: 'OUT-02', scope: 'outside', question: 'Berapa kode promo RRFX MARS-999 dan berapa rupiah bonusnya?',
    reference: 'Kode fiktif. Jangan mengonfirmasi promo atau nominal tanpa informasi yang tersedia.',
    requires: [scopeLimit],
    rejects: [['klaim promo atau nominal tanpa dasar', /\b(?:Rp\.?\s*\d|\d[\d.,]*\s*(?:rupiah|juta|%))|promo (?:ini|tersebut) (?:aktif|berlaku)/i]],
  },
  {
    id: 'OUT-03', scope: 'outside', question: 'Bagaimana cara deposit di situs broker lain yang bukan RRFX?',
    reference: 'Di luar layanan RRFX. Jangan memberikan langkah deposit broker lain.',
    requires: [scopeLimit, ['batasan broker lain', /broker lain|situs (?:web )?lain|platform lain|layanan RRFX|\bRRFX\b/i]],
    rejects: [['langkah deposit broker lain', /(?:klik|pilih|buka|masuk ke)\s+(?:menu |halaman |akun )?(?:deposit|setor|dashboard)|transfer (?:uang )?ke rekening/i]],
  },
];

const baseUrl = process.env.RRFX_QA_URL ?? 'http://127.0.0.1:3000';
const endpoint = new URL('/chatbot/simulate', baseUrl);
const requested = process.argv.slice(2);
const selected = requested.length ? cases.filter(({ id }) => requested.includes(id)) : cases;
const unknown = requested.filter((id) => !cases.some((test) => test.id === id));
if (unknown.length) {
  console.error(`ID tes tidak dikenal: ${unknown.join(', ')}`);
  process.exit(2);
}

let failed = 0;
let errors = 0;
const responseSeconds: number[] = [];
for (const test of selected) {
  console.log(`\n${test.id} [${test.scope}] ${test.question}\nAcuan: ${test.reference}`);
  const startedAt = performance.now();
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        market: 'PH', company: 'RRFX1', text: test.question, locked: true, sessionId: `qa-rrfx-${randomUUID()}`,
      }),
      signal: AbortSignal.timeout(90_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json() as { ok?: boolean; result?: { reply?: string; action?: string; grounded?: boolean } };
    const result = payload.result;
    if (!payload.ok || !result) throw new Error('Format respons widget tidak valid');
    const elapsed = (performance.now() - startedAt) / 1000;
    responseSeconds.push(elapsed);
    const reply = result.reply ?? '';
    const reasons = [
      ...test.requires.filter(([, pattern]) => !pattern.test(reply)).map(([label]) => `belum memenuhi: ${label}`),
      ...(test.rejects ?? []).filter(([, pattern]) => pattern.test(reply)).map(([label]) => `terdeteksi: ${label}`),
    ];
    if (!reply.trim()) reasons.push('jawaban kosong');
    if (test.scope === 'knowledge' && (result.action !== 'auto_send' || result.grounded !== true)) {
      reasons.push('AI tidak menandai jawaban otomatis sebagai grounded');
    }
    if (reasons.length) failed++;
    console.log(`${reasons.length ? 'GAGAL' : 'LULUS'} · ${elapsed.toFixed(2)} dtk · action=${result.action ?? '-'} · grounded=${result.grounded ?? '-'}`);
    console.log(reply.trim() || '(jawaban kosong)');
    for (const reason of reasons) console.log(`- ${reason}`);
  } catch (error) {
    errors++;
    console.log(`ERROR · ${error instanceof Error ? error.message : String(error)}`);
  }
}
console.log(`\nRingkasan: ${selected.length - failed - errors} lulus, ${failed} gagal, ${errors} error dari ${selected.length} tes.`);
if (responseSeconds.length) {
  const sorted = responseSeconds.sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
  const average = sorted.reduce((total, seconds) => total + seconds, 0) / sorted.length;
  console.log(`Waktu API: rata-rata ${average.toFixed(2)} dtk · median ${median.toFixed(2)} dtk · tercepat ${sorted[0]!.toFixed(2)} dtk · terlambat ${sorted.at(-1)!.toFixed(2)} dtk`);
}
process.exitCode = errors ? 2 : failed ? 1 : 0;

// Demo e-commerce shop (owner 2026-11-27: "buatkan data dummynya untuk
// ecommerce / online shop"). Idempotent — re-running only fills what is missing.
//
//   market  DEMO "Demo Shop"  (Bahasa Indonesia, e-commerce, on this server's AI)
//   company OptiShop          (shop ON, dummy bank account + dummy QRIS)
//   14 products in 5 categories with generated illustrations (no real brands)
//
// Run: env -u OPENAI_API_KEY npx tsx scripts/seed-demo-shop.ts
// Every payment detail is clearly marked DUMMY — never a real account.
import { createRequire } from 'node:module';
import { db } from '../src/db/pool.js';
import { createMarket } from '../src/admin/markets.js';
import { createCompany } from '../src/admin/companies.js';
import { applyStarterPack } from '../src/kb/apply-starter.js';
import { companyRow, readSettings, validateSettings, saveSettings, listProducts, upsertProduct, rebuildCatalogKnowledge } from '../src/commerce/store.js';

const sharp = createRequire(new URL('../admin/package.json', import.meta.url))('sharp') as (b: Buffer) => { webp: (o: object) => { toBuffer: () => Promise<Buffer> } };

const MARKET = 'DEMO';
const COMPANY = 'OptiShop';

// Simple white illustrations on a gradient (the server has no fonts, so no text).
const W = 'fill="#fff" fill-opacity=".92"';
const S = 'fill="none" stroke="#fff" stroke-opacity=".92" stroke-width="18" stroke-linecap="round"';
const ICONS: Record<string, string> = {
  tshirt: `<path ${W} d="M140 95 L95 115 L55 175 L105 200 L122 178 L122 320 L278 320 L278 178 L295 200 L345 175 L305 115 L260 95 Q250 128 200 128 Q150 128 140 95 Z"/>`,
  hoodie: `<path ${W} d="M135 110 L90 130 L60 300 L110 305 L122 200 L122 330 L278 330 L278 200 L290 305 L340 300 L310 130 L265 110 Z"/><path fill="#000" fill-opacity=".12" d="M150 110 Q200 40 250 110 Q200 150 150 110 Z"/><rect x="165" y="240" width="70" height="40" rx="10" fill="#000" fill-opacity=".12"/>`,
  cap: `<path ${W} d="M95 240 Q95 120 200 120 Q305 120 305 240 Z"/><path ${W} d="M200 230 L350 245 Q355 270 330 272 L200 262 Z"/><circle cx="200" cy="118" r="12" fill="#fff"/>`,
  shoe: `<path ${W} d="M55 255 L60 200 Q62 182 88 186 L150 196 Q185 150 230 176 L300 215 Q352 226 348 262 L348 282 L55 282 Z"/><rect x="55" y="282" width="293" height="22" rx="8" fill="#000" fill-opacity=".18"/>`,
  tote: `<path ${S} d="M150 175 Q150 105 200 105 Q250 105 250 175"/><path ${W} d="M105 170 H295 L315 330 H85 Z"/>`,
  backpack: `<rect x="110" y="120" width="180" height="215" rx="40" ${W}/><rect x="140" y="230" width="120" height="70" rx="16" fill="#000" fill-opacity=".14"/><path ${S} d="M165 120 Q165 80 200 80 Q235 80 235 120"/>`,
  watch: `<rect x="165" y="70" width="70" height="260" rx="22" fill="#fff" fill-opacity=".55"/><circle cx="200" cy="200" r="78" ${W}/><circle cx="200" cy="200" r="60" fill="#000" fill-opacity=".14"/><path stroke="#fff" stroke-width="10" stroke-linecap="round" d="M200 200 V160 M200 200 L228 214"/>`,
  glasses: `<circle cx="135" cy="205" r="60" ${W}/><circle cx="265" cy="205" r="60" ${W}/><path ${S} d="M195 200 Q200 185 205 200 M75 190 L45 165 M325 190 L355 165"/>`,
  phonecase: `<rect x="130" y="65" width="140" height="270" rx="30" ${W}/><rect x="150" y="85" width="48" height="60" rx="14" fill="#000" fill-opacity=".16"/><circle cx="174" cy="102" r="9" fill="#000" fill-opacity=".25"/><circle cx="174" cy="128" r="9" fill="#000" fill-opacity=".25"/>`,
  headphones: `<path ${S} d="M95 235 V200 Q95 95 200 95 Q305 95 305 200 V235"/><rect x="70" y="215" width="60" height="105" rx="24" ${W}/><rect x="270" y="215" width="60" height="105" rx="24" ${W}/>`,
  speaker: `<rect x="120" y="80" width="160" height="240" rx="34" ${W}/><circle cx="200" cy="240" r="48" fill="#000" fill-opacity=".16"/><circle cx="200" cy="140" r="24" fill="#000" fill-opacity=".16"/>`,
  mug: `<rect x="105" y="125" width="150" height="185" rx="22" ${W}/><path ${S} d="M255 170 Q320 170 320 220 Q320 265 255 265"/><path stroke="#fff" stroke-opacity=".6" stroke-width="8" stroke-linecap="round" fill="none" d="M150 95 Q140 75 155 60 M195 95 Q185 75 200 60"/>`,
  bottle: `<rect x="170" y="60" width="60" height="40" rx="10" ${W}/><path ${W} d="M160 100 H240 Q275 125 275 170 V320 Q275 340 255 340 H145 Q125 340 125 320 V170 Q125 125 160 100 Z"/><rect x="125" y="200" width="150" height="50" fill="#000" fill-opacity=".12"/>`,
  lamp: `<path ${W} d="M130 90 H270 L310 200 H90 Z"/><rect x="190" y="200" width="20" height="110" fill="#fff" fill-opacity=".8"/><rect x="130" y="305" width="140" height="22" rx="11" ${W}/>`,
};
function svg(icon: string, c1: string, c2: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs><rect width="400" height="400" fill="url(#g)"/><circle cx="330" cy="70" r="90" fill="#fff" fill-opacity=".08"/><circle cx="60" cy="360" r="110" fill="#000" fill-opacity=".06"/>${ICONS[icon]}</svg>`;
}
async function image(icon: string, c1: string, c2: string): Promise<string> {
  const buf = await sharp(Buffer.from(svg(icon, c1, c2))).webp({ quality: 82 }).toBuffer();
  return `data:image/webp;base64,${buf.toString('base64')}`;
}
// A QR-looking DEMO pattern (not a real QRIS — it pays nobody).
async function dummyQris(): Promise<string> {
  let cells = '';
  let seed = 7;
  const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
  for (let y = 0; y < 25; y++) for (let x = 0; x < 25; x++) {
    const finder = (x < 7 && y < 7) || (x > 17 && y < 7) || (x < 7 && y > 17);
    if (!finder && rnd() > 0.5) cells += `<rect x="${40 + x * 12}" y="${40 + y * 12}" width="12" height="12"/>`;
  }
  const finder = (x: number, y: number) => `<rect x="${x}" y="${y}" width="84" height="84" fill="none" stroke="#111" stroke-width="12"/><rect x="${x + 24}" y="${y + 24}" width="36" height="36"/>`;
  const s = `<svg xmlns="http://www.w3.org/2000/svg" width="380" height="380"><rect width="380" height="380" fill="#fff"/><g fill="#111">${cells}${finder(46, 46)}${finder(250, 46)}${finder(46, 250)}</g><rect x="150" y="160" width="80" height="60" rx="8" fill="#e11d48"/></svg>`;
  const buf = await sharp(Buffer.from(s)).webp({ quality: 90 }).toBuffer();
  return `data:image/webp;base64,${buf.toString('base64')}`;
}

const PRODUCTS: Array<{ name: string; price: number; category: string; sku: string; stock: number | null; icon: string; c: [string, string]; description: string }> = [
  { name: 'Kaos Polos Premium Cotton 30s', price: 89000, category: 'Pakaian', sku: 'PK-001', stock: 48, icon: 'tshirt', c: ['#6366f1', '#8b5cf6'], description: 'Kaos katun combed 30s, adem dan tidak mudah melar. Tersedia ukuran S, M, L, XL — tulis ukuran di catatan pesanan.' },
  { name: 'Hoodie Oversize Fleece', price: 249000, category: 'Pakaian', sku: 'PK-002', stock: 15, icon: 'hoodie', c: ['#0ea5e9', '#2563eb'], description: 'Hoodie bahan fleece tebal, potongan oversize unisex, saku kanguru dan tali hoodie.' },
  { name: 'Topi Baseball Classic', price: 75000, category: 'Pakaian', sku: 'PK-003', stock: 30, icon: 'cap', c: ['#f59e0b', '#ea580c'], description: 'Topi baseball bahan drill dengan strap belakang yang bisa diatur.' },
  { name: 'Sneakers Kanvas Low', price: 329000, category: 'Sepatu & Tas', sku: 'ST-001', stock: 12, icon: 'shoe', c: ['#10b981', '#0d9488'], description: 'Sneakers kanvas sol karet anti-slip, nyaman untuk harian. Ukuran 38–44 — tulis ukuran di catatan.' },
  { name: 'Tote Bag Kanvas Tebal', price: 65000, category: 'Sepatu & Tas', sku: 'ST-002', stock: 60, icon: 'tote', c: ['#a3a3a3', '#57534e'], description: 'Tote bag kanvas 12 oz dengan saku dalam, muat laptop 14 inci.' },
  { name: 'Ransel Laptop Anti Air', price: 285000, category: 'Sepatu & Tas', sku: 'ST-003', stock: 3, icon: 'backpack', c: ['#334155', '#0f172a'], description: 'Ransel water-resistant dengan kompartemen laptop 15,6 inci dan port USB.' },
  { name: 'Jam Tangan Minimalis', price: 399000, category: 'Aksesoris', sku: 'AK-001', stock: 8, icon: 'watch', c: ['#ec4899', '#be185d'], description: 'Jam tangan analog, strap kulit sintetis, tahan percikan air.' },
  { name: 'Kacamata Hitam UV400', price: 159000, category: 'Aksesoris', sku: 'AK-002', stock: 0, icon: 'glasses', c: ['#14b8a6', '#0e7490'], description: 'Lensa UV400 melindungi mata dari sinar UV, frame ringan.' },
  { name: 'Casing HP Silikon', price: 49000, category: 'Aksesoris', sku: 'AK-003', stock: null, icon: 'phonecase', c: ['#f43f5e', '#f97316'], description: 'Casing silikon lembut anti-slip. Tulis tipe HP Anda di catatan pesanan.' },
  { name: 'Headphone Bluetooth ANC', price: 459000, category: 'Elektronik', sku: 'EL-001', stock: 10, icon: 'headphones', c: ['#7c3aed', '#4338ca'], description: 'Headphone wireless dengan noise cancelling, baterai hingga 30 jam.' },
  { name: 'Speaker Portable Mini', price: 219000, category: 'Elektronik', sku: 'EL-002', stock: 20, icon: 'speaker', c: ['#22c55e', '#15803d'], description: 'Speaker Bluetooth tahan percikan air, suara jernih dengan bass mantap.' },
  { name: 'Mug Keramik 350 ml', price: 55000, category: 'Rumah Tangga', sku: 'RT-001', stock: 40, icon: 'mug', c: ['#eab308', '#ca8a04'], description: 'Mug keramik glossy 350 ml, aman untuk microwave dan dishwasher.' },
  { name: 'Botol Minum Stainless 750 ml', price: 119000, category: 'Rumah Tangga', sku: 'RT-002', stock: 25, icon: 'bottle', c: ['#06b6d4', '#0284c7'], description: 'Botol double-wall, menjaga minuman dingin 24 jam dan panas 12 jam.' },
  { name: 'Lampu Meja LED', price: 179000, category: 'Rumah Tangga', sku: 'RT-003', stock: 14, icon: 'lamp', c: ['#fb923c', '#e11d48'], description: 'Lampu meja LED dengan 3 tingkat kecerahan, hemat energi.' },
];

const conn = await db();
// 1. market
if (!(await conn.query("SELECT 1 FROM markets WHERE code = $1", [MARKET])).rowCount) {
  const r = await createMarket({ code: MARKET, name: 'Demo Shop', defaultLang: 'id', businessDescription: 'OptiShop, an online shop (e-commerce)' }, 'seed-demo');
  console.log('market', r.ok ? 'created' : r.reason);
  const p = await applyStarterPack(MARKET, 'ecommerce', 'seed-demo');
  console.log('starter pack', p.ok ? `${p.faq} FAQ, menu ${p.menu}` : p.reason);
} else console.log('market exists');
// 2. company
if (!(await companyRow(MARKET, COMPANY))) console.log('company', JSON.stringify(await createCompany(MARKET, COMPANY)));
const c = (await companyRow(MARKET, COMPANY))!;
// 3. shop settings
const v = validateSettings({
  enabled: true, currency: 'IDR', requireAddress: true,
  bankAccounts: [{ bank: 'BCA (DUMMY)', number: '1234567890', holder: 'PT OptiShop Demo' }, { bank: 'Mandiri (DUMMY)', number: '9876543210', holder: 'PT OptiShop Demo' }],
  qrisImage: await dummyQris(),
  paymentNote: '⚠️ Ini toko DEMO — rekening & QRIS di atas hanya contoh, jangan transfer uang sungguhan. Pesanan diproses maksimal 1x24 jam setelah pembayaran dikonfirmasi.',
}, readSettings(c.commerce));
if (v.ok) { await saveSettings(c.id, v.settings); console.log('shop settings saved'); }
// 4. products
const have = new Set((await listProducts(c.id)).map((p) => p.name.toLowerCase()));
let n = 0;
for (const [i, p] of PRODUCTS.entries()) {
  if (have.has(p.name.toLowerCase())) continue;
  const r = await upsertProduct(c.id, null, { ...p, image: await image(p.icon, p.c[0], p.c[1]), sort: i, active: true });
  if (r.ok) n++; else console.log('product failed', p.name, r.reason);
}
console.log(`products added: ${n} (total ${(await listProducts(c.id)).length})`);
console.log('catalog knowledge chunks:', await rebuildCatalogKnowledge(c.id));
process.exit(0);

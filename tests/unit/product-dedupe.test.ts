import { describe, it, expect } from 'vitest';
import { findSimilarProducts, normName, dedupeIndex } from '../../src/commerce/dedupe.js';

// owner 2026-12-08: duplicate / look-alike products are detected and confirmed on upload.
const pool = [
  { id: 1, name: 'Kaos Polos Hitam', sku: 'KP-001', price: 79000 },
  { id: 2, name: 'Hoodie Oversize Fleece', sku: null, price: 249000 },
  { id: 3, name: 'Air Mineral 500 ml', sku: null, price: 4000 },
  { id: 4, name: 'Sneakers Kanvas Low', sku: 'SN-LOW', price: 329000 },
  { id: 5, name: 'Topi Baseball Classic', sku: null, price: 75000 },
];
const kind = (name: string, sku: string | null = null) => findSimilarProducts({ name, sku }, pool)[0]?.kind ?? 'none';

describe('product duplicate detection', () => {
  it('normalises case, punctuation, spacing and units', () => {
    expect(normName('  Kaos  Polos-HITAM! ')).toBe('kaos polos hitam');
    expect(normName('Air Mineral 500 ml')).toBe(normName('air mineral 500ml'));
  });
  it.each([
    ['Kaos Polos Hitam'], ['kaos polos  hitam'], ['KAOS POLOS-HITAM'], ['Hitam Kaos Polos'], ['Air mineral 500ml'],
  ])('same: %s', (n) => expect(kind(n)).toBe('same'));
  it('same SKU is the same product whatever the name', () => {
    const m = findSimilarProducts({ name: 'Kaos Basic', sku: 'kp-001' }, pool)[0];
    expect(m).toMatchObject({ id: 1, kind: 'same', by: 'sku' });
  });
  it.each([
    ['Kaos Polos Hitm'],                  // typo
    ['Hoodie Oversize Fleece Premium'],   // extra word
    ['Hodie Oversize Fleece'],            // typo
    ['Sneaker Kanvas Low'],               // singular
    ['Topi Baseball Clasic'],
  ])('similar: %s', (n) => expect(kind(n)).toBe('similar'));
  it.each([
    ['Kaos Polos Putih'],     // another colour
    ['Kaos Polos Hitam XL'],  // a size added
    ['Air Mineral 1500 ml'],  // another volume
    ['Celana Jeans Slim'],    // unrelated
    ['Topi Bucket'],          // shares one word only
  ])('not a duplicate: %s', (n) => expect(kind(n)).toBe('none'));
  it('same name with a different own SKU → ask (similar), never merge silently', () => {
    expect(findSimilarProducts({ name: 'Kaos Polos Hitam', sku: 'KP-999' }, pool)[0]?.kind).toBe('similar');
  });
  it('editing a product does not match itself', () => {
    expect(findSimilarProducts({ name: 'Kaos Polos Hitam', sku: 'KP-001' }, pool, 1)).toEqual([]);
  });
  it('index grows while an import runs (catches doubles inside one file)', () => {
    const ix = dedupeIndex([]);
    ix.add({ id: -2, name: 'Tas Ransel Kulit', sku: null });
    expect(ix.find({ name: 'tas ransel  kulit' })[0]?.kind).toBe('same');
  });
  it('2000 × 2000 stays fast', () => {
    const big = Array.from({ length: 2000 }, (_, i) => ({ id: i + 1, name: `Produk Contoh Nomor ${i} Varian ${i % 7}`, sku: `SKU-${i}` }));
    const ix = dedupeIndex(big);
    const t = Date.now();
    for (let i = 0; i < 2000; i++) ix.find({ name: `Produk Baru ${i}`, sku: `NEW-${i}` });
    expect(Date.now() - t).toBeLessThan(8000);
  });
  it('still finds a typo in a big catalog where every name shares a word', () => {
    const colours = ['Hitam', 'Putih', 'Merah', 'Biru', 'Hijau', 'Navy', 'Maroon', 'Abu'];
    const cuts = ['Polos', 'Oversize', 'Raglan', 'Polo', 'Henley', 'Crop', 'Distro', 'Basic', 'Lengan Panjang', 'Kerah V'];
    const big = cuts.flatMap((c, i) => colours.map((col, j) => ({ id: i * 100 + j + 1, name: `Kaos ${c} ${col}`, sku: null })));
    expect(findSimilarProducts({ name: 'Kaos Raglan Hitm' }, big)[0]).toMatchObject({ name: 'Kaos Raglan Hitam', kind: 'similar' });
    expect(findSimilarProducts({ name: 'kaos raglan hitam' }, big)[0]).toMatchObject({ name: 'Kaos Raglan Hitam', kind: 'same' });
    expect(findSimilarProducts({ name: 'Kaos Raglan Kuning' }, big)).toEqual([]); // a new colour = a new variant
  });
});

describe('import file parsing', () => {
  it('reads rows with Indonesian headers and keeps spreadsheet row numbers', async () => {
    const { parseImportFile } = await import('../../src/commerce/store.js');
    const r = parseImportFile(Buffer.from('nama,harga,sku\nKaos Polos Hitam,79.000,KP-001\nkaos polos  hitam,79000,\n'));
    expect(r.ok && r.rows.map((x) => [x.row, x.input.name, x.input.price])).toEqual([[2, 'Kaos Polos Hitam', 79000], [3, 'kaos polos  hitam', 79000]]);
    expect(parseImportFile(Buffer.from('foo,bar\n1,2\n')).ok).toBe(false);
  });
});

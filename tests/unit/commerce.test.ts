import { describe, it, expect } from 'vitest';
import { asksForCatalog, asksOrderStatus } from '../../src/commerce/catalog-intent.js';
import { validateProduct, validateSettings, DEFAULT_SETTINGS, validImage, paymentInstructions } from '../../src/commerce/store.js';

describe('catalog intent (owner 2026-11-27)', () => {
  it.each(['mau lihat katalog', 'ada produk apa aja?', 'saya mau order', 'daftar harga dong', 'show me the products', 'cara beli gimana'])('opens the catalog: %s', (t) => expect(asksForCatalog(t)).toBe(true));
  it.each(['pesanan saya belum sampai', 'mau cancel order', 'bukti transfer sudah saya kirim', 'status ORD-261127-ABCDE', 'barang rusak mau retur'])('not the catalog: %s', (t) => expect(asksForCatalog(t)).toBe(false));
  it.each(['status pesanan saya?', 'pesanan saya sudah dikirim belum', 'cek order ORD-261127-AB2CD'])('order status: %s', (t) => expect(asksOrderStatus(t)).toBe(true));
  it('plain product question is not a status question', () => expect(asksOrderStatus('berapa harga hoodie?')).toBe(false));
});

describe('commerce validation', () => {
  it('product needs a name and a price ≥ 0', () => {
    expect(validateProduct({ name: '', price: 1 }).ok).toBe(false);
    expect(validateProduct({ name: 'X', price: -1 }).ok).toBe(false);
    expect(validateProduct({ name: 'X', price: 'abc' }).ok).toBe(false);
    expect(validateProduct({ name: 'X', price: 1000, stock: 1.5 }).ok).toBe(false);
    const v = validateProduct({ name: ' Kaos ', price: 89000, stock: '' });
    expect(v.ok && v.p.name === 'Kaos' && v.p.stock === null).toBe(true);
  });
  it('images: only png/jpeg/webp uploads or https URLs', () => {
    expect(typeof validImage('data:image/svg+xml;base64,PHN2Zz4=')).toBe('object');
    expect(typeof validImage('http://x.com/a.jpg')).toBe('object');
    expect(validImage('https://x.com/a.jpg')).toBe('https://x.com/a.jpg');
    expect(validImage('javascript:alert(1)')).toEqual({ error: expect.any(String) });
  });
  it('settings keep the stored sync secret when the dashboard sends none', () => {
    const prev = { ...DEFAULT_SETTINGS, sync: { url: 'https://a.com/p', itemsPath: '', authHeader: 'Authorization', authValue: 'secret', map: { id: 'id', name: 'name', price: 'price', image: 'image', description: 'description', category: 'category', stock: 'stock', sku: 'sku' } } };
    const v = validateSettings({ sync: { url: 'https://a.com/p', authHeader: 'Authorization', authValue: '' } }, prev);
    expect(v.ok && v.settings.sync?.authValue).toBe('secret');
    expect(validateSettings({ sync: { url: 'http://insecure' } }, prev).ok).toBe(false);
    expect(validateSettings({ currency: 'rupiah' }, prev).ok).toBe(false);
  });
  it('payment instructions list the items, total and accounts', () => {
    const t = paymentInstructions({ id: 1, code: 'ORD-1', company: 'X', conversationId: 1, customerName: 'A', phone: '0812', address: null, note: null, items: [{ productId: 1, name: 'Kaos', price: 89000, qty: 2 }], total: 178000, currency: 'IDR', status: 'pending_payment', hasProof: false, paymentProofAt: null, staffNote: null, updatedBy: null, createdAt: '', updatedAt: '' },
      { ...DEFAULT_SETTINGS, enabled: true, bankAccounts: [{ bank: 'BCA', number: '123', holder: 'PT X' }] });
    expect(t).toContain('Kaos × 2');
    expect(t).toMatch(/Total: Rp\s?178\.000/);
    expect(t).toContain('BCA** 123 a.n. PT X');
  });
});

describe('shop markets + catalog design (owner 2026-12-08)', () => {
  it('only E-commerce / Marketplace business types are shop markets', async () => {
    const { isShopBusiness } = await import('../../src/commerce/store.js');
    expect(isShopBusiness('OptiShop, an online shop (e-commerce)')).toBe(true);
    expect(isShopBusiness('Toko Kita, an online marketplace')).toBe(true);
    expect(isShopBusiness('RRFX, a futures and forex brokerage')).toBe(false);
    expect(isShopBusiness('')).toBe(false); // casino
    expect(isShopBusiness('We sell an online shop (e-commerce) course')).toBe(false); // custom text, no preset suffix
    expect(isShopBusiness(null)).toBe(false);
  });
  it('old settings without a design get the default showcase look', async () => {
    const { readSettings, DEFAULT_DESIGN } = await import('../../src/commerce/store.js');
    expect(readSettings({ enabled: true }).design).toEqual(DEFAULT_DESIGN);
    expect(readSettings({ design: { buttonColor: '#123456' } }).design.buttonColor).toBe('#123456');
  });
  it('design is validated: hex colours, 1–2 columns, radius 0–28, non-empty labels', async () => {
    const { validateDesign, validateSettings, DEFAULT_SETTINGS } = await import('../../src/commerce/store.js');
    expect(validateDesign({ buttonColor: 'red' }).ok).toBe(false);
    expect(validateDesign({ buttonColor: '#fff' }).ok).toBe(false);
    expect(validateDesign({ imageBg: 'url(javascript:x)' }).ok).toBe(false);
    expect(validateDesign({ columns: 3 }).ok).toBe(false);
    expect(validateDesign({ radius: 40 }).ok).toBe(false);
    expect(validateDesign({ addLabel: '   ' }).ok).toBe(false);
    expect(validateDesign({ style: 'fancy' }).ok).toBe(false);
    const v = validateDesign({ style: 'compact', columns: '1', buttonColor: '#AABBCC', radius: 12, addLabel: ' Add to cart ', addedLabel: 'Added' });
    expect(v.ok && v.design).toMatchObject({ style: 'compact', columns: 1, buttonColor: '#aabbcc', radius: 12, addLabel: 'Add to cart', addedLabel: 'Added' });
    // Saving other settings leaves the design alone.
    const prev = { ...DEFAULT_SETTINGS, design: { ...DEFAULT_SETTINGS.design, addLabel: 'Beli' } };
    const s = validateSettings({ paymentNote: 'x' }, prev);
    expect(s.ok && s.settings.design.addLabel).toBe('Beli');
  });
});

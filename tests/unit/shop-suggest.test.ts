import { describe, it, expect } from 'vitest';
import { looksLikeShoppingNeed, composeSuggestion, pendingNeed, clearNeed } from '../../src/commerce/recommend.js';

const P: any[] = [
  { id: 1, name: 'Ransel Laptop Anti Air', price: 285000, category: 'Tas', description: 'Ransel 15,6 inci', stock: null },
  { id: 2, name: 'Tote Bag Kanvas', price: 65000, category: 'Tas', description: 'Tote', stock: null },
];

describe('shop assistant (2026-12-02)', () => {
  it('detects shopping needs, not support questions', () => {
    expect(looksLikeShoppingNeed('rekomendasi tas buat kerja dong')).toBe(true);
    expect(looksLikeShoppingNeed('cari kado buat pacar')).toBe(true);
    expect(looksLikeShoppingNeed('mau beli sesuatu')).toBe(true);
    expect(looksLikeShoppingNeed('status pesanan saya ORD-261127-XG5PX')).toBe(false);
    expect(looksLikeShoppingNeed('mau refund barang rusak')).toBe(false);
    expect(looksLikeShoppingNeed('cara bayar gimana')).toBe(false);
  });
  it('recommend: names and prices come from the catalog; unknown ids dropped', () => {
    const r = composeSuggestion({ action: 'recommend', question: '', intro: 'Pilihan untuk kerja:', picks: [{ id: 1, reason: 'Muat laptop.' }, { id: 999, reason: 'fake' }] }, P, 'IDR', 'id', 1, 'tas kerja')!;
    expect(r.kind).toBe('recommend');
    expect(r.productIds).toEqual([1]);
    expect(r.text).toContain('Ransel Laptop Anti Air');
    expect(r.text).toMatch(/Rp\s?285\.000/);
    expect(r.text).not.toContain('999');
  });
  it('recommend with only invalid picks → asks instead, and remembers the need', () => {
    const r = composeSuggestion({ action: 'recommend', question: 'Untuk keperluan apa?', intro: '', picks: [{ id: 42, reason: 'x' }] }, P, 'IDR', 'id', 7, 'mau beli tas')!;
    expect(r.kind).toBe('ask');
    expect(pendingNeed(7)).toBe('mau beli tas');
    clearNeed(7);
  });
  it('none → null (normal pipeline)', () => {
    expect(composeSuggestion({ action: 'none', question: '', intro: '', picks: [] }, P, 'IDR', 'id', 8, 'x')).toBeNull();
  });
});

'use client';
// Katalog & Order (owner 2026-11-27): the products a company sells in its
// chat, the orders customers place there, and how they pay (manual transfer +
// proof). Server: src/commerce/store.ts, src/admin/api.ts "Katalog & Order".
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, type CatalogDesign, type ImportDecision, type ImportPlanRow, type OrderStatus, type ProductMatch, type ShopOrder, type ShopProduct, type ShopSettings, type SyncMap } from '../lib/api';
import { Card } from './charts';
import { ConversationModal } from './views';
import { showToast } from '../lib/toast';
import { confirmDialog, promptDialog } from '../lib/dialog';
import { MarketplaceCard } from './shop-marketplace';

const money = (n: number, cur = 'IDR') => {
  try { return new Intl.NumberFormat('id-ID', { style: 'currency', currency: cur, maximumFractionDigits: cur === 'IDR' ? 0 : 2 }).format(n); } catch { return `${cur} ${n}`; }
};
const STATUS: Record<OrderStatus, { label: string; cls: string }> = {
  pending_payment: { label: 'Menunggu bayar', cls: 'bg-amber-50 text-amber-700 ring-amber-200' },
  payment_review: { label: 'Cek bukti', cls: 'bg-sky-50 text-sky-700 ring-sky-200' },
  paid: { label: 'Lunas', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  shipped: { label: 'Dikirim', cls: 'bg-indigo-50 text-indigo-700 ring-indigo-200' },
  completed: { label: 'Selesai', cls: 'bg-slate-100 text-slate-600 ring-slate-200' },
  cancelled: { label: 'Batal', cls: 'bg-rose-50 text-rose-700 ring-rose-200' },
};
const SOURCE_LABEL: Record<string, string> = { manual: 'Manual', csv: 'CSV', sync: 'Feed', shopee: 'Shopee', tiktok: 'Tokopedia' };
const inputCls = 'w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-900 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100';

// Resize an uploaded photo to ≤ 800 px WebP so it stays well under the 1 MB limit.
async function toDataUri(file: File, max = 800): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url;
    await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error('Gambar tidak bisa dibaca.')); });
    const k = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/webp', 0.85);
  } finally { URL.revokeObjectURL(url); }
}

// "Sama persis" / "Mirip 86%" label of a duplicate-check match.
const matchLabel = (m: { kind: 'same' | 'similar'; score: number; by?: 'sku' | 'name' }) => m.kind === 'same' ? (m.by === 'sku' ? 'SKU sama' : 'Sama persis') : `Mirip ${Math.round(m.score * 100)}%`;

function ProductModal({ company, product, categories, currency, onClose, onSaved, onOpenExisting }: { company: string; product: ShopProduct | null; categories: string[]; currency: string; onClose: () => void; onSaved: () => void; onOpenExisting: (id: number) => void }) {
  const [f, setF] = useState({ name: product?.name ?? '', price: product ? String(product.price) : '', category: product?.category ?? '', sku: product?.sku ?? '', stock: product?.stock == null ? '' : String(product.stock), description: product?.description ?? '', image: product?.image ?? '', active: product?.active ?? true });
  const [busy, setBusy] = useState(false);
  // Same / similar products found by the server's duplicate check (owner 2026-12-08).
  const [dups, setDups] = useState<ProductMatch[] | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const save = async (confirmDuplicate = false) => {
    setBusy(true);
    const r = await api.saveProduct(company, product?.id ?? null, { name: f.name, price: Number(f.price.replace(/[^0-9.]/g, '')), category: f.category, sku: f.sku, stock: f.stock === '' ? null : Number(f.stock), description: f.description, image: f.image || null, active: f.active, confirmDuplicate } as Partial<ShopProduct> & { confirmDuplicate: boolean })
      .catch(() => ({ ok: false, reason: 'Gagal menyimpan.' } as { ok: boolean; reason?: string; duplicate?: boolean; matches?: ProductMatch[] }));
    setBusy(false);
    if (!r.ok && r.duplicate && r.matches?.length) { setDups(r.matches); return; }
    if (!r.ok) { showToast(r.reason ?? 'Gagal menyimpan.', 'error'); return; }
    showToast(product ? 'Produk diperbarui.' : 'Produk ditambahkan.'); onSaved();
  };
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-3" onClick={onClose}>
      <div className="w-full max-w-2xl space-y-4 rounded-xl bg-white p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between"><h3 className="text-base font-semibold text-slate-900">{product ? 'Edit produk' : 'Tambah produk'}</h3><button onClick={onClose} className="text-slate-400 hover:text-slate-700">✕</button></div>
        <div className="grid gap-5 sm:grid-cols-[180px_1fr]">
          <div className="space-y-2">
            <div className="flex aspect-square items-center justify-center overflow-hidden rounded-xl border border-dashed border-slate-300 bg-slate-50 text-4xl">
              {f.image ? <img src={f.image} alt="" className="h-full w-full object-cover" /> : '🛍️'}
            </div>
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={async (e) => { const file = e.target.files?.[0]; if (!file) return; try { setF({ ...f, image: await toDataUri(file) }); } catch (err) { showToast(String((err as Error).message), 'error'); } }} />
            <div className="flex gap-2"><button type="button" onClick={() => fileRef.current?.click()} className="flex-1 rounded-lg border border-slate-200 px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">Upload foto</button>
              {f.image && <button type="button" onClick={() => setF({ ...f, image: '' })} className="rounded-lg px-2 py-1.5 text-xs text-rose-600 hover:bg-rose-50">Hapus</button>}</div>
            <input value={f.image.startsWith('data:') ? '' : f.image} onChange={(e) => setF({ ...f, image: e.target.value })} placeholder="…atau URL https gambar" className={`${inputCls} text-xs`} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="col-span-2 block text-xs text-slate-500">Nama produk *<input value={f.name} maxLength={120} onChange={(e) => { setF({ ...f, name: e.target.value }); setDups(null); }} className={`${inputCls} mt-1`} autoFocus /></label>
            <label className="block text-xs text-slate-500">Harga *<input value={f.price} inputMode="decimal" onChange={(e) => setF({ ...f, price: e.target.value })} placeholder="150000" className={`${inputCls} mt-1`} /></label>
            <label className="block text-xs text-slate-500">Stok<input value={f.stock} inputMode="numeric" onChange={(e) => setF({ ...f, stock: e.target.value.replace(/\D/g, '') })} placeholder="kosong = tidak dihitung" className={`${inputCls} mt-1`} /></label>
            <label className="block text-xs text-slate-500">Kategori<input value={f.category} list="shop-cats" maxLength={60} onChange={(e) => setF({ ...f, category: e.target.value })} className={`${inputCls} mt-1`} /><datalist id="shop-cats">{categories.map((c) => <option key={c} value={c} />)}</datalist></label>
            <label className="block text-xs text-slate-500">Kode / SKU<input value={f.sku} maxLength={60} onChange={(e) => { setF({ ...f, sku: e.target.value }); setDups(null); }} className={`${inputCls} mt-1`} /></label>
            <label className="col-span-2 block text-xs text-slate-500">Deskripsi<textarea value={f.description} rows={4} maxLength={2000} onChange={(e) => setF({ ...f, description: e.target.value })} className={`${inputCls} mt-1`} /></label>
            <label className="col-span-2 flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Tampilkan di katalog chat</label>
          </div>
        </div>
        {dups && <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5">
          <div className="text-sm font-semibold text-amber-900">⚠️ Produk ini {dups[0]!.kind === 'same' ? 'sudah ada' : 'mirip dengan produk yang sudah ada'} di katalog</div>
          <p className="mt-0.5 text-xs text-amber-800">Supaya tidak dobel, cek dulu. Buka produk lama untuk memperbaruinya, atau simpan sebagai produk terpisah kalau memang berbeda.</p>
          <div className="mt-2.5 space-y-1.5">
            {dups.map((m) => <div key={m.id} className="flex items-center gap-2 rounded-lg bg-white px-3 py-2 text-sm ring-1 ring-amber-100">
              <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${m.kind === 'same' ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-800'}`}>{matchLabel(m)}</span>
              <span className="min-w-0 flex-1 truncate font-medium text-slate-800">{m.name}</span>
              <span className="shrink-0 text-xs text-slate-500">{m.price != null ? money(m.price, currency) : ''}{m.sku ? ` · ${m.sku}` : ''}</span>
              <button onClick={() => onOpenExisting(m.id)} className="shrink-0 text-xs font-semibold text-indigo-600 hover:text-indigo-500">Buka</button>
            </div>)}
          </div>
        </div>}
        <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
          <button onClick={onClose} className="rounded-xl px-4 py-2 text-sm text-slate-600 hover:bg-slate-100">Batal</button>
          {dups && <button onClick={() => void save(true)} disabled={busy} className="rounded-xl border border-amber-300 px-4 py-2 text-sm font-semibold text-amber-800 hover:bg-amber-50 disabled:opacity-50">Tetap simpan sebagai produk {product ? 'ini' : 'baru'}</button>}
          <button onClick={() => void save()} disabled={busy || !f.name.trim() || !f.price || !!dups} className="rounded-xl bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50">{busy ? 'Menyimpan…' : 'Simpan'}</button>
        </div>
      </div>
    </div>
  );
}

// Import review (owner 2026-12-08): before a CSV / Excel file is saved, rows
// that match a product already in the catalog (same or similar) or repeat an
// earlier row of the file are listed; the user picks per row what happens.
function ImportReviewModal({ plan, currency, fileName, onCancel, onConfirm }: { plan: ImportPlanRow[]; currency: string; fileName: string; onCancel: () => void; onConfirm: (d: Record<string, ImportDecision>) => void }) {
  const [dec, setDec] = useState<Record<string, ImportDecision>>(() => Object.fromEntries(plan.map((r) => [String(r.row), r.suggested])));
  const review = plan.filter((r) => r.action === 'confirm' || r.action === 'update');
  const count = (a: ImportPlanRow['action']) => plan.filter((r) => r.action === a).length;
  const willSave = plan.filter((r) => r.action !== 'error' && dec[String(r.row)] !== 'skip').length;
  const setAll = (fn: (r: ImportPlanRow) => ImportDecision) => setDec((d) => ({ ...d, ...Object.fromEntries(review.map((r) => [String(r.row), fn(r)])) }));
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-3" onClick={onCancel}>
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="border-b border-slate-100 p-5">
          <div className="flex items-center justify-between"><h3 className="text-base font-semibold text-slate-900">Cek produk sebelum import</h3><button onClick={onCancel} className="text-slate-400 hover:text-slate-700">✕</button></div>
          <p className="mt-0.5 text-xs text-slate-500">{fileName} — produk yang sama atau mirip dengan katalog terdeteksi. Pilih tindakan per baris supaya tidak ada produk dobel.</p>
          <div className="mt-3 flex flex-wrap gap-2 text-xs">
            <span className="rounded-full bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-700 ring-1 ring-emerald-200">{count('create')} produk baru</span>
            <span className="rounded-full bg-sky-50 px-2.5 py-1 font-semibold text-sky-700 ring-1 ring-sky-200">{count('update')} sudah ada (sama persis)</span>
            <span className="rounded-full bg-amber-50 px-2.5 py-1 font-semibold text-amber-800 ring-1 ring-amber-200">{count('confirm')} mirip / dobel — perlu dicek</span>
            {count('error') > 0 && <span className="rounded-full bg-rose-50 px-2.5 py-1 font-semibold text-rose-700 ring-1 ring-rose-200">{count('error')} baris tidak valid (dilewati)</span>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-slate-50 px-5 py-2 text-xs">
          <span className="text-slate-500">Atur semua:</span>
          <button onClick={() => setAll((r) => r.matches[0] && !r.inFile ? `update:${r.matches[0].id}` : 'skip')} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100">Perbarui produk lama</button>
          <button onClick={() => setAll((r) => r.action === 'update' ? r.suggested : 'skip')} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100">Lewati yang mirip</button>
          <button onClick={() => setAll((r) => r.suggested)} className="rounded-lg px-2.5 py-1 text-slate-500 hover:text-slate-800">Reset saran</button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-3">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-400"><th className="py-2 pr-2">Baris</th><th className="pr-2">Di file</th><th className="pr-2">Terdeteksi</th><th className="w-56">Tindakan</th></tr></thead>
            <tbody>
              {review.map((r) => {
                const k = String(r.row); const m = r.matches[0];
                return (
                  <tr key={k} className="border-t border-slate-100 align-top">
                    <td className="py-2.5 pr-2 text-xs text-slate-400">{r.row}</td>
                    <td className="py-2.5 pr-2"><div className="font-medium text-slate-800">{r.name}</div><div className="text-xs text-slate-500">{money(r.price, currency)}{r.sku ? ` · ${r.sku}` : ''}</div></td>
                    <td className="py-2.5 pr-2">
                      {r.inFile ? <><span className="rounded bg-violet-100 px-1.5 py-0.5 text-[10px] font-bold text-violet-700">Dobel di file</span><div className="mt-0.5 text-xs text-slate-600">sama dengan baris {r.inFile.row}: {r.inFile.name}</div></>
                        : m && <><span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${m.kind === 'same' ? 'bg-sky-100 text-sky-700' : 'bg-amber-100 text-amber-800'}`}>{matchLabel(m)}</span>
                          <div className="mt-0.5 text-xs text-slate-600">{m.name}{m.price != null ? ` · ${money(m.price, currency)}` : ''}{m.sku ? ` · ${m.sku}` : ''}</div></>}
                    </td>
                    <td className="py-2.5">
                      <select value={dec[k]} onChange={(e) => setDec({ ...dec, [k]: e.target.value as ImportDecision })} className={`${inputCls} text-xs ${dec[k] === 'new' && r.matches.length ? 'border-amber-300' : ''}`}>
                        {!r.inFile && r.matches.map((x) => <option key={x.id} value={`update:${x.id}`}>Perbarui “{x.name.length > 28 ? `${x.name.slice(0, 28)}…` : x.name}”</option>)}
                        <option value="new">Tambah sebagai produk baru</option>
                        <option value="skip">Lewati baris ini</option>
                      </select>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-slate-100 p-4">
          <span className="text-xs text-slate-500">{willSave} dari {plan.length} baris akan disimpan.</span>
          <div className="flex gap-2"><button onClick={onCancel} className="rounded-xl px-4 py-2 text-sm text-slate-600 hover:bg-slate-100">Batal</button>
            <button onClick={() => onConfirm(dec)} className="rounded-xl bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-500">Konfirmasi & import</button></div>
        </div>
      </div>
    </div>
  );
}

function ProductsTab({ company, settings, products, canEdit, reload }: { company: string; settings: ShopSettings; products: ShopProduct[]; canEdit: boolean; reload: () => void }) {
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<ShopProduct | null | 'new'>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const categories = useMemo(() => [...new Set(products.map((p) => p.category).filter((c): c is string => !!c))], [products]);
  const [src, setSrc] = useState('');
  const sources = useMemo(() => [...new Set(products.map((p) => p.source))], [products]);
  const shown = products.filter((p) => (!src || p.source === src) && (!q.trim() || `${p.name} ${p.category ?? ''} ${p.sku ?? ''}`.toLowerCase().includes(q.trim().toLowerCase())));
  const toggle = async (p: ShopProduct) => { const r = await api.saveProduct(company, p.id, { ...p, active: !p.active }).catch(() => ({ ok: false })); if (r.ok) reload(); };
  const del = async (p: ShopProduct) => {
    if (!(await confirmDialog({ title: `Hapus "${p.name}"?`, message: 'Produk hilang dari katalog chat. Order lama tetap tersimpan.', okLabel: 'Hapus', tone: 'danger' }))) return;
    await api.deleteProduct(company, p.id); reload();
  };
  // Import = preview first (nothing saved); same / similar / doubled rows → the
  // review modal; then the file again with the user's decisions (owner 2026-12-08).
  const [review, setReview] = useState<{ file: File; plan: ImportPlanRow[] } | null>(null);
  const runImport = async (file: File, decisions?: Record<string, ImportDecision>) => {
    setBusy(true);
    const r = await api.importProducts(company, file, { decisions }).catch(() => ({ ok: false, reason: 'Upload gagal.' } as { ok: boolean; reason?: string; created?: number; updated?: number; skipped?: number; errors?: string[] }));
    setBusy(false);
    if (!r.ok) { showToast(r.reason ?? 'Import gagal.', 'error'); return; }
    showToast(`Import selesai: ${r.created ?? 0} baru, ${r.updated ?? 0} diperbarui${r.skipped ? `, ${r.skipped} dilewati` : ''}${r.errors?.length ? `, ${r.errors.length} baris tidak valid` : ''}.`, r.errors?.length ? 'error' : undefined);
    if (r.errors?.length) console.warn('Import errors', r.errors);
    reload();
  };
  const doImport = async (file: File) => {
    setBusy(true);
    const r = await api.importProducts(company, file, { preview: true }).catch(() => ({ ok: false, reason: 'Upload gagal.' } as { ok: boolean; reason?: string; plan?: ImportPlanRow[] }));
    setBusy(false);
    if (!r.ok || !r.plan) { showToast(r.reason ?? 'Import gagal.', 'error'); return; }
    if (r.plan.some((x) => x.action === 'confirm' || x.action === 'update')) { setReview({ file, plan: r.plan }); return; }
    await runImport(file, Object.fromEntries(r.plan.map((x) => [String(x.row), x.suggested])));
  };
  const doSync = async () => {
    setBusy(true);
    const r = await api.syncProducts(company).catch(() => ({ ok: false, reason: 'Sinkron gagal.' } as { ok: boolean; reason?: string }));
    setBusy(false);
    if (!r.ok) { showToast(r.reason ?? 'Sinkron gagal.', 'error'); return; }
    const x = r as { created?: number; updated?: number; deactivated?: number };
    showToast(`Sinkron selesai: ${x.created} baru, ${x.updated} diperbarui, ${x.deactivated} dinonaktifkan.`); reload();
  };
  const template = 'nama,harga,kategori,deskripsi,stok,sku,gambar\nKaos Polos Hitam,79000,Pakaian,Kaos katun combed 30s,25,KP-001,https://contoh.com/kaos.jpg\n';
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari produk…" className={`${inputCls} max-w-xs`} />
        {sources.length > 1 && <select value={src} onChange={(e) => setSrc(e.target.value)} className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700">
          <option value="">Semua sumber</option>{sources.map((x) => <option key={x} value={x}>{SOURCE_LABEL[x] ?? x}</option>)}</select>}
        <span className="text-xs text-slate-400">{products.length} produk · {products.filter((p) => p.active).length} tampil</span>
        {canEdit && <div className="ml-auto flex flex-wrap gap-2">
          <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(template)}`} download="template-produk.csv" className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50">⬇ Template CSV</a>
          <input ref={fileRef} type="file" accept=".csv,.xlsx,.xls" className="hidden" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void doImport(file); }} />
          <button disabled={busy} onClick={() => fileRef.current?.click()} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">📥 Import CSV/Excel</button>
          {settings.sync?.url && <button disabled={busy} onClick={() => void doSync()} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50">🔄 Sinkron API toko</button>}
          <button onClick={() => setEditing('new')} className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500">+ Tambah produk</button>
        </div>}
      </div>
      {!products.length ? (
        <div className="rounded-xl border-2 border-dashed border-slate-200 py-14 text-center text-sm text-slate-400">Belum ada produk. Tambah satu per satu, import CSV/Excel, atau sinkron dari API toko (tab Pengaturan).</div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {shown.map((p) => (
            <div key={p.id} className={`overflow-hidden rounded-xl border bg-white shadow-card ${p.active ? 'border-line' : 'border-dashed border-slate-300 opacity-60'}`}>
              <div className="flex aspect-[4/3] items-center justify-center overflow-hidden bg-slate-50 text-4xl">{p.image ? <img src={p.image} alt="" className="h-full w-full object-cover" /> : '🛍️'}</div>
              <div className="space-y-1 p-3">
                <div className="flex items-start justify-between gap-2"><div className="line-clamp-2 text-sm font-semibold text-slate-800">{p.name}</div>
                  {p.source !== 'manual' && <span className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase ${p.source === 'shopee' ? 'bg-orange-50 text-orange-600' : p.source === 'tiktok' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>{SOURCE_LABEL[p.source] ?? p.source}</span>}</div>
                <div className="text-sm font-bold text-indigo-600">{money(p.price, settings.currency)}</div>
                <div className="text-[11px] text-slate-400">{[p.category, p.sku, p.stock == null ? 'stok tidak dihitung' : p.stock === 0 ? 'stok habis' : `stok ${p.stock}`].filter(Boolean).join(' · ')}</div>
                {canEdit && (p.source === 'shopee' || p.source === 'tiktok') && <div className="flex items-center gap-3 pt-1.5 text-xs text-slate-400">
                  <span title="Ubah harga/stok/nama di toko marketplace, lalu Sinkron sekarang">Dikelola di {SOURCE_LABEL[p.source]}</span>
                  {p.marketplaceUrl && <a href={p.marketplaceUrl} target="_blank" rel="noopener noreferrer" className="ml-auto font-medium text-indigo-600">Buka di toko ↗</a>}
                </div>}
                {canEdit && p.source !== 'shopee' && p.source !== 'tiktok' && <div className="flex items-center gap-3 pt-1.5 text-xs">
                  <button onClick={() => setEditing(p)} className="font-medium text-indigo-600 hover:text-indigo-500">Edit</button>
                  <button onClick={() => void toggle(p)} className="text-slate-500 hover:text-slate-800">{p.active ? 'Sembunyikan' : 'Tampilkan'}</button>
                  <button onClick={() => void del(p)} className="ml-auto text-rose-500 hover:text-rose-600">Hapus</button>
                </div>}
              </div>
            </div>
          ))}
        </div>
      )}
      {editing && <ProductModal key={editing === 'new' ? 'new' : editing.id} company={company} product={editing === 'new' ? null : editing} categories={categories} currency={settings.currency} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }}
        onOpenExisting={(id) => { const p = products.find((x) => x.id === id); if (p) setEditing(p); }} />}
      {review && <ImportReviewModal plan={review.plan} currency={settings.currency} fileName={review.file.name} onCancel={() => setReview(null)} onConfirm={(d) => { const f = review.file; setReview(null); void runImport(f, d); }} />}
    </div>
  );
}

function OrdersTab({ company, canHandle }: { company: string; canHandle: boolean }) {
  const [orders, setOrders] = useState<ShopOrder[]>([]);
  const [filter, setFilter] = useState<OrderStatus | ''>('');
  const [open, setOpen] = useState<ShopOrder | null>(null);
  const [chat, setChat] = useState<number | null>(null);
  const load = () => api.orders('', company).then((r) => setOrders(r.orders ?? [])).catch(() => setOrders([]));
  useEffect(() => { void load(); const t = setInterval(() => void load(), 20_000); return () => clearInterval(t); }, [company]);
  const counts = useMemo(() => orders.reduce<Record<string, number>>((m, o) => { m[o.status] = (m[o.status] ?? 0) + 1; return m; }, {}), [orders]);
  const shown = orders.filter((o) => !filter || o.status === filter);
  const setStatus = async (o: ShopOrder, status: OrderStatus) => {
    let note: string | undefined;
    if (status === 'shipped') { const n = await promptDialog({ title: `Kirim ${o.code}`, message: 'Nomor resi / info pengiriman (dikirim ke customer):', placeholder: 'JNE 1234567890', okLabel: 'Tandai dikirim', tone: 'primary' }); if (n == null) return; note = n; }
    if (status === 'cancelled') { const n = await promptDialog({ title: `Batalkan ${o.code}?`, message: 'Alasan (dikirim ke customer, opsional). Stok dikembalikan.', okLabel: 'Batalkan pesanan', tone: 'danger' }); if (n == null) return; note = n; }
    const r = await api.setOrderStatus(o.id, status, note).catch(() => ({ ok: false, reason: 'Gagal.' } as { ok: boolean; reason?: string; order?: ShopOrder }));
    if (!r.ok || !r.order) { showToast(r.reason ?? 'Gagal mengubah status.', 'error'); return; }
    showToast(`${o.code}: ${STATUS[status].label}. Customer sudah dikabari di chat.`);
    setOpen(r.order); void load();
  };
  const actions = (o: ShopOrder): Array<[OrderStatus, string, string]> => {
    const a: Array<[OrderStatus, string, string]> = [];
    if (o.status === 'pending_payment' || o.status === 'payment_review') a.push(['paid', '✅ Konfirmasi lunas', 'bg-emerald-600 hover:bg-emerald-500 text-white']);
    if (o.status === 'payment_review') a.push(['pending_payment', 'Tolak bukti', 'border border-slate-200 text-slate-700 hover:bg-slate-50']);
    if (o.status === 'paid') a.push(['shipped', '🚚 Tandai dikirim', 'bg-indigo-600 hover:bg-indigo-500 text-white']);
    if (o.status === 'shipped' || o.status === 'paid') a.push(['completed', 'Selesai', 'border border-slate-200 text-slate-700 hover:bg-slate-50']);
    if (o.status !== 'cancelled' && o.status !== 'completed') a.push(['cancelled', 'Batalkan', 'text-rose-600 hover:bg-rose-50']);
    return a;
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {([''] as Array<OrderStatus | ''>).concat(Object.keys(STATUS) as OrderStatus[]).map((s) => (
          <button key={s || 'all'} onClick={() => setFilter(s)} className={`rounded-full px-3 py-1 text-xs font-semibold ring-1 transition ${filter === s ? 'bg-indigo-600 text-white ring-indigo-600' : 'bg-white text-slate-600 ring-slate-200 hover:ring-indigo-300'}`}>
            {s ? STATUS[s].label : 'Semua'} <span className="opacity-70">{s ? counts[s] ?? 0 : orders.length}</span>
          </button>
        ))}
      </div>
      <div className="overflow-x-auto rounded-xl border border-line bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-400"><tr><th className="px-4 py-2.5 font-medium">Order</th><th className="font-medium">Customer</th><th className="font-medium">Item</th><th className="font-medium">Total</th><th className="font-medium">Status</th><th /></tr></thead>
          <tbody>
            {!shown.length && <tr><td colSpan={6} className="py-10 text-center text-sm text-slate-400">Belum ada order.</td></tr>}
            {shown.map((o) => (
              <tr key={o.id} className="cursor-pointer border-t border-slate-100 hover:bg-slate-50/70" onClick={() => setOpen(o)}>
                <td className="px-4 py-2.5"><div className="font-mono text-xs font-semibold text-slate-800">{o.code}</div><div className="text-[11px] text-slate-400">{new Date(o.createdAt).toLocaleString('id-ID')}</div></td>
                <td><div className="text-slate-800">{o.customerName}</div><div className="text-[11px] text-slate-400">{o.phone}</div></td>
                <td className="max-w-[240px] truncate text-xs text-slate-600">{o.items.map((i) => `${i.name} ×${i.qty}`).join(', ')}</td>
                <td className="font-semibold text-slate-800">{money(o.total, o.currency)}</td>
                <td><span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${STATUS[o.status].cls}`}>{STATUS[o.status].label}</span>{o.hasProof && <span className="ml-1.5" title="Ada bukti transfer">📎</span>}</td>
                <td className="pr-4 text-right text-xs text-indigo-600">Detail →</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-3" onClick={() => setOpen(null)}>
          <div className="max-h-[92vh] w-full max-w-2xl space-y-4 overflow-y-auto rounded-xl bg-white p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div><h3 className="font-mono text-base font-semibold text-slate-900">{open.code}</h3><div className="text-xs text-slate-400">{new Date(open.createdAt).toLocaleString('id-ID')} · {open.company}</div></div>
              <div className="flex items-center gap-2"><span className={`rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${STATUS[open.status].cls}`}>{STATUS[open.status].label}</span><button onClick={() => setOpen(null)} className="text-slate-400 hover:text-slate-700">✕</button></div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1 text-sm"><div className="text-xs font-semibold uppercase text-slate-400">Pemesan</div><div className="font-medium text-slate-800">{open.customerName}</div><div className="text-slate-600">{open.phone}</div>{open.address && <div className="whitespace-pre-wrap text-slate-600">{open.address}</div>}{open.note && <div className="text-xs italic text-slate-500">“{open.note}”</div>}</div>
              <div className="space-y-1 text-sm"><div className="text-xs font-semibold uppercase text-slate-400">Pesanan</div>
                {open.items.map((i) => <div key={i.productId} className="flex justify-between gap-2"><span className="text-slate-700">{i.name} × {i.qty}</span><span className="text-slate-500">{money(i.price * i.qty, open.currency)}</span></div>)}
                <div className="flex justify-between border-t border-slate-100 pt-1 font-semibold"><span>Total</span><span>{money(open.total, open.currency)}</span></div></div>
            </div>
            <div className="space-y-2"><div className="text-xs font-semibold uppercase text-slate-400">Bukti transfer</div>
              {open.hasProof
                ? <a href={api.orderProofUrl(open.id)} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-xl border border-slate-200"><img src={api.orderProofUrl(open.id)} alt="Bukti transfer" className="max-h-80 w-full bg-slate-50 object-contain" onError={(e) => { (e.target as HTMLImageElement).replaceWith(Object.assign(document.createElement('div'), { className: 'p-4 text-sm text-indigo-600', textContent: '📄 Buka bukti (PDF)' })); }} /></a>
                : <div className="rounded-xl bg-slate-50 px-3 py-2.5 text-xs text-slate-400">Belum ada bukti transfer.</div>}
              {open.paymentProofAt && <div className="text-[11px] text-slate-400">Dikirim {new Date(open.paymentProofAt).toLocaleString('id-ID')}</div>}
            </div>
            {open.staffNote && <div className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600">Catatan staf: {open.staffNote}</div>}
            <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
              {open.conversationId && <button onClick={() => setChat(open.conversationId)} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">💬 Buka chat</button>}
              <div className="ml-auto flex flex-wrap gap-2">{canHandle && actions(open).map(([s, label, cls]) => <button key={s} onClick={() => void setStatus(open, s)} className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${cls}`}>{label}</button>)}</div>
            </div>
            {open.updatedBy && <div className="text-[11px] text-slate-400">Terakhir diubah oleh {open.updatedBy} · {new Date(open.updatedAt).toLocaleString('id-ID')}</div>}
          </div>
        </div>
      )}
      {chat != null && <ConversationModal id={chat} canEdit={canHandle} onClose={() => setChat(null)} />}
    </div>
  );
}

function SettingsTab({ company, settings, canEdit, onSaved, onProductsChanged }: { company: string; settings: ShopSettings; canEdit: boolean; onSaved: (s: ShopSettings) => void; onProductsChanged: () => void }) {
  const [s, setS] = useState<ShopSettings>(settings);
  const [authValue, setAuthValue] = useState('');
  const [busy, setBusy] = useState(false);
  const qrRef = useRef<HTMLInputElement>(null);
  useEffect(() => setS(settings), [settings]);
  const sync = s.sync ?? { url: '', itemsPath: '', authHeader: '', hasAuthValue: false, map: { id: 'id', name: 'name', price: 'price', image: 'image', description: 'description', category: 'category', stock: 'stock', sku: 'sku' } };
  const setSync = (patch: Partial<typeof sync>) => setS({ ...s, sync: { ...sync, ...patch } });
  const save = async () => {
    setBusy(true);
    const r = await api.saveShop(company, { enabled: s.enabled, currency: s.currency, requireAddress: s.requireAddress, bankAccounts: s.bankAccounts, qrisImage: s.qrisImage, paymentNote: s.paymentNote,
      sync: sync.url ? { url: sync.url, itemsPath: sync.itemsPath, authHeader: sync.authHeader, authValue, map: sync.map } : null })
      .catch(() => ({ ok: false, reason: 'Gagal menyimpan.' } as { ok: boolean; reason?: string; settings?: ShopSettings }));
    setBusy(false);
    if (!r.ok || !r.settings) { showToast(r.reason ?? 'Gagal menyimpan.', 'error'); return; }
    setAuthValue(''); onSaved(r.settings); showToast('Pengaturan toko disimpan.');
  };
  const MAP_LABEL: Array<[keyof SyncMap, string]> = [['id', 'ID unik'], ['name', 'Nama'], ['price', 'Harga'], ['image', 'URL gambar'], ['description', 'Deskripsi'], ['category', 'Kategori'], ['stock', 'Stok'], ['sku', 'SKU']];
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card title="Toko di chat">
        <div className="space-y-4">
          <label className="flex items-start gap-3"><input type="checkbox" className="mt-1 h-4 w-4" checked={s.enabled} disabled={!canEdit} onChange={(e) => setS({ ...s, enabled: e.target.checked })} />
            <span><span className="block text-sm font-semibold text-slate-800">Aktifkan katalog & order di chat</span><span className="text-xs text-slate-500">Tombol 🛍️ muncul di chat, AI mengirim katalog saat customer bertanya produk, dan daftar produk masuk knowledge base.</span></span></label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs text-slate-500">Mata uang<input value={s.currency} maxLength={3} disabled={!canEdit} onChange={(e) => setS({ ...s, currency: e.target.value.toUpperCase() })} className={`${inputCls} mt-1 uppercase`} /></label>
            <label className="flex items-center gap-2 self-end pb-2 text-sm text-slate-700"><input type="checkbox" checked={s.requireAddress} disabled={!canEdit} onChange={(e) => setS({ ...s, requireAddress: e.target.checked })} /> Alamat wajib diisi</label>
          </div>
        </div>
      </Card>
      <Card title="Pembayaran (transfer manual)">
        <div className="space-y-3">
          {s.bankAccounts.map((b, i) => (
            <div key={i} className="grid grid-cols-[1fr_1.3fr_1.5fr_auto] gap-2">
              <input value={b.bank} placeholder="Bank" disabled={!canEdit} onChange={(e) => setS({ ...s, bankAccounts: s.bankAccounts.map((x, j) => j === i ? { ...x, bank: e.target.value } : x) })} className={inputCls} />
              <input value={b.number} placeholder="No. rekening" disabled={!canEdit} onChange={(e) => setS({ ...s, bankAccounts: s.bankAccounts.map((x, j) => j === i ? { ...x, number: e.target.value } : x) })} className={inputCls} />
              <input value={b.holder} placeholder="Atas nama" disabled={!canEdit} onChange={(e) => setS({ ...s, bankAccounts: s.bankAccounts.map((x, j) => j === i ? { ...x, holder: e.target.value } : x) })} className={inputCls} />
              {canEdit && <button onClick={() => setS({ ...s, bankAccounts: s.bankAccounts.filter((_, j) => j !== i) })} className="px-2 text-rose-500">✕</button>}
            </div>
          ))}
          {canEdit && s.bankAccounts.length < 5 && <button onClick={() => setS({ ...s, bankAccounts: [...s.bankAccounts, { bank: '', number: '', holder: '' }] })} className="text-xs font-medium text-indigo-600">+ Tambah rekening</button>}
          <div className="flex items-center gap-3">
            <div className="flex h-20 w-20 items-center justify-center overflow-hidden rounded-xl border border-dashed border-slate-300 bg-slate-50 text-xs text-slate-400">{s.qrisImage ? <img src={s.qrisImage} alt="QRIS" className="h-full w-full object-contain" /> : 'QRIS'}</div>
            <input ref={qrRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setS({ ...s, qrisImage: await toDataUri(f, 900) }); }} />
            {canEdit && <div className="flex gap-2"><button onClick={() => qrRef.current?.click()} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">Upload QRIS</button>{s.qrisImage && <button onClick={() => setS({ ...s, qrisImage: null })} className="text-xs text-rose-600">Hapus</button>}</div>}
          </div>
          <label className="block text-xs text-slate-500">Instruksi tambahan<textarea value={s.paymentNote} rows={2} maxLength={500} disabled={!canEdit} onChange={(e) => setS({ ...s, paymentNote: e.target.value })} placeholder="mis. Pesanan diproses maksimal 1x24 jam setelah pembayaran dikonfirmasi." className={`${inputCls} mt-1`} /></label>
        </div>
      </Card>
      <MarketplaceCard company={company} canEdit={canEdit} onProductsChanged={onProductsChanged} />
      <Card title="Sinkron dari API toko (opsional)">
        <div className="space-y-3">
          <p className="text-xs text-slate-500">Isi URL https yang mengembalikan daftar produk dalam format JSON. Produk dicocokkan lewat ID unik; produk yang hilang dari feed otomatis disembunyikan.</p>
          <label className="block text-xs text-slate-500">URL feed produk<input value={sync.url} disabled={!canEdit} onChange={(e) => setSync({ url: e.target.value })} placeholder="https://toko-anda.com/api/products" className={`${inputCls} mt-1`} /></label>
          <div className="grid grid-cols-3 gap-2">
            <label className="block text-xs text-slate-500">Path ke daftar<input value={sync.itemsPath} disabled={!canEdit} onChange={(e) => setSync({ itemsPath: e.target.value })} placeholder="data.products" className={`${inputCls} mt-1`} /></label>
            <label className="block text-xs text-slate-500">Header auth<input value={sync.authHeader} disabled={!canEdit} onChange={(e) => setSync({ authHeader: e.target.value })} placeholder="Authorization" className={`${inputCls} mt-1`} /></label>
            <label className="block text-xs text-slate-500">Nilai header<input value={authValue} type="password" disabled={!canEdit} onChange={(e) => setAuthValue(e.target.value)} placeholder={sync.hasAuthValue ? '•••••• (tersimpan)' : 'Bearer …'} className={`${inputCls} mt-1`} /></label>
          </div>
          <div className="text-xs font-semibold text-slate-600">Pemetaan kolom (nama field di JSON, boleh pakai titik: <code>pricing.sale</code>)</div>
          <div className="grid grid-cols-4 gap-2">
            {MAP_LABEL.map(([k, l]) => <label key={k} className="block text-[11px] text-slate-500">{l}<input value={sync.map[k]} disabled={!canEdit} onChange={(e) => setSync({ map: { ...sync.map, [k]: e.target.value } })} className={`${inputCls} mt-0.5 text-xs`} /></label>)}
          </div>
          {s.sync?.lastSyncAt && <div className="text-[11px] text-slate-400">Sinkron terakhir {new Date(s.sync.lastSyncAt).toLocaleString('id-ID')}: {s.sync.lastResult}</div>}
        </div>
      </Card>
      {canEdit && <div className="flex items-start justify-end lg:col-span-2"><button disabled={busy} onClick={() => void save()} className="rounded-xl bg-indigo-600 px-6 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50">{busy ? 'Menyimpan…' : 'Simpan pengaturan'}</button></div>}
    </div>
  );
}

// ── Tampilan katalog (owner 2026-12-08) ─────────────────────────────────────
// The company styles its own chat catalog, like a plugin: style preset,
// colours, corners, columns and button labels. Saved into the shop settings;
// the widget (src/commerce/widget-shop.client.js) reads it on every open, so
// it changes live with no deploy. The preview below mirrors the widget CSS.
const DEFAULT_DESIGN: CatalogDesign = { style: 'showcase', columns: 2, buttonColor: '#2b2f26', addedColor: '#0b8a3e', imageBg: '#efe6da', radius: 18, addLabel: 'Tambah', addedLabel: 'Ditambahkan', showDescription: false };
const PRESETS: Array<{ name: string; d: Partial<CatalogDesign> }> = [
  { name: 'Heritage', d: { style: 'showcase', buttonColor: '#2b2f26', addedColor: '#0b8a3e', imageBg: '#efe6da', radius: 18 } },
  { name: 'Ocean', d: { style: 'showcase', buttonColor: '#1e3a8a', addedColor: '#0891b2', imageBg: '#e6eef8', radius: 16 } },
  { name: 'Blossom', d: { style: 'showcase', buttonColor: '#be185d', addedColor: '#16a34a', imageBg: '#fbe8ef', radius: 22 } },
  { name: 'Mono', d: { style: 'showcase', buttonColor: '#111111', addedColor: '#111111', imageBg: '#f2f2f2', radius: 6 } },
];
const onColor = (hex: string) => { const n = parseInt(hex.slice(1), 16); return (0.299 * (n >> 16 & 255) + 0.587 * (n >> 8 & 255) + 0.114 * (n & 255)) > 165 ? '#111827' : '#ffffff'; };
const SAMPLE: Array<Pick<ShopProduct, 'name' | 'price' | 'image' | 'description'>> = [
  { name: 'Heritage ATLAS', price: 750000, image: null, description: 'Jam tangan klasik, strap kulit coklat.' },
  { name: 'Heritage MARINER', price: 595000, image: null, description: 'Dial biru navy, strap kanvas.' },
];

function PreviewCard({ d, p, added, currency }: { d: CatalogDesign; p: Pick<ShopProduct, 'name' | 'price' | 'image' | 'description'>; added: boolean; currency: string }) {
  const btn = added ? d.addedColor : d.buttonColor;
  if (d.style === 'compact') return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white">
      <div className="flex aspect-square items-center justify-center bg-slate-100 text-3xl">{p.image ? <img src={p.image} alt="" className="h-full w-full object-cover" /> : '⌚'}</div>
      <div className="flex flex-1 flex-col gap-1 p-2"><div className="line-clamp-2 text-[12.5px] font-semibold text-slate-900">{p.name}</div>
        <div className="text-[13px] font-extrabold text-indigo-600">{money(p.price, currency)}</div>
        <div className="mt-auto rounded-lg bg-indigo-600 py-1.5 text-center text-xs font-bold text-white">{added ? '−  1  +' : '+ Keranjang'}</div></div>
    </div>
  );
  return (
    <div className="flex flex-col bg-white p-[7px] shadow-[0_1px_3px_rgba(15,23,42,.08),0_6px_18px_rgba(15,23,42,.07)]" style={{ borderRadius: d.radius }}>
      <div className="flex aspect-square items-center justify-center overflow-hidden text-4xl" style={{ background: d.imageBg, borderRadius: Math.max(0, d.radius - 5) }}>{p.image ? <img src={p.image} alt="" className="h-full w-full object-cover" /> : '⌚'}</div>
      <div className="flex flex-1 flex-col gap-2 px-[5px] pb-1 pt-2.5">
        <div className="text-sm font-bold leading-snug text-gray-900">{p.name}</div>
        {d.showDescription && p.description && <div className="line-clamp-2 text-[11.5px] leading-snug text-slate-500">{p.description}</div>}
        <div className={`mt-auto flex gap-2 ${d.columns === 1 ? 'items-center justify-between' : 'flex-col items-stretch'}`}>
          <div className="text-[15px] font-extrabold tracking-tight text-gray-900">{money(p.price, currency)}</div>
          <span className="whitespace-nowrap rounded-[11px] px-4 py-2 text-center text-xs font-bold" style={{ background: btn, color: onColor(btn) }}>{added ? `✓ ${d.addedLabel}` : d.addLabel}</span>
        </div>
      </div>
    </div>
  );
}

function DesignTab({ company, settings, products, canEdit, onSaved }: { company: string; settings: ShopSettings; products: ShopProduct[]; canEdit: boolean; onSaved: (s: ShopSettings) => void }) {
  const [d, setD] = useState<CatalogDesign>({ ...DEFAULT_DESIGN, ...(settings.design ?? {}) });
  const [busy, setBusy] = useState(false);
  useEffect(() => setD({ ...DEFAULT_DESIGN, ...(settings.design ?? {}) }), [settings]);
  const set = (patch: Partial<CatalogDesign>) => setD((x) => ({ ...x, ...patch }));
  const sample = products.filter((p) => p.active).slice(0, 4);
  const shown = sample.length ? sample : SAMPLE;
  const dirty = JSON.stringify(d) !== JSON.stringify({ ...DEFAULT_DESIGN, ...(settings.design ?? {}) });
  const save = async () => {
    setBusy(true);
    const r = await api.saveShop(company, { design: d }).catch(() => ({ ok: false, reason: 'Gagal menyimpan.' } as { ok: boolean; reason?: string; settings?: ShopSettings }));
    setBusy(false);
    if (!r.ok || !r.settings) { showToast(r.reason ?? 'Gagal menyimpan.', 'error'); return; }
    onSaved(r.settings); showToast('Tampilan katalog disimpan — langsung aktif di chat.');
  };
  const color = (k: 'buttonColor' | 'addedColor' | 'imageBg', label: string) => (
    <label className="block text-xs text-slate-500">{label}
      <div className="mt-1 flex items-center gap-2"><input type="color" value={d[k]} disabled={!canEdit} onChange={(e) => set({ [k]: e.target.value })} className="h-8 w-10 cursor-pointer rounded border border-slate-200 bg-white p-0.5" />
        <input value={d[k]} disabled={!canEdit} maxLength={7} onChange={(e) => set({ [k]: e.target.value })} className={`${inputCls} font-mono text-xs`} /></div></label>
  );
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
      <div className="space-y-5">
        <Card title="Gaya kartu produk">
          <div className="grid gap-3 sm:grid-cols-2">
            {([['showcase', 'Showcase', 'Kartu besar, foto di latar lembut, harga besar + tombol pill yang berubah hijau saat ditambahkan.'], ['compact', 'Ringkas', 'Kartu kecil dengan tombol − / + langsung di kartu. Cocok untuk produk banyak.']] as const).map(([id, name, desc]) => (
              <button key={id} disabled={!canEdit} onClick={() => set({ style: id })} className={`rounded-xl border-2 p-3 text-left transition ${d.style === id ? 'border-indigo-500 bg-indigo-50/50' : 'border-slate-200 hover:border-slate-300'}`}>
                <div className="text-sm font-semibold text-slate-800">{name}</div><div className="mt-0.5 text-xs text-slate-500">{desc}</div></button>
            ))}
          </div>
          {d.style === 'showcase' && <div className="mt-4">
            <div className="mb-1.5 text-xs font-semibold text-slate-600">Tema siap pakai</div>
            <div className="flex flex-wrap gap-2">
              {PRESETS.map((t) => <button key={t.name} disabled={!canEdit} onClick={() => set(t.d)} className="flex items-center gap-2 rounded-full border border-slate-200 py-1 pl-1 pr-3 text-xs font-medium text-slate-700 hover:bg-slate-50">
                <span className="flex"><span className="h-5 w-5 rounded-full ring-2 ring-white" style={{ background: t.d.imageBg }} /><span className="-ml-1.5 h-5 w-5 rounded-full ring-2 ring-white" style={{ background: t.d.buttonColor }} /><span className="-ml-1.5 h-5 w-5 rounded-full ring-2 ring-white" style={{ background: t.d.addedColor }} /></span>{t.name}</button>)}
            </div>
          </div>}
        </Card>
        {d.style === 'showcase' && <Card title="Warna, sudut & teks tombol">
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-3">{color('buttonColor', 'Tombol “Tambah”')}{color('addedColor', 'Tombol setelah ditambahkan')}{color('imageBg', 'Latar foto produk')}</div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs text-slate-500">Teks tombol<input value={d.addLabel} maxLength={24} disabled={!canEdit} onChange={(e) => set({ addLabel: e.target.value })} className={`${inputCls} mt-1`} placeholder="Tambah" /></label>
              <label className="block text-xs text-slate-500">Teks setelah ditambahkan<input value={d.addedLabel} maxLength={24} disabled={!canEdit} onChange={(e) => set({ addedLabel: e.target.value })} className={`${inputCls} mt-1`} placeholder="Ditambahkan" /></label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs text-slate-500">Sudut kartu: {d.radius}px<input type="range" min={0} max={28} value={d.radius} disabled={!canEdit} onChange={(e) => set({ radius: Number(e.target.value) })} className="mt-2 w-full accent-indigo-600" /></label>
              <div className="text-xs text-slate-500">Kolom di katalog
                <div className="mt-1 inline-flex overflow-hidden rounded-lg border border-slate-200">{([1, 2] as const).map((n) => <button key={n} disabled={!canEdit} onClick={() => set({ columns: n })} className={`px-4 py-1.5 text-xs font-semibold ${d.columns === n ? 'bg-indigo-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}>{n} kolom</button>)}</div></div>
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={d.showDescription} disabled={!canEdit} onChange={(e) => set({ showDescription: e.target.checked })} /> Tampilkan deskripsi singkat di kartu</label>
          </div>
        </Card>}
        {canEdit && <div className="flex items-center justify-end gap-3">
          <button disabled={busy} onClick={() => setD(DEFAULT_DESIGN)} className="text-xs text-slate-500 hover:text-slate-800">Kembalikan default</button>
          <button disabled={busy || !dirty} onClick={() => void save()} className="rounded-xl bg-indigo-600 px-6 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50">{busy ? 'Menyimpan…' : 'Simpan tampilan'}</button>
        </div>}
      </div>
      <div className="lg:sticky lg:top-4 lg:self-start">
        <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Preview di chat{sample.length ? '' : ' (contoh produk)'}</div>
        <div className="rounded-[28px] border-[6px] border-slate-800 bg-[#f6f7f9] p-3 shadow-xl">
          <div className={`grid gap-3 ${d.columns === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
            {shown.map((p, i) => <PreviewCard key={i} d={d} p={p} added={i === 0} currency={settings.currency} />)}
          </div>
          {/* Cart bar — cart buttons follow the theme colour too (showcase). */}
          <div className="mt-3 flex items-center gap-3 rounded-2xl bg-white px-3 py-2.5 shadow-sm">
            <div className="flex-1 text-[11px] text-slate-500">1 item<b className="block text-sm text-slate-900">{money(shown[0]?.price ?? 0, settings.currency)}</b></div>
            {d.style === 'showcase'
              ? <span className="rounded-xl px-4 py-2 text-xs font-bold" style={{ background: d.buttonColor, color: onColor(d.buttonColor) }}>🛒 Lihat keranjang</span>
              : <span className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white">Lihat keranjang</span>}
          </div>
        </div>
        <p className="mt-2 text-[11px] text-slate-400">Produk pertama ditampilkan dalam keadaan “sudah ditambahkan”.</p>
      </div>
    </div>
  );
}

export function ShopPage({ canEdit, canHandle }: { canEdit: boolean; canHandle: boolean }) {
  const [companies, setCompanies] = useState<Array<{ name: string; enabled: boolean; products: number; openOrders: number }>>([]);
  const [company, setCompany] = useState('');
  const [tab, setTab] = useState<'products' | 'orders' | 'design' | 'settings'>(canEdit ? 'products' : 'orders');
  const [data, setData] = useState<{ settings: ShopSettings; products: ShopProduct[] } | null>(null);
  const loadList = () => api.shopCompanies().then((r) => { setCompanies(r.companies ?? []); setCompany((c) => c || (r.companies?.find((x) => x.enabled)?.name ?? r.companies?.[0]?.name ?? '')); }).catch(() => {});
  useEffect(() => { void loadList(); }, []);
  const load = () => { if (company && canEdit) api.shop(company).then((r) => { if (r.ok) setData({ settings: r.settings, products: r.products }); }).catch(() => {}); };
  useEffect(() => { setData(null); load(); }, [company]);
  const cur = companies.find((c) => c.name === company);
  const tabs: Array<[typeof tab, string, boolean]> = [['products', `Produk${data ? ` (${data.products.length})` : ''}`, canEdit], ['orders', `Order${cur?.openOrders ? ` · ${cur.openOrders} aktif` : ''}`, canHandle], ['design', '🎨 Tampilan', canEdit], ['settings', 'Pengaturan', canEdit]];
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-xl font-semibold text-slate-900">Katalog & Order</h1><p className="text-sm text-slate-500">Produk yang dijual lewat chat, order customer, dan konfirmasi pembayaran.</p></div>
        <label className="text-xs text-slate-500">Perusahaan
          <select value={company} onChange={(e) => setCompany(e.target.value)} className={`${inputCls} mt-1 min-w-[200px]`}>
            {companies.map((c) => <option key={c.name} value={c.name}>{c.name}{c.enabled ? ' · toko aktif' : ''}</option>)}
          </select></label>
      </div>
      {!companies.length && <div className="rounded-xl border border-dashed border-slate-200 py-12 text-center text-sm text-slate-400">Belum ada perusahaan di market ini.</div>}
      {company && (
        <>
          {data && !data.settings.enabled && canEdit && <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-800">Toko {company} belum aktif di chat — aktifkan di tab ⚙️ Pengaturan setelah produk & rekening siap.</div>}
          <div className="flex gap-1 border-b border-slate-200">
            {tabs.filter((t) => t[2]).map(([id, label]) => <button key={id} onClick={() => setTab(id)} className={`-mb-px border-b-2 px-4 py-2.5 text-sm font-medium ${tab === id ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>{label}</button>)}
          </div>
          {tab === 'products' && canEdit && (data ? <ProductsTab company={company} settings={data.settings} products={data.products} canEdit={canEdit} reload={() => { load(); void loadList(); }} /> : <div className="py-10 text-center text-sm text-slate-400">Memuat…</div>)}
          {tab === 'orders' && canHandle && <OrdersTab key={company} company={company} canHandle={canHandle} />}
          {tab === 'design' && canEdit && data && <DesignTab company={company} settings={data.settings} products={data.products} canEdit={canEdit} onSaved={(s) => setData({ ...data, settings: s })} />}
          {tab === 'settings' && canEdit && data && <SettingsTab company={company} settings={data.settings} canEdit={canEdit} onSaved={(s) => { setData({ ...data, settings: s }); void loadList(); }} onProductsChanged={() => { load(); void loadList(); }} />}
        </>
      )}
    </div>
  );
}

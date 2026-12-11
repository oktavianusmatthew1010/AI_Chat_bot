'use client';
// Katalog & Order › Pengaturan › Marketplace (owner 2026-12-09): connect a
// Shopee or Tokopedia (via TikTok Shop) store — read-only: products sync into
// the catalog, the AI answers order-status questions from the store.
// Server: src/commerce/marketplace/, routes in src/admin/api.ts.
import React, { useCallback, useEffect, useState } from 'react';
import { api, type MarketplaceConnection, type MarketplacePlatform } from '../lib/api';
import { Card } from './charts';
import { showToast } from '../lib/toast';
import { confirmDialog } from '../lib/dialog';

const LABEL = { shopee: 'Shopee', tiktok: 'Tokopedia / TikTok Shop' } as const;
const LOGO = { shopee: '🟧', tiktok: '🟩' } as const;
const STATUS: Record<string, { label: string; cls: string }> = {
  active: { label: 'Terhubung', cls: 'bg-emerald-50 text-emerald-700' },
  error: { label: 'Error', cls: 'bg-rose-50 text-rose-700' },
  expired: { label: 'Perlu hubungkan ulang', cls: 'bg-amber-50 text-amber-700' },
  revoked: { label: 'Diputus', cls: 'bg-slate-100 text-slate-500' },
};
const dt = (s: string | null) => (s ? new Date(s).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '—');

export function MarketplaceCard({ company, canEdit, onProductsChanged }: { company: string; canEdit: boolean; onProductsChanged: () => void }) {
  const [platforms, setPlatforms] = useState<MarketplacePlatform[]>([]);
  const [conns, setConns] = useState<MarketplaceConnection[]>([]);
  const [market, setMarket] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState<string>('');
  const load = useCallback(() => {
    api.marketplaces(company).then((r) => { setPlatforms(r.platforms ?? []); setConns(r.connections ?? []); setMarket(r.market ?? ''); setErr(''); })
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : 'Gagal memuat.'));
  }, [company]);
  useEffect(load, [load]);

  const connect = async (p: MarketplacePlatform) => {
    setBusy(`c-${p.platform}`);
    const r = await api.marketplaceConnect(company, p.platform).catch(() => ({ ok: false, reason: 'Gagal.' } as { ok: boolean; reason?: string; url?: string }));
    setBusy('');
    if (!r.ok || !r.url) { showToast(r.reason ?? 'Gagal.', 'error'); return; }
    window.open(r.url, '_blank', 'noopener');
    showToast('Halaman izin toko dibuka di tab baru. Setelah disetujui, kembali ke sini lalu tekan Refresh.');
  };
  const sync = async (c: MarketplaceConnection, force = false) => {
    setBusy(`s-${c.id}`);
    const r = await api.marketplaceSync(company, c.id, force).catch(() => ({ ok: false, reason: 'Sinkron gagal.' } as { ok: boolean; reason?: string }));
    setBusy('');
    const x = (r as { result?: MarketplaceConnection['lastResult'] }).result;
    if (!r.ok) showToast(r.reason ?? 'Sinkron gagal.', 'error');
    else if (x?.heldDeactivation) showToast(x.reason ?? 'Sebagian produk belum dinonaktifkan.', 'error');
    else if (x) showToast(`Sinkron selesai: ${x.created} baru, ${x.updated} diperbarui, ${x.deactivated} dinonaktifkan.`);
    load(); onProductsChanged();
  };
  const disconnect = async (c: MarketplaceConnection) => {
    if (!(await confirmDialog({ title: `Putuskan ${LABEL[c.platform]}?`, message: `Izin akses ke toko ${c.shopName ?? c.shopId} dihapus dari server. Produk dari toko ini disembunyikan dari katalog chat, dan AI tidak bisa lagi mengecek status pesanannya.`, okLabel: 'Putuskan', tone: 'danger' }))) return;
    const r = await api.marketplaceDisconnect(company, c.id).catch(() => ({ ok: false, reason: 'Gagal.' }));
    if (!r.ok) { showToast(r.reason ?? 'Gagal.', 'error'); return; }
    showToast('Koneksi diputus.'); load(); onProductsChanged();
  };

  return (
    <Card title="Marketplace (Shopee / Tokopedia)">
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <p className="text-xs text-slate-500">Hubungkan toko Anda (hanya baca): produk, harga & stok disinkronkan ke katalog setiap 6 jam, dan AI bisa menjawab status pesanan dari nomor pesanan marketplace. Tokopedia terhubung lewat TikTok Shop (API resmi Tokopedia sejak 2025). Setiap market memakai app Shopee / TikTok Shop-nya sendiri: isi kredensial app di bawah, lalu Hubungkan toko.</p>
          <button onClick={load} className="shrink-0 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50">↻ Refresh</button>
        </div>
        {err && <div className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{err}</div>}
        {platforms.map((p) => {
          const mine = conns.filter((c) => c.platform === p.platform && c.status !== 'revoked');
          const off = !p.capabilities.products && !p.capabilities.orders;
          return (
            <div key={p.platform} className="rounded-xl border border-line p-3">
              <div className="flex items-center gap-2">
                <span className="text-lg">{LOGO[p.platform]}</span>
                <span className="text-sm font-semibold text-slate-800">{LABEL[p.platform]}</span>
                {off && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">segera — verifikasi API</span>}
                {canEdit && !off && (
                  <button disabled={!p.configured || busy === `c-${p.platform}`} onClick={() => void connect(p)}
                    title={p.configured ? '' : 'Isi & simpan kredensial app dulu'}
                    className="ml-auto rounded-lg bg-indigo-600 px-3 py-1 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40">
                    {mine.length ? '+ Hubungkan toko lain' : 'Hubungkan'}
                  </button>
                )}
              </div>
              {<CredsForm company={company} market={market} p={p} canEdit={canEdit} onSaved={load} />}
              {mine.map((c) => {
                const st = STATUS[c.status] ?? STATUS.error!;
                const lr = c.lastResult;
                return (
                  <div key={c.id} className="mt-2 rounded-lg bg-slate-50 p-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-800">{c.shopName ?? c.shopId}</span>
                      <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${st.cls}`}>{st.label}</span>
                      {canEdit && <div className="ml-auto flex gap-2">
                        {c.status === 'expired' ? <button onClick={() => void connect(p)} className="font-medium text-indigo-600">Hubungkan ulang</button>
                          : <button disabled={busy === `s-${c.id}` || !p.capabilities.products} onClick={() => void sync(c)} className="font-medium text-indigo-600 disabled:opacity-40">{busy === `s-${c.id}` ? 'Sinkron…' : '🔄 Sinkron sekarang'}</button>}
                        <button onClick={() => void disconnect(c)} className="text-rose-500">Putuskan</button>
                      </div>}
                    </div>
                    {c.statusReason && <div className="mt-1 text-rose-600">{c.statusReason}</div>}
                    <div className="mt-1 text-slate-500">Sinkron terakhir: {dt(c.lastSyncAt)}{lr ? (lr.ok ? ` — ${lr.created} baru, ${lr.updated} diperbarui, ${lr.deactivated} dinonaktifkan${lr.invalid ? `, ${lr.invalid} tidak valid` : ''}` : ` — gagal`) : ''}</div>
                    {lr?.reason && <div className={`mt-1 ${lr.ok ? 'text-amber-700' : 'text-rose-600'}`}>{lr.reason}</div>}
                    {lr?.invalidSamples?.length ? <div className="mt-1 text-slate-400">Contoh tidak valid: {lr.invalidSamples.join(' · ')}</div> : null}
                    {canEdit && lr?.heldDeactivation ? <button onClick={() => void sync(c, true)} className="mt-1.5 rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 font-semibold text-amber-800">Tetap nonaktifkan {lr.heldDeactivation} produk</button> : null}
                    <div className="mt-1 text-slate-400">Izin berlaku s/d {dt(c.refreshExpiresAt)} · dihubungkan oleh {c.connectedBy ?? '—'}</div>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </Card>
  );
}

// The market's own app credentials for one platform (owner 2026-12-09, L-268).
// Secrets are write-only: the server answers "tersimpan", never the value;
// a secret left empty keeps the stored one.
function CredsForm({ company, market, p, canEdit, onSaved }: { company: string; market: string; p: MarketplacePlatform; canEdit: boolean; onSaved: () => void }) {
  const [open, setOpen] = useState(!p.creds.configured);
  const [v, setV] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => { setV({}); setOpen(!p.creds.configured); }, [p.creds.configured, p.creds.updatedAt]);
  const save = async () => {
    setBusy(true);
    const r = await api.marketplaceSaveCreds(company, p.platform, v).catch(() => ({ ok: false, reason: 'Gagal menyimpan.' }));
    setBusy(false);
    if (!r.ok) { showToast(r.reason ?? 'Gagal menyimpan.', 'error'); return; }
    showToast(`Kredensial ${LABEL[p.platform]} market ${market} disimpan.`); onSaved();
  };
  const clear = async () => {
    if (!(await confirmDialog({ title: `Hapus kredensial ${LABEL[p.platform]}?`, message: `Toko yang sudah terhubung di market ${market} berhenti tersinkron sampai kredensial diisi lagi.`, okLabel: 'Hapus', tone: 'danger' }))) return;
    const r = await api.marketplaceDeleteCreds(company, p.platform).catch(() => ({ ok: false, reason: 'Gagal.' }));
    if (!r.ok) { showToast(r.reason ?? 'Gagal.', 'error'); return; }
    showToast('Kredensial dihapus.'); onSaved();
  };
  const inp = 'w-full rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-900 outline-none focus:border-indigo-400';
  return (
    <div className="mt-2 rounded-lg border border-dashed border-slate-200 p-2.5 text-xs">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 text-left">
        <span className="font-semibold text-slate-700">Kredensial app market {market}</span>
        <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${p.creds.configured ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>{p.creds.configured ? 'Lengkap' : 'Belum diisi'}</span>
        <span className="ml-auto text-slate-400">{open ? '▴' : '▾'}</span>
      </button>
      {open && <div className="mt-2 space-y-2">
        <div className="grid gap-2 sm:grid-cols-3">
          {p.fields.map((f) => (
            <label key={f.key} className="block text-[11px] text-slate-500" title={f.hint}>{f.label}
              {f.options ? (
                <select disabled={!canEdit} value={v[f.key] ?? p.creds.values[f.key] ?? f.options[0]} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} className={`${inp} mt-0.5`}>
                  {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              ) : (
                <input disabled={!canEdit} type={f.secret ? 'password' : 'text'} autoComplete="off" value={v[f.key] ?? (f.secret ? '' : p.creds.values[f.key] ?? '')}
                  onChange={(e) => setV({ ...v, [f.key]: e.target.value })}
                  placeholder={f.secret && p.creds.saved[f.key] ? '•••••• (tersimpan)' : f.placeholder} className={`${inp} mt-0.5`} />
              )}
            </label>
          ))}
        </div>
        <p className="text-[10px] text-slate-400">Berlaku untuk semua company di market {market}. Daftarkan Redirect URL ini di app: <code>{p.callbackUrl}</code>{p.creds.updatedAt ? ` · terakhir diubah ${new Date(p.creds.updatedAt).toLocaleString('id-ID')} oleh ${p.creds.updatedBy ?? '—'}` : ''}</p>
        {canEdit && <div className="flex gap-2">
          <button disabled={busy || !Object.values(v).some((x) => x.trim())} onClick={() => void save()} className="rounded-md bg-slate-800 px-3 py-1 font-semibold text-white disabled:opacity-40">{busy ? 'Menyimpan…' : 'Simpan kredensial'}</button>
          {p.creds.updatedAt && <button onClick={() => void clear()} className="text-rose-500">Hapus kredensial</button>}
        </div>}
      </div>}
    </div>
  );
}

// Knowledge Base › Website (owner 2026-12-05: "knowledge base juga bisa
// dibuat untuk di ambil dari website, di crawl"). Add a site URL → the server
// reads its pages (same host, under that path, robots.txt respected) and stores
// each page as knowledge in the market's language (src/ingest/web-crawl.ts).
'use client';
import React, { useCallback, useEffect, useState } from 'react';
import { api, type WebPage, type WebSite } from '../lib/api';
import { showToast } from '../lib/toast';
import { confirmDialog } from '../lib/dialog';

const inp = 'bg-white border border-line rounded-lg px-3 py-2 text-sm text-slate-800 w-full';
const btn = 'rounded-lg border border-line bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40';
const primary = 'rounded-lg bg-brand-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-40';
const CATS: Array<{ id: string; label: string }> = [
  { id: 'handbook', label: 'Handbook (info umum, FAQ)' }, { id: 'sop', label: 'SOP' }, { id: 'template', label: 'Template jawaban' }, { id: 'bo_flow', label: 'Alur back-office' },
];
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('id-ID', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
const STATUS: Record<WebSite['status'], { label: string; cls: string }> = {
  idle: { label: 'Menunggu', cls: 'bg-slate-100 text-slate-600' }, running: { label: 'Sedang membaca', cls: 'bg-brand-50 text-brand-700' },
  done: { label: 'Selesai', cls: 'bg-emerald-50 text-emerald-700' }, failed: { label: 'Gagal', cls: 'bg-red-50 text-red-700' },
};
const PAGE_STATUS: Record<WebPage['status'], string> = { ok: 'Tersimpan', empty: 'Kosong', blocked: 'Diblokir', error: 'Gagal' };

function Pages({ id }: { id: number }) {
  const [rows, setRows] = useState<WebPage[] | null>(null);
  useEffect(() => { api.webPages(id).then((r) => setRows(r.pages ?? [])).catch(() => setRows([])); }, [id]);
  if (!rows) return <div className="px-4 py-3 text-sm text-slate-500">Memuat halaman…</div>;
  if (!rows.length) return <div className="px-4 py-3 text-sm text-slate-500">Belum ada halaman.</div>;
  return (
    <div className="max-h-96 overflow-auto border-t border-line">
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-slate-50 text-xs text-slate-500"><tr>
          <th className="px-4 py-2 text-left font-medium">Halaman</th><th className="px-3 py-2 text-left font-medium">Status</th>
          <th className="px-3 py-2 text-right font-medium">Potongan</th><th className="px-3 py-2 text-left font-medium">Dibaca</th></tr></thead>
        <tbody>{rows.map((p) => (
          <tr key={p.url} className="border-t border-line align-top">
            <td className="px-4 py-2"><div className="font-medium text-slate-800">{p.title || '(tanpa judul)'}</div>
              <a href={p.url} target="_blank" rel="noreferrer noopener" className="break-all text-xs text-brand-700 hover:underline">{p.url}</a>
              {p.note && <div className="text-xs text-slate-500">{p.note}</div>}</td>
            <td className={`px-3 py-2 text-xs ${p.status === 'ok' ? 'text-emerald-700' : p.status === 'empty' ? 'text-amber-700' : 'text-red-600'}`}>{PAGE_STATUS[p.status]}</td>
            <td className="px-3 py-2 text-right tabular-nums">{p.chunks}</td>
            <td className="whitespace-nowrap px-3 py-2 text-xs text-slate-500">{fmt(p.fetchedAt)}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

export function KnowledgeWeb({ canEdit }: { canEdit: boolean }) {
  const [sites, setSites] = useState<WebSite[] | null>(null);
  const [form, setForm] = useState({ url: '', maxPages: 50, category: 'handbook', autoRefresh: 'off' as 'off' | 'weekly' });
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const load = useCallback(() => { api.webSites().then((r) => setSites(r.sites ?? [])).catch(() => setSites([])); }, []);
  useEffect(() => { load(); }, [load]);
  // Live progress while a crawl runs.
  const anyRunning = (sites ?? []).some((s) => s.status === 'running');
  useEffect(() => { if (!anyRunning) return; const t = setInterval(load, 3000); return () => clearInterval(t); }, [anyRunning, load]);

  const add = async () => {
    if (!form.url.trim()) return;
    setBusy(true);
    const r = await api.addWebSite(form).catch(() => ({ ok: false, reason: 'Network error' } as { ok: boolean; reason?: string }));
    setBusy(false);
    if (r.ok) { showToast('Website ditambahkan — halaman sedang dibaca.'); setForm({ ...form, url: '' }); load(); } else showToast(r.reason ?? 'Gagal.', 'error');
  };
  const recrawl = async (s: WebSite) => {
    const r = await api.recrawlWebSite(s.id).catch(() => ({ ok: false } as { ok: boolean; started?: boolean }));
    if (r.ok) { showToast(r.started ? 'Membaca ulang website…' : 'Website ini sedang dibaca.'); load(); }
  };
  const toggleWeekly = async (s: WebSite) => {
    const r = await api.updateWebSite(s.id, { maxPages: s.maxPages, category: s.category, autoRefresh: s.autoRefresh === 'weekly' ? 'off' : 'weekly' }).catch(() => ({ ok: false }));
    if (r.ok) load();
  };
  const del = async (s: WebSite) => {
    if (!(await confirmDialog({ title: `Hapus ${s.url}?`, message: `Semua knowledge dari website ini (${s.chunks} potongan) ikut dihapus.`, okLabel: 'Hapus', tone: 'danger' }))) return;
    const r = await api.deleteWebSite(s.id).catch(() => ({ ok: false, reason: 'Network error' } as { ok: boolean; reason?: string }));
    if (r.ok) { showToast('Website dan knowledge-nya dihapus.'); load(); } else showToast(r.reason ?? 'Gagal.', 'error');
  };

  return (
    <div className="space-y-4">
      <div className="max-w-3xl text-sm text-slate-500">
        Isi alamat website (mis. halaman FAQ atau bantuan). Sistem membaca halaman di situs yang sama dan di bawah alamat itu, mengikuti aturan robots.txt,
        lalu menyimpannya sebagai knowledge dalam bahasa market ini. Halaman yang tidak berubah dilewati saat dibaca ulang.
      </div>
      {canEdit && (
        <div className="rounded-xl border border-line bg-white p-4 shadow-card">
          <div className="grid gap-3 md:grid-cols-[1fr_140px_220px]">
            <label className="block text-xs font-medium text-slate-600 space-y-1"><span>Alamat website</span>
              <input className={inp} placeholder="https://tokoanda.com/bantuan" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') void add(); }} /></label>
            <label className="block text-xs font-medium text-slate-600 space-y-1"><span>Maks. halaman</span>
              <input type="number" min={1} max={300} className={inp} value={form.maxPages} onChange={(e) => setForm({ ...form, maxPages: Math.min(300, Math.max(1, Number(e.target.value) || 1)) })} /></label>
            <label className="block text-xs font-medium text-slate-600 space-y-1"><span>Kategori</span>
              <select className={inp} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>{CATS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></label>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={form.autoRefresh === 'weekly'} onChange={(e) => setForm({ ...form, autoRefresh: e.target.checked ? 'weekly' : 'off' })} /> Baca ulang otomatis setiap minggu</label>
            <button type="button" className={`${primary} ml-auto`} disabled={busy || !form.url.trim()} onClick={() => void add()}>{busy ? 'Memeriksa…' : 'Tambah & baca website'}</button>
          </div>
        </div>
      )}
      {!sites ? <div className="text-sm text-slate-500">Memuat…</div> : !sites.length ? (
        <div className="rounded-xl border border-dashed border-line bg-white px-6 py-10 text-center text-sm text-slate-500">Belum ada website. Tambahkan alamat website di atas.</div>
      ) : sites.map((s) => {
        const st = s.stats ?? {};
        const progress = s.status === 'running' && st.found ? Math.round(((st.done ?? 0) / Math.max(1, st.found)) * 100) : null;
        return (
          <div key={s.id} className="rounded-xl border border-line bg-white shadow-card">
            <div className="flex flex-wrap items-start justify-between gap-3 p-4">
              <div className="min-w-0">
                <a href={s.url} target="_blank" rel="noreferrer noopener" className="break-all font-semibold text-slate-900 hover:underline">{s.url}</a>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                  <span className={`rounded px-2 py-0.5 font-medium ${STATUS[s.status].cls}`}>{STATUS[s.status].label}{progress != null ? ` · ${st.done ?? 0}/${st.found} halaman` : ''}</span>
                  <span>{s.pages} halaman tersimpan · {s.chunks} potongan</span>
                  <span>Terakhir dibaca: {fmt(s.lastCrawledAt)}</span>
                  <span>{s.autoRefresh === 'weekly' ? 'Otomatis tiap minggu' : 'Manual'}</span>
                </div>
                {s.status !== 'running' && s.lastCrawledAt && (
                  <div className="mt-1 text-xs text-slate-500">
                    Hasil terakhir: {st.added ?? 0} baru, {st.updated ?? 0} berubah, {st.unchanged ?? 0} tetap{st.translated ? `, ${st.translated} diterjemahkan` : ''}{st.empty ? `, ${st.empty} kosong` : ''}{st.failed ? `, ${st.failed} gagal` : ''}{st.removed ? `, ${st.removed} dihapus` : ''}.
                  </div>
                )}
                {s.status === 'failed' && s.lastError && <div className="mt-1 text-xs text-red-600">{s.lastError}</div>}
                {progress != null && <div className="mt-2 h-1.5 w-64 max-w-full overflow-hidden rounded bg-slate-100"><div className="h-full bg-brand-600 transition-all" style={{ width: `${progress}%` }} /></div>}
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={btn} onClick={() => setOpen(open === s.id ? null : s.id)}>{open === s.id ? 'Tutup halaman' : 'Lihat halaman'}</button>
                {canEdit && <>
                  <button type="button" className={btn} disabled={s.status === 'running'} onClick={() => void recrawl(s)}>Baca ulang</button>
                  <button type="button" className={btn} onClick={() => void toggleWeekly(s)}>{s.autoRefresh === 'weekly' ? 'Matikan otomatis' : 'Otomatis mingguan'}</button>
                  <button type="button" className={`${btn} text-red-600`} disabled={s.status === 'running'} onClick={() => void del(s)}>Hapus</button>
                </>}
              </div>
            </div>
            {open === s.id && <Pages id={s.id} />}
          </div>
        );
      })}
    </div>
  );
}

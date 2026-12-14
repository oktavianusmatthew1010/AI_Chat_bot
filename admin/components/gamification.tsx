'use client';
// Campaign → Gamification (owner 2026-12-13, scripts/AICS_Gamification.md).
// Phase 1: the "Paspor Stempel" template with a self-service editor — screens
// on the left, a live preview in the middle (the SAME renderer the customer
// page uses, src/campaigns/passport-page.ts), properties of the clicked
// object on the right; brand assets, themes with a contrast check, test-as-
// customer states, publish / restore versions, today's stamp code, report.
// Backend: src/admin/gamification-api.ts.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MARKET } from '../lib/api';
import { confirmDialog } from '../lib/dialog';
import { showToast } from '../lib/toast';

const inp = 'w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 disabled:bg-slate-50';
const btn = 'px-3 py-1.5 rounded-md text-xs font-medium disabled:opacity-50';
const btnPrimary = `${btn} bg-brand-600 text-white hover:bg-brand-700`;
const btnGhost = `${btn} border border-slate-300 text-slate-700 hover:bg-slate-50`;
const lab = 'mb-0.5 block text-[11px] font-semibold text-slate-500';

// ── types (mirror src/campaigns/passport-rules.ts) ──────────────────────────
type Screen = 'welcome' | 'terms' | 'play' | 'success' | 'voucher' | 'redeemed' | 'ended';
interface Colors { background: string; text: string; accent: string }
interface ScreenCfg { title: string; body: string; cta: string; heroAssetId?: number | null; focus?: [number, number]; overlay?: number; showLogo?: boolean; colors?: Partial<Colors> }
interface Cfg {
  template: 'stamp_passport'; themeKey: string; theme: Colors;
  logo: { assetId: number | null; darkAssetId?: number | null; alignment: 'left' | 'center' | 'right'; widthPx: number; visible: boolean };
  backgroundAssetId: number | null; stamps: Array<{ label: string; assetId: number | null }>; screens: Record<Screen, ScreenCfg>;
  rules: { target: number; dailyLimit: 1; durationDays: number; participantLimit: number | null; minimumNote: string };
  reward: { title: string; valueNote: string; validDays: number; imageAssetId: number | null };
}
interface Camp {
  id: number; name: string; status: string; companyId: number | null; startsAt: string | null; endsAt: string | null; rewardMode: 'voucher' | 'manual' | 'none';
  voucherAuto?: boolean; voucherPrefix?: string | null; terms: string; config: Cfg; liveVersion: number | null; timezone: string;
}
interface ListRow { id: number; name: string; status: string; liveVersion: number | null; company: string | null; joined: number; completed: number; updatedAt: string }
interface Asset { id: number; kind: string; name: string; tags: string[]; mime: string; width: number | null; height: number | null; bytes: number; archived: boolean; usedBy: Array<{ id: number; name: string }> }
interface Version { version: number; note: string; publishedBy: string | null; publishedAt: string; participants: number }

const SCREENS: Array<{ k: Screen; label: string }> = [
  { k: 'welcome', label: 'Pembuka' }, { k: 'terms', label: 'Panduan & syarat' }, { k: 'play', label: 'Bermain (paspor)' },
  { k: 'success', label: 'Berhasil' }, { k: 'voucher', label: 'Voucher' }, { k: 'redeemed', label: 'Sudah ditukar' }, { k: 'ended', label: 'Misi berakhir' },
];
const STATES: Array<{ k: string; label: string }> = [
  { k: 'new', label: 'Pemain baru' }, { k: 'terms', label: 'Persetujuan' }, { k: 'partial', label: 'Progres sebagian' }, { k: 'almost', label: 'Satu stempel lagi' },
  { k: 'success', label: 'Berhasil' }, { k: 'voucher', label: 'Voucher' }, { k: 'redeemed', label: 'Sudah ditukar' }, { k: 'full', label: 'Kuota habis' }, { k: 'ended', label: 'Masa berlaku berakhir' },
];
const STATE_SCREEN: Record<string, Screen> = { new: 'welcome', terms: 'terms', partial: 'play', almost: 'play', success: 'success', voucher: 'voucher', redeemed: 'redeemed', full: 'welcome', ended: 'ended' };
const THEMES: Record<string, Colors & { label: string; use: string }> = {
  heritage: { label: 'Heritage', use: 'Kopi, hotel, loyalitas', background: '#103B39', text: '#FCFAF3', accent: '#DCC18E' },
  atelier: { label: 'Atelier', use: 'Fashion, kecantikan, retail', background: '#F6F1E9', text: '#302822', accent: '#884B39' },
  midnight: { label: 'Midnight', use: 'Teknologi, membership', background: '#101827', text: '#F3F6FA', accent: '#87C9C3' },
};
const TEMPLATES = [
  { k: 'stamp_passport', name: 'Paspor Rasa', goal: 'Pembelian ulang', how: 'Kumpulkan stempel di hari berbeda untuk membuka voucher kunjungan berikutnya.', data: 'Kode stempel harian dari kasir (tanpa integrasi)', reward: 'Voucher kunjungan berikutnya', ready: true },
  { k: 'quiz_reco', name: 'Temukan Favoritmu', goal: 'Rekomendasi produk', how: 'Tiga pertanyaan selera → kartu profil + dua rekomendasi.', data: 'Katalog + aturan rekomendasi', reward: 'Rekomendasi / voucher', ready: false },
  { k: 'memory', name: 'Pasangan Serasi', goal: 'Pengenalan katalog', how: 'Cocokkan enam pasang kartu dalam 12 percobaan.', data: '—', reward: 'Paket bundel', ready: false },
  { k: 'hunt', name: 'Buka Koleksi', goal: 'Peluncuran produk', how: 'Temukan tiga petunjuk di katalog chatbot.', data: 'Katalog', reward: 'Akses awal', ready: false },
  { k: 'city', name: 'Jelajah Kota', goal: 'Kunjungan outlet', how: 'Pindai QR di dua lokasi.', data: 'QR per outlet', reward: 'Menu khusus', ready: false },
  { k: 'order', name: 'Susun Urutan', goal: 'Edukasi pelanggan', how: 'Urutkan empat langkah penggunaan produk.', data: '—', reward: 'Penjelasan + coba lagi', ready: false },
  { k: 'pick', name: 'Pilih Hadiahmu', goal: 'Aktivasi pelanggan lama', how: 'Selesaikan satu misi lalu pilih satu dari tiga manfaat.', data: 'Data pembelian', reward: 'Manfaat pilihan', ready: false },
  { k: 'duo', name: 'Misi Berdua', goal: 'Referral', how: 'Undang teman; keduanya dapat manfaat setelah pesanan pertama terverifikasi.', data: 'Pesanan terverifikasi', reward: 'Manfaat ganda', ready: false },
];
const SLOT_KIND: Record<string, string> = { logo: 'logo', logoDark: 'logo_dark', hero: 'cover', background: 'background', reward: 'reward', stamp: 'stamp' };

// ── tiny API client ─────────────────────────────────────────────────────────
const base = () => `/admin/api/markets/${MARKET}/gamification`;
async function call<T>(path: string, method = 'GET', body?: unknown): Promise<T & { ok: boolean; reason?: string }> {
  const r = await fetch(path, body !== undefined ? { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : { method, cache: 'no-store' });
  return r.json().catch(() => ({ ok: false, reason: `HTTP ${r.status}` }));
}
const assetUrl = (id: number) => `/admin/api/markets/${MARKET}/gamification-assets/${id}/file`;

// ── colour helpers (same maths as passport-rules.ts) ────────────────────────
function lum(hex: string): number {
  const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]!;
}
const HEX = /^#[0-9a-fA-F]{6}$/;
function contrast(a: string, b: string): number { if (!HEX.test(a) || !HEX.test(b)) return 1; const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return Math.round(((x! + 0.05) / (y! + 0.05)) * 10) / 10; }

// ── page ────────────────────────────────────────────────────────────────────
export function GamificationTab({ canEdit, companies }: { canEdit: boolean; companies: Array<{ id: number; name: string }> }) {
  const [list, setList] = useState<ListRow[] | null>(null);
  const [openId, setOpenId] = useState<number | null>(null);
  const [picker, setPicker] = useState(false);
  const load = useCallback(() => { call<{ campaigns: ListRow[] }>(base()).then((r) => setList(r.campaigns ?? [])).catch(() => setList([])); }, []);
  useEffect(() => { load(); }, [load]);
  if (openId != null) return <Editor id={openId} canEdit={canEdit} companies={companies} onClose={() => { setOpenId(null); load(); }} />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="max-w-2xl text-sm text-slate-500">Permainan ber-brand yang dibuka pelanggan dengan mengetik <b>MAIN</b> di chat. Atur tampilan dan aturannya sendiri, coba sebagai pelanggan, lalu terbitkan — tanpa developer.</p>
        {canEdit && <button type="button" className={btnPrimary} onClick={() => setPicker(true)}>Buat campaign</button>}
      </div>
      {list == null ? <div className="text-sm text-slate-400">Memuat…</div> : list.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">Belum ada campaign gamification. {canEdit ? 'Klik “Buat campaign” untuk mulai dari template Paspor Rasa.' : ''}</div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {list.map((c) => (
            <button key={c.id} type="button" onClick={() => setOpenId(c.id)} className="rounded-xl border border-line bg-white p-4 text-left shadow-card hover:border-brand-300">
              <div className="flex items-center justify-between gap-2"><span className="font-semibold text-slate-900">{c.name}</span><StatusPill s={c.status} /></div>
              <div className="mt-1 text-xs text-slate-500">Paspor Stempel · {c.company ?? 'Semua brand'} · {c.liveVersion ? `versi ${c.liveVersion} terbit` : 'belum terbit'}</div>
              <div className="mt-3 flex gap-4 text-xs text-slate-600"><span><b className="tabular-nums">{c.joined}</b> peserta</span><span><b className="tabular-nums">{c.completed}</b> selesai</span></div>
            </button>
          ))}
        </div>
      )}
      {picker && <TemplatePicker list={list ?? []} companies={companies} onClose={() => setPicker(false)} onCreated={(id) => { setPicker(false); setOpenId(id); }} />}
    </div>
  );
}

function StatusPill({ s }: { s: string }) {
  const m: Record<string, [string, string]> = { active: ['Aktif', 'bg-emerald-50 text-emerald-700'], draft: ['Draft', 'bg-slate-100 text-slate-600'], paused: ['Dijeda', 'bg-amber-50 text-amber-700'], ended: ['Selesai', 'bg-slate-100 text-slate-500'] };
  const [t, c] = m[s] ?? [s, 'bg-slate-100 text-slate-600'];
  return <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${c}`}>{t}</span>;
}

function TemplatePicker({ list, companies, onClose, onCreated }: { list: ListRow[]; companies: Array<{ id: number; name: string }>; onClose: () => void; onCreated: (id: number) => void }) {
  const [name, setName] = useState('Paspor Rasa');
  const [companyId, setCompanyId] = useState<string>('');
  const [copyFrom, setCopyFrom] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    const r = await call<{ id: number }>(base(), 'POST', { name, companyId: companyId ? Number(companyId) : null, copyFrom: copyFrom ? Number(copyFrom) : null });
    setBusy(false);
    if (r.ok) onCreated(r.id); else showToast(r.reason ?? 'Gagal membuat campaign.', 'error');
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" role="dialog" aria-modal="true">
      <div className="max-h-[90vh] w-full max-w-4xl overflow-auto rounded-2xl bg-white p-5 shadow-xl">
        <div className="flex items-center justify-between"><h3 className="text-base font-semibold text-slate-900">Pilih template</h3><button type="button" className={btnGhost} onClick={onClose}>Tutup</button></div>
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          {TEMPLATES.map((t) => (
            <div key={t.k} className={`rounded-xl border p-3 ${t.ready ? 'border-brand-300 bg-brand-50/40' : 'border-line opacity-60'}`}>
              <div className="flex items-center justify-between"><b className="text-sm text-slate-900">{t.name}</b><span className="text-[11px] text-slate-500">{t.ready ? 'Tersedia' : 'Segera'}</span></div>
              <div className="mt-1 text-xs text-slate-600"><b>Tujuan:</b> {t.goal}</div>
              <div className="text-xs text-slate-600">{t.how}</div>
              <div className="mt-1 text-[11px] text-slate-500"><b>Kebutuhan data:</b> {t.data} · <b>Contoh hadiah:</b> {t.reward}</div>
            </div>
          ))}
        </div>
        <div className="mt-4 grid gap-3 md:grid-cols-3">
          <label><span className={lab}>Nama campaign</span><input className={inp} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} /></label>
          <label><span className={lab}>Brand</span><select className={inp} value={companyId} onChange={(e) => setCompanyId(e.target.value)}><option value="">Semua brand di market ini</option>{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <label><span className={lab}>Salin dari campaign lama (opsional)</span><select className={inp} value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)}><option value="">— Template baru —</option>{list.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        </div>
        <div className="mt-4 flex justify-end"><button type="button" className={btnPrimary} disabled={busy || !name.trim()} onClick={create}>{busy ? 'Membuat…' : 'Buat dengan Paspor Rasa'}</button></div>
      </div>
    </div>
  );
}

// ── editor ──────────────────────────────────────────────────────────────────
type Panel = 'design' | 'rules' | 'results';
function Editor({ id, canEdit, companies, onClose }: { id: number; canEdit: boolean; companies: Array<{ id: number; name: string }>; onClose: () => void }) {
  const [camp, setCamp] = useState<Camp | null>(null);
  const [versions, setVersions] = useState<Version[]>([]);
  const [code, setCode] = useState<{ date: string; code: string } | null>(null);
  const [cfg, setCfgRaw] = useState<Cfg | null>(null);
  const [hist, setHist] = useState<{ past: Cfg[]; future: Cfg[] }>({ past: [], future: [] });
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [screen, setScreen] = useState<Screen>('welcome');
  const [state, setState] = useState('new');
  const [width, setWidth] = useState<number | 'desktop'>(390);
  const [selected, setSelected] = useState<string | null>(null);
  const [html, setHtml] = useState('');
  const [panel, setPanel] = useState<Panel>('design');
  const [brand, setBrand] = useState<{ themeKey?: string; theme?: Colors; logo?: Cfg['logo'] } | null>(null);
  const [palette, setPalette] = useState<string[]>([]);
  const [meta, setMeta] = useState<Partial<Camp>>({});

  const reload = useCallback(async () => {
    const r = await call<{ campaign: Camp; versions: Version[]; stampCode: { date: string; code: string } }>(`${base()}/${id}`);
    if (!r.ok) { showToast(r.reason ?? 'Gagal memuat.', 'error'); return; }
    setCamp(r.campaign); setVersions(r.versions); setCode(r.stampCode); setCfgRaw(r.campaign.config); setDirty(false); setHist({ past: [], future: [] }); setMeta({});
  }, [id]);
  useEffect(() => { void reload(); call<{ brand: typeof brand }>(`${base()}-brand`).then((r) => setBrand(r.brand ?? null)).catch(() => {}); }, [reload]);

  const setCfg = useCallback((f: (c: Cfg) => Cfg) => {
    setCfgRaw((cur) => { if (!cur) return cur; const next = f(structuredClone(cur)); setHist((h) => ({ past: [...h.past.slice(-49), cur], future: [] })); return next; });
    setDirty(true); setSaving('idle');
  }, []);
  const undo = () => setHist((h) => { const prev = h.past[h.past.length - 1]; if (!prev || !cfg) return h; setCfgRaw(prev); setDirty(true); return { past: h.past.slice(0, -1), future: [cfg, ...h.future] }; });
  const redo = () => setHist((h) => { const nx = h.future[0]; if (!nx || !cfg) return h; setCfgRaw(nx); setDirty(true); return { past: [...h.past, cfg], future: h.future.slice(1) }; });

  // Live preview: re-render (debounced) on every change.
  useEffect(() => {
    if (!cfg) return;
    const t = setTimeout(() => {
      call<{ html: string }>(`${base()}/${id}/preview`, 'POST', { config: cfg, state, screen, selected }).then((r) => { if (r.ok) setHtml(r.html); else showToast(r.reason ?? 'Pratinjau gagal.', 'error'); });
    }, 250);
    return () => clearTimeout(t);
  }, [cfg, state, screen, selected, id]);
  useEffect(() => {
    const on = (e: MessageEvent) => { if (e.data && typeof e.data.aicsSelect === 'string') { setSelected(e.data.aicsSelect); setPanel('design'); } };
    window.addEventListener('message', on);
    return () => window.removeEventListener('message', on);
  }, []);

  const save = async (): Promise<boolean> => {
    if (!cfg || !camp) return false;
    setSaving('saving');
    const r = await call<{ campaign: Camp }>(`${base()}/${id}`, 'PUT', { ...meta, config: cfg });
    if (!r.ok) { setSaving('error'); showToast(r.reason ?? 'Gagal menyimpan.', 'error'); return false; }
    setSaving('saved'); setDirty(false); setCamp({ ...camp, ...r.campaign, liveVersion: camp.liveVersion }); setMeta({});
    return true;
  };
  const publish = async () => {
    if (!camp || !cfg) return;
    if (dirty && !(await save())) return;
    const lines = [
      `Target ${cfg.rules.target} stempel dalam ${cfg.rules.durationDays} hari, 1 stempel per hari.`,
      `Hadiah: ${cfg.reward.title}, berlaku ${cfg.reward.validDays} hari.`,
      `Kuota peserta: ${cfg.rules.participantLimit ?? 'tanpa batas'}.`,
      camp.liveVersion ? `Peserta versi ${camp.liveVersion} tetap memakai aturan lama; versi baru hanya untuk peserta baru.` : 'Ini terbitan pertama.',
    ];
    if (!(await confirmDialog({ title: 'Terbitkan campaign?', message: lines.join('\n'), okLabel: 'Terbitkan' }))) return;
    const r = await call<{ version: number }>(`${base()}/${id}/publish`, 'POST', { note: '' });
    if (r.ok) { showToast(`Versi ${r.version} terbit.`, 'success'); await reload(); } else showToast(r.reason ?? 'Gagal menerbitkan.', 'error');
  };
  const setStatus = async (status: string) => {
    const r = await call(`${base()}/${id}/status`, 'POST', { status });
    if (r.ok) await reload(); else showToast(r.reason ?? 'Gagal.', 'error');
  };
  const restore = async (v: number) => {
    if (!(await confirmDialog({ title: `Pulihkan versi ${v}?`, message: 'Draft saat ini diganti isi versi tersebut (aset ikut). Terbitkan lagi untuk membuatnya aktif.', okLabel: 'Pulihkan' }))) return;
    const r = await call(`${base()}/${id}/restore`, 'POST', { version: v });
    if (r.ok) { showToast(`Draft dipulihkan dari versi ${v}.`, 'success'); await reload(); } else showToast(r.reason ?? 'Gagal.', 'error');
  };

  if (!camp || !cfg) return <div className="text-sm text-slate-400">Memuat editor…</div>;
  const sc = cfg.screens[screen];
  const bg = sc.colors?.background ?? cfg.theme.background;
  const fg = sc.colors?.text ?? cfg.theme.text;
  const ratio = contrast(bg, fg);
  const ro = !canEdit;

  return (
    <div className="space-y-3">
      {/* top bar */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-white px-3 py-2 shadow-card">
        <button type="button" className={btnGhost} onClick={async () => { if (dirty && !(await confirmDialog({ title: 'Keluar tanpa menyimpan?', message: 'Perubahan yang belum disimpan akan hilang.', okLabel: 'Keluar' }))) return; onClose(); }}>← Kembali</button>
        <input aria-label="Nama campaign" className={`${inp} max-w-xs font-semibold`} value={meta.name ?? camp.name} disabled={ro} maxLength={80} onChange={(e) => { setMeta((m) => ({ ...m, name: e.target.value })); setDirty(true); }} />
        <StatusPill s={camp.status} />
        <span className="text-xs text-slate-500" role="status">{saving === 'saving' ? 'Menyimpan…' : dirty ? 'Belum disimpan' : saving === 'error' ? 'Gagal menyimpan' : 'Tersimpan'}{camp.liveVersion ? ` · versi ${camp.liveVersion} terbit` : ' · belum terbit'}</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button type="button" className={btnGhost} disabled={ro || !hist.past.length} onClick={undo} title="Undo">↶ Undo</button>
          <button type="button" className={btnGhost} disabled={ro || !hist.future.length} onClick={redo} title="Redo">↷ Redo</button>
          <button type="button" className={btnGhost} disabled={ro || !dirty} onClick={() => void save()}>Simpan draft</button>
          <button type="button" className={btnPrimary} disabled={ro} onClick={() => void publish()}>Terbitkan</button>
          {camp.status === 'active'
            ? <button type="button" className={btnGhost} disabled={ro} onClick={() => void setStatus('paused')}>Jeda</button>
            : <button type="button" className={btnGhost} disabled={ro || !camp.liveVersion} title={camp.liveVersion ? '' : 'Terbitkan dulu'} onClick={() => void setStatus('active')}>Aktifkan</button>}
        </div>
      </div>
      <div className="flex gap-6 border-b border-line text-sm">
        {([['design', 'Tampilan'], ['rules', 'Aturan & hadiah'], ['results', 'Hasil & peserta']] as Array<[Panel, string]>).map(([k, t]) => (
          <button key={k} type="button" onClick={() => setPanel(k)} className={`-mb-px border-b-2 pb-2 ${panel === k ? 'border-brand-600 font-medium text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>{t}</button>
        ))}
      </div>

      {panel === 'results' ? <Results id={id} camp={camp} code={code} versions={versions} canEdit={canEdit} onRestore={restore} /> : (
        <div className="grid gap-3 lg:grid-cols-[230px_minmax(0,1fr)_320px]">
          {/* left: screens + assets */}
          <div className="space-y-3">
            <div className="rounded-xl border border-line bg-white p-2 shadow-card">
              <div className="px-1 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Layar</div>
              {SCREENS.map((s) => (
                <button key={s.k} type="button" onClick={() => { setScreen(s.k); setSelected(null); }} className={`block w-full rounded-lg px-2 py-1.5 text-left text-sm ${screen === s.k ? 'bg-brand-50 font-medium text-brand-700' : 'text-slate-700 hover:bg-slate-50'}`}>{s.label}</button>
              ))}
            </div>
            <StampCodeBox code={code} />
          </div>

          {/* center: live preview */}
          <div className="rounded-xl border border-line bg-slate-100 p-3 shadow-card">
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-slate-600">Lebar</span>
              {([360, 390, 430, 'desktop'] as const).map((w) => <button key={w} type="button" onClick={() => setWidth(w)} className={`rounded-md px-2 py-1 ${width === w ? 'bg-white font-semibold text-slate-900 shadow' : 'text-slate-600'}`}>{w === 'desktop' ? 'Desktop' : `${w}px`}</button>)}
              <span className="ml-auto font-semibold text-slate-600">Coba sebagai pelanggan</span>
              <select aria-label="Keadaan pelanggan" className="rounded-md border border-slate-300 bg-white px-2 py-1" value={state} onChange={(e) => { setState(e.target.value); setScreen(STATE_SCREEN[e.target.value] ?? 'welcome'); }}>
                {STATES.map((s) => <option key={s.k} value={s.k}>{s.label}</option>)}
              </select>
            </div>
            <div className="flex justify-center overflow-auto">
              <iframe title="Pratinjau" srcDoc={html} sandbox="allow-scripts allow-same-origin" className="rounded-2xl border border-slate-300 bg-white shadow-lg" style={{ width: width === 'desktop' ? '100%' : width, height: 720 }} />
            </div>
            <p className="mt-2 text-center text-[11px] text-slate-500">Klik objek di pratinjau untuk mengeditnya. Mode uji tidak mengurangi stok, voucher, atau statistik.</p>
          </div>

          {/* right: properties */}
          <div className="space-y-3">
            {panel === 'design'
              ? <Props cfg={cfg} setCfg={setCfg} screen={screen} selected={selected} setSelected={setSelected} ro={ro} ratio={ratio} brand={brand} setBrand={setBrand} palette={palette} setPalette={setPalette} />
              : <Rules cfg={cfg} setCfg={setCfg} camp={camp} meta={meta} setMeta={(f) => { setMeta(f); setDirty(true); }} companies={companies} ro={ro} />}
          </div>
        </div>
      )}
    </div>
  );
}

function StampCodeBox({ code }: { code: { date: string; code: string } | null }) {
  if (!code) return null;
  const print = () => {
    const w = window.open('', '_blank', 'width=420,height=360');
    if (!w) return;
    w.document.write(`<!DOCTYPE html><title>Kode stempel</title><body style="font-family:system-ui;text-align:center;padding:32px"><div style="font-size:14px">Kode stempel ${code.date}</div><div style="font:800 64px ui-monospace,monospace;letter-spacing:.15em;margin:16px 0">${code.code.replace(/[^A-Z0-9]/g, '')}</div><div style="font-size:13px">Ketik kode ini di chat untuk mendapat stempel hari ini.</div><script>print()</` + 'script>');
    w.document.close();
  };
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-center shadow-card">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-700">Kode stempel hari ini · {code.date}</div>
      <div className="my-1 select-all font-mono text-3xl font-extrabold tracking-[.2em] text-amber-900">{code.code}</div>
      <div className="text-[11px] text-amber-800">Berikan ke pelanggan setelah transaksi memenuhi syarat. Berganti tiap hari.</div>
      <div className="mt-2 flex justify-center gap-2">
        <button type="button" className={btnGhost} onClick={() => { void navigator.clipboard?.writeText(code.code); showToast('Kode disalin.', 'success'); }}>Salin</button>
        <button type="button" className={btnGhost} onClick={print}>Cetak</button>
      </div>
    </div>
  );
}

// ── asset picker / library ──────────────────────────────────────────────────
function AssetPicker({ kind, value, onChange, ro, label, onUploaded }: { kind: string; value: number | null | undefined; onChange: (id: number | null) => void; ro: boolean; label: string; onUploaded?: (palette: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const load = useCallback(() => { call<{ assets: Asset[] }>(`${base()}-assets?kind=${encodeURIComponent(kind)}${q ? `&q=${encodeURIComponent(q)}` : ''}`).then((r) => setAssets(r.assets ?? [])); }, [kind, q]);
  useEffect(() => { if (open) load(); }, [open, load]);
  const upload = async (f: File) => {
    setBusy(true);
    const fd = new FormData(); fd.append('kind', kind); fd.append('name', f.name); fd.append('file', f);
    const r = await fetch(`${base()}-assets`, { method: 'POST', body: fd }).then((x) => x.json()).catch(() => ({ ok: false, reason: 'Upload gagal.' }));
    setBusy(false);
    if (!r.ok) { showToast(r.reason ?? 'Upload gagal.', 'error'); return; } // the old asset stays
    onChange(r.asset.id); onUploaded?.(r.asset.palette ?? []); setOpen(false); showToast('Aset diunggah.', 'success');
  };
  return (
    <div>
      <span className={lab}>{label}</span>
      <div className="flex items-center gap-2">
        <div className="grid h-14 w-20 shrink-0 place-items-center overflow-hidden rounded-lg border border-slate-200 bg-[conic-gradient(#f1f5f9_25%,#fff_0_50%,#f1f5f9_0_75%,#fff_0)] bg-[length:12px_12px]">
          {value != null ? <img src={assetUrl(value)} alt="" className="max-h-full max-w-full object-contain" /> : <span className="text-[10px] text-slate-400">bawaan</span>}
        </div>
        <div className="flex flex-wrap gap-1">
          <button type="button" className={btnGhost} disabled={ro || busy} onClick={() => file.current?.click()}>{busy ? 'Mengunggah…' : 'Unggah'}</button>
          <button type="button" className={btnGhost} disabled={ro} onClick={() => setOpen((o) => !o)}>Ganti</button>
          {value != null && <button type="button" className={btnGhost} disabled={ro} onClick={() => onChange(null)}>Atur ulang</button>}
        </div>
        <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f); }} />
      </div>
      {open && (
        <div className="mt-2 rounded-lg border border-slate-200 p-2">
          <input className={inp} placeholder="Cari nama / tag" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="mt-2 grid max-h-56 grid-cols-3 gap-2 overflow-auto">
            {(assets ?? []).map((a) => (
              <button key={a.id} type="button" title={`${a.name} · ${a.width ?? '?'}×${a.height ?? '?'} · ${a.usedBy.length ? `dipakai: ${a.usedBy.map((u) => u.name).join(', ')}` : 'belum dipakai'}`}
                onClick={() => { onChange(a.id); setOpen(false); }} className={`grid h-16 place-items-center overflow-hidden rounded-md border ${a.id === value ? 'border-brand-500' : 'border-slate-200'} bg-white`}>
                <img src={assetUrl(a.id)} alt={a.name} className="max-h-full max-w-full object-contain" />
              </button>
            ))}
            {assets && !assets.length && <div className="col-span-3 py-3 text-center text-xs text-slate-400">Belum ada aset jenis ini. Klik Unggah.</div>}
          </div>
          <p className="mt-1 text-[10px] text-slate-400">Hanya aset market ini. PNG/JPG/WebP/SVG aman · maks {['logo', 'logo_dark', 'stamp'].includes(kind) ? '2' : '5'} MB.</p>
        </div>
      )}
    </div>
  );
}

// ── properties panel ────────────────────────────────────────────────────────
function Section({ title, children, hint }: { title: string; children: React.ReactNode; hint?: string }) {
  return <div className="rounded-xl border border-line bg-white p-3 shadow-card"><div className="mb-2 text-sm font-semibold text-slate-800">{title}</div>{hint && <p className="mb-2 text-[11px] text-slate-500">{hint}</p>}<div className="space-y-2.5">{children}</div></div>;
}
function Slider({ label, value, min, max, step = 1, onChange, ro, suffix = '' }: { label: string; value: number; min: number; max: number; step?: number; onChange: (n: number) => void; ro: boolean; suffix?: string }) {
  return (
    <label className="block"><span className={lab}>{label}</span>
      <div className="flex items-center gap-2">
        <input type="range" className="flex-1" min={min} max={max} step={step} value={value} disabled={ro} onChange={(e) => onChange(Number(e.target.value))} />
        <input type="number" className="w-16 rounded-md border border-slate-300 px-1.5 py-1 text-xs" min={min} max={max} step={step} value={value} disabled={ro} onChange={(e) => onChange(Math.min(max, Math.max(min, Number(e.target.value) || min)))} />
        <span className="w-4 text-[11px] text-slate-500">{suffix}</span>
      </div>
    </label>
  );
}
const VARS = ['{target}', '{jumlah}', '{hadiah}', '{batas_misi}', '{batas_voucher}', '{durasi}', '{syarat}'];

function Props({ cfg, setCfg, screen, selected, setSelected, ro, ratio, brand, setBrand, palette, setPalette }: {
  cfg: Cfg; setCfg: (f: (c: Cfg) => Cfg) => void; screen: Screen; selected: string | null; setSelected: (s: string | null) => void; ro: boolean; ratio: number;
  brand: { themeKey?: string; theme?: Colors; logo?: Cfg['logo'] } | null; setBrand: (b: { themeKey?: string; theme?: Colors; logo?: Cfg['logo'] } | null) => void; palette: string[]; setPalette: (p: string[]) => void;
}) {
  const sc = cfg.screens[screen];
  const setSc = (f: (s: ScreenCfg) => ScreenCfg) => setCfg((c) => { c.screens[screen] = f(c.screens[screen]); return c; });
  const header = selected ? <div className="flex items-center justify-between text-xs text-slate-500"><span>Objek terpilih: <b className="text-slate-800">{({ logo: 'Logo', hero: 'Sampul', title: 'Judul', body: 'Isi', cta: 'Tombol', stamps: 'Stempel', reward: 'Hadiah' } as Record<string, string>)[selected] ?? selected}</b></span><button type="button" className="underline" onClick={() => setSelected(null)}>Tema & layar</button></div> : null;

  if (selected === 'logo') {
    const lg = cfg.logo;
    const scope = sc.showLogo === false ? 'hidden' : 'shown';
    return (
      <>{header}
        <Section title="Logo" hint="Rasio asli dipertahankan (contain). Lebar 64–160 px pada layar 390 px, jarak tepi 16 px.">
          <AssetPicker kind="logo" label="Logo (latar terang)" value={lg.assetId} ro={ro} onChange={(id) => setCfg((c) => { c.logo.assetId = id; return c; })} onUploaded={setPalette} />
          <AssetPicker kind="logo_dark" label="Varian putih (latar gelap, opsional)" value={lg.darkAssetId ?? null} ro={ro} onChange={(id) => setCfg((c) => { c.logo.darkAssetId = id; return c; })} />
          <div><span className={lab}>Posisi</span><div className="flex gap-1">{(['left', 'center', 'right'] as const).map((a) => <button key={a} type="button" disabled={ro} className={`${btnGhost} ${lg.alignment === a ? 'bg-slate-900 text-white' : ''}`} onClick={() => setCfg((c) => { c.logo.alignment = a; return c; })}>{({ left: 'Kiri', center: 'Tengah', right: 'Kanan' })[a]}</button>)}</div></div>
          <Slider label="Lebar" value={lg.widthPx} min={64} max={160} ro={ro} suffix="px" onChange={(n) => setCfg((c) => { c.logo.widthPx = n; return c; })} />
          <div><span className={lab}>Terapkan ke</span>
            <div className="flex flex-wrap gap-1">
              <button type="button" disabled={ro} className={`${btnGhost} ${scope === 'hidden' ? 'bg-slate-900 text-white' : ''}`} onClick={() => setSc((s) => ({ ...s, showLogo: !(s.showLogo !== false) }))}>{scope === 'hidden' ? 'Disembunyikan di layar ini' : 'Sembunyikan di layar ini'}</button>
              <button type="button" disabled={ro} className={btnGhost} onClick={() => setCfg((c) => { c.logo.visible = !c.logo.visible; return c; })}>{lg.visible ? 'Sembunyikan di semua layar' : 'Tampilkan di semua layar'}</button>
              <button type="button" disabled={ro || lg.assetId == null} className={btnGhost} onClick={async () => {
                const r = await call(`${base()}-brand`, 'PUT', { themeKey: cfg.themeKey, theme: cfg.theme, logo: cfg.logo });
                if (r.ok) { setBrand({ themeKey: cfg.themeKey, theme: cfg.theme, logo: cfg.logo }); showToast('Disimpan sebagai default brand — berlaku untuk draft baru; campaign aktif tidak berubah.', 'success'); } else showToast(r.reason ?? 'Gagal.', 'error');
              }}>Simpan sebagai default brand</button>
              {brand?.logo && <button type="button" disabled={ro} className={btnGhost} onClick={() => setCfg((c) => { c.logo = { ...c.logo, ...brand.logo! }; return c; })}>Kembali ke logo brand</button>}
            </div>
          </div>
        </Section>
      </>
    );
  }
  if (selected === 'hero') {
    const f = sc.focus ?? [0.5, 0.5];
    return (
      <>{header}
        <Section title={`Sampul · ${SCREENS.find((s) => s.k === screen)?.label}`} hint="1536 × 1024 px disarankan. Sisakan ~40% bidang untuk judul.">
          <AssetPicker kind="cover" label="Gambar sampul" value={sc.heroAssetId ?? null} ro={ro} onChange={(id) => setSc((s) => ({ ...s, heroAssetId: id }))} />
          <Slider label="Titik fokus horizontal" value={Math.round(f[0] * 100)} min={0} max={100} ro={ro} suffix="%" onChange={(n) => setSc((s) => ({ ...s, focus: [n / 100, (s.focus ?? [0.5, 0.5])[1]] }))} />
          <Slider label="Titik fokus vertikal" value={Math.round(f[1] * 100)} min={0} max={100} ro={ro} suffix="%" onChange={(n) => setSc((s) => ({ ...s, focus: [(s.focus ?? [0.5, 0.5])[0], n / 100] }))} />
          <Slider label="Lapisan warna (agar teks terbaca)" value={Math.round((sc.overlay ?? 0) * 100)} min={0} max={90} ro={ro} suffix="%" onChange={(n) => setSc((s) => ({ ...s, overlay: n / 100 }))} />
        </Section>
      </>
    );
  }
  if (selected === 'title' || selected === 'body' || selected === 'cta') {
    const k = selected;
    const max = k === 'title' ? 80 : k === 'cta' ? 30 : 400;
    return (
      <>{header}
        <Section title={({ title: 'Judul', body: 'Isi', cta: 'Tombol' })[k]} hint={k === 'cta' ? 'Satu tombol utama, tinggi minimal 48 px.' : 'Variabel diisi otomatis untuk tiap pelanggan.'}>
          {k === 'body' ? <textarea className={inp} rows={5} maxLength={max} value={sc[k]} disabled={ro} onChange={(e) => setSc((s) => ({ ...s, [k]: e.target.value }))} />
            : <input className={inp} maxLength={max} value={sc[k]} disabled={ro} onChange={(e) => setSc((s) => ({ ...s, [k]: e.target.value }))} />}
          <div className="text-right text-[10px] text-slate-400">{sc[k].length}/{max}</div>
          {k !== 'cta' && <div className="flex flex-wrap gap-1">{VARS.map((v) => <button key={v} type="button" disabled={ro} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600 hover:bg-slate-200" onClick={() => setSc((s) => ({ ...s, [k]: `${s[k]}${s[k].endsWith(' ') || !s[k] ? '' : ' '}${v}` }))}>{v}</button>)}</div>}
        </Section>
      </>
    );
  }
  if (selected === 'stamps') {
    return (
      <>{header}
        <Section title="Stempel" hint="Ikon 512 × 512 px. Status selalu tampil dengan teks + simbol, bukan warna saja.">
          {cfg.stamps.map((s, i) => (
            <div key={i} className="rounded-lg border border-slate-200 p-2">
              <label><span className={lab}>Nama stempel {i + 1}</span><input className={inp} maxLength={24} value={s.label} disabled={ro} onChange={(e) => setCfg((c) => { c.stamps[i]!.label = e.target.value; return c; })} /></label>
              <div className="mt-1"><AssetPicker kind="stamp" label="Ikon" value={s.assetId} ro={ro} onChange={(id) => setCfg((c) => { c.stamps[i]!.assetId = id; return c; })} /></div>
            </div>
          ))}
          <p className="text-[11px] text-slate-500">Jumlah stempel = target di tab Aturan & hadiah.</p>
        </Section>
      </>
    );
  }
  if (selected === 'reward') {
    return (
      <>{header}
        <Section title="Hadiah" hint="Foto 1200 × 800 px. Kode voucher tidak pernah tampil di kartu berbagi.">
          <label><span className={lab}>Nama hadiah</span><input className={inp} maxLength={80} value={cfg.reward.title} disabled={ro} onChange={(e) => setCfg((c) => { c.reward.title = e.target.value; return c; })} /></label>
          <label><span className={lab}>Syarat pemakaian</span><textarea className={inp} rows={3} maxLength={300} value={cfg.reward.valueNote} disabled={ro} onChange={(e) => setCfg((c) => { c.reward.valueNote = e.target.value; return c; })} /></label>
          <AssetPicker kind="reward" label="Foto hadiah" value={cfg.reward.imageAssetId} ro={ro} onChange={(id) => setCfg((c) => { c.reward.imageAssetId = id; return c; })} />
        </Section>
      </>
    );
  }
  // Nothing selected: theme + this screen's colours.
  const src = (k: keyof Colors) => (sc.colors?.[k] ? 'layar ini' : cfg.themeKey === 'custom' ? 'campaign' : brand?.theme && brand.themeKey === cfg.themeKey ? 'default brand' : 'template');
  return (
    <>
      <Section title="Tema" hint="Klik objek di pratinjau (logo, sampul, judul, tombol, stempel, hadiah) untuk mengeditnya.">
        <div className="grid grid-cols-3 gap-2">
          {Object.entries(THEMES).map(([k, t]) => (
            <button key={k} type="button" disabled={ro} title={t.use} onClick={() => setCfg((c) => { c.themeKey = k; c.theme = { background: t.background, text: t.text, accent: t.accent }; return c; })}
              className={`rounded-lg border p-1.5 text-left ${cfg.themeKey === k ? 'border-brand-500 ring-1 ring-brand-500' : 'border-slate-200'}`}>
              <div className="flex h-8 overflow-hidden rounded"><span className="flex-1" style={{ background: t.background }} /><span className="w-3" style={{ background: t.accent }} /></div>
              <div className="mt-1 text-[11px] font-semibold text-slate-700">{t.label}</div>
            </button>
          ))}
        </div>
        {brand?.theme && <button type="button" disabled={ro} className={btnGhost} onClick={() => setCfg((c) => { c.themeKey = brand.themeKey ?? 'custom'; c.theme = { ...brand.theme! }; return c; })}>Gunakan tema brand</button>}
        {palette.length > 0 && (
          <div><span className={lab}>Saran warna dari logo — klik untuk aksen</span>
            <div className="flex gap-1">{palette.map((p) => <button key={p} type="button" disabled={ro} title={p} className="h-7 w-7 rounded border border-slate-300" style={{ background: p }} onClick={() => setCfg((c) => { c.themeKey = 'custom'; c.theme.accent = p; return c; })} />)}</div>
            <p className="mt-1 text-[10px] text-slate-500">Saran saja — warna baru dipakai setelah Anda klik.</p>
          </div>
        )}
        {(['background', 'text', 'accent'] as const).map((k) => (
          <label key={k} className="flex items-center gap-2 text-xs">
            <span className="w-16 text-slate-600">{({ background: 'Latar', text: 'Teks', accent: 'Aksen' })[k]}</span>
            <input type="color" disabled={ro} value={cfg.theme[k]} onChange={(e) => setCfg((c) => { c.themeKey = 'custom'; c.theme[k] = e.target.value.toUpperCase(); return c; })} />
            <code className="text-[11px] text-slate-500">{cfg.theme[k]}</code>
          </label>
        ))}
        <AssetPicker kind="background" label="Latar permainan (1080 × 1920, opsional)" value={cfg.backgroundAssetId} ro={ro} onChange={(id) => setCfg((c) => { c.backgroundAssetId = id; return c; })} />
      </Section>
      <Section title={`Warna khusus · ${SCREENS.find((s) => s.k === screen)?.label}`} hint="Nilai layar mengalahkan campaign, lalu default brand, lalu template.">
        {(['background', 'text', 'accent'] as const).map((k) => (
          <div key={k} className="flex items-center gap-2 text-xs">
            <span className="w-16 text-slate-600">{({ background: 'Latar', text: 'Teks', accent: 'Aksen' })[k]}</span>
            <input type="color" disabled={ro} value={sc.colors?.[k] ?? cfg.theme[k]} onChange={(e) => setSc((s) => ({ ...s, colors: { ...(s.colors ?? {}), [k]: e.target.value.toUpperCase() } }))} />
            <span className="text-[10px] text-slate-500">asal: {src(k)}</span>
            {sc.colors?.[k] && <button type="button" disabled={ro} className="text-[10px] underline" onClick={() => setSc((s) => { const c2 = { ...(s.colors ?? {}) }; delete c2[k]; return { ...s, colors: c2 }; })}>hapus</button>}
          </div>
        ))}
        <div className={`rounded-md px-2 py-1.5 text-xs ${ratio >= 4.5 ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`} role="status">
          Kontras teks {ratio}:1 {ratio >= 4.5 ? '✓ mudah dibaca' : '✗ di bawah 4,5:1 — halaman otomatis memakai teks hitam/putih; sebaiknya ganti warna.'}
        </div>
      </Section>
    </>
  );
}

// ── rules ───────────────────────────────────────────────────────────────────
function Rules({ cfg, setCfg, camp, meta, setMeta, companies, ro }: { cfg: Cfg; setCfg: (f: (c: Cfg) => Cfg) => void; camp: Camp; meta: Partial<Camp>; setMeta: (f: (m: Partial<Camp>) => Partial<Camp>) => void; companies: Array<{ id: number; name: string }>; ro: boolean }) {
  const v = <K extends keyof Camp>(k: K): Camp[K] => (meta[k] !== undefined ? meta[k] : camp[k]) as Camp[K];
  const dt = (iso: string | null | undefined) => (iso ? new Date(new Date(iso).getTime() + 7 * 3600_000).toISOString().slice(0, 16) : '');
  const fromDt = (s: string) => (s ? new Date(`${s}:00+07:00`).toISOString() : null);
  return (
    <>
      <Section title="Misi" hint="Stempel diberikan lewat kode harian dari kasir. Maksimal satu stempel per hari (waktu Jakarta).">
        <Slider label="Target stempel" value={cfg.rules.target} min={2} max={10} ro={ro} onChange={(n) => setCfg((c) => { c.rules.target = n; while (c.stamps.length < n) c.stamps.push({ label: `Stempel ${c.stamps.length + 1}`, assetId: null }); c.stamps.length = n; return c; })} />
        <Slider label="Durasi sejak bergabung" value={cfg.rules.durationDays} min={1} max={120} ro={ro} suffix="hr" onChange={(n) => setCfg((c) => { c.rules.durationDays = n; return c; })} />
        <label><span className={lab}>Kuota peserta (kosong = tanpa batas)</span><input type="number" min={1} className={inp} disabled={ro} value={cfg.rules.participantLimit ?? ''} onChange={(e) => setCfg((c) => { c.rules.participantLimit = e.target.value === '' ? null : Math.max(1, Number(e.target.value)); return c; })} /></label>
        <label><span className={lab}>Syarat transaksi (ditampilkan ke pelanggan)</span><textarea className={inp} rows={2} maxLength={200} disabled={ro} value={cfg.rules.minimumNote} onChange={(e) => setCfg((c) => { c.rules.minimumNote = e.target.value; return c; })} /></label>
      </Section>
      <Section title="Hadiah & voucher">
        <label><span className={lab}>Masa berlaku voucher</span><input type="number" min={1} max={365} className={inp} disabled={ro} value={cfg.reward.validDays} onChange={(e) => setCfg((c) => { c.reward.validDays = Math.min(365, Math.max(1, Number(e.target.value) || 7)); return c; })} /></label>
        <label><span className={lab}>Cara memberi hadiah</span>
          <select className={inp} disabled={ro} value={v('rewardMode')} onChange={(e) => setMeta((m) => ({ ...m, rewardMode: e.target.value as Camp['rewardMode'] }))}>
            <option value="voucher">Kode voucher (sekali pakai)</option><option value="manual">Manual — tim memberi hadiah lalu menyetujui di tab Klaim</option>
          </select></label>
        {v('rewardMode') === 'voucher' && <>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={ro} checked={!!v('voucherAuto')} onChange={(e) => setMeta((m) => ({ ...m, voucherAuto: e.target.checked }))} /> Buat kode otomatis bila stok kode habis</label>
          <label><span className={lab}>Awalan kode</span><input className={inp} maxLength={10} disabled={ro} value={v('voucherPrefix') ?? ''} onChange={(e) => setMeta((m) => ({ ...m, voucherPrefix: e.target.value.toUpperCase() }))} /></label>
          <p className="text-[11px] text-slate-500">Kode voucher bisa juga diunggah di Campaign › Voucher. Penukaran dicek di tab Voucher (dua kasir bersamaan → hanya satu yang berhasil).</p>
        </>}
      </Section>
      <Section title="Jadwal & brand">
        <label><span className={lab}>Brand</span><select className={inp} disabled={ro} value={v('companyId') ?? ''} onChange={(e) => setMeta((m) => ({ ...m, companyId: e.target.value ? Number(e.target.value) : null }))}><option value="">Semua brand di market ini</option>{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label><span className={lab}>Mulai (WIB)</span><input type="datetime-local" className={inp} disabled={ro} value={dt(v('startsAt'))} onChange={(e) => setMeta((m) => ({ ...m, startsAt: fromDt(e.target.value) }))} /></label>
        <label><span className={lab}>Selesai (WIB)</span><input type="datetime-local" className={inp} disabled={ro} value={dt(v('endsAt'))} onChange={(e) => setMeta((m) => ({ ...m, endsAt: fromDt(e.target.value) }))} /></label>
        <p className="text-[11px] text-slate-500">Pelanggan mengetik <b>MAIN</b> (buka paspor), kode stempel, <b>PROGRES</b>, dan <b>HADIAH</b> di chat. Pelanggan dengan eskalasi risiko tidak bisa ikut.</p>
      </Section>
    </>
  );
}

// ── results ─────────────────────────────────────────────────────────────────
interface Report { events: Array<{ version: number | null; event: string; n: number; u: number }>; cohorts: { joined: number; done: number; ended: number; ended_done: number }; vouchers: { issued: number; used: number; window_closed: number; window_closed_used: number } }
interface Participant { id: number; customerKey: string; version: number; joinedAt: string; expiresAt: string; completedAt: string | null; stamps: number; voucherCode: string | null; voucherUsedAt: string | null }
function Results({ id, camp, code, versions, canEdit, onRestore }: { id: number; camp: Camp; code: { date: string; code: string } | null; versions: Version[]; canEdit: boolean; onRestore: (v: number) => void }) {
  const [rep, setRep] = useState<Report | null>(null);
  const [rows, setRows] = useState<Participant[] | null>(null);
  const [q, setQ] = useState('');
  const load = useCallback(() => {
    call<{ report: Report }>(`${base()}/${id}/report`).then((r) => setRep(r.report ?? null));
    call<{ participants: Participant[] }>(`${base()}/${id}/participants?q=${encodeURIComponent(q)}`).then((r) => setRows(r.participants ?? []));
  }, [id, q]);
  useEffect(() => { load(); }, [load]);
  const uniq = (e: string) => (rep?.events ?? []).filter((x) => x.event === e).reduce((s, x) => s + x.u, 0);
  const funnel = useMemo(() => [
    ['Melihat pembuka', uniq('welcome_viewed')], ['Bergabung', uniq('joined')], ['Dapat stempel', uniq('stamp_earned')], ['Menyelesaikan misi', uniq('mission_completed')],
    ['Voucher terbit', uniq('voucher_issued')], ['Voucher ditukar', uniq('voucher_redeemed')],
  ] as Array<[string, number]>, [rep]); // eslint-disable-line react-hooks/exhaustive-deps
  const top = Math.max(1, ...funnel.map((f) => f[1]));
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '–');
  const grant = async (p: Participant) => {
    if (!(await confirmDialog({ title: 'Beri stempel hari ini?', message: `Untuk ${p.customerKey}. Gunakan hanya bila transaksi sudah Anda cek (mis. pelanggan kehilangan kode).`, okLabel: 'Beri stempel' }))) return;
    const r = await call(`${base()}/${id}/grant-stamp`, 'POST', { passportId: p.id });
    if (r.ok) { showToast('Stempel diberikan.', 'success'); load(); } else showToast(r.reason ?? 'Gagal.', 'error');
  };
  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="space-y-3">
        <Section title="Funnel" hint="Pelanggan unik per tahap, semua versi. Mode uji di editor tidak tercatat.">
          {funnel.map(([label, n]) => (
            <div key={label} className="flex items-center gap-2 text-xs">
              <span className="w-36 text-slate-600">{label}</span>
              <div className="h-5 flex-1 rounded bg-slate-100"><div className="h-5 rounded bg-brand-500" style={{ width: `${(n / top) * 100}%` }} /></div>
              <span className="w-10 text-right font-semibold tabular-nums text-slate-800">{n}</span>
            </div>
          ))}
          <div className="grid grid-cols-3 gap-2 pt-2 text-center text-xs">
            <div className="rounded-lg bg-slate-50 p-2"><div className="text-slate-500">Partisipasi</div><b className="text-base">{pct(uniq('joined'), uniq('welcome_viewed'))}</b><div className="text-[10px] text-slate-400">bergabung ÷ melihat</div></div>
            <div className="rounded-lg bg-slate-50 p-2"><div className="text-slate-500">Penyelesaian</div><b className="text-base">{pct(rep?.cohorts.ended_done ?? 0, rep?.cohorts.ended ?? 0)}</b><div className="text-[10px] text-slate-400">dari periode yang sudah selesai</div></div>
            <div className="rounded-lg bg-slate-50 p-2"><div className="text-slate-500">Penukaran</div><b className="text-base">{pct(rep?.vouchers.window_closed_used ?? 0, rep?.vouchers.window_closed ?? 0)}</b><div className="text-[10px] text-slate-400">dari voucher yang masa tukarnya habis</div></div>
          </div>
        </Section>
        <Section title={`Peserta${rows ? ` (${rows.length})` : ''}`}>
          <div className="flex gap-2">
            <input className={inp} placeholder="Cari kontak" value={q} onChange={(e) => setQ(e.target.value)} />
            <a className={btnGhost} href={`${base()}/${id}/participants?format=csv`}>CSV</a>
          </div>
          <div className="max-h-[480px] overflow-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-white text-left text-slate-500"><tr><th className="py-1">Kontak</th><th>Versi</th><th>Stempel</th><th>Batas</th><th>Voucher</th><th /></tr></thead>
              <tbody>
                {(rows ?? []).map((p) => (
                  <tr key={p.id} className="border-t border-slate-100">
                    <td className="py-1.5 font-mono text-[11px]">{p.customerKey}</td><td>v{p.version}</td><td className="tabular-nums">{p.stamps}</td>
                    <td>{new Date(p.expiresAt).toLocaleDateString('id-ID')}</td>
                    <td>{p.voucherCode ? <span className="font-mono">{p.voucherCode}{p.voucherUsedAt ? ' ✓ dipakai' : ''}</span> : p.completedAt ? 'menunggu' : '–'}</td>
                    <td className="text-right">{canEdit && !p.completedAt && new Date(p.expiresAt) > new Date() && <button type="button" className={btnGhost} onClick={() => void grant(p)}>+ Stempel</button>}</td>
                  </tr>
                ))}
                {rows && !rows.length && <tr><td colSpan={6} className="py-4 text-center text-slate-400">Belum ada peserta.</td></tr>}
              </tbody>
            </table>
          </div>
        </Section>
      </div>
      <div className="space-y-3">
        <StampCodeBox code={code} />
        <Section title="Versi terbit" hint="Peserta menyelesaikan versi saat mereka bergabung. Pulihkan menyalin versi ke draft.">
          {versions.length ? versions.map((v) => (
            <div key={v.version} className="flex items-center justify-between gap-2 text-xs">
              <div><b>v{v.version}</b>{camp.liveVersion === v.version ? <span className="ml-1 rounded bg-emerald-50 px-1 text-emerald-700">aktif</span> : null}<div className="text-[10px] text-slate-500">{new Date(v.publishedAt).toLocaleString('id-ID')} · {v.publishedBy ?? '-'} · {v.participants} peserta</div></div>
              {canEdit && <button type="button" className={btnGhost} onClick={() => onRestore(v.version)}>Pulihkan</button>}
            </div>
          )) : <p className="text-xs text-slate-400">Belum pernah terbit.</p>}
        </Section>
      </div>
    </div>
  );
}

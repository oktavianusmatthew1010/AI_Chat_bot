'use client';
// Plugin & API studio per company (owner 2026-11-23: "setiap chat bot bisa
// integrasi dengan plugin dan bisa design plugin-nya sesuai color tone
// customer, lalu bisa integrasi juga via API").
//   🎨 Desain  — colours / header / position / corners / font / texts, live preview.
//                Saved to companies.widget_theme; the embedded plugin reads it on
//                every page load (/chatbot/theme), so no code change on the site.
//   🔌 Pasang  — the <script> snippet + the full-page chat link.
//   🔑 API     — API keys (shown once) + the /api/v1 reference with curl examples.
import React, { useEffect, useMemo, useState } from 'react';
import { api, type ApiKeyRow, type WidgetTheme } from '../lib/api';
import { showToast } from '../lib/toast';
import { confirmDialog } from '../lib/dialog';

const PRESETS = ['#1d45b0', '#2563eb', '#0ea5e9', '#0d9488', '#16a34a', '#65a30d', '#ca8a04', '#ea580c', '#dc2626', '#db2777', '#9333ea', '#0f172a'];
const FONT_LABEL: Record<string, string> = { system: 'System (default)', inter: 'Inter', poppins: 'Poppins', roboto: 'Roboto', nunito: 'Nunito', georgia: 'Georgia (serif)' };
const FONT_CSS: Record<string, string> = { system: 'system-ui,-apple-system,Segoe UI,sans-serif', inter: 'Inter,system-ui,sans-serif', poppins: 'Poppins,system-ui,sans-serif', roboto: 'Roboto,system-ui,sans-serif', nunito: 'Nunito,system-ui,sans-serif', georgia: 'Georgia,serif' };

// Same maths as the plugin (src/server.ts applyTheme) so the preview matches.
function mix(hex: string, to: 'w' | 'b', w: number): string {
  const n = parseInt(hex.slice(1), 16); const t = to === 'w' ? 255 : 0;
  const c = (v: number) => Math.round(v + (t - v) * w).toString(16).padStart(2, '0');
  return `#${c(n >> 16)}${c((n >> 8) & 255)}${c(n & 255)}`;
}
function onColor(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 > 0.62 ? '#0f172a' : '#ffffff';
}

// The logo's dominant colour: saturated, not near-white/black pixels, bucketed.
async function logoColor(url: string): Promise<string | null> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.src = url;
  await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error('load')); });
  const c = document.createElement('canvas'); c.width = 64; c.height = 64;
  const ctx = c.getContext('2d'); if (!ctx) return null;
  ctx.drawImage(img, 0, 0, 64, 64);
  const d = ctx.getImageData(0, 0, 64, 64).data;
  const buckets = new Map<string, { n: number; r: number; g: number; b: number }>();
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i]!, g = d[i + 1]!, b = d[i + 2]!, a = d[i + 3]!;
    if (a < 200) continue;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    if (max > 240 && min > 225) continue; // white
    if (max < 30) continue;               // black
    if (max - min < 28) continue;         // grey
    const k = `${r >> 5}-${g >> 5}-${b >> 5}`;
    const e = buckets.get(k) ?? { n: 0, r: 0, g: 0, b: 0 };
    e.n++; e.r += r; e.g += g; e.b += b; buckets.set(k, e);
  }
  const best = [...buckets.values()].sort((a, b) => b.n - a.n)[0];
  if (!best) return null;
  const h = (v: number) => Math.round(v / best.n).toString(16).padStart(2, '0');
  return `#${h(best.r)}${h(best.g)}${h(best.b)}`;
}

const inputCls = 'w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-900 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100';

function Copy({ text, label = 'Salin' }: { text: string; label?: string }) {
  return (
    <button type="button" onClick={() => { void navigator.clipboard.writeText(text).then(() => showToast('Disalin ke clipboard.')).catch(() => showToast('Tidak bisa menyalin — pilih teksnya manual.', 'error')); }}
      className="shrink-0 rounded-lg bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-700">{label}</button>
  );
}
function Code({ code }: { code: string }) {
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-xl bg-slate-900 p-3.5 pr-16 text-[12px] leading-relaxed text-slate-100"><code>{code}</code></pre>
      <div className="absolute right-2 top-2"><Copy text={code} /></div>
    </div>
  );
}

function Preview({ t, company, avatarUrl }: { t: WidgetTheme; company: string; avatarUrl: string | null }) {
  const p = t.primaryColor;
  const on = onColor(p);
  const brand = t.headerStyle === 'brand';
  const left = t.position === 'left';
  const av = avatarUrl ? <img src={avatarUrl} alt="" className="h-full w-full rounded-full object-cover" /> : <span>🤖</span>;
  return (
    <div className="relative h-[470px] overflow-hidden rounded-xl border border-slate-200 bg-gradient-to-br from-slate-100 to-slate-200" style={{ fontFamily: FONT_CSS[t.font] }}>
      {/* fake website */}
      <div className="flex h-9 items-center gap-1.5 border-b border-slate-200 bg-white/80 px-3">
        <span className="h-2.5 w-2.5 rounded-full bg-rose-300" /><span className="h-2.5 w-2.5 rounded-full bg-amber-300" /><span className="h-2.5 w-2.5 rounded-full bg-emerald-300" />
        <span className="ml-3 h-4 flex-1 rounded bg-slate-100 text-[10px] leading-4 text-slate-400 px-2">www.{company.toLowerCase().replace(/[^a-z0-9]/g, '') || 'website'}.com</span>
      </div>
      <div className="space-y-2 p-5 opacity-60"><div className="h-4 w-1/2 rounded bg-slate-300" /><div className="h-3 w-3/4 rounded bg-slate-300" /><div className="h-3 w-2/3 rounded bg-slate-300" /></div>
      {/* chat window */}
      <div className={`absolute bottom-16 w-[268px] overflow-hidden border border-slate-200 bg-white shadow-xl ${left ? 'left-3' : 'right-3'}`} style={{ borderRadius: t.radius }}>
        <div className="flex items-center gap-2.5 px-3 py-2.5" style={brand ? { background: `linear-gradient(135deg, ${mix(p, 'w', 0.15)}, ${mix(p, 'b', 0.18)})`, color: on } : { background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#0f172a' }}>
          <span className="flex h-7 w-7 items-center justify-center overflow-hidden rounded-full text-sm" style={{ background: brand ? 'rgba(255,255,255,.22)' : p, color: on }}>{av}</span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-bold">{t.title || `${company} Support`}</div>
            <div className="truncate text-[10px]" style={{ opacity: 0.8, color: brand ? on : '#64748b' }}>{t.subtitle || 'We usually reply in a few seconds'}</div>
          </div>
          <span className="text-lg leading-none" style={{ color: brand ? on : '#64748b' }}>×</span>
        </div>
        <div className="space-y-2 bg-slate-50 p-3">
          <div className="flex items-end gap-1.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-lg text-xs" style={{ background: `linear-gradient(135deg, ${mix(p, 'w', 0.15)}, ${p})`, color: on }}>{av}</span>
            <div className="rounded-xl rounded-bl-sm bg-white px-2.5 py-1.5 text-[11.5px] text-slate-700 shadow-sm">Halo! 😊 Ada yang bisa kami bantu?</div>
          </div>
          <div className="flex flex-wrap gap-1 pl-7">
            {['Info produk', 'Cara pesan'].map((x) => <span key={x} className="rounded-full border px-2 py-0.5 text-[10px] font-semibold" style={{ borderColor: mix(p, 'w', 0.72), background: mix(p, 'w', 0.92), color: p }}>{x}</span>)}
          </div>
          <div className="flex justify-end"><div className="rounded-xl rounded-br-sm px-2.5 py-1.5 text-[11.5px]" style={{ background: p, color: on }}>Jam buka sampai jam berapa?</div></div>
        </div>
        <div className="flex items-center gap-1.5 border-t border-slate-200 bg-white p-2">
          <div className="h-7 flex-1 rounded-lg border border-slate-200 px-2 text-[10.5px] leading-7 text-slate-400">Tulis pesan…</div>
          <span className="rounded-lg px-2.5 py-1 text-[11px] font-bold" style={{ background: p, color: on }}>Kirim</span>
        </div>
      </div>
      {/* launcher */}
      <div className={`absolute bottom-3 flex items-center gap-1.5 rounded-full text-[12px] font-bold shadow-lg ${left ? 'left-3' : 'right-3'} ${t.launcherText ? 'py-1.5 pl-1.5 pr-3.5' : 'p-1.5'}`}
        style={{ background: p, color: on, boxShadow: `0 10px 24px ${p}55` }}>
        <span className="flex h-6 w-6 items-center justify-center overflow-hidden rounded-full text-sm" style={{ background: 'rgba(255,255,255,.22)' }}>{av}</span>
        {t.launcherText && <span>{t.launcherText}</span>}
      </div>
    </div>
  );
}

export function PluginStudio({ market, serverMarket, company, avatarVersion, chatOrigin, canManageKeys, onClose }: {
  market: string; serverMarket: string; company: string; avatarVersion: string | null; chatOrigin: string; canManageKeys: boolean; onClose: () => void;
}) {
  const [tab, setTab] = useState<'design' | 'install' | 'api'>('design');
  const [theme, setTheme] = useState<WidgetTheme | null>(null);
  const [saved, setSaved] = useState<string>('');
  const [defaults, setDefaults] = useState<WidgetTheme | null>(null);
  const [fonts, setFonts] = useState<string[]>([]);
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [keyName, setKeyName] = useState('');
  const avatarUrl = avatarVersion ? `${chatOrigin}/chatbot/brand-avatar?company=${encodeURIComponent(company)}&v=${avatarVersion}` : null;

  const load = () => api.companyWidget(market, company).then((r) => {
    if (!r.ok) { showToast('Tidak bisa memuat pengaturan plugin.', 'error'); return; }
    setTheme(r.theme); setSaved(JSON.stringify(r.theme)); setDefaults(r.defaults); setFonts(r.fonts); setKeys(r.keys);
  }).catch(() => showToast('Tidak bisa memuat pengaturan plugin.', 'error'));
  useEffect(() => { void load(); }, [market, company]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const dirty = theme ? JSON.stringify(theme) !== saved : false;
  const set = (patch: Partial<WidgetTheme>) => theme && setTheme({ ...theme, ...patch });
  const save = async () => {
    if (!theme) return;
    setBusy(true);
    const r: { ok: boolean; reason?: string; theme?: WidgetTheme } = await api.saveCompanyWidget(market, company, theme).catch(() => ({ ok: false, reason: 'Gagal menyimpan.' }));
    setBusy(false);
    if (!r.ok || !r.theme) { showToast(r.reason ?? 'Gagal menyimpan.', 'error'); return; }
    setTheme(r.theme); setSaved(JSON.stringify(r.theme));
    showToast('Desain plugin disimpan — langsung aktif di semua website yang memasang plugin.');
  };
  const fromLogo = async () => {
    if (!avatarUrl) return;
    const c = await logoColor(avatarUrl).catch(() => null);
    if (c) { set({ primaryColor: c }); showToast(`Warna diambil dari logo: ${c}`); } else showToast('Tidak menemukan warna dominan di logo.', 'error');
  };

  const snippet = `<script src="${chatOrigin}/chatbot-plugin.js"\n  data-market="${serverMarket}"\n  data-company="${company}"\n  data-lock-company="true" defer></script>`;
  const pageUrl = `${chatOrigin}/chatbot-${encodeURIComponent(company)}`;

  const createKey = async () => {
    setBusy(true);
    const r = await api.createApiKey(market, company, keyName.trim() || 'API key').catch(() => ({ ok: false, reason: 'Gagal membuat key.' } as { ok: boolean; reason?: string; key?: string }));
    setBusy(false);
    if (!r.ok || !r.key) { showToast(r.reason ?? 'Gagal membuat key.', 'error'); return; }
    setNewKey(r.key); setKeyName(''); void load();
  };
  const revoke = async (k: ApiKeyRow) => {
    if (!(await confirmDialog({ title: `Cabut key "${k.name}"?`, message: 'Integrasi yang memakai key ini langsung berhenti bekerja.', okLabel: 'Cabut', tone: 'danger' }))) return;
    const r = await api.revokeApiKey(market, company, k.id).catch(() => ({ ok: false }));
    if (!r.ok) { showToast('Gagal mencabut key.', 'error'); return; }
    showToast('Key dicabut.'); void load();
  };

  const base = chatOrigin;
  const curlSend = `curl -X POST ${base}/api/v1/chat/messages \\\n  -H "Authorization: Bearer $AICS_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"sessionId": "user-123", "text": "Halo, jam buka sampai jam berapa?"}'`;
  const respSend = `{\n  "ok": true,\n  "conversationId": 812,\n  "reply": "Halo! Jam operasional kami …",\n  "status": "answered",        // answered | handed_off | with_human_agent\n  "language": "id",\n  "quickReplies": [],\n  "images": [],\n  "lastMessageId": 4410\n}`;
  const curlPoll = `curl "${base}/api/v1/chat/messages?sessionId=user-123&sinceId=4410" \\\n  -H "Authorization: Bearer $AICS_API_KEY"`;
  const curlEnd = `curl -X POST ${base}/api/v1/chat/end \\\n  -H "Authorization: Bearer $AICS_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"sessionId": "user-123"}'`;
  const jsExample = useMemo(() => `// Node.js (server) — jangan taruh API key di browser
const res = await fetch("${base}/api/v1/chat/messages", {
  method: "POST",
  headers: { Authorization: \`Bearer \${process.env.AICS_API_KEY}\`, "Content-Type": "application/json" },
  body: JSON.stringify({ sessionId: userId, text: message }),
});
const data = await res.json(); // data.reply, data.status`, [base]);

  const tabs: Array<[typeof tab, string]> = [['design', 'Desain'], ['install', 'Pasang Plugin'], ['api', 'API']];

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-[2px]" onClick={onClose}>
      <div className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="flex items-center gap-3 border-b border-slate-100 px-6 py-4">
          <span className="flex h-10 w-10 items-center justify-center overflow-hidden rounded-xl text-white" style={{ background: theme?.primaryColor ?? '#1d45b0' }}>{avatarUrl ? <img src={avatarUrl} alt="" className="h-full w-full object-cover" /> : '🔌'}</span>
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-base font-semibold text-slate-900">Plugin & API · {company}</h3>
            <p className="text-xs text-slate-500">Pasang chatbot di website atau aplikasi Anda, dengan warna brand Anda.</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Tutup">✕</button>
        </div>
        <div className="flex gap-1 border-b border-slate-100 px-6">
          {tabs.map(([id, label]) => (
            <button key={id} type="button" onClick={() => setTab(id)}
              className={`-mb-px border-b-2 px-3.5 py-2.5 text-sm font-medium transition ${tab === id ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>{label}</button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5">
          {!theme && <div className="py-16 text-center text-sm text-slate-400">Memuat…</div>}

          {theme && tab === 'design' && (
            <div className="grid gap-6 lg:grid-cols-[1fr_300px]">
              <div className="space-y-5">
                <div>
                  <div className="mb-2 flex items-center justify-between"><span className="text-sm font-semibold text-slate-800">Warna utama</span>
                    {avatarUrl && <button type="button" onClick={() => void fromLogo()} className="rounded-lg px-2 py-1 text-xs font-medium text-indigo-600 hover:bg-indigo-50">🎯 Ambil dari logo</button>}</div>
                  <div className="flex flex-wrap items-center gap-2">
                    {PRESETS.map((c) => (
                      <button key={c} type="button" onClick={() => set({ primaryColor: c })} title={c}
                        className={`h-8 w-8 rounded-full border-2 transition ${theme.primaryColor === c ? 'scale-110 border-slate-900' : 'border-white shadow ring-1 ring-slate-200'}`} style={{ background: c }} />
                    ))}
                    <label className="flex items-center gap-2 rounded-lg border border-slate-200 px-2 py-1">
                      <input type="color" value={theme.primaryColor} onChange={(e) => set({ primaryColor: e.target.value })} className="h-6 w-8 cursor-pointer border-0 bg-transparent p-0" />
                      <input value={theme.primaryColor} onChange={(e) => { const v = e.target.value.trim(); if (/^#[0-9a-fA-F]{0,6}$/.test(v)) setTheme({ ...theme, primaryColor: v }); }} className="w-20 font-mono text-xs uppercase outline-none" />
                    </label>
                  </div>
                  <p className="mt-1.5 text-[11px] text-slate-400">Dipakai untuk tombol, bubble customer, dan header. Warna teks (putih/gelap) dipilih otomatis agar tetap terbaca.</p>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div><span className="mb-1.5 block text-sm font-semibold text-slate-800">Gaya header</span>
                    <div className="grid grid-cols-2 gap-2">
                      {([['brand', 'Warna brand'], ['light', 'Terang']] as const).map(([v, l]) => (
                        <button key={v} type="button" onClick={() => set({ headerStyle: v })} className={`rounded-xl border px-3 py-2 text-sm transition ${theme.headerStyle === v ? 'border-indigo-500 bg-indigo-50 font-semibold text-indigo-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>{l}</button>
                      ))}
                    </div></div>
                  <div><span className="mb-1.5 block text-sm font-semibold text-slate-800">Posisi tombol</span>
                    <div className="grid grid-cols-2 gap-2">
                      {([['left', '⬅ Kiri bawah'], ['right', 'Kanan bawah ➡']] as const).map(([v, l]) => (
                        <button key={v} type="button" onClick={() => set({ position: v })} className={`rounded-xl border px-3 py-2 text-sm transition ${theme.position === v ? 'border-indigo-500 bg-indigo-50 font-semibold text-indigo-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>{l}</button>
                      ))}
                    </div></div>
                  <label className="block"><span className="mb-1.5 flex justify-between text-sm font-semibold text-slate-800">Sudut jendela <span className="font-normal text-slate-400">{theme.radius}px</span></span>
                    <input type="range" min={0} max={24} value={theme.radius} onChange={(e) => set({ radius: Number(e.target.value) })} className="w-full accent-indigo-600" /></label>
                  <label className="block"><span className="mb-1.5 block text-sm font-semibold text-slate-800">Font</span>
                    <select value={theme.font} onChange={(e) => set({ font: e.target.value })} className={inputCls}>
                      {fonts.map((f) => <option key={f} value={f}>{FONT_LABEL[f] ?? f}</option>)}
                    </select>
                    <span className="mt-1 block text-[10px] text-slate-400">Selain System, font dipakai bila sudah dimuat di website Anda.</span></label>
                </div>

                <div className="grid gap-4 sm:grid-cols-3">
                  <label className="block"><span className="mb-1.5 block text-sm font-semibold text-slate-800">Teks tombol</span>
                    <input value={theme.launcherText} maxLength={30} onChange={(e) => set({ launcherText: e.target.value })} placeholder="(kosong = ikon saja)" className={inputCls} /></label>
                  <label className="block"><span className="mb-1.5 block text-sm font-semibold text-slate-800">Judul header</span>
                    <input value={theme.title} maxLength={40} onChange={(e) => set({ title: e.target.value })} placeholder={`${company} Support`} className={inputCls} /></label>
                  <label className="block"><span className="mb-1.5 block text-sm font-semibold text-slate-800">Sub-judul</span>
                    <input value={theme.subtitle} maxLength={60} onChange={(e) => set({ subtitle: e.target.value })} placeholder="We usually reply in a few seconds" className={inputCls} /></label>
                </div>
                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 p-3.5 hover:bg-slate-50">
                  <input type="checkbox" className="mt-1 h-4 w-4 accent-indigo-600" checked={!!theme.prechatForm} onChange={(e) => set({ prechatForm: e.target.checked })} />
                  <span><span className="block text-sm font-semibold text-slate-800">Formulir data nasabah di awal chat</span>
                    <span className="block text-xs text-slate-500">Sebelum chat baru dimulai, customer mengisi Nama, Email, dan No. akun (opsional). Ditanyakan lagi setiap sesi baru (chat diakhiri / ditutup CS). Data tampil di percakapan untuk agen.</span></span>
                </label>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="block"><span className="mb-1.5 block text-sm font-semibold text-slate-800">Link Google Play</span>
                    <input value={theme.playStoreUrl ?? ''} maxLength={300} onChange={(e) => set({ playStoreUrl: e.target.value })} placeholder="https://play.google.com/store/apps/details?id=…" className={inputCls} /></label>
                  <label className="block"><span className="mb-1.5 block text-sm font-semibold text-slate-800">Link App Store</span>
                    <input value={theme.appStoreUrl ?? ''} maxLength={300} onChange={(e) => set({ appStoreUrl: e.target.value })} placeholder="https://apps.apple.com/…" className={inputCls} /></label>
                  <span className="sm:col-span-2 -mt-2 block text-[11px] text-slate-500">Tombol unduh aplikasi muncul saat chat nasabah selesai. Kosongkan untuk menyembunyikan.</span>
                </div>
                <p className="rounded-xl bg-slate-50 px-3.5 py-2.5 text-[11px] text-slate-500">Logo/foto profil dan pesan sambutan diatur dari tombol <b>Edit</b> di kolom “Chat look”. Perubahan desain berlaku otomatis di semua website yang sudah memasang plugin — tidak perlu ganti kode.</p>
              </div>
              <div className="space-y-2">
                <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">Preview</div>
                <Preview t={/^#[0-9a-fA-F]{6}$/.test(theme.primaryColor) ? theme : { ...theme, primaryColor: '#1d45b0' }} company={company} avatarUrl={avatarUrl} />
              </div>
            </div>
          )}

          {theme && tab === 'install' && (
            <div className="max-w-3xl space-y-6">
              <section className="space-y-2">
                <h4 className="text-sm font-semibold text-slate-800">1 · Pasang di website (tombol chat melayang)</h4>
                <p className="text-xs text-slate-500">Salin kode ini dan tempel tepat sebelum tag <code className="rounded bg-slate-100 px-1">&lt;/body&gt;</code> di setiap halaman. Tombol chat muncul di {theme.position === 'left' ? 'kiri' : 'kanan'} bawah dengan desain dari tab Desain.</p>
                <Code code={snippet} />
                <ul className="list-disc space-y-1 pl-5 text-xs text-slate-500">
                  <li><b>WordPress:</b> Appearance → Theme File Editor → footer.php sebelum <code>&lt;/body&gt;</code>, atau plugin “Insert Headers and Footers” → Footer.</li>
                  <li><b>Google Tag Manager:</b> Tag baru → Custom HTML → tempel kode → trigger All Pages.</li>
                  <li><b>Shopify / Wix / Webflow:</b> menu Custom Code / Theme → tempel di bagian Footer / Body end.</li>
                  <li>Opsional: <code>data-primary-color="#ff6600"</code> mengunci warna di website itu saja.</li>
                </ul>
              </section>
              <section className="space-y-2">
                <h4 className="text-sm font-semibold text-slate-800">2 · Link chat satu halaman penuh</h4>
                <p className="text-xs text-slate-500">Untuk tombol “Chat CS” di aplikasi, bio Instagram, WhatsApp, email, atau QR code.</p>
                <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2"><code className="min-w-0 flex-1 truncate text-xs text-slate-700">{pageUrl}</code><Copy text={pageUrl} /><a href={pageUrl} target="_blank" rel="noreferrer" className="shrink-0 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50">Buka ↗</a></div>
              </section>
              <section className="space-y-2">
                <h4 className="text-sm font-semibold text-slate-800">3 · Aplikasi mobile (WebView)</h4>
                <p className="text-xs text-slate-500">Buka link di atas di WebView aplikasi Android/iOS. Untuk integrasi penuh dari server Anda sendiri (tanpa tampilan kami), pakai tab <b>🔑 API</b>.</p>
              </section>
            </div>
          )}

          {theme && tab === 'api' && (
            <div className="max-w-3xl space-y-6">
              <section className="space-y-3">
                <div className="flex items-center justify-between"><h4 className="text-sm font-semibold text-slate-800">API key</h4></div>
                {newKey && (
                  <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3.5">
                    <div className="text-sm font-semibold text-amber-800">🔐 Simpan key ini sekarang — tidak akan ditampilkan lagi.</div>
                    <div className="flex items-center gap-2 rounded-lg bg-white px-3 py-2 ring-1 ring-amber-200"><code className="min-w-0 flex-1 break-all text-xs text-slate-800">{newKey}</code><Copy text={newKey} /></div>
                    <div className="text-[11px] text-amber-700">Simpan di server Anda (mis. variabel lingkungan <code>AICS_API_KEY</code>). Jangan taruh di aplikasi mobile atau JavaScript browser.</div>
                    <button type="button" onClick={() => setNewKey(null)} className="text-xs font-medium text-amber-800 underline">Sudah saya simpan</button>
                  </div>
                )}
                {canManageKeys ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <input value={keyName} onChange={(e) => setKeyName(e.target.value)} maxLength={60} placeholder="Nama key, mis. Website utama / App Android" className={`${inputCls} max-w-xs`} />
                    <button type="button" disabled={busy} onClick={() => void createKey()} className="rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50">+ Buat API key</button>
                  </div>
                ) : <p className="text-xs text-slate-500">Hanya owner yang dapat membuat atau mencabut API key.</p>}
                <div className="overflow-hidden rounded-xl border border-slate-200">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-400"><tr><th className="px-3 py-2 font-medium">Nama</th><th className="font-medium">Key</th><th className="font-medium">Terakhir dipakai</th><th className="font-medium">Status</th><th /></tr></thead>
                    <tbody>
                      {!keys.length && <tr><td colSpan={5} className="px-3 py-5 text-center text-xs text-slate-400">Belum ada API key.</td></tr>}
                      {keys.map((k) => (
                        <tr key={k.id} className="border-t border-slate-100">
                          <td className="px-3 py-2 text-slate-800">{k.name}<div className="text-[10px] text-slate-400">dibuat {new Date(k.createdAt).toLocaleDateString('id-ID')}{k.createdBy ? ` oleh ${k.createdBy}` : ''}</div></td>
                          <td className="font-mono text-xs text-slate-500">{k.prefix}…</td>
                          <td className="text-xs text-slate-500">{k.lastUsedAt ? new Date(k.lastUsedAt).toLocaleString('id-ID') : '—'}</td>
                          <td>{k.revokedAt ? <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-500">Dicabut</span> : <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">Aktif</span>}</td>
                          <td className="pr-3 text-right">{!k.revokedAt && canManageKeys && <button type="button" onClick={() => void revoke(k)} className="text-xs text-rose-600 hover:text-rose-500">Cabut</button>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="space-y-2.5">
                <h4 className="text-sm font-semibold text-slate-800">Cara pakai</h4>
                <p className="text-xs text-slate-500">Setiap pesan diproses AI yang sama dengan plugin: cek risiko, jawab dari knowledge base, dan diteruskan ke agen bila perlu. Chat muncul di dashboard seperti chat lainnya. <code>sessionId</code> = ID unik pengguna di sistem Anda (1–48 karakter A–Z, 0–9, _ -). Batas 60 request/menit per key.</p>
                <div className="text-xs font-semibold text-slate-700">Kirim pesan customer → dapat balasan AI</div>
                <Code code={curlSend} />
                <Code code={respSend} />
                <div className="pt-1 text-xs font-semibold text-slate-700">Ambil balasan agen manusia (bila <code>status</code> = handed_off / with_human_agent)</div>
                <Code code={curlPoll} />
                <div className="pt-1 text-xs font-semibold text-slate-700">Akhiri chat</div>
                <Code code={curlEnd} />
                <div className="pt-1 text-xs font-semibold text-slate-700">Contoh Node.js</div>
                <Code code={jsExample} />
                <p className="text-[11px] text-slate-400">Cek key: <code>GET {base}/api/v1/me</code>. Error dikembalikan sebagai <code>{'{ ok: false, error, message }'}</code> dengan HTTP 400 / 401 / 429.</p>
              </section>
            </div>
          )}
        </div>

        {tab === 'design' && theme && (
          <div className="flex items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/60 px-6 py-3.5">
            <button type="button" onClick={() => defaults && setTheme({ ...defaults })} className="text-xs text-slate-500 hover:text-slate-800">↺ Kembali ke default</button>
            <div className="flex items-center gap-2">
              {dirty && <span className="text-[11px] text-amber-600">Belum disimpan</span>}
              <button type="button" onClick={onClose} className="rounded-xl px-4 py-2 text-sm text-slate-600 hover:bg-slate-100">Tutup</button>
              <button type="button" disabled={busy || !dirty || !/^#[0-9a-fA-F]{6}$/.test(theme.primaryColor)} onClick={() => void save()} className="rounded-xl bg-indigo-600 px-5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-indigo-500 disabled:opacity-50">{busy ? 'Menyimpan…' : 'Simpan desain'}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

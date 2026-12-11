'use client';
// Business hours (owner 2026-12-07): the market's schedule (Settings) and a
// brand's own (brand settings, or "follow the market"). Outside the hours a
// customer whose chat goes to a human is told when the team is back; the AI
// keeps answering 24/7. Server: src/config/business-hours.ts.
import React, { useEffect, useState } from 'react';
import { api, type BusinessDay, type BusinessHours } from '../lib/api';
import { showToast } from '../lib/toast';
import { Card } from './charts';

const DAYS: Array<{ k: BusinessDay; label: string }> = [
  { k: 'mon', label: 'Senin' }, { k: 'tue', label: 'Selasa' }, { k: 'wed', label: 'Rabu' }, { k: 'thu', label: 'Kamis' },
  { k: 'fri', label: 'Jumat' }, { k: 'sat', label: 'Sabtu' }, { k: 'sun', label: 'Minggu' },
];
const TIMEZONES = [
  { tz: 'Asia/Jakarta', label: 'WIB — Jakarta (UTC+7)' }, { tz: 'Asia/Makassar', label: 'WITA — Makassar (UTC+8)' }, { tz: 'Asia/Jayapura', label: 'WIT — Jayapura (UTC+9)' },
  { tz: 'Asia/Manila', label: 'Manila (UTC+8)' }, { tz: 'Asia/Bangkok', label: 'Bangkok (UTC+7)' }, { tz: 'Asia/Kuala_Lumpur', label: 'Kuala Lumpur (UTC+8)' }, { tz: 'Asia/Singapore', label: 'Singapore (UTC+8)' },
];
export const DEFAULT_HOURS: BusinessHours = {
  enabled: true, timezone: 'Asia/Jakarta', message: null,
  days: { mon: { open: '09:00', close: '18:00' }, tue: { open: '09:00', close: '18:00' }, wed: { open: '09:00', close: '18:00' }, thu: { open: '09:00', close: '18:00' }, fri: { open: '09:00', close: '18:00' }, sat: null, sun: null },
};
const inputCls = 'rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm text-slate-800 disabled:bg-slate-50 disabled:text-slate-400';

export function BusinessHoursEditor({ value, onChange, disabled = false }: { value: BusinessHours; onChange: (v: BusinessHours) => void; disabled?: boolean }) {
  const [holiday, setHoliday] = useState('');
  const setDay = (k: BusinessDay, d: { open: string; close: string } | null) => onChange({ ...value, days: { ...value.days, [k]: d } });
  return (
    <div className="space-y-3">
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={value.enabled} disabled={disabled} onChange={(e) => onChange({ ...value, enabled: e.target.checked })} />
        Aktifkan jam operasional
      </label>
      <div className={`space-y-1.5 ${value.enabled ? '' : 'opacity-50'}`}>
        {DAYS.map(({ k, label }) => { const d = value.days[k]; return (
          <div key={k} className="flex flex-wrap items-center gap-2 text-sm">
            <label className="flex w-28 items-center gap-2 text-slate-700">
              <input type="checkbox" checked={!!d} disabled={disabled || !value.enabled} onChange={(e) => setDay(k, e.target.checked ? { open: '09:00', close: '18:00' } : null)} /> {label}
            </label>
            {d ? <>
              <input type="time" value={d.open} disabled={disabled || !value.enabled} onChange={(e) => setDay(k, { ...d, open: e.target.value })} className={inputCls} />
              <span className="text-slate-400">–</span>
              <input type="time" value={d.close} disabled={disabled || !value.enabled} onChange={(e) => setDay(k, { ...d, close: e.target.value })} className={inputCls} />
              {d.close < d.open && <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[11px] text-indigo-700">tutup hari berikutnya</span>}
              {d.close === d.open && <span className="text-[11px] text-rose-600">jam buka & tutup tidak boleh sama</span>}
            </> : <span className="text-xs text-slate-400">Tutup</span>}
          </div>
        ); })}
      </div>
      <div className="space-y-2 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={value.aiOutsideHours ?? false} disabled={disabled || !value.enabled} onChange={(e) => onChange({ ...value, aiOutsideHours: e.target.checked })} />
          Gunakan AI saja di luar jam operasional dan saat libur
        </label>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1">Tanggal libur<input type="date" value={holiday} disabled={disabled || !value.enabled} onChange={(e) => setHoliday(e.target.value)} className={inputCls} /></label>
          <button type="button" disabled={disabled || !value.enabled || !holiday || !!value.holidays?.includes(holiday)} className={inputCls}
            onClick={() => { onChange({ ...value, holidays: [...(value.holidays ?? []), holiday].sort() }); setHoliday(''); }}>Tambah tanggal</button>
        </div>
        {(value.holidays ?? []).map((date) => <button key={date} type="button" disabled={disabled} className={`mr-2 ${inputCls}`} aria-label={`Hapus tanggal ${date}`}
          onClick={() => onChange({ ...value, holidays: value.holidays?.filter((d) => d !== date) })}>{date} ×</button>)}
      </div>
      <label className="block text-sm text-slate-700">
        <span className="mb-0.5 block text-[11px] font-semibold text-slate-500">Zona waktu</span>
        <select value={value.timezone} disabled={disabled} onChange={(e) => onChange({ ...value, timezone: e.target.value })} className={inputCls}>
          {TIMEZONES.some((t) => t.tz === value.timezone) ? null : <option value={value.timezone}>{value.timezone}</option>}
          {TIMEZONES.map((t) => <option key={t.tz} value={t.tz}>{t.label}</option>)}
        </select>
      </label>
      <label className="block">
        <span className="mb-0.5 block text-[11px] font-semibold text-slate-500">Pesan di luar jam operasional (opsional)</span>
        <textarea value={value.message ?? ''} disabled={disabled} onChange={(e) => onChange({ ...value, message: e.target.value })} rows={2} maxLength={500}
          placeholder="Kosongkan untuk pesan bawaan: “Saat ini tim kami sedang di luar jam operasional (Senin–Jumat 09:00–18:00 WIB). Chat Anda sudah kami catat…”"
          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800" />
        <span className="text-[11px] text-slate-400">Pesan bawaan otomatis mengikuti bahasa customer. Pesan custom dikirim apa adanya.</span>
      </label>
    </div>
  );
}

/** Settings card: the market's schedule. */
export function MarketBusinessHoursCard({ canEdit }: { canEdit: boolean }) {
  const [v, setV] = useState<BusinessHours | null>(null);
  const [status, setStatus] = useState<{ openNow: boolean; summary: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    api.businessHours().then((r) => { setV(r.hours ?? { ...DEFAULT_HOURS, enabled: false }); setStatus({ openNow: r.openNow, summary: r.summary }); }).catch((e) => setErr(String(e)));
  }, []);
  const save = async () => {
    if (!v) return;
    setBusy(true); setErr('');
    try {
      const r = await api.saveBusinessHours(v);
      if (!r.ok) { setErr(r.reason ?? 'Gagal menyimpan.'); return; }
      setStatus({ openNow: !!r.openNow, summary: r.summary ?? null });
      showToast('Jam operasional disimpan.', 'success');
    } finally { setBusy(false); }
  };
  return (
    <Card title="Jam operasional" icon="🕘" tint="#0ea5e9">
      <p className="mb-3 text-xs text-slate-500">
        AI tetap menjawab 24 jam. Jam operasional hanya mengubah pesan saat chat diteruskan ke agent dan tidak ada yang online: di luar jam, customer diberi tahu kapan tim kembali.
        Setiap brand bisa punya jadwal sendiri di pengaturan brand; jika tidak, jadwal ini yang dipakai.
      </p>
      {status && v?.enabled && <div className={`mb-3 inline-block rounded-md px-2 py-0.5 text-xs font-semibold ${status.openNow ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>{status.openNow ? '● Sedang buka' : '○ Sedang tutup'}{status.summary ? ` · ${status.summary}` : ''}</div>}
      {!v ? <div className="text-sm text-slate-400">{err || 'Memuat…'}</div> : <BusinessHoursEditor value={v} onChange={setV} disabled={!canEdit} />}
      {err && v && <div className="mt-2 text-sm text-red-600">{err}</div>}
      {canEdit && v && <button type="button" onClick={() => void save()} disabled={busy} className="mt-3 rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50">{busy ? 'Menyimpan…' : 'Simpan jam operasional'}</button>}
    </Card>
  );
}

/** Brand settings: its own schedule, or follow the market's. */
export function CompanyBusinessHoursEditor({ company }: { company: string }) {
  const [inherit, setInherit] = useState(true);
  const [v, setV] = useState<BusinessHours>(DEFAULT_HOURS);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    api.companyBusinessHours(company).then((r) => { setInherit(r.inherit); if (r.hours) setV(r.hours); setLoaded(true); }).catch((e) => { setErr(String(e)); setLoaded(true); });
  }, [company]);
  const save = async () => {
    setBusy(true); setErr('');
    try {
      const r = await api.saveCompanyBusinessHours(company, inherit ? { inherit: true } : { hours: v });
      if (!r.ok) { setErr(r.reason ?? 'Gagal menyimpan.'); return; }
      showToast(`Jam operasional ${company} disimpan.`, 'success');
    } finally { setBusy(false); }
  };
  if (!loaded) return null;
  return (
    <div className="mt-5 border-t border-slate-200 pt-4">
      <div className="mb-2 text-sm font-semibold text-slate-800">🕘 Jam operasional {company}</div>
      <div className="mb-3 flex flex-wrap gap-4 text-sm text-slate-700">
        <label className="flex items-center gap-1.5"><input type="radio" checked={inherit} onChange={() => setInherit(true)} /> Ikuti jadwal market (Settings)</label>
        <label className="flex items-center gap-1.5"><input type="radio" checked={!inherit} onChange={() => setInherit(false)} /> Jadwal sendiri</label>
      </div>
      {!inherit && <BusinessHoursEditor value={v} onChange={setV} />}
      {err && <div className="mt-2 text-sm text-red-600">{err}</div>}
      <button type="button" onClick={() => void save()} disabled={busy} className="mt-3 rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50">{busy ? 'Menyimpan…' : 'Simpan jam operasional'}</button>
    </div>
  );
}

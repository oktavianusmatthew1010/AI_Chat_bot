'use client';
// Team › WhatsApp (owner 2026-12-02): each company links its OWN WhatsApp
// numbers — one or several — by scanning a QR code with the phone
// (WhatsApp › Perangkat tertaut). Backend: src/admin/whatsapp-channel.ts (one
// WAHA container per number).
import React, { useCallback, useEffect, useState } from 'react';
import { api, type CompanyWhatsApp, type WhatsAppNumber } from '../lib/api';
import { confirmDialog } from '../lib/dialog';
import { showToast } from '../lib/toast';
import { Card } from './charts';

const STATUS: Record<string, { label: string; cls: string }> = {
  WORKING: { label: 'Terhubung', cls: 'bg-emerald-50 text-emerald-700' },
  SCAN_QR_CODE: { label: 'Menunggu scan QR', cls: 'bg-amber-50 text-amber-700' },
  STARTING: { label: 'Memulai…', cls: 'bg-slate-100 text-slate-600' },
  STOPPED: { label: 'Tidak terhubung', cls: 'bg-slate-100 text-slate-600' },
  FAILED: { label: 'Gagal — hubungkan ulang', cls: 'bg-red-50 text-red-700' },
  OFFLINE: { label: 'Server WAHA mati', cls: 'bg-red-50 text-red-700' },
};
const btn = 'px-3 py-1.5 rounded-md text-xs font-medium disabled:opacity-50';

function NumberRow({ company, n: initial, onRemoved }: { company: string; n: WhatsAppNumber; onRemoved: (id: number) => void }) {
  const [n, setN] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [qr, setQr] = useState('');
  const title = n.label || (n.me ? `+${n.me}` : `Nomor #${n.id}`);
  const refresh = useCallback(async () => {
    const r = await api.whatsAppNumber(n.id).catch(() => null);
    if (r?.number) setN(r.number);
    return r?.number ?? null;
  }, [n.id]);
  // While waiting for the scan: a fresh QR + status every 5 s (WhatsApp rotates the code).
  const waiting = n.status === 'SCAN_QR_CODE' || n.status === 'STARTING';
  useEffect(() => {
    if (!waiting) { setQr(''); return; }
    setQr(api.whatsAppQrUrl(n.id));
    const t = setInterval(async () => {
      const w = await refresh();
      if (w?.status === 'WORKING') showToast(`${company}: WhatsApp ${w.me ?? ''} terhubung.`);
      else setQr(api.whatsAppQrUrl(n.id));
    }, 5000);
    return () => clearInterval(t);
  }, [waiting, n.id, company, refresh]);

  const connect = async () => {
    setBusy(true);
    showToast(`${company}: menyiapkan WhatsApp… (bisa 1–3 menit)`);
    const r = await api.connectWhatsApp(n.id).catch(() => ({ ok: false, reason: 'Network error' } as { ok: boolean; reason?: string; number?: WhatsAppNumber }));
    setBusy(false);
    if (r.ok && r.number) setN(r.number); else { showToast(r.reason ?? 'Gagal menghubungkan WhatsApp.', 'error'); void refresh(); }
  };
  const toggle = async () => {
    if (n.enabled && !(await confirmDialog({ title: `Matikan AI di ${title}?`, message: 'Nomor tetap terhubung, tapi AI berhenti membalas. Pesan yang masuk selama mati tidak dibalas belakangan.', okLabel: 'Matikan', tone: 'danger' }))) return;
    setBusy(true);
    const r = await api.updateWhatsAppNumber(n.id, { enabled: !n.enabled }).catch(() => ({ ok: false }));
    setBusy(false);
    if (r.ok) { setN({ ...n, enabled: !n.enabled }); showToast(`${title}: AI ${n.enabled ? 'off' : 'on'}.`); } else showToast('Gagal menyimpan.', 'error');
  };
  const rename = async () => {
    const label = window.prompt('Nama/label nomor ini (mis. "CS Jakarta", "Order"):', n.label ?? '');
    if (label === null) return;
    const r = await api.updateWhatsAppNumber(n.id, { label }).catch(() => ({ ok: false }));
    if (r.ok) setN({ ...n, label: label.trim() || null }); else showToast('Gagal menyimpan.', 'error');
  };
  const remove = async () => {
    if (!(await confirmDialog({ title: `Hapus ${title} dari ${company}?`, message: 'Nomor ini di-logout dari server dan AI berhenti membalasnya. Riwayat chat tetap ada. Untuk memakai lagi, tambah nomor dan scan QR baru.', okLabel: 'Hapus', tone: 'danger' }))) return;
    setBusy(true);
    const r = await api.removeWhatsAppNumber(n.id).catch(() => ({ ok: false, reason: 'Network error' }));
    setBusy(false);
    if (r.ok) { onRemoved(n.id); showToast(`${title} dihapus.`); } else showToast(r.reason ?? 'Gagal menghapus.', 'error');
  };

  const st = STATUS[n.status ?? 'STOPPED'] ?? { label: n.status ?? '—', cls: 'bg-slate-100 text-slate-600' };
  return (
    <div className="flex flex-wrap items-start gap-4 text-sm border-t border-line pt-3 first:border-t-0 first:pt-0">
      <div className="space-y-2 min-w-[240px] flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-slate-800">{n.label || `Nomor #${n.id}`}</span>
          <span className={`rounded px-2 py-0.5 text-xs font-semibold ${st.cls}`}>{st.label}</span>
          {n.me && <span className="text-slate-600">+{n.me}</span>}
        </div>
        {n.error && <div className="text-xs text-red-600" title={n.error}>{n.error.slice(0, 160)}</div>}
        <div className="flex flex-wrap gap-2">
          {n.status !== 'WORKING' && (
            <button type="button" disabled={busy} onClick={connect} className={`${btn} bg-indigo-600 text-white hover:bg-indigo-700`}>
              {busy ? 'Menyiapkan…' : 'Tampilkan QR / hubungkan ulang'}
            </button>
          )}
          <button type="button" disabled={busy} onClick={toggle}
            className={`${btn} ${n.enabled ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-200' : 'bg-slate-200 text-slate-600 hover:bg-slate-300'}`}>
            {n.enabled ? '● AI ON' : '○ AI OFF'}
          </button>
          <button type="button" disabled={busy} onClick={rename} className={`${btn} border border-slate-300 text-slate-700 hover:bg-slate-50`}>Ubah label</button>
          <button type="button" disabled={busy} onClick={remove} className={`${btn} border border-slate-300 text-slate-700 hover:bg-slate-50`}>Hapus</button>
        </div>
      </div>
      {waiting && (
        <div className="text-center">
          {qr ? <img src={qr} alt="QR WhatsApp" width={220} height={220} className="rounded-lg border border-line bg-white" onError={() => setQr('')} />
            : <div className="w-[220px] h-[220px] grid place-items-center rounded-lg border border-dashed border-line text-xs text-slate-500">Menyiapkan QR…</div>}
          <div className="mt-1.5 text-[11px] text-slate-500 max-w-[220px]">Di HP: WhatsApp › ⋮ › Perangkat tertaut › Tautkan perangkat, lalu scan.</div>
        </div>
      )}
    </div>
  );
}

function CompanyCard({ c: initial, full, onCount }: { c: CompanyWhatsApp; full: boolean; onCount: (delta: number) => void }) {
  const [c, setC] = useState(initial);
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    showToast(`${c.name}: menyiapkan nomor WhatsApp baru… (bisa 1–3 menit)`);
    const r = await api.addWhatsAppNumber(c.id, label).catch(() => ({ ok: false, reason: 'Network error' } as { ok: boolean; reason?: string; number?: WhatsAppNumber }));
    setBusy(false);
    if (r.ok && r.number) { setC({ ...c, numbers: [...c.numbers, r.number] }); setAdding(false); setLabel(''); onCount(1); }
    else {
      showToast(r.reason ?? 'Gagal menambah nomor.', 'error');
      // The row may exist (connect failed) — reload so it can be retried / removed.
      const fresh = await api.teamWhatsApp().catch(() => null);
      const me = fresh?.wa?.companies.find((x) => x.id === c.id);
      if (me) setC(me);
    }
  };
  return (
    <Card title={`${c.name}${c.numbers.length ? ` · ${c.numbers.length} nomor` : ''}`}>
      <div className="space-y-3">
        {c.numbers.length
          ? c.numbers.map((n) => <NumberRow key={n.id} company={c.name} n={n} onRemoved={(id) => { setC({ ...c, numbers: c.numbers.filter((x) => x.id !== id) }); onCount(-1); }} />)
          : <div className="text-sm text-slate-500">Belum ada nomor WhatsApp.</div>}
        <div className="pt-1">
          {adding ? (
            <div className="flex flex-wrap items-center gap-2">
              <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} placeholder='Label (opsional), mis. "CS Order"'
                className="rounded-md border border-line px-2 py-1.5 text-sm min-w-[220px]" />
              <button type="button" disabled={busy} onClick={add} className={`${btn} bg-indigo-600 text-white hover:bg-indigo-700`}>{busy ? 'Menyiapkan…' : 'Buat & tampilkan QR'}</button>
              <button type="button" disabled={busy} onClick={() => setAdding(false)} className={`${btn} border border-slate-300 text-slate-700`}>Batal</button>
            </div>
          ) : (
            <button type="button" disabled={full} onClick={() => setAdding(true)} title={full ? 'Batas nomor di server ini sudah tercapai' : ''}
              className={`${btn} border border-indigo-300 text-indigo-700 hover:bg-indigo-50`}>+ Tambah nomor WhatsApp</button>
          )}
        </div>
      </div>
    </Card>
  );
}

export function TeamWhatsApp() {
  const [data, setData] = useState<{ market: string; max: number; used: number; companies: CompanyWhatsApp[] } | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { api.teamWhatsApp().then((r) => (r.wa ? setData(r.wa) : setErr(r.reason ?? 'Gagal memuat.'))).catch(() => setErr('Gagal memuat.')); }, []);
  if (err) return <div className="text-sm text-red-600">{err}</div>;
  if (!data) return <div className="text-sm text-slate-500">Loading…</div>;
  const full = data.used >= data.max;
  return (
    <div className="space-y-4">
      <div className="text-sm text-slate-500 max-w-3xl space-y-1">
        <p>Setiap perusahaan bisa memakai <b>satu atau beberapa nomor WhatsApp-nya sendiri</b>. Klik <b>+ Tambah nomor WhatsApp</b>, lalu scan QR dengan HP pemilik nomor
          (WhatsApp › Perangkat tertaut). AI membalas chat pribadi ke nomor itu — balasan selalu keluar dari nomor yang dihubungi pelanggan — dan agen membalas dari console seperti chat lain.</p>
        <p className="text-xs">Kapasitas server: <b>{data.used}/{data.max}</b> nomor terpakai (semua perusahaan). Koneksi ini memakai WhatsApp Web (tidak resmi) —
          pakai untuk layanan pelanggan, bukan broadcast/spam, agar nomor tidak diblokir WhatsApp. Pesan grup dan status tidak dibalas.</p>
      </div>
      {data.companies.length
        ? data.companies.map((c) => <CompanyCard key={c.id} c={c} full={full} onCount={(d) => setData((x) => (x ? { ...x, used: x.used + d } : x))} />)
        : <div className="text-sm text-slate-500">{data.market} belum punya perusahaan — tambahkan di Companies dulu.</div>}
    </div>
  );
}

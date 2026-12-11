'use client';
// Leads (owner 2026-11-17): an agent creates a lead from a chat (LeadButton in
// the chat header — name / phone / email pre-filled from what the customer
// typed) and the team works it on the Leads page: status pipeline, search,
// open the source chat, CSV export (owner / manager).
import React, { useEffect, useState } from 'react';
import { api, type Lead, type LeadInterest, type LeadStatus } from '../lib/api';
import { Card } from './charts';
import { ConversationModal } from './views';
import { showToast } from '../lib/toast';

export const INTERESTS: Array<{ id: LeadInterest; label: string }> = [
  { id: 'demo_account', label: 'Akun Demo' },
  { id: 'live_account', label: 'Akun Live' },
  { id: 'deposit', label: 'Deposit' },
  { id: 'other', label: 'Lainnya' },
];
export const STATUSES: Array<{ id: LeadStatus; label: string; cls: string }> = [
  { id: 'new', label: 'Baru', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  { id: 'contacted', label: 'Dihubungi', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  { id: 'interested', label: 'Tertarik', cls: 'bg-violet-50 text-violet-700 border-violet-200' },
  { id: 'won', label: 'Closing', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  { id: 'lost', label: 'Batal', cls: 'bg-slate-100 text-slate-500 border-slate-200' },
];
const interestLabel = (i: string) => INTERESTS.find((x) => x.id === i)?.label ?? i;
const statusOf = (s: string) => STATUSES.find((x) => x.id === s) ?? STATUSES[0]!;
const when = (iso: string) => new Date(iso).toLocaleString();
const inp = 'w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900';

type Draft = { name: string; phone: string; email: string; interest: LeadInterest; notes: string; status: LeadStatus };
const EMPTY: Draft = { name: '', phone: '', email: '', interest: 'other', notes: '', status: 'new' };

/** Create / edit form (modal). `conversationId` links a new lead to its chat. */
function LeadForm({ initial, conversationId, lead, onClose, onSaved }: { initial: Draft; conversationId?: number; lead?: Lead; onClose: () => void; onSaved: (l: Lead) => void }) {
  const [d, setD] = useState<Draft>(initial);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setD(initial); }, [initial]);
  const save = async () => {
    if (!d.phone.trim() && !d.email.trim()) { showToast('Isi No. HP atau email.', 'error'); return; }
    setBusy(true);
    const body = { name: d.name, phone: d.phone, email: d.email, interest: d.interest, notes: d.notes, status: d.status };
    const r = await (lead ? api.updateLead(lead.id, body) : api.createLead({ ...body, conversationId })).catch(() => ({ ok: false, reason: 'Gagal menyimpan.' } as { ok: boolean; reason?: string; lead?: Lead }));
    setBusy(false);
    if (!r.ok || !r.lead) { showToast(r.reason ?? 'Gagal menyimpan.', 'error'); return; }
    showToast(lead ? 'Lead diperbarui.' : 'Lead dibuat.');
    onSaved(r.lead);
  };
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/40 p-4" onClick={onClose}>
      <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl space-y-3" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold text-slate-900">{lead ? `Edit lead #${lead.id}` : 'Buat lead'}</h3>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-700">✕</button>
        </div>
        {conversationId && !lead && <p className="text-[11px] text-slate-500">Dari chat #{conversationId}. Data yang disebut customer di chat sudah diisikan — cek sebelum menyimpan.</p>}
        <div><label className="text-xs text-slate-500 block mb-1">Nama</label><input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} maxLength={120} className={inp} /></div>
        <div className="grid grid-cols-2 gap-2">
          <div><label className="text-xs text-slate-500 block mb-1">No. HP / WhatsApp</label><input value={d.phone} onChange={(e) => setD({ ...d, phone: e.target.value })} maxLength={40} placeholder="08…" className={inp} /></div>
          <div><label className="text-xs text-slate-500 block mb-1">Email</label><input value={d.email} onChange={(e) => setD({ ...d, email: e.target.value })} maxLength={254} className={inp} /></div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div><label className="text-xs text-slate-500 block mb-1">Minat</label>
            <select value={d.interest} onChange={(e) => setD({ ...d, interest: e.target.value as LeadInterest })} className={inp}>
              {INTERESTS.map((i) => <option key={i.id} value={i.id}>{i.label}</option>)}
            </select></div>
          <div><label className="text-xs text-slate-500 block mb-1">Status</label>
            <select value={d.status} onChange={(e) => setD({ ...d, status: e.target.value as LeadStatus })} className={inp}>
              {STATUSES.map((st) => <option key={st.id} value={st.id}>{st.label}</option>)}
            </select></div>
        </div>
        <div><label className="text-xs text-slate-500 block mb-1">Catatan</label><textarea value={d.notes} onChange={(e) => setD({ ...d, notes: e.target.value })} maxLength={2000} rows={3} className={inp} /></div>
        <div className="flex justify-end gap-2 pt-1">
          <button onClick={onClose} className="px-3 py-1.5 text-sm text-slate-500 hover:text-slate-800">Batal</button>
          <button disabled={busy} onClick={() => void save()} className="px-4 py-1.5 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-500 disabled:opacity-50">{busy ? 'Menyimpan…' : 'Simpan'}</button>
        </div>
      </div>
    </div>
  );
}

/** Chat-header button: "+ Lead" (or "Lead #n" when this chat already has one). */
export function LeadButton({ conversationId }: { conversationId: number }) {
  const [existing, setExisting] = useState<Lead | null>(null);
  const [open, setOpen] = useState(false);
  const [initial, setInitial] = useState<Draft>(EMPTY);
  useEffect(() => {
    setExisting(null);
    api.leads({ conversationId }).then((r) => setExisting(r.leads?.[0] ?? null)).catch(() => {});
  }, [conversationId]);
  const start = async () => {
    if (existing) {
      setInitial({ name: existing.name ?? '', phone: existing.phone ?? '', email: existing.email ?? '', interest: existing.interest, notes: existing.notes ?? '', status: existing.status });
    } else {
      const s = await api.leadSuggest(conversationId).then((r) => r.suggestion).catch(() => null);
      setInitial({ ...EMPTY, name: s?.name ?? '', phone: s?.phone ?? '', email: s?.email ?? '', notes: s?.notes ?? '' });
    }
    setOpen(true);
  };
  return (
    <>
      <button type="button" onClick={() => void start()} title={existing ? 'Lihat / edit lead dari chat ini' : 'Buat lead dari chat ini'}
        className={`rounded-lg border text-xs font-semibold px-2.5 py-1.5 ${existing ? 'border-emerald-300 bg-emerald-50 text-emerald-700' : 'border-indigo-300 bg-white text-indigo-700 hover:bg-indigo-50'}`}>
        {existing ? `★ Lead #${existing.id}` : '+ Lead'}
      </button>
      {open && <LeadForm initial={initial} conversationId={conversationId} lead={existing ?? undefined} onClose={() => setOpen(false)} onSaved={(l) => { setExisting(l); setOpen(false); }} />}
    </>
  );
}

/** Leads page: every lead of the market, filter by status, search, edit, export. */
export function LeadsPage({ canEdit, canExport }: { canEdit: boolean; canExport: boolean }) {
  const [rows, setRows] = useState<Lead[] | null>(null);
  const [status, setStatus] = useState<string>('');
  const [query, setQuery] = useState('');
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<Lead | null>(null);
  const [openConv, setOpenConv] = useState<number | null>(null);
  useEffect(() => { const t = window.setTimeout(() => setQ(query.trim()), 350); return () => window.clearTimeout(t); }, [query]);
  const reload = () => { setRows(null); api.leads({ status: status || undefined, q }).then((r) => setRows(r.leads ?? [])).catch(() => setRows([])); };
  useEffect(reload, [status, q]);
  const setRowStatus = async (l: Lead, st: LeadStatus) => {
    const r = await api.updateLead(l.id, { status: st }).catch(() => ({ ok: false, reason: 'Gagal menyimpan.' } as { ok: boolean; reason?: string; lead?: Lead }));
    if (!r.ok || !r.lead) { showToast(r.reason ?? 'Gagal menyimpan.', 'error'); return; }
    setRows((rs) => rs?.map((x) => (x.id === l.id ? r.lead! : x)) ?? rs);
  };
  const counts = STATUSES.map((st) => ({ ...st, n: rows && !status ? rows.filter((r) => r.status === st.id).length : null }));
  return (
    <div className="space-y-4">
      {openConv != null && <ConversationModal id={openConv} canEdit={canEdit} onClose={() => setOpenConv(null)} />}
      {edit && <LeadForm initial={{ name: edit.name ?? '', phone: edit.phone ?? '', email: edit.email ?? '', interest: edit.interest, notes: edit.notes ?? '', status: edit.status }} lead={edit}
        onClose={() => setEdit(null)} onSaved={(l) => { setRows((rs) => rs?.map((x) => (x.id === l.id ? l : x)) ?? rs); setEdit(null); }} />}
      <Card title={`Leads${rows ? ` (${rows.length})` : ''}`} right={
        <div className="flex flex-wrap items-center gap-2">
          <select value={status} onChange={(e) => setStatus(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-800">
            <option value="">Semua status</option>
            {STATUSES.map((st) => <option key={st.id} value={st.id}>{st.label}</option>)}
          </select>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Cari nama, HP, email…" className="w-52 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-800" />
          {canExport && <a href={api.leadsCsvUrl({ status: status || undefined, q })} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50">⬇ Export CSV</a>}
        </div>
      }>
        {!status && rows && rows.length > 0 && (
          <div className="mb-3 flex flex-wrap gap-2">
            {counts.map((c) => <button key={c.id} onClick={() => setStatus(c.id)} className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${c.cls}`}>{c.label} · {c.n}</button>)}
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-sm">
            <thead><tr className="text-left text-xs text-slate-400 border-b border-slate-200">
              <th className="py-2 font-medium">Dibuat</th><th className="font-medium">Nama</th><th className="font-medium">Kontak</th><th className="font-medium">Minat</th><th className="font-medium">Brand</th><th className="font-medium">Status</th><th className="font-medium">Oleh</th><th />
            </tr></thead>
            <tbody>
              {rows?.map((l) => (
                <tr key={l.id} className="border-b border-slate-100 align-top hover:bg-slate-50">
                  <td className="py-2.5 text-xs text-slate-500 whitespace-nowrap">#{l.id}<br />{when(l.createdAt)}</td>
                  <td className="py-2.5 font-medium text-slate-800">{l.name || '—'}{l.notes && <div className="text-[11px] font-normal text-slate-500 line-clamp-2 max-w-[16rem]" title={l.notes}>{l.notes}</div>}</td>
                  <td className="py-2.5 text-slate-700">{l.phone && <div>📱 {l.phone}</div>}{l.email && <div className="text-xs">✉️ {l.email}</div>}</td>
                  <td className="py-2.5 text-slate-600">{interestLabel(l.interest)}</td>
                  <td className="py-2.5 text-slate-600">{l.company ?? '—'}</td>
                  <td className="py-2.5">
                    <select value={l.status} onChange={(e) => void setRowStatus(l, e.target.value as LeadStatus)} className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${statusOf(l.status).cls}`}>
                      {STATUSES.map((st) => <option key={st.id} value={st.id}>{st.label}</option>)}
                    </select>
                  </td>
                  <td className="py-2.5 text-xs text-slate-500">{l.createdBy ?? '—'}{l.updatedBy && l.updatedBy !== l.createdBy ? <div>upd: {l.updatedBy}</div> : null}</td>
                  <td className="py-2.5 text-right whitespace-nowrap">
                    {l.conversationId && <button onClick={() => setOpenConv(l.conversationId!)} className="text-xs text-indigo-600 hover:text-indigo-500 mr-3">💬 Chat</button>}
                    <button onClick={() => setEdit(l)} className="text-xs text-indigo-600 hover:text-indigo-500">Edit</button>
                  </td>
                </tr>
              ))}
              {rows && !rows.length && <tr><td colSpan={8} className="py-8 text-center text-slate-400">Belum ada lead{q || status ? ' yang cocok' : ' — buat dari chat dengan tombol “+ Lead”'}.</td></tr>}
              {!rows && <tr><td colSpan={8} className="py-8 text-center text-slate-400">Memuat…</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

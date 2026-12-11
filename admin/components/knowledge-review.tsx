'use client';

import React, { useEffect, useState } from 'react';
import { api, type KnowledgeReviewItem } from '../lib/api';
import { confirmDialog } from '../lib/dialog';

const TYPES = ['FAQ', 'Kebijakan', 'Event', 'Promosi'];
const STATUSES = ['Draft', 'Review', 'Published', 'Rejected', 'Unsafe', 'Archived'];
const EMPTY = { kind: 'FAQ', title: '', answer: '' };
const button = 'rounded-md border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-50';
const input = 'rounded-md border border-slate-300 px-2 py-1.5 text-sm';

export function KnowledgeReview({ canEdit }: { canEdit: boolean }) {
  const [items, setItems] = useState<KnowledgeReviewItem[]>([]);
  const [id, setId] = useState('');
  const [form, setForm] = useState(EMPTY);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [kind, setKind] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const item = items.find((row) => row.id === id);
  const draft = item?.document.current.status === 'Draft';
  const canWrite = canEdit && (!item || draft);
  const select = (selected?: KnowledgeReviewItem) => {
    setId(selected?.id ?? '');
    setForm(selected?.document.current ?? EMPTY);
  };
  const reload = async (selectedId?: string) => {
    const result = await api.reviewedKnowledge();
    setItems(result.items);
    if (selectedId !== undefined) select(result.items.find((row) => row.id === selectedId));
  };
  useEffect(() => { void reload().catch((e: Error) => setError(e.message)); }, []);

  async function act(action: string) {
    setBusy(true);
    setError('');
    const body = { ...form, id: item?.id, revision: item?.revision, action };
    try {
      let result = await api.changeReviewedKnowledge(body);
      if (result.scopeWarning) {
        if (!(await confirmDialog({ title: 'Konfirmasi publikasi', message: result.reason ?? 'Konten mungkin di luar cakupan market.', okLabel: 'Tetap publikasikan' }))) return;
        result = await api.changeReviewedKnowledge({ ...body, override: true });
      }
      if (!result.ok) throw new Error(result.reason ?? 'Gagal menyimpan knowledge.');
      await reload(result.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const visible = items.filter(({ document: { current } }) =>
    (!status || current.status === status) && (!kind || current.kind === kind)
      && `${current.title} ${current.answer}`.toLowerCase().includes(query.trim().toLowerCase()));
  const current = item?.document.current;
  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(230px,1fr)_2fr]">
      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap gap-2">
          {canEdit && <button type="button" className={button} disabled={busy} onClick={() => select()}>Tambah knowledge</button>}
          <button type="button" className={button} disabled={busy} onClick={() => void reload(id).catch((e: Error) => setError(e.message))}>Muat ulang</button>
        </div>
        <input aria-label="Cari knowledge" placeholder="Cari knowledge" className={`w-full ${input}`} value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className="flex flex-wrap gap-2">
          <select aria-label="Filter status" className={input} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Semua status</option>
            {STATUSES.map((value) => <option key={value} value={value}>{value} ({items.filter((row) => row.document.current.status === value && (!kind || row.document.current.kind === kind)).length})</option>)}
          </select>
          <select aria-label="Filter jenis" className={input} value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">Semua jenis</option>
            {TYPES.map((value) => <option key={value}>{value}</option>)}
          </select>
        </div>
        <p className="text-xs text-slate-500">{visible.length} knowledge</p>
        <ul className="max-h-[60vh] space-y-1 overflow-auto">
          {visible.map((row) => <li key={row.id}>
            <button type="button" className={`w-full rounded-md p-2 text-left text-sm ${row.id === id ? 'bg-indigo-50' : 'hover:bg-slate-50'}`}
              disabled={busy} onClick={() => select(row)}>
              {row.document.current.title}
              <span className="block text-xs text-slate-500">{row.document.current.kind} · {row.document.current.status}</span>
            </button>
          </li>)}
        </ul>
      </section>
      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        {(item || canEdit) && <>
          <h3 className="font-semibold">{current ? `Versi ${current.number} · ${current.status}` : 'Draft baru'}</h3>
          {item?.document.published && <p className="text-xs text-slate-600">Versi aktif {item.document.published.number} · {item.document.published.actor}</p>}
          <label className="grid gap-1 text-sm">Jenis
            <select className={input} value={form.kind} disabled={!canWrite || busy} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
              {TYPES.map((value) => <option key={value}>{value}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm">Judul<input className={input} value={form.title} maxLength={200} readOnly={!canWrite || busy} onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
          <label className="grid gap-1 text-sm">Jawaban<textarea className={input} value={form.answer} rows={8} maxLength={4000} readOnly={!canWrite || busy} onChange={(e) => setForm({ ...form, answer: e.target.value })} /></label>
          {canEdit && <div className="flex flex-wrap gap-2">
            {(!item || draft) && <button type="button" className={button} disabled={busy} onClick={() => void act(item ? 'save' : 'create')}>Simpan draft</button>}
            {draft && <button type="button" className={button} disabled={busy} onClick={() => void act('submit')}>Ajukan review</button>}
            {current?.status === 'Review' && <>
              <button type="button" className={button} disabled={busy} onClick={() => void act('publish')}>Approve dan publish</button>
              <button type="button" className={button} disabled={busy} onClick={() => void act('reject')}>Tolak</button>
            </>}
            {current && ['Published', 'Rejected', 'Unsafe', 'Archived'].includes(current.status) && <button type="button" className={button} disabled={busy} onClick={() => void act('revise')}>Buat revisi</button>}
            {item?.document.published && <button type="button" className={button} disabled={busy} onClick={async () => {
              if (await confirmDialog({ title: 'Arsipkan knowledge?', message: 'Jawaban aktif akan dikeluarkan dari indeks chatbot.', okLabel: 'Arsipkan' })) await act('archive');
            }}>Arsipkan</button>}
          </div>}
          {item && <details className="text-sm">
            <summary className="cursor-pointer font-medium">Riwayat revisi dan publikasi</summary>
            {item.document.history.map((entry) => <details key={entry.number} className="my-2 rounded-md bg-slate-50 p-2">
              <summary>Versi {entry.number} · {entry.status} · {entry.actor}</summary>
              <p className="whitespace-pre-wrap">{entry.answer}</p>
            </details>)}
            <ul className="mt-2 space-y-1 text-xs text-slate-600">
              {item.document.events.map((event, i) => <li key={i}>{new Date(event.at).toLocaleString('id-ID')} · {event.actor} · {event.action}</li>)}
            </ul>
          </details>}
        </>}
      </section>
    </div>
  );
}

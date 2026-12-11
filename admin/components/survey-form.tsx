// Settings › Form rating (owner 2026-12-05: "untuk rate chat harusnya
// mengikuti pilihan tipe market, dan bisa dibuat custome"). The post-chat
// rating card of THIS market: default from the business type + language,
// editable here. Saved through its own validated route (src/feedback/survey.ts
// sanitizeSurvey): rating / resolved keep fixed values (only icon + label
// change); an empty title hides an optional question.
'use client';
import React, { useEffect, useState } from 'react';
import { api, type SurveyCard, type SurveyOption } from '../lib/api';
import { showToast } from '../lib/toast';
import { confirmDialog } from '../lib/dialog';

const inp = 'bg-slate-50 border border-line rounded-lg px-2.5 py-1.5 text-sm text-slate-800 w-full';
const btn = 'rounded-lg border border-line bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40';
type ListKey = 'ratingOptions' | 'resolvedOptions' | 'featureOptions' | 'positiveOptions';

function OptionList({ list, fixed, disabled, onChange }: { list: SurveyOption[]; fixed: boolean; disabled: boolean; onChange: (l: SurveyOption[]) => void }) {
  const upd = (i: number, p: Partial<SurveyOption>) => onChange(list.map((o, j) => (j === i ? { ...o, ...p } : o)));
  const move = (i: number, d: number) => { const l = [...list]; const [x] = l.splice(i, 1); l.splice(i + d, 0, x!); onChange(l); };
  return (
    <div className="space-y-1.5">
      {list.map((o, i) => (
        <div key={i} className="flex items-center gap-1.5">
          <input className={`${inp} w-14 text-center`} value={o.icon} maxLength={4} disabled={disabled} onChange={(e) => upd(i, { icon: e.target.value })} aria-label="Ikon" />
          <input className={inp} value={o.label} maxLength={60} disabled={disabled} onChange={(e) => upd(i, { label: e.target.value })} aria-label="Label" />
          {!fixed && <>
            <button type="button" className={btn} disabled={disabled || i === 0} onClick={() => move(i, -1)} aria-label="Naik">↑</button>
            <button type="button" className={btn} disabled={disabled || i === list.length - 1} onClick={() => move(i, 1)} aria-label="Turun">↓</button>
            <button type="button" className={`${btn} text-red-600`} disabled={disabled || list.length <= 2} onClick={() => onChange(list.filter((_, j) => j !== i))} aria-label="Hapus">Hapus</button>
          </>}
        </div>
      ))}
      {!fixed && list.length < 8 && <button type="button" className={btn} disabled={disabled} onClick={() => onChange([...list, { value: '', icon: '', label: '' }])}>Tambah pilihan</button>}
    </div>
  );
}

export function SurveyFormEditor({ canEdit }: { canEdit: boolean }) {
  const [card, setCard] = useState<SurveyCard | null>(null);
  const [meta, setMeta] = useState<{ custom: boolean; lang: string; kind: string } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = () => api.feedbackSurvey().then((r) => { setCard(r.card); setMeta({ custom: r.custom, lang: r.lang, kind: r.kind }); setDirty(false); }).catch(() => setCard(null));
  useEffect(() => { void load(); }, []);
  if (!card || !meta) return <div className="text-xs text-slate-500">Memuat form rating…</div>;
  const set = (c: SurveyCard) => { setCard(c); setDirty(true); };
  const setTitle = (k: keyof SurveyCard['titles'], v: string) => set({ ...card, titles: { ...card.titles, [k]: v } });
  const setList = (k: ListKey, l: SurveyOption[]) => set({ ...card, [k]: l });
  const save = async () => {
    setBusy(true);
    const r = await api.saveFeedbackSurvey(card).catch(() => ({ ok: false, reason: 'Network error' } as { ok: boolean; reason?: string }));
    setBusy(false);
    if (r.ok) { showToast('Form rating disimpan.'); void load(); } else showToast(r.reason ?? 'Gagal menyimpan.', 'error');
  };
  const reset = async () => {
    if (!(await confirmDialog({ title: 'Kembalikan form rating ke default?', message: 'Pertanyaan dan pilihan kembali mengikuti jenis usaha dan bahasa market ini.', okLabel: 'Kembalikan', tone: 'danger' }))) return;
    const r = await api.saveFeedbackSurvey(null).catch(() => ({ ok: false }));
    if (r.ok) { showToast('Form rating kembali ke default.'); void load(); }
  };
  const dis = !canEdit || busy;
  const Q = ({ k, list, fixed, optional }: { k: keyof SurveyCard['titles']; list: ListKey; fixed?: boolean; optional?: boolean }) => (
    <div className="rounded-lg border border-line bg-white p-3 space-y-2">
      <input className={`${inp} font-medium`} value={card.titles[k]} maxLength={120} disabled={dis} onChange={(e) => setTitle(k, e.target.value)}
        placeholder={optional ? 'Kosongkan untuk menyembunyikan pertanyaan ini' : 'Pertanyaan'} />
      {(!optional || card.titles[k]) && <OptionList list={card[list]} fixed={!!fixed} disabled={dis} onChange={(l) => setList(list, l)} />}
      {optional && !card.titles[k] && <div className="text-xs text-slate-400">Pertanyaan ini tidak ditampilkan.</div>}
    </div>
  );
  return (
    <div className="space-y-3">
      <div className="text-xs text-slate-500">
        Form yang muncul setelah pelanggan selesai chat (web chat). {meta.custom ? 'Sudah diubah untuk market ini.' : `Default untuk jenis usaha market ini, bahasa ${meta.lang === 'id' ? 'Indonesia' : 'Inggris'}.`}
        {' '}Pilihan "nilai" dan "terselesaikan" hanya bisa diganti teks dan ikonnya.
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        <Q k="rating" list="ratingOptions" fixed />
        <Q k="resolved" list="resolvedOptions" fixed />
        <Q k="feature" list="featureOptions" optional />
        <Q k="positive" list="positiveOptions" optional />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs font-medium text-slate-600 space-y-1"><span>Tombol kirim</span><input className={inp} value={card.submit} maxLength={30} disabled={dis} onChange={(e) => set({ ...card, submit: e.target.value })} /></label>
        <label className="block text-xs font-medium text-slate-600 space-y-1"><span>Ucapan terima kasih</span><input className={inp} value={card.thanks} maxLength={160} disabled={dis} onChange={(e) => set({ ...card, thanks: e.target.value })} /></label>
      </div>
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-40" disabled={!dirty || busy} onClick={() => void save()}>{busy ? 'Menyimpan…' : 'Simpan form rating'}</button>
          {meta.custom && <button type="button" className="rounded-lg border border-line bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50" onClick={() => void reset()}>Kembalikan ke default</button>}
        </div>
      )}
    </div>
  );
}

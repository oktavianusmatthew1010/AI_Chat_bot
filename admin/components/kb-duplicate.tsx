'use client';
// Knowledge Base duplicate alert (owner 2026-12-08: "jika knowledge base punya
// content yang sama maka dibuatkan konfirmasi agar user terinfo dan alert").
// The upload endpoints answer 409 + a report (src/ingest/kb-dedupe.ts) when the
// new content already exists or the name replaces a source; this modal shows
// it and resolves true (upload anyway) / false (cancel). Mounted once in page.tsx.
import React, { useEffect, useState } from 'react';
import type { KbDupReport, KbSend, KbVariant } from '../lib/api';

type Choice = false | true | { variant: KbVariant };
type Req = { label: string; report: KbDupReport; resolve: (c: Choice) => void };
const EVT = 'aics-kb-duplicate';

export function askKbDuplicate(label: string, report: KbDupReport): Promise<Choice> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  return new Promise((resolve) => window.dispatchEvent(new CustomEvent<Req>(EVT, { detail: { label, report, resolve } })));
}

/**
 * Run an upload; on a duplicate report ask the user, then re-send with
 * confirmDuplicate (upload anyway) or { variant } (save as an answer variant,
 * QA 2026-12-08). Cancelling gives { ok: false, cancelled: true }.
 */
export async function withKbDuplicateCheck<R extends { ok?: boolean; duplicate?: boolean; report?: KbDupReport }>(
  label: string, send: (how: KbSend) => Promise<R>,
): Promise<R | { ok: false; cancelled: true; reason: string }> {
  const r = await send(false);
  if (r.ok !== false || !r.duplicate || !r.report) return r;
  const choice = await askKbDuplicate(label, r.report);
  if (!choice) return { ok: false, cancelled: true, reason: 'Upload dibatalkan.' };
  return send(choice);
}

const CAT: Record<string, string> = { sop: 'SOP', handbook: 'Handbook', bo_flow: 'BO flow', transcript: 'Transcript', template: 'Template' };

export function KbDuplicateHost() {
  const [req, setReq] = useState<Req | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [variantOpen, setVariantOpen] = useState(false);
  const [vLabel, setVLabel] = useState('Sales');
  const [vWhen, setVWhen] = useState('');
  useEffect(() => {
    const on = (e: Event) => { setShowAll(false); setVariantOpen(false); setVLabel('Sales'); setVWhen(''); setReq((e as CustomEvent<Req>).detail); };
    window.addEventListener(EVT, on);
    return () => window.removeEventListener(EVT, on);
  }, []);
  if (!req) return null;
  const { report: r, label } = req;
  const done = (c: Choice) => { req.resolve(c); setReq(null); };
  const dupParts = r.same + r.similar;
  const allSame = dupParts > 0 && r.same === r.parts;
  const shown = showAll ? r.matches : r.matches.slice(0, 4);
  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-900/50 p-3" onClick={() => done(false)}>
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="border-b border-slate-100 p-5">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-amber-100 text-xl">⚠️</div>
            <div className="min-w-0 flex-1">
              <h3 className="text-base font-semibold text-slate-900">{allSame ? 'Konten ini sudah ada di Knowledge Base' : dupParts ? 'Ada konten yang sama / mirip di Knowledge Base' : 'Sumber dengan nama ini sudah ada'}</h3>
              <p className="mt-0.5 truncate text-xs text-slate-500">Upload: <b className="text-slate-700">{label}</b></p>
            </div>
            <button onClick={() => done(false)} className="text-slate-400 hover:text-slate-700">✕</button>
          </div>
        </div>
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {r.replaces && <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            <b>Nama sumber “{r.replaces.source}” sudah dipakai</b> ({r.replaces.chunks} bagian). Kalau dilanjutkan, isi lama akan <b>diganti</b> dengan upload ini. Ganti nama sumber kalau ingin menyimpan keduanya.
          </div>}
          {dupParts > 0 && <>
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <b>{dupParts} dari {r.parts} bagian</b> sudah ada di Knowledge Base{r.same ? ` — ${r.same} sama persis` : ''}{r.similar ? `${r.same ? ',' : ' —'} ${r.similar} mirip` : ''}.
              Konten dobel bisa membuat AI memakai versi lama atau jawaban yang bertentangan.
            </div>
            <div>
              <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-400">Sudah ada di</div>
              <div className="flex flex-wrap gap-2">
                {r.bySource.map((s) => <span key={s.source} className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1 text-xs text-slate-700">
                  <b className="max-w-[260px] truncate">{s.source}</b>{s.category && CAT[s.category] ? <span className="text-slate-400">· {CAT[s.category]}</span> : null}
                  <span className="text-slate-500">· {s.same + s.similar} bagian</span></span>)}
              </div>
            </div>
            <div className="space-y-2.5">
              {shown.map((m) => <div key={`${m.index}-${m.chunkId}`} className="grid gap-2 rounded-xl border border-slate-200 p-3 sm:grid-cols-2">
                <div className="min-w-0"><div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase text-slate-400">Upload baru
                  <span className={`rounded px-1.5 py-0.5 normal-case ${m.kind === 'same' ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-800'}`}>{m.kind === 'same' ? 'Sama persis' : `Mirip ${Math.round(m.score * 100)}%`}</span></div>
                  <div className="line-clamp-4 text-xs text-slate-700">{m.newPreview}</div></div>
                <div className="min-w-0 border-t border-dashed border-slate-200 pt-2 sm:border-l sm:border-t-0 sm:pl-3 sm:pt-0"><div className="mb-1 truncate text-[10px] font-semibold uppercase text-slate-400">Sudah ada · {m.source}</div>
                  <div className="line-clamp-4 text-xs text-slate-500">{m.preview}</div></div>
              </div>)}
              {r.matches.length > 4 && <button onClick={() => setShowAll(!showAll)} className="text-xs font-medium text-indigo-600 hover:text-indigo-500">{showAll ? 'Tampilkan lebih sedikit' : `Lihat semua ${r.matches.length} kecocokan`}</button>}
            </div>
          </>}
        </div>
        {variantOpen && <div className="space-y-2 border-t border-violet-100 bg-violet-50/60 px-5 py-4">
          <div className="text-sm font-semibold text-violet-900">Simpan sebagai varian jawaban</div>
          <p className="text-xs text-violet-800/80">Jawaban lama tetap ada. Upload ini disimpan sebagai jawaban lain untuk pertanyaan yang sama (sumber “{label} — varian {vLabel.trim() || '…'}”), dan AI memilih jawaban yang paling cocok dengan situasi customer.</p>
          <div className="grid gap-2 sm:grid-cols-[180px_1fr]">
            <label className="block text-xs text-slate-600"><span className="mb-0.5 block font-semibold">Nama varian</span>
              <input value={vLabel} maxLength={40} onChange={(e) => setVLabel(e.target.value)} placeholder="mis. Sales" className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm" /></label>
            <label className="block text-xs text-slate-600"><span className="mb-0.5 block font-semibold">Dipakai saat (opsional)</span>
              <input value={vWhen} maxLength={200} onChange={(e) => setVWhen(e.target.value)} placeholder="mis. customer tertarik daftar / tanya keuntungan" className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm" /></label>
          </div>
        </div>}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 p-4">
          <span className="text-[11px] text-slate-400">Tip: hapus atau perbarui sumber lama supaya hanya ada satu versi.</span>
          <div className="flex flex-wrap gap-2">
            <button onClick={() => done(false)} className="rounded-xl bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-500">Batalkan upload</button>
            {dupParts > 0 && (variantOpen
              ? <button disabled={!vLabel.trim()} onClick={() => done({ variant: { label: vLabel.trim(), when: vWhen.trim() || undefined } })} className="rounded-xl bg-violet-600 px-4 py-2 text-sm font-semibold text-white hover:bg-violet-500 disabled:opacity-50">Simpan varian</button>
              : <button onClick={() => setVariantOpen(true)} className="rounded-xl border border-violet-300 px-4 py-2 text-sm font-semibold text-violet-800 hover:bg-violet-50">Simpan sebagai varian jawaban</button>)}
            <button onClick={() => done(true)} className="rounded-xl border border-amber-300 px-4 py-2 text-sm font-semibold text-amber-800 hover:bg-amber-50">Tetap upload</button>
          </div>
        </div>
      </div>
    </div>
  );
}

'use client';
// "🔄 Sync with Codary" (owner request 2026-10-05) on the Knowledge Base page:
// after a script is edited in Codary, check which of our copies differ and
// apply the ticked ones. Logic + guards: src/admin/codary-sync.ts.
import React, { useState } from 'react';
import { api } from '../lib/api';
import { showToast } from '../lib/toast';

type Change = { chunkId: number; source: string; heading: string | null; company: string | null; lang: string; similarity: number; before: string; after: string; codaryWhere: string; recommended: boolean; reason: string; codaryEditedAt: string | null; ourCopyAt: string };
type Result = { checked: number; unchanged: number; changes: Change[]; needsReview: Change[]; unmatched: Array<{ chunkId: number }>; codaryTexts: number; ms: number };

// Word-level diff: the changed middle between a common prefix and suffix,
// enough to spot an edited sentence.
function DiffText({ a, b, side }: { a: string; b: string; side: 'before' | 'after' }) {
  const wa = a.split(/(\s+)/); const wb = b.split(/(\s+)/);
  let i = 0; while (i < wa.length && i < wb.length && wa[i] === wb[i]) i++;
  let j = 0; while (j < wa.length - i && j < wb.length - i && wa[wa.length - 1 - j] === wb[wb.length - 1 - j]) j++;
  const w = side === 'before' ? wa : wb;
  const pre = w.slice(0, i).join(''); const mid = w.slice(i, w.length - j).join(''); const post = w.slice(w.length - j).join('');
  return (
    <div className="whitespace-pre-wrap text-xs leading-relaxed text-slate-700">
      {pre}{mid && <mark className={side === 'before' ? 'bg-red-100 text-red-800 line-through decoration-red-400' : 'bg-emerald-100 text-emerald-900'}>{mid}</mark>}{post}
    </div>
  );
}

function ChangeRow({ c, checked, onToggle, selectable }: { c: Change; checked: boolean; onToggle?: () => void; selectable: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-b border-slate-100 py-2 last:border-0">
      <div className="flex items-start gap-2">
        {selectable ? <input type="checkbox" className="mt-0.5 h-4 w-4" checked={checked} onChange={onToggle} /> : <span className="mt-0.5 w-4 text-center text-amber-500">!</span>}
        <button type="button" onClick={() => setOpen(!open)} className="min-w-0 flex-1 text-left">
          <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-slate-800">
            <span className="truncate">{c.heading ?? c.source}</span>
            {c.company && <span className="rounded bg-slate-800 px-1.5 py-px text-[10px] font-bold uppercase text-white">{c.company}</span>}
            <span className="rounded bg-slate-100 px-1.5 py-px text-[10px] font-semibold text-slate-500">{c.lang === 'tl' ? 'Tagalog' : 'English'}</span>
          </div>
          <div className="text-[11px] text-slate-400">
            {c.reason} · {Math.round(c.similarity * 100)}% similar{c.codaryEditedAt ? ` · edited in the API ${new Date(c.codaryEditedAt).toLocaleDateString()}` : ''} · our copy {new Date(c.ourCopyAt).toLocaleDateString()} · <span className="text-indigo-600">{open ? 'hide' : 'show'} changes</span>
          </div>
        </button>
      </div>
      {open && (
        <div className="mt-2 ml-6 grid gap-2 md:grid-cols-2">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5"><div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Our knowledge now</div><DiffText a={c.before} b={c.after} side="before" /></div>
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-2.5"><div className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-emerald-600">API · {c.codaryWhere}</div><DiffText a={c.before} b={c.after} side="after" /></div>
        </div>
      )}
    </div>
  );
}

export function CodarySyncCard() {
  const [busy, setBusy] = useState<'' | 'check' | 'apply'>('');
  const [res, setRes] = useState<Result | null>(null);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [showOther, setShowOther] = useState(false);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const check = async () => {
    setBusy('check');
    try {
      const r = await api.codarySync('preview');
      if (!r.ok || !r.result) { showToast(r.reason ?? 'Could not check API.', 'error'); return; }
      setRes(r.result); setCheckedAt(new Date().toLocaleTimeString());
      setSel(new Set((r.result.changes as Change[]).filter((c) => c.recommended).map((c) => c.chunkId)));
    } catch { showToast('Could not check API.', 'error'); } finally { setBusy(''); }
  };
  const apply = async () => {
    if (!sel.size) return;
    setBusy('apply');
    try {
      const r = await api.codarySync('apply', [...sel]);
      if (!r.ok || !r.result) { showToast(r.reason ?? 'Could not apply.', 'error'); return; }
      showToast(`Synced successfully — ${r.result.appliedIds?.length ?? 0} knowledge ${r.result.appliedIds?.length === 1 ? 'entry' : 'entries'} updated from the API.`);
      setBusy('');
      await check();
    } catch { showToast('Could not apply.', 'error'); } finally { setBusy(''); }
  };
  const rec = res?.changes.filter((c) => c.recommended) ?? [];
  const other = res?.changes.filter((c) => !c.recommended) ?? [];
  const toggle = (id: number) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  return (
    <div className="rounded-xl border border-teal-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-sm font-semibold text-slate-900">Sync with API</div>
          <div className="text-xs text-slate-500">Edited a script in the API? Check for changes, then apply them to the AI’s knowledge.</div>
        </div>
        <div className="flex items-center gap-2">
          {checkedAt && <span className="text-[11px] text-slate-400">Checked {checkedAt}</span>}
          <button type="button" disabled={!!busy} onClick={() => void check()}
            className="rounded-lg bg-teal-600 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-500 disabled:opacity-50">
            {busy === 'check' ? 'Checking API…' : res ? '🔄 Check again' : '🔄 Sync with API'}
          </button>
        </div>
      </div>
      {res && (
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap gap-2 text-[11px]">
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-slate-600">{res.checked} API entries checked</span>
            <span className="rounded-full bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-700">{res.unchanged} up to date</span>
            <span className="rounded-full bg-teal-50 px-2.5 py-1 font-semibold text-teal-700">{rec.length} updated in the API</span>
            <span className="rounded-full bg-amber-50 px-2.5 py-1 text-amber-700">{other.length} other differences</span>
            {res.needsReview.length > 0 && <span className="rounded-full bg-amber-50 px-2.5 py-1 text-amber-700">{res.needsReview.length} with blanks (XXXX) in the API</span>}
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-slate-500" title="Our copy has no close match in the API — usually a script we combined or rewrote. Never changed by the sync.">{res.unmatched.length} not matched</span>
          </div>
          <div>
            <div className="text-xs font-semibold text-slate-700">Updated in the API ({rec.length})</div>
            {rec.length ? rec.map((c) => <ChangeRow key={c.chunkId} c={c} selectable checked={sel.has(c.chunkId)} onToggle={() => toggle(c.chunkId)} />)
              : <div className="py-2 text-xs text-slate-400">No API edits newer than our knowledge — everything that was edited in the API is already in sync.</div>}
          </div>
          {other.length > 0 && (
            <div>
              <button type="button" onClick={() => setShowOther(!showOther)} className="text-xs font-semibold text-amber-700">{showOther ? '▾' : '▸'} Other differences ({other.length}) — review before applying</button>
              {showOther && (
                <div className="mt-1">
                  <div className="mb-1 text-[11px] text-slate-500">Our copy differs from the API but wasn’t edited there since — often our own fix or a script we combined. Tick only the ones API should win.</div>
                  {other.map((c) => <ChangeRow key={c.chunkId} c={c} selectable checked={sel.has(c.chunkId)} onToggle={() => toggle(c.chunkId)} />)}
                </div>
              )}
            </div>
          )}
          {res.needsReview.length > 0 && (
            <div>
              <div className="text-xs font-semibold text-amber-700">Needs manual edit ({res.needsReview.length})</div>
              <div className="mb-1 text-[11px] text-slate-500">The API’s new text has blanks (XXXX / [AGENT]) — never copied automatically. Update it on the Knowledge page if needed.</div>
              {res.needsReview.map((c) => <ChangeRow key={c.chunkId} c={c} selectable={false} checked={false} />)}
            </div>
          )}
          <div className="flex items-center justify-end gap-3 border-t border-slate-100 pt-3">
            <span className="text-xs text-slate-500">{sel.size} selected</span>
            <button type="button" disabled={!sel.size || !!busy} onClick={() => void apply()}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-40">
              {busy === 'apply' ? 'Applying…' : `Apply ${sel.size} change${sel.size === 1 ? '' : 's'}`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

'use client';
import React, { useEffect, useRef, useState } from 'react';
import type { DialogRequest } from '../lib/dialog';

// One dialog at a time; later requests wait in a queue.
export function DialogHost() {
  const [queue, setQueue] = useState<DialogRequest[]>([]);
  const [value, setValue] = useState('');
  const okRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const cur = queue[0];
  useEffect(() => {
    const on = (e: Event) => setQueue((q) => [...q, (e as CustomEvent<DialogRequest>).detail]);
    window.addEventListener('aics-dialog', on);
    return () => window.removeEventListener('aics-dialog', on);
  }, []);
  useEffect(() => {
    if (!cur) return;
    setValue('');
    const t = window.setTimeout(() => (cur.kind === 'prompt' ? inputRef.current : okRef.current)?.focus(), 30);
    return () => window.clearTimeout(t);
  }, [cur]);
  if (!cur) return null;
  const close = (ok: boolean) => {
    if (cur.kind === 'confirm') cur.resolve(ok);
    else cur.resolve(ok ? value : null);
    setQueue((q) => q.slice(1));
  };
  const o = cur.opts;
  const tooShort = cur.kind === 'prompt' && (cur.opts.minLength ?? 0) > 0 && value.length < (cur.opts.minLength ?? 0);
  const danger = o.tone === 'danger';
  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/40 p-4 animate-[aicsDlgIn_.12s_ease-out]"
      role="dialog" aria-modal="true" aria-labelledby="aics-dlg-title"
      onMouseDown={(e) => { if (e.target === e.currentTarget) close(false); }}
      onKeyDown={(e) => { if (e.key === 'Escape') close(false); if (e.key === 'Enter' && cur.kind === 'prompt' && !tooShort) close(true); }}>
      <div className="w-full max-w-sm rounded-xl bg-white p-5 shadow-2xl">
        <div className="flex items-start gap-3">
          <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-full text-base ${danger ? 'bg-red-50 text-red-600' : 'bg-indigo-50 text-indigo-600'}`}>{danger ? '!' : '?'}</span>
          <div className="min-w-0 flex-1">
            <div id="aics-dlg-title" className="text-base font-semibold text-slate-900">{o.title}</div>
            {o.message && <div className="mt-1 text-sm leading-relaxed text-slate-500">{o.message}</div>}
          </div>
        </div>
        {o.highlight && <div className="mt-4 rounded-xl bg-indigo-50 py-4 text-center text-3xl font-bold text-slate-900">{o.highlight}</div>}
        {o.detail && <div className="mt-3 text-sm leading-relaxed text-slate-500">{o.detail}</div>}
        {cur.kind === 'prompt' && (
          <div className="mt-4">
            <input ref={inputRef} type={cur.opts.inputType ?? 'text'} value={value} onChange={(e) => setValue(e.target.value)} placeholder={cur.opts.placeholder}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100" />
            {tooShort && value.length > 0 && <div className="mt-1 text-[11px] text-red-600">At least {cur.opts.minLength} characters.</div>}
          </div>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={() => close(false)} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">{o.cancelLabel ?? 'Cancel'}</button>
          <button ref={okRef} type="button" disabled={tooShort} onClick={() => close(true)}
            className={`rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-40 ${danger ? 'bg-rose-600 hover:bg-rose-500' : 'bg-indigo-600 hover:bg-indigo-500'}`}>{o.okLabel ?? 'OK'}</button>
        </div>
      </div>
      <style>{'@keyframes aicsDlgIn{from{opacity:0}to{opacity:1}}'}</style>
    </div>
  );
}

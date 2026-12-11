'use client';
import React, { useEffect, useState } from 'react';
import type { ToastKind } from '../lib/toast';

type Item = { id: number; text: string; kind: ToastKind };
let seq = 0;

export function ToastHost() {
  const [items, setItems] = useState<Item[]>([]);
  useEffect(() => {
    const on = (e: Event) => {
      const { text, kind } = (e as CustomEvent<{ text: string; kind: ToastKind }>).detail;
      const id = ++seq;
      setItems((cur) => [...cur.slice(-3), { id, text, kind }]);
      window.setTimeout(() => setItems((cur) => cur.filter((x) => x.id !== id)), kind === 'error' ? 5000 : 3000);
    };
    window.addEventListener('aics-toast', on);
    return () => window.removeEventListener('aics-toast', on);
  }, []);
  if (!items.length) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-4 z-[100] flex flex-col items-center gap-2 px-4" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} onClick={() => setItems((cur) => cur.filter((x) => x.id !== t.id))}
          className={`pointer-events-auto flex max-w-md items-center gap-2.5 rounded-xl border px-4 py-3 text-sm font-semibold shadow-xl cursor-pointer animate-[aicsToastIn_.18s_ease-out] ${t.kind === 'error' ? 'border-red-200 bg-red-50 text-red-700' : 'border-emerald-200 bg-white text-emerald-800'}`}>
          <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs text-white ${t.kind === 'error' ? 'bg-red-500' : 'bg-emerald-500'}`}>{t.kind === 'error' ? '!' : '✓'}</span>
          <span>{t.text}</span>
        </div>
      ))}
      <style>{'@keyframes aicsToastIn{from{opacity:0;transform:translateY(-8px)}to{opacity:1;transform:none}}'}</style>
    </div>
  );
}

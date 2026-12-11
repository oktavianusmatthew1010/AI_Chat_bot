'use client';
// Market switcher (owner request 2026-10-20): the sidebar header and the
// top-right badge. Picking a market switches the whole console — page.tsx
// calls setActiveMarket() and remounts the views.
import React from 'react';
import type { MarketRow } from '../lib/api';

export function MarketSwitcher({ value, markets, onChange, variant }: { value: string; markets: MarketRow[]; onChange: (code: string) => void; variant: 'sidebar' | 'badge' }) {
  const cur = markets.find((m) => m.code === value);
  const label = cur?.name ?? value;
  if (markets.length < 2) {
    return variant === 'sidebar'
      ? <div className="text-[11px] text-slate-400">Market · {label}</div>
      : <span className="px-2.5 py-1.5 rounded-full bg-indigo-600 text-white font-semibold shadow-sm">{label}</span>;
  }
  const opts = markets.map((m) => <option key={m.code} value={m.code} className="text-slate-900">{m.name}{m.name !== m.code ? ` (${m.code})` : ''}{m.live || m.aiMarket ? '' : ' · setup'}</option>);
  return variant === 'sidebar'
    ? (
      <label className="flex items-center gap-1 text-[11px] text-slate-400">
        Market ·
        <select value={value} onChange={(e) => onChange(e.target.value)} title="Switch market — dashboard, traffic, archive and reports follow"
          className="-ml-0.5 bg-transparent font-semibold text-indigo-600 hover:text-indigo-500 cursor-pointer focus:outline-none">
          {opts}
        </select>
      </label>
    )
    : (
      <select value={value} onChange={(e) => onChange(e.target.value)} title="Switch market — dashboard, traffic, archive and reports follow" aria-label="Market"
        className="px-2.5 py-1.5 rounded-full bg-indigo-600 text-white font-semibold shadow-sm cursor-pointer focus:outline-none">
        {opts}
      </select>
    );
}

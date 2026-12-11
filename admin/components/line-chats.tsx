'use client';
// LINE Chat menu (owner 2026-11-13, staging): every LINE user of this market's
// Official Accounts in one place — who they are on LINE, which brand, where
// their latest chat stands — with the conversation on the right, like Archive.
// Shown only for markets with LINE set up (today THB).
import React, { useEffect, useState } from 'react';
import { api, type LineChatRow } from '../lib/api';
import { ConversationModal } from './views';
import { BrandBadge } from './brand-badge';

const STATUS: Record<LineChatRow['status'], { label: string; cls: string }> = {
  ai: { label: 'AI handling', cls: 'bg-indigo-50 text-indigo-700' },
  waiting: { label: 'Waiting for agent', cls: 'bg-amber-50 text-amber-700' },
  agent: { label: 'With agent', cls: 'bg-emerald-50 text-emerald-700' },
  closed: { label: 'Ended', cls: 'bg-slate-100 text-slate-600' },
  none: { label: 'Friend · no chat yet', cls: 'bg-slate-100 text-slate-500' },
};
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

function Avatar({ r }: { r: LineChatRow }) {
  const [broken, setBroken] = useState(false);
  if (r.pictureUrl && !broken) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={r.pictureUrl} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} className="h-9 w-9 shrink-0 rounded-full object-cover bg-slate-100" />;
  }
  return <div className="h-9 w-9 shrink-0 rounded-full bg-green-100 text-green-700 flex items-center justify-center font-bold">{(r.name || '?').slice(0, 1).toUpperCase()}</div>;
}

export function LineChats({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<LineChatRow[]>([]);
  const [total, setTotal] = useState(0);
  const [companies, setCompanies] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [q, setQ] = useState('');
  const [company, setCompany] = useState('');
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [openKey, setOpenKey] = useState<string | null>(null);

  useEffect(() => { const t = window.setTimeout(() => setQ(query.trim()), 400); return () => window.clearTimeout(t); }, [query]);
  const load = () => api.lineChats({ q, company, status }).then((r) => {
    setRows(r.rows); setTotal(r.total); setCompanies(r.companies); setError('');
  }).catch(() => setError('Could not load LINE chats')).finally(() => setLoading(false));
  useEffect(() => { setLoading(true); void load(); }, [q, company, status]);
  // New LINE users and replies show up without a reload.
  useEffect(() => { const t = window.setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 15_000); return () => window.clearInterval(t); }, [q, company, status]);

  const selected = rows.find((r) => r.chatKey === openKey) ?? null;
  const openConv = selected?.conversationId ?? null;
  const sel = 'rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800';
  const counts = rows.reduce<Record<string, number>>((a, r) => ((a[r.status] = (a[r.status] ?? 0) + 1), a), {});

  return (
    <div className="space-y-3">
      <div className="bg-white border border-line rounded-xl shadow-card p-3 flex flex-wrap items-end gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-sm">⌕</span>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search LINE name, username, chat #"
            className="w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-sm text-slate-800 placeholder:text-slate-400" />
        </div>
        <label className="text-[11px] text-slate-500">Brand<br />
          <select value={company} onChange={(e) => setCompany(e.target.value)} className={sel}>
            <option value="">All brands</option>
            {companies.map((c) => <option key={c} value={c}>{c}</option>)}
          </select></label>
        <label className="text-[11px] text-slate-500">Status<br />
          <select value={status} onChange={(e) => setStatus(e.target.value)} className={sel}>
            <option value="">All</option>
            {(Object.keys(STATUS) as Array<LineChatRow['status']>).map((k) => <option key={k} value={k}>{STATUS[k].label}</option>)}
          </select></label>
        {(company || status) && <button onClick={() => { setCompany(''); setStatus(''); }} className="text-xs font-medium text-indigo-600 hover:text-indigo-500 pb-2">Clear filters</button>}
      </div>

      <div className="bg-white border border-line rounded-xl shadow-card overflow-hidden flex h-[calc(100dvh-12rem)] md:min-h-[480px]">
        <div className={`${openKey != null ? 'hidden md:flex' : 'flex'} w-full md:w-80 shrink-0 md:border-r border-slate-200 flex-col min-h-0`}>
          <div className="px-4 py-3 border-b border-slate-200">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900"><span className="rounded bg-green-50 px-1.5 py-0.5 text-[11px] font-semibold text-green-700 align-middle">LINE</span> LINE Chat</h2>
              <span className="text-xs text-slate-500">{loading && !rows.length ? 'Loading…' : `${total.toLocaleString()} user${total === 1 ? '' : 's'}`}</span>
            </div>
            {!status && rows.length > 0 && (
              <div className="mt-1 flex flex-wrap gap-2 text-[10px] text-slate-500">
                {counts.waiting ? <span className="font-semibold text-amber-700">{counts.waiting} waiting</span> : null}
                {counts.agent ? <span>{counts.agent} with agent</span> : null}
                {counts.ai ? <span>{counts.ai} AI</span> : null}
              </div>
            )}
          </div>
          {error && <div className="m-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}
          <div className="flex-1 min-h-0 overflow-y-auto">
            {!loading && !rows.length && !error && <div className="p-6 text-center text-sm text-slate-400">No LINE users match.</div>}
            {rows.map((r) => (
              <button key={r.chatKey} onClick={() => setOpenKey(r.chatKey)}
                className={`w-full text-left px-4 py-3 border-b border-slate-100 hover:bg-slate-50 flex gap-2.5 ${openKey === r.chatKey ? 'bg-indigo-50/60' : ''}`}>
                <Avatar r={r} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-800 truncate">{r.name}</span>
                    <span className="shrink-0 text-[10px] text-slate-400">{fmt(r.lastAt ?? r.lastSeenAt)}</span>
                  </div>
                  <div className="text-xs text-slate-500 truncate">{r.lastText ? `${r.lastRole === 'customer' ? '' : r.lastRole === 'agent' ? 'Agent: ' : 'AI: '}${r.lastText}` : '—'}</div>
                  <div className="mt-1 flex items-center gap-1.5 flex-wrap text-[10px]">
                    <span className={`rounded-full px-1.5 py-0.5 font-semibold ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</span>
                    <BrandBadge name={r.brand} />
                    {r.agentName && r.status === 'agent' && <span className="text-emerald-700">👤 {r.agentName}</span>}
                    {r.username && <span className="text-indigo-600">@{r.username}</span>}
                    {r.chats > 1 && <span className="text-slate-400">{r.chats} chats</span>}
                    {!r.following && <span className="rounded-full bg-rose-50 px-1.5 py-0.5 font-semibold text-rose-700">Blocked the OA</span>}
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
        <div className={`${openKey != null ? 'flex' : 'hidden md:flex'} flex-1 min-w-0 flex-col min-h-0`}>
          {openKey != null && (
            <div className="md:hidden shrink-0 px-4 py-2 border-b border-slate-200">
              <button onClick={() => setOpenKey(null)} className="text-sm font-semibold text-blue-600">← LINE Chat</button>
            </div>
          )}
          <div className="flex-1 min-h-0">
            {openConv != null && selected ? (
              <ConversationModal key={openConv} id={openConv} canEdit={canEdit} inline onClose={() => setOpenKey(null)}
                customer={{ name: selected.name, brand: selected.brand, channel: 'LINE', agentName: selected.agentName, status: selected.status === 'closed' ? 'left' : 'chatting', startedAt: selected.firstSeenAt }} />
            ) : selected ? (
              <div className="h-full flex flex-col items-center justify-center gap-1 text-sm text-slate-500 px-6 text-center">
                <Avatar r={selected} />
                <div className="font-semibold text-slate-700">{selected.name}</div>
                <div>Added {selected.brand ?? 'the OA'} on LINE {fmt(selected.firstSeenAt)} — no messages yet.</div>
              </div>
            ) : (
              <div className="h-full flex items-center justify-center text-sm text-slate-400">Select a LINE user on the left to see their chat.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

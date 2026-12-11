'use client';
// Archive page (owner request 2026-10-03): chats that left Traffic — automatically
// once they ended before today, or moved by hand — filterable by company, date,
// category and channel. Same list + conversation layout as Traffic.
import React, { useEffect, useState } from 'react';
import { api, type ArchiveQuery, type ArchiveRow } from '../lib/api';
import { ConversationModal, ChatEndChip } from './views';
import { BrandBadge } from './brand-badge';

const CHANNELS: Array<{ id: string; label: string }> = [
  { id: 'web-desktop', label: 'Web chat · Desktop' },
  { id: 'web-mobile', label: 'Web chat · Mobile' },
  { id: 'web-tablet', label: 'Web chat · Tablet' },
  { id: 'telegram', label: 'Telegram' },
  { id: 'line', label: 'LINE' },
  { id: 'whatsapp', label: 'WhatsApp' },
  { id: 'livechat', label: 'LiveChat' },
];
const fmtDate = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function Archive({ canEdit }: { canEdit: boolean }) {
  const [filters, setFilters] = useState<ArchiveQuery>({});
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<ArchiveRow[]>([]);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const [categories, setCategories] = useState<Array<{ id: string; label: string }>>([]);
  const [brands, setBrands] = useState<string[]>([]);
  const [agents, setAgents] = useState<Array<{ id: number; name: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [openConv, setOpenConv] = useState<number | null>(null);

  useEffect(() => { api.reportBrands().then((r) => setBrands(r.brands ?? [])).catch(() => {}); }, []);
  useEffect(() => { const t = window.setTimeout(() => setFilters((f) => ({ ...f, q: query.trim() || undefined })), 400); return () => window.clearTimeout(t); }, [query]);

  const load = (offset = 0) => {
    // A reversed range is refused (JavaFX QA ADM-007), not shown as "0 chats".
    if (filters.from && filters.to && filters.from > filters.to) { setRows([]); setTotal(0); setError('Tanggal “Dari” harus sebelum “Sampai”.'); return Promise.resolve(); }
    setLoading(true);
    return api.archive({ ...filters, offset }).then((r) => {
      setRows((old) => (offset ? [...old, ...r.rows] : r.rows));
      setTotal(r.total); setPageSize(r.pageSize); setCategories(r.categories ?? []); if (r.agents) setAgents(r.agents); setError('');
    }).catch(() => setError('Could not load the archive')).finally(() => setLoading(false));
  };
  useEffect(() => { setOpenConv(null); void load(0); }, [filters]);

  const set = (k: keyof ArchiveQuery, v: string) => setFilters((f) => ({ ...f, [k]: v || undefined }));
  const active = Object.entries(filters).some(([k, v]) => k !== 'q' && v);
  const catLabel = (id: string) => categories.find((c) => c.id === id)?.label ?? id;
  const selected = rows.find((r) => r.conversationId === openConv) ?? null;

  const [restoreErr, setRestoreErr] = useState('');
  const restore = async (id: number) => {
    setRestoreErr('');
    const r = await api.archiveConversation(id, false).catch(() => ({ ok: false, reason: 'Could not restore.' }));
    if (!r.ok) { setRestoreErr(r.reason ?? 'Could not restore.'); return; }
    setRows((old) => old.filter((x) => x.conversationId !== id)); setTotal((n) => Math.max(0, n - 1)); setOpenConv(null);
  };

  const sel = 'rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800';
  return (
    <div className="space-y-3">
      {/* Filters */}
      <div className="bg-white border border-line rounded-xl shadow-card p-3 flex flex-wrap items-end gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-sm">⌕</span>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search username, keywords, chat #"
            className="w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 py-1.5 text-sm text-slate-800 placeholder:text-slate-400" />
        </div>
        <label className="text-[11px] text-slate-500">Company<br />
          <select value={filters.company ?? ''} onChange={(e) => set('company', e.target.value)} className={sel}>
            <option value="">All companies</option>
            {brands.map((b) => <option key={b} value={b}>{b}</option>)}
          </select></label>
        {/* Agent (owner 2026-10-26): chats an agent handled — assigned to them or with their reply. */}
        <label className="text-[11px] text-slate-500">Agent<br />
          <select value={filters.agent ?? ''} onChange={(e) => set('agent', e.target.value)} className={sel}>
            <option value="">All agents</option>
            {agents.map((a) => <option key={a.id} value={String(a.id)}>{a.name}</option>)}
          </select></label>
        <label className="text-[11px] text-slate-500">From<br /><input type="date" value={filters.from ?? ''} onChange={(e) => set('from', e.target.value)} className={sel} /></label>
        <label className="text-[11px] text-slate-500">To<br /><input type="date" value={filters.to ?? ''} onChange={(e) => set('to', e.target.value)} className={sel} /></label>
        <label className="text-[11px] text-slate-500">Category<br />
          <select value={filters.category ?? ''} onChange={(e) => set('category', e.target.value)} className={sel}>
            <option value="">All categories</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select></label>
        <label className="text-[11px] text-slate-500">Channel<br />
          <select value={filters.channel ?? ''} onChange={(e) => set('channel', e.target.value)} className={sel}>
            <option value="">All channels</option>
            {CHANNELS.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select></label>
        <label className="text-[11px] text-slate-500">AI review<br />
          <select value={filters.aiReview ?? ''} onChange={(e) => set('aiReview', e.target.value)} className={sel}>
            <option value="">All chats</option>
            <option value="error">🚩 Marked as AI error</option>
            <option value="not_error">✓ Marked not an error</option>
            <option value="unreviewed">Not reviewed yet</option>
          </select></label>
        {active && <button onClick={() => { setFilters(query.trim() ? { q: query.trim() } : {}); }} className="text-xs font-medium text-indigo-600 hover:text-indigo-500 pb-2">Clear filters</button>}
      </div>

      <div className="bg-white border border-line rounded-xl shadow-card overflow-hidden flex h-[calc(100dvh-12rem)] md:min-h-[480px]">
        {/* List */}
        <div className={`${openConv != null ? 'hidden md:flex' : 'flex'} w-full md:w-80 shrink-0 md:border-r border-slate-200 flex-col min-h-0`}>
          <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900">🗄 Archive</h2>
            <span className="text-xs text-slate-500">{loading && !rows.length ? 'Loading…' : `${total.toLocaleString()} chat${total === 1 ? '' : 's'}`}</span>
          </div>
          {error && <div className="m-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}
          <div className="flex-1 min-h-0 overflow-y-auto">
            {!loading && !rows.length && !error && <div className="p-6 text-center text-sm text-slate-400">No archived chats match these filters.</div>}
            {rows.map((r) => (
              <button key={r.conversationId} onClick={() => setOpenConv(r.conversationId)}
                className={`w-full text-left px-4 py-3 border-b border-slate-100 hover:bg-slate-50 ${openConv === r.conversationId ? 'bg-indigo-50/60' : ''}`}>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-800 truncate">{r.customer}</span>
                  <span className="shrink-0 text-[10px] text-slate-400" title={`Started ${fmtDate(r.startedAt)} · ended ${fmtDate(r.endedAt)}`}>{fmtDate(r.startedAt)}</span>
                </div>
                <div className="text-xs text-slate-500 truncate">{r.lastText || '—'}</div>
                <div className="mt-1 flex items-center gap-1.5 flex-wrap text-[10px]">
                  <ChatEndChip ended={r.ended} />
                  <BrandBadge name={r.brand} />
                  <span className="text-slate-500">{r.channel === 'web chat' ? `${r.device?.startsWith('Mobile') || r.device?.startsWith('Tablet') ? '📱' : '🖥'} ${r.device?.split(' · ')[0] ?? 'Desktop'}` : r.channel === 'Telegram' ? '✈ Telegram' : r.channel === 'LINE' ? 'LINE' : 'LiveChat'}</span>
                  {r.categories.map((c) => <span key={c} className="rounded-full bg-indigo-50 px-1.5 py-0.5 font-semibold text-indigo-700">{catLabel(c)}</span>)}
                  {r.handedOff && <span className="text-amber-700">👤 {r.agentName ?? 'human'}</span>}
                  {r.aiReview === 'error' && <span className="rounded-full bg-rose-50 px-1.5 py-0.5 font-semibold text-rose-700">🚩 AI error</span>}
                  {r.aiReview === 'not_error' && <span className="rounded-full bg-emerald-50 px-1.5 py-0.5 font-semibold text-emerald-700">✓ AI OK</span>}
                </div>
              </button>
            ))}
            {rows.length < total && (
              <button disabled={loading} onClick={() => void load(rows.length)} className="w-full py-3 text-xs font-semibold text-indigo-600 hover:bg-slate-50 disabled:opacity-50">
                {loading ? 'Loading…' : `Load ${Math.min(pageSize, total - rows.length)} more`}
              </button>
            )}
          </div>
        </div>
        {/* Conversation */}
        <div className={`${openConv != null ? 'flex' : 'hidden md:flex'} flex-1 min-w-0 flex-col min-h-0`}>
          {openConv != null && (
            <div className="lg:hidden shrink-0 flex items-center justify-between gap-2 px-4 py-2 border-b border-slate-200">
              <button onClick={() => setOpenConv(null)} className="md:invisible text-sm font-semibold text-blue-600">← Archive</button>
              <button onClick={() => void restore(openConv)} className="rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100">↩ Restore to Traffic</button>
            </div>
          )}
          {restoreErr && <div className="mx-4 my-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{restoreErr}</div>}
          <div className="flex-1 min-h-0">
            {openConv != null ? (
              <ConversationModal key={openConv} id={openConv} canEdit={canEdit} inline onClose={() => setOpenConv(null)}
                customer={selected ? { name: selected.customer, brand: selected.brand, channel: selected.channel, agentName: selected.agentName, status: 'left', startedAt: selected.startedAt } : undefined}
                panelExtra={<div className="pt-1">
                  <button onClick={() => void restore(openConv)} className="w-full rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-100">↩ Restore to Traffic</button>
                  {selected?.ended && <p className="mt-1.5 text-center"><ChatEndChip ended={selected.ended} /></p>}
                </div>} />
            ) : (
              <div className="h-full flex items-center justify-center text-sm text-slate-400">Select a chat on the left to see the conversation.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

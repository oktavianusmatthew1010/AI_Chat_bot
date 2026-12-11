'use client';
// Contact List (owner request 2026-10-02): every member username CS recorded
// (or the customer stated), with their chats — to trace a member's full
// contact history.
import React, { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Card } from './charts';
import { ConversationModal } from './views';
import { reportToday, reportTzText } from '../lib/report-tz';

const when = (iso: string) => new Date(iso).toLocaleString();

export function ContactList({ canEdit }: { canEdit: boolean }) {
  const [query, setQuery] = useState('');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<Awaited<ReturnType<typeof api.contacts>>['contacts'] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [chats, setChats] = useState<Awaited<ReturnType<typeof api.contactChats>>['chats'] | null>(null);
  const [openConv, setOpenConv] = useState<number | null>(null);
  useEffect(() => { const t = window.setTimeout(() => setQ(query.trim()), 350); return () => window.clearTimeout(t); }, [query]);
  useEffect(() => { setRows(null); api.contacts(q).then((r) => setRows(r.contacts ?? [])).catch(() => setRows([])); }, [q]);
  useEffect(() => { setChats(null); if (sel) api.contactChats(sel).then((r) => setChats(r.chats ?? [])).catch(() => setChats([])); }, [sel]);
  return (
    <div className="space-y-4">
      {openConv != null && <ConversationModal id={openConv} canEdit={canEdit} onClose={() => setOpenConv(null)} />}
      <Card title="Contact List" right={
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search username…"
          className="w-56 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-800" />
      }>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <thead><tr className="text-left text-xs text-slate-400 border-b border-slate-200">
              <th className="py-2 font-medium">Username</th><th className="font-medium">Brands</th><th className="font-medium text-right">Chats</th><th className="font-medium">Last contact</th><th className="font-medium">Source</th>
            </tr></thead>
            <tbody>
              {rows?.map((r) => (
                <tr key={r.username} onClick={() => setSel(r.username)} className={`border-b border-slate-100 cursor-pointer ${sel === r.username ? 'bg-indigo-50' : 'hover:bg-slate-50'}`}>
                  <td className="py-2.5 font-semibold text-indigo-700">@{r.username}</td>
                  <td className="text-slate-600">{r.brands.join(', ') || '—'}</td>
                  <td className="text-right tabular-nums">{r.chats}</td>
                  <td className="text-slate-500">{when(r.lastAt)}</td>
                  <td>{r.recorded ? <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700">Recorded by CS</span> : <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500">Stated by customer</span>}</td>
                </tr>
              ))}
              {rows && !rows.length && <tr><td colSpan={5} className="py-8 text-center text-slate-400">No contacts{q ? ` matching “${q}”` : ' yet — record a username on a chat to add one'}.</td></tr>}
              {!rows && <tr><td colSpan={5} className="py-8 text-center text-slate-400">Loading…</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
      {sel && (
        <Card title={`Chats of @${sel}`} right={<button onClick={() => setSel(null)} className="text-xs text-slate-500 hover:text-slate-800">Close</button>}>
          {!chats ? <div className="text-sm text-slate-400">Loading…</div> : !chats.length ? <div className="text-sm text-slate-400">No chats.</div> : (
            <div className="divide-y divide-slate-100">
              {chats.map((c) => (
                <button key={c.conversationId} onClick={() => setOpenConv(c.conversationId)} className="w-full text-left py-2.5 flex items-center gap-3 hover:bg-slate-50 px-1">
                  <span className="text-xs text-slate-400 w-16 shrink-0">#{c.conversationId}</span>
                  <span className="text-xs text-slate-500 w-40 shrink-0">{when(c.startedAt)}</span>
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600 shrink-0">{c.brand ?? '—'}</span>
                  <span className="text-[11px] text-slate-400 shrink-0">{c.channel}{c.agentName ? ` · 👤 ${c.agentName}` : ''}{c.closed ? ' · closed' : ''}</span>
                  <span className="text-sm text-slate-700 truncate">{c.lastText ?? ''}</span>
                </button>
              ))}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}

// Reports → Chats with a date range and a keyword/username search.
export function ChatsReportView({ canEdit }: { canEdit: boolean }) {
  const today = reportToday();
  const weekAgo = reportToday(-6);
  const [from, setFrom] = useState(weekAgo);
  const [to, setTo] = useState(today);
  const [query, setQuery] = useState('');
  const [q, setQ] = useState('');
  const [rep, setRep] = useState<any>(null);
  const [err, setErr] = useState('');
  const [openConv, setOpenConv] = useState<number | null>(null);
  useEffect(() => { const t = window.setTimeout(() => setQ(query.trim()), 400); return () => window.clearTimeout(t); }, [query]);
  useEffect(() => {
    setRep(null); setErr('');
    api.chatsReport(from, to, q).then((r) => { if (r.ok) setRep(r.report); else setErr(r.reason ?? 'Could not load'); }).catch(() => setErr('Could not load'));
  }, [from, to, q]);
  const quick = (days: number) => { setTo(today); setFrom(reportToday(-(days - 1))); };
  const t = rep?.totals;
  const max = Math.max(1, ...(rep?.volume ?? []).map((v: any) => v.inbound));
  return (
    <div className="space-y-4">
      {openConv != null && <ConversationModal id={openConv} canEdit={canEdit} onClose={() => setOpenConv(null)} />}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h2 className="text-xl font-bold text-slate-900">Chats</h2><p className="text-xs text-slate-500 mt-1">{from} → {to} · {reportTzText()}{q ? ` · “${q}”` : ''}</p></div>
        <div className="flex flex-wrap items-center gap-2">
          {[['Today', 1], ['7d', 7], ['30d', 30]].map(([l, d]) => <button key={l as string} onClick={() => quick(d as number)} className="px-3 py-1.5 rounded-lg text-sm bg-white text-slate-700 border border-slate-200 hover:bg-slate-50">{l}</button>)}
          <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm" />
          <span className="text-slate-400 text-sm">to</span>
          <input type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search username / keywords" className="w-56 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm" />
        </div>
      </div>
      {err ? <div className="text-sm text-red-600">{err}</div> : !rep ? <div className="text-slate-500">Loading…</div> : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {[['Total chats', t.chats], ['Settled by AI', `${t.deflectionPct}%`], ['Escalated to human', `${t.escalationPct}%`], ['Risk escalations', t.riskEscalated]].map(([l, v]) => (
              <div key={l as string} className="bg-white border border-line rounded-xl p-4 shadow-card"><div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{l}</div><div className="mt-1 text-2xl font-bold text-slate-900">{v}</div></div>
            ))}
          </div>
          <Card title="Chat volume">
            {rep.volume.length ? (
              <div className="flex items-end gap-1 h-40">
                {rep.volume.map((v: any) => (
                  <div key={v.t} className="flex-1 min-w-0 flex flex-col items-center justify-end gap-0.5" title={`${v.t}: ${v.inbound} inbound · ${v.autoSent} AI replies`}>
                    <div className="w-full rounded-t bg-indigo-400" style={{ height: `${(v.inbound / max) * 100}%` }} />
                    <div className="text-[9px] text-slate-400 truncate w-full text-center">{v.t.slice(5, 10)}{v.t.length > 10 && rep.volume.length > 20 ? '' : v.t.slice(10, 16).replace('T', ' ')}</div>
                  </div>
                ))}
              </div>
            ) : <div className="text-sm text-slate-400">No chats in this range.</div>}
          </Card>
          <Card title={`Chats (${t.chats}${rep.chats.length < t.chats ? `, latest ${rep.chats.length} shown` : ''})`}>
            <div className="divide-y divide-slate-100">
              {rep.chats.map((c: any) => (
                <button key={c.conversationId} onClick={() => setOpenConv(c.conversationId)} className="w-full text-left py-2 flex items-center gap-3 hover:bg-slate-50 px-1">
                  <span className="text-xs text-slate-400 w-16 shrink-0">#{c.conversationId}</span>
                  <span className="text-xs text-slate-500 w-40 shrink-0">{new Date(c.startedAt).toLocaleString()}</span>
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600 shrink-0">{c.brand ?? '—'}</span>
                  {c.username && <span className="text-[11px] font-semibold text-indigo-700 shrink-0">@{c.username}</span>}
                  <span className={`text-[11px] shrink-0 ${c.escalated ? 'text-amber-700' : 'text-emerald-700'}`}>{c.escalated ? 'to human' : 'AI settled'}</span>
                  <span className="text-sm text-slate-700 truncate">{c.lastText ?? ''}</span>
                </button>
              ))}
              {!rep.chats.length && <div className="py-6 text-center text-sm text-slate-400">No chats.</div>}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

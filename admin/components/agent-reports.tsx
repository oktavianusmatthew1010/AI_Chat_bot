'use client';
// Agent / workload reports (owner request 2026-10-02): chat response times,
// hourly agent concurrency, agent activity timeline, total chats heatmap.
// Every table exports to CSV. Times follow the console's report time zone (GMT+8 / GMT+7).
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CopyImageButton } from './copy-image';
import { api } from '../lib/api';
import { openChatLink } from '../lib/chat-link';
import { BrandBadge } from './brand-badge';
import { Card } from './charts';
import { segmentTooltip, segmentColor, segmentLabel, NOT_ACCEPTING_REASONS } from '../lib/activity-segment';
import { reportTimeZone, reportToday, reportTzText, reportOffsetMs, getReportTz } from '../lib/report-tz';

const manilaToday = () => reportToday();
const shift = (d: string, n: number) => new Date(new Date(`${d}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const hourLabel = (h: number) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? 'AM' : 'PM'}`;
export const fmtSec = (s: number | null | undefined) => {
  if (s == null) return '—';
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
};

export function downloadCsv(name: string, rows: Array<Array<string | number | null | undefined>>) {
  const esc = (v: string | number | null | undefined) => { const t = v == null ? '' : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const blob = new Blob(['﻿' + rows.map((r) => r.map(esc).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}

function CsvButton({ onClick }: { onClick: () => void }) {
  return <button onClick={onClick} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">⤓ Export CSV</button>;
}

function RangePicker({ from, to, setFrom, setTo, maxDays = 92 }: { from: string; to: string; setFrom: (v: string) => void; setTo: (v: string) => void; maxDays?: number }) {
  const today = manilaToday();
  const quick = (n: number) => { setTo(today); setFrom(shift(today, -(n - 1))); };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {([['Today', 1], ['7d', 7], ['30d', 30]] as const).filter(([, n]) => n <= maxDays).map(([l, n]) => (
        <button key={l} onClick={() => quick(n)} className={`px-3 py-1.5 rounded-lg text-sm border ${to === today && from === shift(today, -(n - 1)) ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'}`}>{l}</button>
      ))}
      <input type="date" value={from} max={to} min={shift(to, -(maxDays - 1))} onChange={(e) => e.target.value && setFrom(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm" />
      <span className="text-slate-400 text-sm">to</span>
      <input type="date" value={to} min={from} max={today} onChange={(e) => e.target.value && setTo(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm" />
    </div>
  );
}

function Header({ title, sub, children }: { title: string; sub?: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h2 className="text-xl font-bold text-slate-900">{title}</h2>{sub && <p className="text-xs text-slate-500 mt-1">{sub}</p>}</div>
      {children}
    </div>
  );
}

function useReport(kind: Parameters<typeof api.agentReport>[0], p: Parameters<typeof api.agentReport>[1]) {
  const [rep, setRep] = useState<any>(null);
  const [err, setErr] = useState('');
  const key = JSON.stringify(p);
  useEffect(() => {
    setRep(null); setErr('');
    api.agentReport(kind, p).then((r) => (r.ok ? setRep(r.report) : setErr(r.reason ?? 'Could not load'))).catch(() => setErr('Could not load'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, key]);
  return { rep, err };
}

// ─── Chat response times ────────────────────────────────────
const BLUE = '#2563eb'; const YELLOW = '#eab308';

function PairBars({ cur, prev, labels }: { cur: Array<number | null>; prev: Array<number | null>; labels: Array<[string, string]> }) {
  const max = Math.max(1, ...cur.map((v) => v ?? 0), ...prev.map((v) => v ?? 0));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f));
  return (
    <div className="flex gap-2">
      <div className="flex flex-col-reverse justify-between h-48 text-[10px] text-slate-400 pb-0 w-12 text-right shrink-0">{ticks.map((t, i) => <span key={i}>{fmtSec(t)}</span>)}</div>
      <div className="flex-1 min-w-0 overflow-x-auto">
        <div className="relative h-48 flex items-end gap-2 border-b border-slate-200" style={{ minWidth: `${labels.length * 44}px` }}>
          {[0.25, 0.5, 0.75, 1].map((f) => <div key={f} className="absolute left-0 right-0 border-t border-dashed border-slate-100" style={{ bottom: `${f * 100}%` }} />)}
          {labels.map((_, i) => (
            <div key={i} className="relative flex-1 h-full flex items-end justify-center gap-1">
              <div className="w-1/3 max-w-[28px] rounded-t" style={{ height: `${((cur[i] ?? 0) / max) * 100}%`, background: BLUE }} title={`${labels[i]![0]}: ${fmtSec(cur[i])}`} />
              <div className="w-1/3 max-w-[28px] rounded-t" style={{ height: `${((prev[i] ?? 0) / max) * 100}%`, background: YELLOW }} title={`${labels[i]![1]}: ${fmtSec(prev[i])}`} />
            </div>
          ))}
        </div>
        <div className="flex gap-2" style={{ minWidth: `${labels.length * 44}px` }}>
          {labels.map(([a, b], i) => <div key={i} className="flex-1 text-center text-[10px] leading-tight text-slate-500 pt-1">{a}<br /><span className="text-slate-400">{b}</span></div>)}
        </div>
      </div>
    </div>
  );
}

function ResponseCard({ title, info, rep, who, metric }: { title: string; info: string; rep: any; who: 'agent' | 'ai'; metric: 'firstSec' | 'avgSec' }) {
  const s = rep[who];
  const cur: Array<number | null> = s.current.map((d: any) => d[metric]);
  const prev: Array<number | null> = s.previous.map((d: any) => d[metric]);
  const labels: Array<[string, string]> = s.current.map((d: any, i: number) => [dayLabel(d.date), dayLabel(s.previous[i]?.date ?? d.date)]);
  const curT = s.currentTotal[metric]; const prevT = s.previousTotal[metric];
  const exportCsv = () => downloadCsv(`${title.toLowerCase().replace(/\s+/g, '-')}-${who}-${rep.from}_${rep.to}.csv`, [
    ['Date', `${title} (s)`, 'Responses', 'Previous date', `Previous ${title.toLowerCase()} (s)`, 'Previous responses'],
    ...s.current.map((d: any, i: number) => [d.date, d[metric], d.samples, s.previous[i]?.date, s.previous[i]?.[metric], s.previous[i]?.samples]),
    ['Total', curT, s.current.reduce((p: number, d: any) => p + d.samples, 0), 'Total', prevT, s.previous.reduce((p: number, d: any) => p + d.samples, 0)],
  ]);
  const [open, setOpen] = useState(true);
  const delta = curT != null && prevT != null ? curT - prevT : null;
  return (
    <Card title={title} right={<span className="text-[11px] text-slate-400" title={info}>ⓘ {info}</span>}>
      <div className="flex flex-wrap gap-8 mb-4">
        <div><div className="flex items-center gap-1.5 text-xs text-slate-500"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: BLUE }} />{dayLabel(rep.from)} – {dayLabel(rep.to)}</div><div className="text-2xl font-bold text-slate-900 mt-0.5">{fmtSec(curT)}{delta != null && delta !== 0 && <span className={`ml-2 text-xs font-semibold ${delta < 0 ? 'text-emerald-600' : 'text-red-500'}`}>{delta < 0 ? '▼' : '▲'} {fmtSec(Math.abs(delta))}</span>}</div></div>
        <div><div className="flex items-center gap-1.5 text-xs text-slate-500"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: YELLOW }} />{dayLabel(rep.prevFrom)} – {dayLabel(rep.prevTo)}</div><div className="text-2xl font-bold text-slate-900 mt-0.5">{fmtSec(prevT)}</div></div>
      </div>
      <PairBars cur={cur} prev={prev} labels={labels} />
      <div className="mt-4 border-t border-slate-100 pt-3">
        <div className="flex items-center justify-between gap-2">
          <button onClick={() => setOpen(!open)} className="text-sm font-semibold text-slate-700">{open ? '▾' : '▸'} {title} breakdown</button>
          <CsvButton onClick={exportCsv} />
        </div>
        {open && (
          <div className="mt-2 overflow-x-auto">
            <table className="text-xs whitespace-nowrap">
              <thead><tr className="bg-slate-50 text-slate-500">
                <th className="px-3 py-2 text-left font-medium sticky left-0 bg-slate-50">Series</th>
                {s.current.map((d: any, i: number) => <th key={d.date} className="px-3 py-2 font-medium">{dayLabel(d.date)} <span className="text-slate-300">vs</span> {dayLabel(s.previous[i]?.date ?? '')}</th>)}
              </tr></thead>
              <tbody><tr>
                <td className="px-3 py-2 text-slate-600 sticky left-0 bg-white">{title}</td>
                {s.current.map((d: any, i: number) => {
                  const p = s.previous[i]?.[metric]; const c = d[metric]; const dd = c != null && p != null ? c - p : null;
                  return <td key={d.date} className="px-3 py-2 text-center text-slate-800">{fmtSec(c)} <span className="text-slate-300">/</span> {fmtSec(p)}{dd != null && dd !== 0 && <div className={`text-[10px] ${dd < 0 ? 'text-emerald-600' : 'text-red-500'}`}>({dd < 0 ? '−' : '+'}{fmtSec(Math.abs(dd))})</div>}</td>;
                })}
              </tr></tbody>
            </table>
          </div>
        )}
      </div>
    </Card>
  );
}

export function ResponseTimesReport() {
  // Opens on Today, with Chats per hour first: leaders watch FRT errors live (ReqAI TKT-0753).
  const [from, setFrom] = useState(manilaToday());
  const [to, setTo] = useState(manilaToday());
  const [who, setWho] = useState<'agent' | 'ai'>('agent');
  const { rep, err } = useReport('response-times', { from, to });
  return (
    <div className="space-y-4">
      <Header title="Chat response times" sub={`Compared with the previous period of the same length · ${reportTzText()}`}>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
            {(['agent', 'ai'] as const).map((w) => <button key={w} onClick={() => setWho(w)} className={`px-3 py-1 rounded-md text-sm ${who === w ? 'bg-slate-900 text-white' : 'text-slate-600'}`}>{w === 'agent' ? 'Human agents' : 'AI'}</button>)}
          </div>
          <RangePicker from={from} to={to} setFrom={setFrom} setTo={setTo} />
        </div>
      </Header>
      <ChatsPerHour from={from} to={to} />
      {err ? <div className="text-sm text-red-600">{err}</div> : !rep ? <div className="text-slate-500">Loading…</div> : (
        <>
          <ResponseCard rep={rep} who={who} metric="firstSec" title="First response time"
            info={who === 'agent' ? 'Handoff to human → the agent’s first reply' : 'Customer’s first message → first AI reply'} />
          <ResponseCard rep={rep} who={who} metric="avgSec" title="Average response time"
            info={who === 'agent' ? 'Every customer wait during the human part of the chat → agent reply' : 'Every customer wait → AI reply'} />
        </>
      )}
      <SlowChats from={from} to={to} who={who} />
    </div>
  );
}

// Chats per hour (owner 2026-10-26): hour of day 00–23, Philippine time, summed
// over the report's date range — all chats, or only the chats with an FRT
// breach / a missed assignment, to see when they happen. Hover a bar for its
// hour and count. src/admin/agent-reports.ts hourlyChats has the definitions.
const HOUR_FILTERS = [
  { id: 'all', label: 'All chats', note: 'Chats started in each hour' },
  { id: 'frt', label: 'FRT breaches', note: 'Chats whose first agent reply after the handoff was over the FRT target — at the hour of the handoff' },
  { id: 'missed', label: 'Missed chats', note: 'Chats an assigned agent missed — at the hour of the first miss' },
] as const;
const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;
// The hover card for one hour (owner 2026-10-26, modelled on the QA tool's
// card): every count for that hour, with the agents behind the FRT breaches
// and missed chats. Opens beside the bar, on the side with room.
// The chats behind a row of the pinned card (owner 2026-10-27: "can click and
// view the detail chat"): an issue (FRT breaches / Missed chats) or one agent
// under it → the chats, newest first; a chat opens the conversation.
function HourChatList({ h, rep, issue, agent, onBack }: { h: number; rep: any; issue: 'all' | 'frt' | 'missed'; agent: string | null; onBack: () => void }) {
  const [list, setList] = useState<any>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    setList(null); setErr('');
    api.agentReport('hour-chats', { from: rep.from, to: rep.to, filter: issue, hour: String(h), ...(agent ? { agent } : {}) })
      .then((r) => (r.ok ? setList(r.report) : setErr(r.reason ?? 'Could not load the chats.'))).catch(() => setErr('Could not load the chats.'));
  }, [h, rep.from, rep.to, issue, agent]);
  const t = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: reportTimeZone(), day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  return (
    <div className="mt-2">
      <button type="button" onClick={onBack} className="text-[11px] font-semibold text-indigo-600 hover:underline">‹ Back</button>
      <div className="mt-1 font-semibold text-slate-800">{issue === 'frt' ? 'FRT breaches' : issue === 'missed' ? 'Missed chats' : 'All chats'}{agent ? ` · ${agent}` : ''}{list ? ` · ${list.chats.length} chat${list.chats.length === 1 ? '' : 's'}` : ''}</div>
      {err ? <div className="mt-2 text-rose-600">{err}</div> : !list ? <div className="mt-2 text-slate-400">Loading…</div> : !list.chats.length ? <div className="mt-2 text-slate-400">No chats.</div> : (
        <div className="mt-1 divide-y divide-slate-100">
          {list.chats.map((c: any) => (
            <button key={c.conversationId} type="button" onClick={() => openChatLink(c.conversationId)} title="Open the chat"
              className="flex w-full items-center gap-2 py-1.5 text-left hover:bg-slate-50">
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1"><span className="font-semibold text-slate-800">#{c.conversationId}</span> <BrandBadge name={c.brand} /></span>
                <span className="block truncate text-[10px] text-slate-500">{c.customer}{agent ? '' : ` · ${c.agent}`} · {t(c.at)}</span>
              </span>
              {issue === 'frt' && <span className="shrink-0 tabular-nums font-semibold text-amber-600" title={c.noReply ? 'No agent reply — time until the chat closed (or now)' : 'Handoff → first agent reply'}>{c.noReply ? 'no reply' : fmtSec(c.frtSec)}</span>}
              <span className="shrink-0 text-[10px] text-indigo-600">View ›</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

type HourDetail = { all: number; frt: number; missed: number; frtAgents: Array<{ name: string; n: number }>; missedAgents: Array<{ name: string; n: number }> };
type Drill = { issue: 'all' | 'frt' | 'missed'; agent: string | null } | null;
function HourCard({ h, d, filter, rep, pinned, onClose, open, setOpen }: { h: number; d: HourDetail; filter: 'all' | 'frt' | 'missed'; rep: any; pinned?: boolean; onClose?: () => void; open: Drill; setOpen: (v: Drill) => void }) {
  const pct = (n: number) => (d.all ? `${Math.round((n / d.all) * 100)}%` : '—');
  // Pinned only: a row opens its chats; "+ N more agents" expands.
  const [all, setAll] = useState<Record<string, boolean>>({});
  useEffect(() => { setAll({}); }, [h, rep]);
  const click = pinned ? 'cursor-pointer hover:bg-indigo-50' : '';
  const Section = ({ id, label, n, agents, tone }: { id: 'frt' | 'missed'; label: string; n: number; agents: HourDetail['frtAgents']; tone: string }) => (
    <>
      <tr className={`border-t border-slate-100 ${filter === id ? 'bg-slate-50' : ''} ${n ? click : ''}`} title={pinned && n ? 'View these chats' : undefined}
        onClick={pinned && n ? () => setOpen({ issue: id, agent: null }) : undefined}>
        <td className={`py-1.5 pr-2 font-semibold ${n ? 'text-slate-800' : 'text-slate-400'}`}>{label}</td>
        <td className={`py-1.5 pr-2 text-right tabular-nums font-semibold ${n ? tone : 'text-slate-400'} ${pinned && n ? 'underline decoration-dotted' : ''}`}>{n}</td>
        <td className="py-1.5 text-right tabular-nums text-slate-500">{n ? pct(n) : '—'}</td>
      </tr>
      {(all[id] ? agents : agents.slice(0, 6)).map((a) => (
        <tr key={a.name} className={`border-t border-slate-50 ${click}`} title={pinned ? `View ${a.name}'s chats` : undefined}
          onClick={pinned ? () => setOpen({ issue: id, agent: a.name }) : undefined}>
          <td className="py-1 pl-3 pr-2 text-slate-600">↳ {a.name}</td>
          <td className={`py-1 pr-2 text-right tabular-nums ${pinned ? 'text-indigo-700 underline decoration-dotted' : 'text-slate-700'}`}>{a.n}</td>
          <td className="py-1 text-right tabular-nums text-slate-400">{pct(a.n)}</td>
        </tr>
      ))}
      {!all[id] && agents.length > 6 && <tr className={pinned ? 'cursor-pointer' : ''} onClick={pinned ? () => setAll((x) => ({ ...x, [id]: true })) : undefined}><td colSpan={3} className={`pb-1 pl-3 text-[10px] ${pinned ? 'text-indigo-600 hover:underline' : 'text-slate-400'}`}>+ {agents.length - 6} more agent{agents.length - 6 === 1 ? '' : 's'} ({agents.slice(6).reduce((p, a) => p + a.n, 0)})</td></tr>}
    </>
  );
  return (
    <div onClick={(e) => e.stopPropagation()} className={`absolute top-0 z-20 w-72 rounded-xl border bg-white p-3 text-left text-[11px] shadow-xl ${pinned ? 'border-slate-400 max-h-[480px] overflow-y-auto cursor-auto' : 'border-slate-200 pointer-events-none'} ${h >= 12 ? 'right-full mr-2' : 'left-full ml-2'}`}>
      <div className="flex items-baseline justify-between gap-2"><div className="text-base font-bold text-slate-900">{hh(h)}–{hh((h + 1) % 24)}</div>
        <div className="flex items-center gap-2"><span className="text-[10px] text-slate-400">{reportTzText()}</span>
          {pinned && <button type="button" onClick={onClose} title="Close" className="rounded px-1 text-sm leading-none text-slate-400 hover:bg-slate-100 hover:text-slate-700">×</button>}</div></div>
      <div className="text-slate-500">{dayLabel(rep.from)} – {dayLabel(rep.to)} · {rep.days} day{rep.days === 1 ? '' : 's'}</div>
      {open && pinned ? <HourChatList h={h} rep={rep} issue={open.issue} agent={open.agent} onBack={() => setOpen(null)} /> : <>
      {pinned && d.all
        ? <button type="button" onClick={() => setOpen({ issue: 'all', agent: null })} title="View these chats" className="mt-2 block text-left text-sm font-semibold text-indigo-700 underline decoration-dotted hover:text-indigo-900">{d.all.toLocaleString()} total chat{d.all === 1 ? '' : 's'}</button>
        : <div className="mt-2 text-sm font-semibold text-slate-800">{d.all.toLocaleString()} total chat{d.all === 1 ? '' : 's'}</div>}
      <div className="text-slate-500">{d.frt} with an FRT breach · {d.missed} missed</div>
      <table className="mt-2 w-full">
        <thead><tr className="text-[10px] uppercase tracking-wide text-slate-400"><th className="pb-1 text-left font-medium">Issue</th><th className="pb-1 pr-2 text-right font-medium">Chats</th><th className="pb-1 text-right font-medium">Of hour</th></tr></thead>
        <tbody>
          <Section id="frt" label="FRT breaches" n={d.frt} agents={d.frtAgents} tone="text-amber-600" />
          <Section id="missed" label="Missed chats" n={d.missed} agents={d.missedAgents} tone="text-rose-600" />
        </tbody>
      </table>
      <p className="mt-2 text-[10px] font-medium text-slate-500">{pinned ? 'Click the total or a row to see its chats.' : 'Click the bar to keep this open, then click the total or a row to see its chats.'}</p>
      <p className="mt-2 text-[10px] leading-snug text-slate-400">FRT breach: first agent reply after the handoff over {fmtSec(rep.frtTargetSec)}, under the agent whose own turn went over (a missed chat restarts the clock for the next agent, so a miss is charged to the agent who missed it), at the hour of the handoff. Missed: the agent of the first miss, at that hour. Total chats: chats started in the hour.</p>
      </>}
    </div>
  );
}
function ChatsPerHour({ from, to }: { from: string; to: string }) {
  const [filter, setFilter] = useState<'all' | 'frt' | 'missed'>('all');
  const [hover, setHover] = useState<number | null>(null);
  // Click a bar → its card stays open (owner 2026-10-26) until ×, a click
  // outside, or another bar; hovering another bar still previews that hour.
  const [pinned, setPinned] = useState<number | null>(null);
  // React handles clicks at the document too (Next.js), so the card's
  // stopPropagation can't keep a click inside it from reaching this listener —
  // clicks in the chart (card, bars) and in an open chat window are skipped
  // here instead, so the card and its chat list stay open. The event's path,
  // not its target: React has already re-rendered by now, so the clicked
  // button ("7 total chats") may no longer be in the page.
  const chartRef = React.useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pinned == null) return;
    const close = (e?: Event) => {
      const path = (e?.composedPath?.() ?? []) as Element[];
      if (path.some((n) => n === chartRef.current || (n instanceof Element && n.matches('.fixed.inset-0')))) return;
      setPinned(null);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.fixed.inset-0')) setPinned(null); };
    document.addEventListener('click', close); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('click', close); document.removeEventListener('keydown', esc); };
  }, [pinned]);
  useEffect(() => { setPinned(null); }, [filter, from, to]);
  // A row's chat list (owner 2026-10-27) lives here, not in the card, and
  // while it is open other bars don't preview — moving to a chat must not
  // swap the card for another hour.
  const [drill, setDrill] = useState<Drill>(null);
  useEffect(() => { setDrill(null); }, [pinned]);
  const hourCardRef = useRef<HTMLDivElement>(null);
  const shown = drill && pinned != null ? pinned : (hover ?? pinned);
  const { rep, err } = useReport('hourly-chats', { from, to, filter });
  const f = HOUR_FILTERS.find((x) => x.id === filter)!;
  const color = filter === 'all' ? BLUE : filter === 'frt' ? '#f59e0b' : '#ef4444';
  const max = rep ? Math.max(1, ...rep.hours) : 1;
  // Its own layer above the next card: each card's entry animation makes a
  // stacking context, so the hover card was drawn under the Slow chats card.
  return (
    <>
    <div className="relative z-20" ref={hourCardRef}>
    <Card title="Chats per hour" right={
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
          {HOUR_FILTERS.map((x) => <button key={x.id} onClick={() => setFilter(x.id)} className={`px-3 py-1 rounded-md text-xs ${filter === x.id ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-50'}`}>{x.label}</button>)}
        </div>
        {rep && <CopyImageButton target={hourCardRef} caption={`Chats per hour · ${f.label} · ${dayLabel(rep.from)} – ${dayLabel(rep.to)}`} file={`chats-per-hour-${filter}-${from}_${to}`} />}
      </div>
    }>
      {err ? <div className="text-sm text-red-600">{err}</div> : !rep ? <div className="text-slate-500 text-sm">Loading…</div> : (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-8">
            <div><div className="text-xs text-slate-500">{filter === 'all' ? 'Total chats' : f.label}</div><div className="text-2xl font-bold tabular-nums text-slate-900">{rep.total.toLocaleString()}</div></div>
            <div><div className="text-xs text-slate-500">Average per hour</div><div className="text-2xl font-bold tabular-nums text-slate-900">{rep.avgPerHour}</div></div>
            <div><div className="text-xs text-slate-500">Busiest hour</div><div className="text-2xl font-bold tabular-nums text-slate-900">{rep.busiestHour == null ? '—' : `${hh(rep.busiestHour)}–${hh((rep.busiestHour + 1) % 24)}`}</div></div>
          </div>
          <div className="relative" ref={chartRef}>
            <div className="relative h-56 flex items-end gap-1 border-b border-slate-200" onMouseLeave={() => setHover(null)}>
              {[0.25, 0.5, 0.75, 1].map((p) => <div key={p} className="absolute left-0 right-0 border-t border-dashed border-slate-100" style={{ bottom: `${p * 100}%` }} />)}
              {rep.hours.map((n: number, h: number) => (
                <div key={h} className="relative flex-1 h-full flex items-end cursor-pointer" onMouseEnter={() => setHover(h)}
                  onClick={(e) => { e.stopPropagation(); setPinned((p) => (p === h ? null : h)); setHover(null); }}>
                  <div className={`w-full rounded-t transition-opacity ${pinned === h ? 'ring-2 ring-slate-900 ring-offset-1' : ''}`} style={{ height: `${(n / max) * 100}%`, minHeight: n ? 2 : 0, background: color, opacity: shown == null || shown === h ? 1 : 0.45 }} />
                  {shown === h && rep.detail && <HourCard h={h} d={rep.detail[h]} filter={filter} rep={rep} pinned={pinned === h && (drill != null || hover == null || hover === h)} onClose={() => setPinned(null)} open={pinned === h ? drill : null} setOpen={setDrill} />}
                </div>
              ))}
            </div>
            <div className="flex gap-1 pt-1">{rep.hours.map((_: number, h: number) => <div key={h} className="flex-1 text-center text-[10px] text-slate-500">{String(h).padStart(2, '0')}</div>)}</div>
            <div className="text-center text-[11px] text-slate-400 mt-1">{`Hour of day (${reportTzText()})`}</div>
          </div>
          <p className="text-[11px] text-slate-500">{f.note}{filter === 'frt' ? ` (target ${fmtSec(rep.frtTargetSec)})` : ''}. {dayLabel(rep.from)} – {dayLabel(rep.to)} · {rep.days} day{rep.days === 1 ? '' : 's'}; average per hour = total ÷ {rep.days * 24} hours. Test chats are left out.</p>
        </div>
      )}
    </Card>
    </div>
    {/* FRT breaches / Missed chats by CS (ReqAI TKT-0481, 2026-10-30): the same
        per-hour agent counts as the chart's hover card, summed over the period,
        so a table always agrees with the chart. */}
    {rep?.detail && (
      <div className="grid gap-4 lg:grid-cols-2 mt-4">
        <AgentIssueTable kind="frt" detail={rep.detail} rep={rep} from={from} to={to} />
        <AgentIssueTable kind="missed" detail={rep.detail} rep={rep} from={from} to={to} />
      </div>
    )}
    </>
  );
}

// One "by CS" table under Chats per hour (ReqAI TKT-0481): rank, agent, count
// with a bar, total; most or least first; its own Copy Image.
function AgentIssueTable({ kind, detail, rep, from, to }: { kind: 'frt' | 'missed'; detail: any[]; rep: any; from: string; to: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [order, setOrder] = useState<'most' | 'least'>('most');
  // A count opens its chats (TKT-0481 follow-up 2026-11-03); undefined = closed, null = every agent.
  const [chatsOf, setChatsOf] = useState<string | null | undefined>(undefined);
  useEffect(() => { setChatsOf(undefined); }, [from, to]);
  const totals = new Map<string, number>();
  for (const d of detail) for (const a of (kind === 'frt' ? d.frtAgents : d.missedAgents) ?? []) totals.set(a.name, (totals.get(a.name) ?? 0) + a.n);
  const rows = [...totals.entries()].map(([name, n]) => ({ name, n }))
    .sort((a, b) => (order === 'most' ? b.n - a.n : a.n - b.n) || a.name.localeCompare(b.name));
  const total = rows.reduce((s, r) => s + r.n, 0);
  const max = Math.max(1, ...rows.map((r) => r.n));
  const frt = kind === 'frt';
  const title = frt ? 'FRT breaches by CS' : 'Missed chats by CS';
  const accent = frt ? { num: 'text-orange-600', bar: '#fdba74', track: '#fff7ed', rank: 'bg-orange-50 text-orange-700' } : { num: 'text-rose-600', bar: '#fda4af', track: '#fff1f2', rank: 'bg-rose-50 text-rose-700' };
  return (
    <div ref={ref}>
      <Card title={title} right={<CopyImageButton target={ref} caption={`${title} · ${dayLabel(rep.from)} – ${dayLabel(rep.to)}`} file={`${frt ? 'frt-breaches' : 'missed-chats'}-by-cs-${from}_${to}`} />}>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <div className="text-xs text-slate-500">{frt ? `First response over ${fmtSec(rep.frtTargetSec)}` : 'Chats missed during agent handoff'}</div>
            <div className="mt-1 text-slate-900"><span className="text-2xl font-bold tabular-nums">{total.toLocaleString()}</span> <span className="text-sm text-slate-500">{frt ? 'breaches' : 'missed chats'}</span></div>
          </div>
          <select data-no-capture="1" value={order} onChange={(e) => setOrder(e.target.value as 'most' | 'least')} className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700">
            <option value="most">Most first ↓</option><option value="least">Least first ↑</option>
          </select>
        </div>
        {!rows.length ? <div className="py-6 text-center text-sm text-slate-400">{frt ? 'No FRT breaches' : 'No missed chats'} in this period.</div> : (
          <table className="mt-3 w-full text-sm">
            <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-400"><th className="py-1.5 pr-3 w-14">Rank</th><th className="py-1.5 pr-3">CS agent</th><th className="py-1.5 text-right" colSpan={2}>{frt ? 'FRT breaches' : 'Missed chats'}</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r, i) => (
                <tr key={r.name}>
                  <td className="py-1.5 pr-3"><span className={`inline-block min-w-[2rem] rounded-md px-2 py-0.5 text-center text-xs font-semibold ${accent.rank}`}>{order === 'most' ? i + 1 : rows.length - i}</span></td>
                  <td className="py-1.5 pr-3 text-slate-800">{r.name}</td>
                  <td className="py-1.5 pr-3 text-right"><button type="button" onClick={() => setChatsOf(r.name)} title={`View ${r.name}'s chats`} className={`font-semibold tabular-nums underline decoration-dotted underline-offset-2 hover:opacity-70 ${accent.num}`}>{r.n}</button></td>
                  <td className="py-1.5 w-[40%]"><div className="h-2.5 rounded" style={{ background: accent.track }}><div className="h-2.5 rounded" style={{ width: `${(r.n / max) * 100}%`, background: accent.bar }} /></div></td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className="border-t border-slate-200 font-semibold text-slate-900"><td className="py-2 pr-3" colSpan={2}>Total</td><td className="py-2 pr-3 text-right"><button type="button" onClick={() => setChatsOf(null)} title="View all these chats" className="tabular-nums underline decoration-dotted underline-offset-2 hover:opacity-70">{total}</button></td><td /></tr></tfoot>
          </table>
        )}
        {rows.length > 0 && <p data-no-capture="1" className="mt-2 text-[11px] text-slate-400">Click a number to see its chats.</p>}
      </Card>
      {chatsOf !== undefined && <IssueChatsPopup kind={kind} agent={chatsOf} rep={rep} onClose={() => setChatsOf(undefined)} />}
    </div>
  );
}

// The chats behind a "by CS" count, over the whole period (same rows as the
// table — hour-chats with no hour). Portalled: the Card's entry animation would
// trap a fixed overlay. z-40, under the chat window (z-50), so a chat opened
// from it shows on top and closing the chat comes back to the list.
function IssueChatsPopup({ kind, agent, rep, onClose }: { kind: 'frt' | 'missed'; agent: string | null; rep: any; onClose: () => void }) {
  const [list, setList] = useState<any>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    setList(null); setErr('');
    api.agentReport('hour-chats', { from: rep.from, to: rep.to, filter: kind, ...(agent ? { agent } : {}) })
      .then((r) => (r.ok ? setList(r.report) : setErr(r.reason ?? 'Could not load the chats.'))).catch(() => setErr('Could not load the chats.'));
  }, [kind, agent, rep.from, rep.to]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.fixed.inset-0.z-50')) onClose(); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  const frt = kind === 'frt';
  const t = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: reportTimeZone(), day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  return createPortal(
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-xl bg-white shadow-2xl" role="dialog" aria-label={frt ? 'FRT breach chats' : 'Missed chats'}>
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3">
          <div>
            <div className="text-sm font-semibold text-slate-900">{frt ? 'FRT breaches' : 'Missed chats'} · {agent ?? 'all CS'}</div>
            <div className="text-[11px] text-slate-400">{list ? `${list.chats.length} chat${list.chats.length === 1 ? '' : 's'} · ` : ''}{dayLabel(rep.from)} – {dayLabel(rep.to)} ({getReportTz()}) · click a chat to open it</div>
          </div>
          <button type="button" onClick={onClose} title="Close" className="text-lg leading-none text-slate-400 hover:text-slate-700">✕</button>
        </div>
        <div className="overflow-y-auto">
          {err ? <div className="px-5 py-6 text-sm text-rose-600">{err}</div> : !list ? <div className="px-5 py-6 text-sm text-slate-400">Loading…</div> : !list.chats.length ? <div className="px-5 py-6 text-sm text-slate-400">No chats.</div> : (
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-white"><tr className="border-b border-slate-200 text-left text-xs text-slate-400">
                <th className="px-5 py-2 font-medium">Chat</th><th className="py-2 pr-3 font-medium">Member</th>{!agent && <th className="py-2 pr-3 font-medium">CS agent</th>}
                <th className="py-2 pr-3 font-medium">{frt ? 'Handoff' : 'Missed at'}</th>{frt && <th className="py-2 pr-5 text-right font-medium">First reply</th>}
              </tr></thead>
              <tbody>
                {list.chats.map((c: any) => (
                  <tr key={`${c.conversationId}-${c.at}`} onClick={() => openChatLink(c.conversationId)} className="cursor-pointer border-b border-slate-100 hover:bg-indigo-50/50" title="Open the chat">
                    <td className="whitespace-nowrap px-5 py-2"><span className="font-semibold text-slate-800">#{c.conversationId}</span> <BrandBadge name={c.brand} /></td>
                    <td className="py-2 pr-3 text-slate-700">{c.customer}</td>
                    {!agent && <td className="py-2 pr-3 text-slate-700">{c.agent}</td>}
                    <td className="whitespace-nowrap py-2 pr-3 text-xs tabular-nums text-slate-500">{t(c.at)}</td>
                    {frt && <td className="py-2 pr-5 text-right tabular-nums font-semibold text-amber-600" title={c.noReply ? 'No agent reply — time until the chat closed (or now)' : 'Handoff → first agent reply'}>{c.noReply ? 'no reply' : fmtSec(c.frtSec)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

// Chats with a response over N seconds (owner 2026-10-23: "show the chats
// where chats exceed 10 secs"). Same responses as the cards above.
function SlowChats({ from, to, who }: { from: string; to: string; who: 'agent' | 'ai' }) {
  const [over, setOver] = useState(10);
  const [overInput, setOverInput] = useState('10');
  const { rep, err } = useReport('slow-chats', { from, to, who, over: String(over) });
  const t = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: reportTimeZone(), day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const exportCsv = () => downloadCsv(`slow-responses-${who}-${from}_${to}.csv`, [
    ['Chat', 'Brand', 'Member', ...(who === 'agent' ? ['Agent'] : []), 'First response (s)', 'Slowest response (s)', `Replies over ${over}s`, 'Replies', `Last slow reply (${getReportTz()})`],
    ...rep.chats.map((c: any) => [`#${c.conversationId}`, c.brand ?? '', c.customer, ...(who === 'agent' ? [c.agentName ?? ''] : []), c.firstSec ?? '', c.maxSec, c.slowReplies, c.replies, t(c.lastSlowAt)]),
  ]);
  return (
    <Card title={`Chats with a ${who === 'agent' ? 'human agent' : 'AI'} response over ${over} s${rep ? ` (${rep.total})` : ''}`} right={
      <div className="flex items-center gap-2">
        <label className="flex items-center gap-1 text-xs text-slate-500">Over
          <input value={overInput} onChange={(e) => setOverInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
            onBlur={() => setOver(Math.max(1, Number(overInput) || 10))} onKeyDown={(e) => { if (e.key === 'Enter') setOver(Math.max(1, Number(overInput) || 10)); }}
            className="w-14 rounded-md border border-slate-300 px-1.5 py-0.5 text-xs text-slate-800" /> s</label>
        {rep && rep.chats.length > 0 && <CsvButton onClick={exportCsv} />}
      </div>
    }>
      {err ? <div className="text-sm text-red-600">{err}</div> : !rep ? <div className="text-slate-500 text-sm">Loading…</div> : !rep.chats.length ? <div className="py-6 text-center text-sm text-slate-400">No chat had a response over {over} s in this period.</div> : (
        <div className="overflow-x-auto max-h-[560px] overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-white"><tr className="text-left text-[11px] uppercase tracking-wide text-slate-400">
              <th className="py-1.5 pr-3">Chat</th><th className="py-1.5 pr-3">Member</th>{who === 'agent' && <th className="py-1.5 pr-3">Agent</th>}
              <th className="py-1.5 pr-3 text-right" title={who === 'agent' ? 'Handoff → the agent’s first reply' : 'First message → first AI reply'}>First response</th>
              <th className="py-1.5 pr-3 text-right">Slowest response</th><th className="py-1.5 pr-3 text-right">Replies over {over} s</th><th className="py-1.5">Last slow reply</th>
            </tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rep.chats.map((c: any) => (
                <tr key={c.conversationId} onClick={() => openChatLink(c.conversationId)} className="cursor-pointer hover:bg-slate-50" title="Open the chat">
                  <td className="py-1.5 pr-3 whitespace-nowrap"><span className="font-semibold text-slate-800">#{c.conversationId}</span> <BrandBadge name={c.brand} /></td>
                  <td className="py-1.5 pr-3 text-slate-700">{c.customer}</td>
                  {who === 'agent' && <td className="py-1.5 pr-3 text-slate-700">{c.agentName ?? '—'}</td>}
                  <td className={`py-1.5 pr-3 text-right tabular-nums ${c.firstSec != null && c.firstSec > over ? 'font-semibold text-rose-600' : 'text-slate-600'}`}>{c.firstSec != null ? fmtSec(c.firstSec) : '—'}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums font-semibold text-rose-600">{fmtSec(c.maxSec)}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums text-slate-700">{c.slowReplies} of {c.replies}</td>
                  <td className="py-1.5 whitespace-nowrap text-xs text-slate-500">{t(c.lastSlowAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rep.total > rep.chats.length && <div className="mt-2 text-[11px] text-slate-400">Showing the slowest {rep.chats.length} of {rep.total} chats.</div>}
        </div>
      )}
    </Card>
  );
}

// ─── Hourly agent concurrency ───────────────────────────────
function utilColor(v: number, cap: number) {
  if (v <= 0) return { bg: '#f8fafc', fg: '#cbd5e1' };
  const r = v / cap;
  if (r >= 1) return { bg: '#dc2626', fg: '#fff' };
  if (r >= 0.75) return { bg: '#f59e0b', fg: '#fff' };
  if (r >= 0.4) return { bg: '#34d399', fg: '#064e3b' };
  return { bg: '#bfdbfe', fg: '#1e3a8a' };
}

export function ConcurrencyReport() {
  const [from, setFrom] = useState(manilaToday());
  const [to, setTo] = useState(manilaToday());
  const [hideIdle, setHideIdle] = useState(true);
  const { rep, err } = useReport('concurrency', { from, to });
  const multi = from !== to;
  // For a range, fold to hour-of-day: the max across the days.
  const fold = (hours: Array<{ t: string; max: number }>) => {
    if (!multi) return hours.map((h) => h.max);
    const out = new Array<number>(24).fill(0);
    hours.forEach((h) => { const hr = Number(h.t.slice(11, 13)); out[hr] = Math.max(out[hr]!, h.max); });
    return out;
  };
  const exportCsv = () => downloadCsv(`agent-concurrency-${rep.from}_${rep.to}.csv`, [
    ['Agent', 'Configured limit', `Hour (${getReportTz()})`, 'Max concurrent chats', 'Utilization %', 'At limit'],
    ...rep.agents.flatMap((a: any) => a.hours.filter((h: any) => !hideIdle || h.max > 0).map((h: any) => [a.name, a.cap, h.t, h.max, Math.round((h.max / a.cap) * 100), h.max >= a.cap ? 'yes' : 'no'])),
    [],
    ['TEAM', '', `Hour (${getReportTz()})`, 'Max concurrent chats (all agents)', 'Agents holding chats', 'Their combined limit'],
    ...rep.team.map((t: any) => ['TEAM', '', t.t, t.maxChats, t.agentsWithChats, t.capacity]),
  ]);
  const agents = rep ? rep.agents.filter((a: any) => !hideIdle || a.activeHours > 0) : [];
  const teamRow: number[] = rep ? (multi ? fold(rep.team.map((t: any) => ({ t: t.t, max: t.maxChats }))) : rep.team.map((t: any) => t.maxChats)) : [];
  return (
    <div className="space-y-4">
      <Header title="Hourly agent concurrency" sub={`Max chats each agent held at the same time, per hour, vs their configured limit · ${reportTzText()}`}>
        <RangePicker from={from} to={to} setFrom={setFrom} setTo={setTo} maxDays={31} />
      </Header>
      {err ? <div className="text-sm text-red-600">{err}</div> : !rep ? <div className="text-slate-500">Loading…</div> : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {[
              ['Agents with chats', rep.agents.filter((a: any) => a.activeHours > 0).length],
              ['Team peak (chats at once)', Math.max(0, ...rep.team.map((t: any) => t.maxChats))],
              ['Agent-hours at limit', rep.agents.reduce((p: number, a: any) => p + a.hoursAtCap, 0)],
              ['Busiest hour', (() => { const m = Math.max(0, ...teamRow); if (!m) return '—'; const i = teamRow.indexOf(m); return multi ? hourLabel(i) : `${rep.hourKeys[i].slice(5, 10)} ${hourLabel(Number(rep.hourKeys[i].slice(11, 13)))}`; })()],
            ].map(([l, v]) => <div key={l as string} className="bg-white border border-slate-200 rounded-xl p-4"><div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{l}</div><div className="mt-1 text-2xl font-bold text-slate-900">{v}</div></div>)}
          </div>
          <Card title={multi ? 'Peak concurrency by hour of day (max across the selected days)' : 'Peak concurrency by hour'} right={
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1.5 text-xs text-slate-500"><input type="checkbox" checked={hideIdle} onChange={(e) => setHideIdle(e.target.checked)} /> Hide agents with no chats</label>
              <CsvButton onClick={exportCsv} />
            </div>
          }>
            <div className="overflow-x-auto">
              <table className="text-xs border-separate" style={{ borderSpacing: 2 }}>
                <thead><tr>
                  <th className="sticky left-0 bg-white text-left font-medium text-slate-400 pr-3 min-w-[150px]">Agent · limit</th>
                  {(multi ? Array.from({ length: 24 }, (_, h) => h) : rep.hourKeys.map((k: string) => Number(k.slice(11, 13)))).map((h: number, i: number) => <th key={i} className="font-medium text-slate-400 w-9 text-center">{h % 3 === 0 ? hourLabel(h).replace(' ', '') : ''}</th>)}
                  <th className="font-medium text-slate-400 pl-3 text-left">Peak</th><th className="font-medium text-slate-400 text-left">At limit</th><th className="font-medium text-slate-400 text-left">Avg util.</th>
                </tr></thead>
                <tbody>
                  {agents.map((a: any) => {
                    const vals = fold(a.hours);
                    return (
                      <tr key={a.agentId}>
                        <td className="sticky left-0 bg-white pr-3 py-0.5"><span className="font-semibold text-slate-800">{a.name}</span> <span className="text-slate-400">· {a.cap}</span></td>
                        {vals.map((v, i) => { const c = utilColor(v, a.cap); return <td key={i} className="h-7 w-9 rounded text-center font-semibold" style={{ background: c.bg, color: c.fg }} title={`${a.name} · ${multi ? hourLabel(i) : rep.hourKeys[i]}: ${v} / ${a.cap}`}>{v || ''}</td>; })}
                        <td className="pl-3 font-semibold text-slate-800">{a.peak}/{a.cap}</td>
                        <td className={a.hoursAtCap ? 'text-red-600 font-semibold' : 'text-slate-500'}>{a.hoursAtCap}h</td>
                        <td className="text-slate-600">{a.utilizationPct}%</td>
                      </tr>
                    );
                  })}
                  <tr>
                    <td className="sticky left-0 bg-white pr-3 pt-2 font-semibold text-slate-500">Team total</td>
                    {teamRow.map((v, i) => <td key={i} className="pt-2 text-center font-semibold text-slate-700">{v || ''}</td>)}
                    <td colSpan={3} />
                  </tr>
                  {!agents.length && <tr><td colSpan={30} className="py-8 text-center text-slate-400">No agent held a chat in this period.</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
              {[['#bfdbfe', '< 40% of limit'], ['#34d399', '40–74%'], ['#f59e0b', '75–99%'], ['#dc2626', 'At limit']].map(([c, l]) => <span key={l} className="flex items-center gap-1"><span className="h-3 w-3 rounded" style={{ background: c }} />{l}</span>)}
              {rep.backfilledBefore && <span className="text-slate-400">· Tracking is exact from {new Date(rep.backfilledBefore).toLocaleDateString()}; earlier hours are estimated from agent replies.</span>}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

// ─── Agent activity ─────────────────────────────────────────

export function AgentActivityReport() {
  const [date, setDate] = useState(manilaToday());
  const [hideInactive, setHideInactive] = useState(true);
  // Hovered segment → LiveChat-style card: time range + status and duration (TKT-0582).
  // Portaled + fixed at the segment so neither the scroll container (top row) nor a transformed ancestor moves or clips it.
  const [hover, setHover] = useState<{ agentId: number; i: number; x: number; y: number } | null>(null);
  useEffect(() => {
    if (!hover) return;
    const clear = () => setHover(null);
    window.addEventListener('scroll', clear, true);
    return () => window.removeEventListener('scroll', clear, true);
  }, [hover]);
  const { rep, err } = useReport('activity', { date });
  const dayStart = new Date(`${date}T00:00:00+08:00`).getTime();
  const pct = (iso: string) => ((new Date(iso).getTime() - dayStart) / 86_400_000) * 100;
  const agents = rep ? rep.agents.filter((a: any) => !hideInactive || a.totals.accepting + a.totals.not_accepting > 0) : [];
  const exportCsv = () => downloadCsv(`agent-activity-${date}.csv`, [
    ['Agent', 'Login', 'Accepting chats (s)', 'Not accepting chats (s)', ...NOT_ACCEPTING_REASONS.map((r) => `${r.label} (s)`), 'Logged out (s)', 'Accepting', 'Not accepting', ...NOT_ACCEPTING_REASONS.map((r) => r.label), 'Logged out'],
    ...rep.agents.map((a: any) => [a.name, a.login, a.totals.accepting, a.totals.not_accepting, ...NOT_ACCEPTING_REASONS.map((r) => a.notAcceptingByReason?.[r.key] ?? 0), a.totals.off_duty, fmtSec(a.totals.accepting), fmtSec(a.totals.not_accepting), ...NOT_ACCEPTING_REASONS.map((r) => fmtSec(a.notAcceptingByReason?.[r.key] ?? 0)), fmtSec(a.totals.off_duty)]),
    [],
    ['Agent', 'Status', `From (${getReportTz()})`, `To (${getReportTz()})`, 'Duration (s)'],
    ...rep.agents.flatMap((a: any) => a.segments.map((s: any) => [a.name, s.status === 'off_duty' ? 'logged out' : segmentLabel(s).toLowerCase(), new Date(new Date(s.start).getTime() + reportOffsetMs()).toISOString().slice(0, 19).replace('T', ' '), new Date(new Date(s.end).getTime() + reportOffsetMs()).toISOString().slice(0, 19).replace('T', ' '), Math.round((new Date(s.end).getTime() - new Date(s.start).getTime()) / 1000)])),
  ]);
  const logStart = rep?.logStartedAt ? new Date(rep.logStartedAt) : null;
  return (
    <div className="space-y-4">
      <Header title="Agent activity" sub={`Accepting chats, not accepting, and logged out — per agent, ${reportTzText()}`}>
        <div className="flex items-center gap-2">
          <button onClick={() => setDate(shift(date, -1))} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm">‹</button>
          <input type="date" value={date} max={manilaToday()} onChange={(e) => e.target.value && setDate(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm" />
          <button onClick={() => date < manilaToday() && setDate(shift(date, 1))} disabled={date >= manilaToday()} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm disabled:opacity-40">›</button>
          <button onClick={() => setDate(manilaToday())} className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm">Today</button>
        </div>
      </Header>
      {err ? <div className="text-sm text-red-600">{err}</div> : !rep ? <div className="text-slate-500">Loading…</div> : (
        <Card title="Agent activity" right={<CsvButton onClick={exportCsv} />}>
          {hover && (() => {
            const s = agents.find((a: any) => a.agentId === hover.agentId)?.segments[hover.i];
            if (!s) return null;
            const t = segmentTooltip(s);
            return createPortal(
              <div className="pointer-events-none fixed z-50 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 py-2 text-center shadow-lg" style={{ left: hover.x, top: hover.y - 8 }}>
                <div className="text-[11px] text-slate-500">{t.range}</div>
                <div className="mt-0.5 text-sm text-slate-700">{t.label}: <b className="text-slate-900">{t.duration}</b></div>
              </div>,
              document.body,
            );
          })()}
          <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-2 mb-1" onMouseEnter={() => setHover(null)}>
            <label className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400"><input type="checkbox" checked={hideInactive} onChange={(e) => setHideInactive(e.target.checked)} /> Hide inactive agents</label>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
              <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: '#16a34a' }} />Accepting</span>
              {NOT_ACCEPTING_REASONS.map((r) => <span key={r.key} className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: r.color }} />{r.label}</span>)}
              <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: '#e2e8f0' }} />Logged out</span>
            </div>
            {logStart && logStart.getTime() > dayStart && logStart.getTime() < dayStart + 86_400_000 && <span className="text-[11px] text-slate-400">Status tracking started {logStart.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} — earlier is blank.</span>}
          </div>
          <div className="overflow-x-auto">
            <div className="min-w-[720px]">
              <div className="flex">
                <div className="w-48 shrink-0" />
                <div className="relative flex-1 h-5 text-[10px] font-semibold text-slate-500">
                  {[0, 4, 8, 12, 16, 20, 24].map((h) => <span key={h} className="absolute -translate-x-1/2" style={{ left: `${(h / 24) * 100}%` }}>{hourLabel(h % 24)}</span>)}
                </div>
              </div>
              {agents.map((a: any) => (
                <div key={a.agentId} className="flex items-center border-b border-slate-100 py-2.5">
                  <div className="w-48 shrink-0 flex items-center gap-2 pr-2 min-w-0">
                    {a.avatarUrl ? <img src={a.avatarUrl} alt="" className="h-8 w-8 rounded-full object-cover" /> : <span className="h-8 w-8 rounded-full bg-indigo-100 text-indigo-700 grid place-items-center text-xs font-bold">{a.name.slice(0, 1).toUpperCase()}</span>}
                    <div className="min-w-0"><div className="text-sm font-medium text-slate-800 truncate">{a.name}</div><div className="text-[11px] text-slate-400 truncate">{a.login ?? 'no login linked'}</div></div>
                  </div>
                  <div className="flex-1">
                    <div className="relative h-2.5 rounded bg-slate-100" onMouseLeave={() => setHover(null)}>
                      {Array.from({ length: 25 }, (_, h) => <span key={h} className="absolute -top-1.5 h-1.5 w-px bg-slate-300" style={{ left: `${(h / 24) * 100}%` }} />)}
                      {a.segments.map((s: any, i: number) => {
                        const left = pct(s.start); const width = Math.max(0.15, pct(s.end) - pct(s.start));
                        const on = hover != null && hover.agentId === a.agentId && hover.i === i;
                        return (
                          // The hit area is taller than the 10px bar so short segments are easy to hover.
                          <div key={i} className="absolute -top-1.5 -bottom-1.5 cursor-default" style={{ left: `${left}%`, width: `${width}%`, minWidth: 4 }} onMouseEnter={(e) => { const r = e.currentTarget.getBoundingClientRect(); setHover({ agentId: a.agentId, i, x: Math.min(window.innerWidth - 110, Math.max(110, r.left + r.width / 2)), y: r.top }); }}>
                            <div className={`absolute inset-x-0 top-1.5 bottom-1.5 ${on ? 'ring-2 ring-slate-700/30' : ''}`} style={{ background: segmentColor(s) }} />
                          </div>
                        );
                      })}
                    </div>
                    <div className="mt-1.5 flex flex-wrap justify-center gap-x-4 text-[11px] text-slate-500">
                      <span><span className="text-green-600">●</span> Accepting chats: <b className="text-slate-700">{a.totals.accepting ? fmtSec(a.totals.accepting) : '-'}</b></span>
                      <span><span className="text-red-600">●</span> Not accepting chats: <b className="text-slate-700">{a.totals.not_accepting ? fmtSec(a.totals.not_accepting) : '-'}</b>
                        {NOT_ACCEPTING_REASONS.some((r) => r.key !== 'other' && (a.notAcceptingByReason?.[r.key] ?? 0) > 0) && <span className="text-slate-400"> (
                          {NOT_ACCEPTING_REASONS.filter((r) => (a.notAcceptingByReason?.[r.key] ?? 0) > 0).map((r, j) => (
                            <span key={r.key}>{j > 0 && ' · '}<span style={{ color: r.color }}>●</span> {r.label} <b className="text-slate-600">{fmtSec(a.notAcceptingByReason[r.key])}</b></span>
                          ))})</span>}
                      </span>
                      <span><span className="text-slate-300">●</span> Logged out: <b className="text-slate-700">{a.totals.off_duty ? fmtSec(a.totals.off_duty) : '-'}</b></span>
                    </div>
                  </div>
                </div>
              ))}
              {!agents.length && <div className="py-8 text-center text-sm text-slate-400">No agent was accepting or not-accepting chats on this day.</div>}
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}

// ─── Total chats heatmap ────────────────────────────────────
function heatColor(v: number, max: number) {
  if (!v) return '#f1f5f9';
  const f = Math.min(1, v / Math.max(1, max));
  // light blue → deep blue
  const l = 88 - f * 40;
  return `hsl(217 91% ${l}%)`;
}

export function ChatsHeatmapReport() {
  const [from, setFrom] = useState(shift(manilaToday(), -6));
  const [to, setTo] = useState(manilaToday());
  const { rep, err } = useReport('heatmap', { from, to });
  const exportCsv = () => downloadCsv(`chats-heatmap-${rep.from}_${rep.to}.csv`, [
    [`Hour (${getReportTz()})`, ...rep.days, 'Average', 'Peak / non-peak'],
    ...Array.from({ length: 24 }, (_, h) => [hourLabel(h), ...rep.days.map((_: string, i: number) => rep.cells[i][h]), rep.hourAvg[h], rep.peakHours.includes(h) ? 'PEAK' : rep.quietHours.includes(h) ? 'non-peak' : '']),
    ['Total', ...rep.days.map((_: string, i: number) => rep.cells[i].reduce((p: number, q: number) => p + q, 0)), '', ''],
  ]);
  return (
    <div className="space-y-4">
      <Header title="Total chats heatmap" sub={`New chats per hour — darker is busier · ${reportTzText()}`}>
        <RangePicker from={from} to={to} setFrom={setFrom} setTo={setTo} maxDays={31} />
      </Header>
      {err ? <div className="text-sm text-red-600">{err}</div> : !rep ? <div className="text-slate-500">Loading…</div> : (
        <>
          <div className="grid md:grid-cols-2 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-red-500">Peak hours</div>
              <div className="mt-2 flex flex-wrap gap-1.5">{rep.peakHours.map((h: number) => <span key={h} className="rounded-md bg-red-50 px-2 py-1 text-xs font-semibold text-red-700">{hourLabel(h)} · avg {rep.hourAvg[h]}</span>)}</div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-600">Non-peak hours</div>
              <div className="mt-2 flex flex-wrap gap-1.5">{rep.quietHours.map((h: number) => <span key={h} className="rounded-md bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-700">{hourLabel(h)} · avg {rep.hourAvg[h]}</span>)}</div>
            </div>
          </div>
          <Card title="Total chats heatmap" right={<CsvButton onClick={exportCsv} />}>
            <div className="overflow-x-auto">
              <table className="w-full border-separate text-[11px]" style={{ borderSpacing: 3, minWidth: `${120 + rep.days.length * 56}px` }}>
                <thead><tr>
                  <th className="w-20" />
                  {rep.days.map((d: string) => <th key={d} className="font-medium text-slate-500 pb-1">{dayLabel(d)}</th>)}
                  <th className="font-medium text-slate-500 pb-1 w-14">Avg</th>
                </tr></thead>
                <tbody>
                  {Array.from({ length: 24 }, (_, h) => {
                    const peak = rep.peakHours.includes(h); const quiet = rep.quietHours.includes(h);
                    return (
                      <tr key={h}>
                        <td className={`pr-2 text-right whitespace-nowrap ${peak ? 'font-bold text-red-600' : quiet ? 'text-emerald-600' : 'text-slate-500'}`}>{hourLabel(h)}{peak ? ' ▲' : ''}</td>
                        {rep.days.map((d: string, i: number) => { const v = rep.cells[i][h]; return <td key={d} className="h-5 rounded-sm" style={{ background: heatColor(v, rep.max) }} title={`${dayLabel(d)} ${hourLabel(h)} — Chats: ${v}`} />; })}
                        <td className="text-center font-semibold text-slate-600">{rep.hourAvg[h]}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="mt-3 flex items-center justify-end gap-2 text-[10px] text-slate-500">
              <span>1</span>
              <div className="h-2.5 w-40 rounded" style={{ background: `linear-gradient(to right, ${heatColor(1, 100)}, ${heatColor(100, 100)})` }} />
              <span>{rep.max}</span>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

// ─── Agent performance (Reports → Agents) ───────────────────
type PerfRow = { key: string; agentId: number | null; name: string; login: string | null; cap: number | null; chatsHandled: number; chatsAssigned: number; messages: number; firstResponseSec: number | null; firstResponseN: number; avgResponseSec: number | null; responseN: number; frtSec: number | null; frtN: number; frtOver: number; missed: number; csatAvg: number | null; csatN: number; acceptingSec: number; notAcceptingSec: number; personalBreakSec?: number; scheduledBreakSec?: number; meetingSec?: number; otherNotAcceptingSec?: number; offDutySec?: number; peakConcurrent: number | null };
const PERF_COLS: Array<{ k: keyof PerfRow; label: string; title: string; fmt?: (r: PerfRow) => React.ReactNode; low?: boolean }> = [
  { k: 'chatsHandled', label: 'Chats handled', title: 'Chats the agent replied in' },
  { k: 'chatsAssigned', label: 'Assigned', title: 'Chats assigned to the agent (auto-assign, take, handover)' },
  { k: 'messages', label: 'Replies', title: 'Messages the agent sent' },
  { k: 'frtSec', label: 'FRT (handoff → 1st reply)', title: 'Owner KPI: per handoff, the bot’s handoff → the CS agent’s first message, in seconds', fmt: (r) => fmtSec(r.frtSec), low: true },
  { k: 'frtOver', label: 'FRT over target', title: 'Handoffs where the CS agent’s first message came after the FRT target (Settings: agent_frt_target_sec, default 10 s)', fmt: (r) => r.frtN ? (r.frtOver ? <span className="font-semibold text-red-600">{r.frtOver} / {r.frtN}</span> : `0 / ${r.frtN}`) : '—', low: true },
  { k: 'firstResponseSec', label: 'Avg first response', title: 'Per chat: handoff (or the agent’s assignment) → the agent’s first reply', fmt: (r) => fmtSec(r.firstResponseSec), low: true },
  { k: 'avgResponseSec', label: 'Avg response', title: 'Every member message waiting for a reply → the agent’s reply', fmt: (r) => fmtSec(r.avgResponseSec), low: true },
  { k: 'missed', label: 'Missed', title: 'Assigned but not answered in time — passed to another agent', fmt: (r) => r.agentId == null ? '—' : r.missed ? <span className="font-semibold text-red-600">{r.missed}</span> : '0', low: true },
  { k: 'csatAvg', label: 'CSAT', title: 'Average customer rating (1–5) of chats the agent handled', fmt: (r) => r.csatAvg == null ? '—' : `${r.csatAvg} (${r.csatN})` },
  { k: 'acceptingSec', label: 'Accepting', title: 'Time in “Accepting chats” status', fmt: (r) => r.agentId == null ? '—' : r.acceptingSec ? fmtSec(r.acceptingSec) : '-' },
  { k: 'notAcceptingSec', label: 'Not accepting', title: 'Time in “Not accepting” status (all reasons)', fmt: (r) => r.agentId == null ? '—' : r.notAcceptingSec ? fmtSec(r.notAcceptingSec) : '-' },
  // Per reason (ReqAI TKT-0764); "Other" = set by the system (login / missed chat) or before reasons existed.
  { k: 'personalBreakSec', label: 'Personal break', title: 'Not accepting — Personal Break', fmt: (r) => r.agentId == null ? '—' : r.personalBreakSec ? fmtSec(r.personalBreakSec) : '-' },
  { k: 'scheduledBreakSec', label: 'Scheduled break', title: 'Not accepting — Scheduled Break', fmt: (r) => r.agentId == null ? '—' : r.scheduledBreakSec ? fmtSec(r.scheduledBreakSec) : '-' },
  { k: 'meetingSec', label: 'In a meeting', title: 'Not accepting — In a Meeting', fmt: (r) => r.agentId == null ? '—' : r.meetingSec ? fmtSec(r.meetingSec) : '-' },
  { k: 'otherNotAcceptingSec', label: 'Other / auto', title: 'Not accepting — set by the system (just logged in, missed chat) or no reason', fmt: (r) => r.agentId == null ? '—' : r.otherNotAcceptingSec ? fmtSec(r.otherNotAcceptingSec) : '-' },
  { k: 'offDutySec', label: 'Off duty', title: 'Off Duty (shift ended / logged out) — reported separately from on-shift breaks', fmt: (r) => r.agentId == null ? '—' : r.offDutySec ? fmtSec(r.offDutySec) : '-' },
  { k: 'peakConcurrent', label: 'Peak chats', title: 'Most chats held at the same time vs the configured limit', fmt: (r) => r.peakConcurrent == null ? '—' : `${r.peakConcurrent}/${r.cap ?? '—'}` },
];

function HBars({ title, rows, value, fmt, color }: { title: string; rows: PerfRow[]; value: (r: PerfRow) => number | null; fmt: (v: number) => string; color: string }) {
  const data = rows.map((r) => ({ r, v: value(r) })).filter((x) => x.v != null && x.v > 0) as Array<{ r: PerfRow; v: number }>;
  const max = Math.max(1, ...data.map((x) => x.v));
  return (
    <Card title={title}>
      {!data.length ? <div className="py-6 text-center text-sm text-slate-400">No data in this period.</div> : (
        <div className="space-y-1.5">
          {data.map(({ r, v }) => (
            <div key={r.key} className="flex items-center gap-2 text-xs">
              <span className="w-28 shrink-0 truncate text-slate-600" title={r.login ?? ''}>{r.name}</span>
              <div className="flex-1 h-4 rounded bg-slate-100"><div className="h-4 rounded" style={{ width: `${(v / max) * 100}%`, background: color }} /></div>
              <span className="w-16 shrink-0 text-right font-semibold tabular-nums text-slate-700">{fmt(v)}</span>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

export function AgentPerformanceReport() {
  const [from, setFrom] = useState(shift(manilaToday(), -6));
  const [to, setTo] = useState(manilaToday());
  const [hideIdle, setHideIdle] = useState(true);
  const [sort, setSort] = useState<{ k: keyof PerfRow; dir: 1 | -1 }>({ k: 'chatsHandled', dir: -1 });
  const { rep, err } = useReport('performance', { from, to });
  const rows: PerfRow[] = rep ? (rep.rows as PerfRow[]).filter((r) => !hideIdle || r.chatsHandled || r.chatsAssigned || r.missed || r.acceptingSec || r.notAcceptingSec) : [];
  const sorted = [...rows].sort((a, b) => {
    const x = a[sort.k], y = b[sort.k];
    if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
    return (typeof x === 'string' ? x.localeCompare(String(y)) : (x as number) - (y as number)) * sort.dir;
  });
  const t = rep?.team;
  const exportCsv = () => downloadCsv(`agent-performance-${rep.from}_${rep.to}.csv`, [
    ['Agent', 'Login', 'Chats handled', 'Chats assigned', 'Replies', 'FRT handoff→1st reply (s)', 'FRT samples', `FRT over ${rep.frtTargetSec}s`, 'Avg first response (s)', 'First-response samples', 'Avg response (s)', 'Response samples', 'Missed', 'CSAT avg', 'CSAT ratings', 'Accepting (s)', 'Not accepting (s)', 'Personal break (s)', 'Scheduled break (s)', 'In a meeting (s)', 'Other / auto (s)', 'Off duty (s)', 'Peak concurrent', 'Limit'],
    ...(rep.rows as PerfRow[]).map((r) => [r.name, r.login, r.chatsHandled, r.chatsAssigned, r.messages, r.frtSec, r.frtN, r.frtOver, r.firstResponseSec, r.firstResponseN, r.avgResponseSec, r.responseN, r.agentId == null ? '' : r.missed, r.csatAvg, r.csatN, r.agentId == null ? '' : r.acceptingSec, r.agentId == null ? '' : r.notAcceptingSec, ...(r.agentId == null ? ['', '', '', '', ''] : [r.personalBreakSec ?? 0, r.scheduledBreakSec ?? 0, r.meetingSec ?? 0, r.otherNotAcceptingSec ?? 0, r.offDutySec ?? 0]), r.peakConcurrent, r.cap]),
    ['TEAM', '', t.chatsHandled, t.chatsAssigned, t.messages, t.frtSec, t.frtN, t.frtOver, t.firstResponseSec, t.firstResponseN, t.avgResponseSec, t.responseN, t.missed, t.csatAvg, t.csatN, t.acceptingSec, t.notAcceptingSec, t.personalBreakSec ?? 0, t.scheduledBreakSec ?? 0, t.meetingSec ?? 0, t.otherNotAcceptingSec ?? 0, t.offDutySec ?? 0, '', ''],
  ]);
  return (
    <div className="space-y-4">
      <Header title="Agents" sub={`Agent performance — replies, response times, misses, availability · ${reportTzText()}`}>
        <RangePicker from={from} to={to} setFrom={setFrom} setTo={setTo} maxDays={31} />
      </Header>
      {err ? <div className="text-sm text-red-600">{err}</div> : !rep ? <div className="text-slate-500">Loading…</div> : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
            {[
              ['Chats handled by agents', t.chatsHandled],
              [`FRT over ${rep.frtTargetSec}s`, t.frtN ? `${t.frtOver} / ${t.frtN} · avg ${fmtSec(t.frtSec)}` : '—'],
              ['Avg first response', fmtSec(t.firstResponseSec)],
              ['Avg response time', fmtSec(t.avgResponseSec)],
              ['Missed chats', t.missed],
              ['Customer rating', t.csatAvg == null ? '—' : `${t.csatAvg} / 5 (${t.csatN})`],
            ].map(([l, v]) => <div key={l as string} className="bg-white border border-slate-200 rounded-xl p-4"><div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{l}</div><div className="mt-1 text-2xl font-bold text-slate-900">{v}</div></div>)}
          </div>
          <div className="grid md:grid-cols-2 gap-3">
            <HBars title="Chats handled per agent" rows={[...rows].sort((a, b) => b.chatsHandled - a.chatsHandled)} value={(r) => r.chatsHandled} fmt={(v) => String(v)} color="#6366f1" />
            <HBars title="Avg first response per agent (shorter is better)" rows={[...rows].filter((r) => r.firstResponseSec != null).sort((a, b) => (a.firstResponseSec ?? 0) - (b.firstResponseSec ?? 0))} value={(r) => r.firstResponseSec} fmt={(v) => fmtSec(v)} color="#f59e0b" />
          </div>
          <Card title="Agent performance" right={
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-1.5 text-xs text-slate-500"><input type="checkbox" checked={hideIdle} onChange={(e) => setHideIdle(e.target.checked)} /> Hide agents with no activity</label>
              <CsvButton onClick={exportCsv} />
            </div>
          }>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[980px] text-sm">
                <thead><tr className="border-b border-slate-200 text-left text-xs text-slate-400">
                  <th className="py-2 pr-3 font-medium cursor-pointer" onClick={() => setSort((s) => ({ k: 'name', dir: s.k === 'name' ? (s.dir === 1 ? -1 : 1) : 1 }))}>Agent{sort.k === 'name' ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}</th>
                  {PERF_COLS.map((c) => (
                    <th key={c.k} title={c.title} className="py-2 px-2 font-medium text-right cursor-pointer whitespace-nowrap hover:text-slate-700"
                      onClick={() => setSort((s) => ({ k: c.k, dir: s.k === c.k ? (s.dir === 1 ? -1 : 1) : (c.low ? 1 : -1) }))}>
                      {c.label}{sort.k === c.k ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                    </th>
                  ))}
                </tr></thead>
                <tbody>
                  {sorted.map((r) => (
                    <tr key={r.key} className="border-b border-slate-100">
                      <td className="py-2.5 pr-3">
                        <div className="font-semibold text-slate-800">{r.name}{r.agentId == null && <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">staff login · no agent profile</span>}</div>
                        {r.login && r.login !== r.name && <div className="text-[11px] text-slate-400">{r.login}</div>}
                      </td>
                      {PERF_COLS.map((c) => <td key={c.k} className="py-2.5 px-2 text-right tabular-nums text-slate-700">{c.fmt ? c.fmt(r) : String(r[c.k] ?? '—')}</td>)}
                    </tr>
                  ))}
                  <tr className="bg-slate-50 font-semibold">
                    <td className="py-2.5 pr-3 text-slate-600">Team</td>
                    {PERF_COLS.map((c) => <td key={c.k} className="py-2.5 px-2 text-right tabular-nums text-slate-700">{c.k === 'peakConcurrent' ? '' : c.fmt ? c.fmt({ ...(t as PerfRow), agentId: 0 }) : String((t as any)[c.k] ?? '—')}</td>)}
                  </tr>
                  {!sorted.length && <tr><td colSpan={PERF_COLS.length + 1} className="py-8 text-center text-slate-400">No agent activity in this period.</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="mt-3 text-[11px] text-slate-400 space-y-0.5">
              <div>Hover a column title for how it’s measured. Response times use only waits after the chat reached a human; replies count to the login that sent them.</div>
              {rep.statusLogFrom && <div>Accepting / not-accepting time is tracked from {new Date(rep.statusLogFrom).toLocaleString()}; missed chats are counted individually from {rep.missedLogFrom ? new Date(rep.missedLogFrom).toLocaleDateString() : 'today'}.</div>}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}


// ─── My response times (ReqAI TKT-0913) ───────────────────────────────────
// A CS / Senior agent's OWN numbers only — no team average, no other agents
// (requester 2026-11-07: "only their own numbers … to be reminded if they
// already have a violation"). Same calculations as the Leader reports.
const secLabel = (v: number | null | undefined) => v == null ? '—' : v < 60 ? `${Math.round(v)}s` : `${Math.floor(v / 60)}m ${Math.round(v % 60)}s`;
export function MyResponseTimes() {
  const [from, setFrom] = useState(manilaToday());
  const [to, setTo] = useState(manilaToday());
  const [rep, setRep] = useState<any>(null);
  const [err, setErr] = useState('');
  const [tab, setTab] = useState<'frt' | 'slow' | 'missed'>('frt');
  useEffect(() => {
    let live = true; setRep(null); setErr('');
    api.myResponseTimes(from, to).then((r) => { if (!live) return; if (r.ok) setRep(r.report); else setErr(r.reason ?? 'Could not load.'); }).catch((e) => live && setErr(String(e?.message || 'Could not load.')));
    return () => { live = false; };
  }, [from, to]);
  const kpi = (label: string, value: string, sub: string, bad = false) => (
    <div className={`rounded-xl border bg-white p-4 ${bad ? 'border-red-200' : 'border-slate-200'}`}>
      <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`mt-1 text-2xl font-bold ${bad ? 'text-red-600' : 'text-slate-900'}`}>{value}</div>
      <div className="mt-0.5 text-[11px] text-slate-500">{sub}</div>
    </div>
  );
  const rows: Array<{ id: number; brand: string | null; customer: string; at: string; detail: string }> = !rep ? []
    : tab === 'frt' ? rep.frtChats.map((c: any) => ({ id: c.conversationId, brand: c.brand, customer: c.customer, at: c.at, detail: c.noReply ? 'No reply' : `First reply ${secLabel(c.frtSec)}` }))
    : tab === 'missed' ? rep.missedChats.map((c: any) => ({ id: c.conversationId, brand: c.brand, customer: c.customer, at: c.at, detail: 'Missed (not replied in time)' }))
    : rep.slowChats.map((c: any) => ({ id: c.conversationId, brand: c.brand, customer: c.customer, at: c.lastSlowAt, detail: `${c.slowReplies} of ${c.replies} replies over ${rep.slowOverSec}s · longest ${secLabel(c.maxSec)}` }));
  return (
    <div className="space-y-4">
      <Header title="My response times" sub={rep ? `${rep.agentName} · only your own chats · ${reportTzText()}` : `Only your own chats · ${reportTzText()}`}>
        <RangePicker from={from} to={to} setFrom={setFrom} setTo={setTo} maxDays={31} />
      </Header>
      {err ? <div className="text-sm text-red-600">{err}</div> : !rep ? <div className="text-slate-500">Loading…</div> : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {kpi('Chats handled', String(rep.chatsHandled), 'chats you replied in')}
            {kpi('First response', secLabel(rep.firstResponseSec), `average · target ${rep.frtTargetSec}s`, rep.firstResponseSec != null && rep.firstResponseSec > rep.frtTargetSec)}
            {kpi('FRT breaches', String(rep.frtBreaches), `first reply over ${rep.frtTargetSec}s`, rep.frtBreaches > 0)}
            {kpi('Slow replies', String(rep.slowReplies), `replies over ${rep.slowOverSec}s · avg ${secLabel(rep.avgResponseSec)}`, rep.slowReplies > 0)}
            {kpi('Missed chats', String(rep.missed), 'assigned but not replied in time', rep.missed > 0)}
          </div>
          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="flex flex-wrap gap-1 border-b border-slate-200 p-2">
              {([['frt', `FRT breaches (${rep.frtChats.length})`], ['slow', `Slow replies (${rep.slowChats.length})`], ['missed', `Missed chats (${rep.missedChats.length})`]] as const).map(([k, l]) => (
                <button key={k} onClick={() => setTab(k)} className={`rounded-md px-3 py-1 text-sm ${tab === k ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>{l}</button>
              ))}
            </div>
            {rows.length === 0 ? <div className="p-6 text-center text-sm text-emerald-700">✓ None in this period — great job!</div> : (
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs uppercase text-slate-500"><th className="px-4 py-2">When</th><th className="px-4 py-2">Brand</th><th className="px-4 py-2">Customer</th><th className="px-4 py-2">Detail</th><th className="px-4 py-2"></th></tr></thead>
                <tbody>{rows.map((r) => (
                  <tr key={`${tab}-${r.id}-${r.at}`} className="border-t border-slate-100">
                    <td className="px-4 py-2 whitespace-nowrap text-slate-600">{new Date(r.at).toLocaleString('en-GB', { timeZone: reportTimeZone(), day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
                    <td className="px-4 py-2"><BrandBadge name={r.brand} /></td>
                    <td className="px-4 py-2 text-slate-800">{r.customer}</td>
                    <td className="px-4 py-2 text-slate-600">{r.detail}</td>
                    <td className="px-4 py-2 text-right"><button onClick={() => openChatLink(r.id)} className="text-xs font-semibold text-blue-600 hover:underline">Open chat #{r.id}</button></td>
                  </tr>
                ))}</tbody>
              </table>
            )}
          </div>
        </>
      )}
    </div>
  );
}

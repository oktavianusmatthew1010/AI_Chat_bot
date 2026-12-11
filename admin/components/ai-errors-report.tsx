'use client';
// AI errors (owner request 2026-10-23) — chats Leader-and-above marked as an
// AI CS error (or not), the error rate, by category and company. Click a row
// to open the chat and check the mark. src/admin/ai-review.ts has the definitions.
import React, { useEffect, useRef, useState } from 'react';
import { CopyImageButton } from './copy-image';
import { MARKET, type AiErrorTotals, reqAiReportText, copyText } from '../lib/api';
import { Card } from './charts';
import { BrandBadge } from './brand-badge';
import { reportTimeZone, reportToday, getReportTz } from '../lib/report-tz';

interface Row { conversationId: number; brand: string | null; customer: string; startedAt: string; verdict: 'error' | 'not_error'; category: string | null; note: string | null; issue: string | null; improvement: string | null; markedBy: string; markedAt: string; reqaiStatus: string | null }
interface Report {
  from: string; to: string; totals: AiErrorTotals;
  byCategory: Array<{ category: string; label: string; count: number }>;
  byBrand: Array<{ brand: string; aiConversations: number; errors: number; errorRatePct: number }>;
  byDay?: Day[];
  byTopic?: Topic[];
  rows: Row[];
}
interface Topic { topic: string; label: string; aiConversations: number; errors: number; errorRatePct: number; chats: Array<{ conversationId: number; brand: string | null; startedAt: string; category: string | null; issue: string | null }> }

// Top topics — AI errors (TKT-1086 follow-up): each AI conversation once under
// its primary topic (same topic as the MTD report), ranked by confirmed
// errors. Tap a topic for its error chats; tap a chat to open it.
function TopTopics({ topics, categories, onOpen }: { topics: Topic[]; categories: Record<string, string>; onOpen: (id: number) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const max = Math.max(1, ...topics.map((t) => t.errors));
  return (
    <div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-400">
            <th className="py-1.5 pr-3">Topic</th><th className="py-1.5 pr-3 w-[38%] hidden sm:table-cell">Confirmed errors</th>
            <th className="py-1.5 pr-3 text-right hidden sm:table-cell">AI chats</th><th className="py-1.5 pr-3 text-right">Errors</th><th className="py-1.5 text-right">Error rate</th>
          </tr></thead>
          <tbody>
            {topics.map((t) => {
              const isOpen = open === t.topic;
              return (
                <React.Fragment key={t.topic}>
                  <tr className="cursor-pointer border-t border-slate-100 hover:bg-slate-50" onClick={() => setOpen(isOpen ? null : t.topic)} aria-expanded={isOpen} title={t.errors ? 'Show this topic\'s error chats' : undefined}>
                    <td className="py-2 pr-3 font-medium text-slate-800"><span className="mr-1.5 inline-block w-3 text-slate-400">{t.errors ? (isOpen ? '▾' : '▸') : ''}</span>{t.label}</td>
                    <td className="py-2 pr-3 hidden sm:table-cell"><span className="block h-2.5 rounded-full bg-slate-100"><span className="block h-2.5 rounded-full bg-rose-500" style={{ width: `${(t.errors / max) * 100}%` }} /></span></td>
                    <td className="py-2 pr-3 text-right tabular-nums hidden sm:table-cell">{t.aiConversations.toLocaleString()}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-rose-700">{t.errors}</td>
                    <td className="py-2 text-right tabular-nums font-semibold">{t.errorRatePct}%</td>
                  </tr>
                  {isOpen && (
                    <tr><td colSpan={5} className="pb-3">
                      <div className="sm:ml-5 rounded-xl border border-line bg-slate-50 divide-y divide-slate-100">
                        {t.chats.map((c) => (
                          <button key={c.conversationId} type="button" onClick={() => onOpen(c.conversationId)} className="flex w-full flex-wrap sm:flex-nowrap items-start gap-x-3 gap-y-1 px-3 py-2 text-left hover:bg-white" title="Open the chat">
                            <span className="whitespace-nowrap"><span className="font-semibold text-slate-800">#{c.conversationId}</span> <BrandBadge name={c.brand} /><span className="block text-[11px] text-slate-500">{when(c.startedAt)}</span></span>
                            <span className="text-xs text-slate-600 whitespace-nowrap">{categories[c.category ?? 'none'] ?? 'Not categorised'}</span>
                            <span className="basis-full sm:basis-auto min-w-0 text-xs text-slate-800 line-clamp-2">{c.issue ?? ''}</span>
                          </button>
                        ))}
                        {t.errors > t.chats.length && <div className="px-3 py-1.5 text-[11px] text-slate-500">Latest {t.chats.length} of {t.errors} — the full list is in Reviewed chats below.</div>}
                      </div>
                    </td></tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-3 flex flex-wrap justify-between gap-2 text-[11px] text-slate-500">
        <span>Error rate = confirmed error conversations ÷ AI conversations in the topic. Select a topic to view its chats.</span>
        <span>One primary topic per conversation.</span>
      </div>
    </div>
  );
}

interface Day { date: string; aiConversations: number; errors: number; errorRatePct: number; partial: boolean; changePp: number | null }

// Daily AI CS error rate (ReqAI TKT-1086): one bar per day of the range, same
// chats as the cards above, 0 % baseline. Labels above the bars while they fit
// (≤ 31 days); hover any day for its numbers and the change vs the day before.
const BAR = '#2557d6';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayMon = (d: string) => `${d.slice(8, 10)} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
function niceMax(max: number): { top: number; step: number } {
  if (max <= 0) return { top: 4, step: 1 };
  const raw = max / 4;
  const step = [0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50].find((s) => s >= raw) ?? 25;
  return { top: Math.max(step, Math.ceil(max / step) * step), step };
}
function DailyErrorChart({ days, tz }: { days: Day[]; tz: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  // Plot width → what fits per column (labels drop out on a phone / long range;
  // the hover box and the table still give every number).
  const plotRef = useRef<HTMLDivElement>(null);
  const [plotW, setPlotW] = useState(800);
  useEffect(() => {
    const el = plotRef.current; if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => setPlotW(e!.contentRect.width)); ro.observe(el); return () => ro.disconnect();
  }, [table]);
  const colW = plotW / Math.max(1, days.length);
  const { top, step } = niceMax(Math.max(...days.map((d) => d.errorRatePct)));
  const ticks: number[] = []; for (let v = 0; v <= top + 1e-9; v += step) ticks.push(Math.round(v * 100) / 100);
  const showLabels = colW >= 30;
  const showPartialTag = colW >= 64;
  const dateEvery = Math.max(1, Math.ceil(46 / colW));
  const H = 220;
  const pp = (v: number | null) => (v == null ? 'n/a' : `${v > 0 ? '+' : ''}${v.toFixed(1)} pp`);
  if (table) {
    return (
      <div>
        <button type="button" onClick={() => setTable(false)} className="mb-2 text-xs font-semibold text-indigo-600">Show chart</button>
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-400"><th className="py-1.5">Date</th><th className="py-1.5 text-right">Error rate</th><th className="py-1.5 text-right">Confirmed errors</th><th className="py-1.5 text-right">AI conversations</th><th className="py-1.5 text-right">vs previous day</th></tr></thead>
          <tbody className="divide-y divide-slate-100">{days.map((d) => (
            <tr key={d.date}><td className="py-1.5">{dmy(d.date)}{d.partial && <span className="ml-1.5 text-[11px] text-slate-500">(partial day)</span>}</td><td className="py-1.5 text-right tabular-nums font-semibold">{d.errorRatePct}%</td><td className="py-1.5 text-right tabular-nums">{d.errors}</td><td className="py-1.5 text-right tabular-nums">{d.aiConversations}</td><td className="py-1.5 text-right tabular-nums">{pp(d.changePp)}</td></tr>
          ))}</tbody>
        </table></div>
      </div>
    );
  }
  return (
    <div>
      <div className="flex gap-2">
        <div className="relative w-9 shrink-0" style={{ height: H }}>
          {ticks.map((v) => <span key={v} className="absolute right-1 -translate-y-1/2 text-[10px] tabular-nums text-slate-400" style={{ bottom: `${(v / top) * 100}%`, transform: 'translateY(50%)' }}>{v}%</span>)}
        </div>
        <div className="relative flex-1 min-w-0" ref={plotRef}>
          <div className="relative" style={{ height: H }} onMouseLeave={() => setHover(null)}>
            {ticks.map((v) => <div key={v} className={`absolute inset-x-0 border-t ${v === 0 ? 'border-slate-300' : 'border-slate-100'}`} style={{ bottom: `${(v / top) * 100}%` }} />)}
            <div className="absolute inset-0 flex items-end gap-[2px]">
              {days.map((d, i) => {
                const h = (d.errorRatePct / top) * 100;
                const align = i < 2 ? 'left-0' : i > days.length - 3 ? 'right-0' : 'left-1/2 -translate-x-1/2';
                return (
                  <div key={d.date} className="relative h-full flex-1 min-w-0 flex items-end justify-center cursor-default" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={0}
                    aria-label={`${dmy(d.date)}: ${d.errorRatePct}% (${d.errors} of ${d.aiConversations})${d.partial ? ', partial day' : ''}`}>
                    {hover === i && <div className="absolute inset-y-0 inset-x-0 rounded-md bg-indigo-50/70" />}
                    {d.partial && showPartialTag && <span className="absolute top-0 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">Partial day</span>}
                    {showLabels && d.aiConversations > 0 && (
                      <span className="absolute left-1/2 -translate-x-1/2 text-[11px] font-semibold tabular-nums text-slate-700 whitespace-nowrap" style={{ bottom: `calc(${h}% + 4px)` }}>{d.errorRatePct}%</span>
                    )}
                    <div className="relative w-full max-w-[44px] rounded-t" style={{ height: `${h}%`, minHeight: d.errors ? 2 : 0, background: d.partial ? `${BAR}55` : BAR, border: d.partial ? `1.5px dashed ${BAR}` : undefined }} />
                    {hover === i && (
                      <div className={`absolute z-10 ${align} rounded-lg border border-line bg-white p-2.5 text-xs shadow-lg whitespace-nowrap pointer-events-none`} style={{ bottom: `calc(${Math.min(h, 70)}% + 26px)` }}>
                        <div className="font-semibold text-slate-900">{dmy(d.date)}{d.partial ? ' · partial day' : ''}</div>
                        <div className="text-slate-600">Error rate: <b className="text-slate-900">{d.errorRatePct}%</b></div>
                        <div className="text-slate-600">Confirmed errors: <b className="text-slate-900">{d.errors}</b></div>
                        <div className="text-slate-600">AI conversations: <b className="text-slate-900">{d.aiConversations}</b></div>
                        <div className="text-slate-600">Change vs previous day: <b className={d.changePp == null || d.changePp === 0 ? 'text-slate-900' : d.changePp < 0 ? 'text-emerald-700' : 'text-rose-700'}>{pp(d.changePp)}</b></div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
          <div className="mt-1.5 flex gap-[2px]">
            {days.map((d, i) => {
              // Every Nth date that fits, counted back from the last day so the newest is always labelled.
              const show = (days.length - 1 - i) % dateEvery === 0;
              return <span key={d.date} className="flex-1 min-w-0 text-center text-[10px] text-slate-500 whitespace-nowrap overflow-visible">{show ? dayMon(d.date) : ''}</span>;
            })}
          </div>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
        <span>Daily rates use the conversation start date ({tz}). Reviews may still change past days.{days.some((d) => d.partial) ? ' Dashed bar = today (partial day).' : ''}</span>
        <button type="button" onClick={() => setTable(true)} className="font-semibold text-indigo-600">Show as table</button>
      </div>
    </div>
  );
}
interface Filters { from: string; to: string; company: string; verdict: 'all' | 'error' | 'not_error' }

const manilaToday = () => reportToday();
const dmy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: reportTimeZone(), day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

function Kpi({ label, value, sub, accent }: { label: string; value: React.ReactNode; sub?: React.ReactNode; accent?: string }) {
  return (
    <div className="rounded-xl border border-line bg-white p-4 shadow-sm">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="mt-1 text-3xl font-bold tabular-nums" style={{ color: accent ?? '#0f172a' }}>{value}</div>
      {sub && <div className="mt-1 text-[11px] text-slate-500">{sub}</div>}
    </div>
  );
}

export function AiErrorsReport({ onOpen }: { onOpen: (conversationId: number) => void }) {
  const today = manilaToday();
  const [f, setF] = useState<Filters>({ from: `${today.slice(0, 7)}-01`, to: today, company: '', verdict: 'error' });
  const [r, setR] = useState<Report | null>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [brands, setBrands] = useState<string[]>([]);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const dailyRef = useRef<HTMLDivElement>(null);
  const topicsRef = useRef<HTMLDivElement>(null);
  // The cards + the daily chart as ONE picture (TKT-1086 follow-up, 2026-11-16).
  const overviewRef = useRef<HTMLDivElement>(null);
  const [categories, setCategories] = useState<Record<string, string>>({});
  const copyRow = async (x: Row) => {
    if (await copyText(reqAiReportText({ conversationId: x.conversationId, brand: x.brand, category: x.category, issue: x.issue, improvement: x.improvement, note: x.note }))) { setCopiedId(x.conversationId); setTimeout(() => setCopiedId(null), 2000); }
  };
  const load = (fl: Filters) => {
    setLoading(true); setErr('');
    const p = new URLSearchParams({ from: fl.from, to: fl.to, verdict: fl.verdict });
    if (fl.company) p.set('company', fl.company);
    fetch(`/admin/api/markets/${MARKET}/reports/ai-errors?${p}`, { credentials: 'include' })
      .then((x) => x.json()).then((j) => {
        if (!j.ok) { setErr(j.reason || 'Could not load the report.'); return; }
        setR(j.report);
        if (j.categories) setCategories(j.categories);
        if (!fl.company) setBrands((j.report as Report).byBrand.map((b) => b.brand).filter((b) => b !== 'Unassigned').sort());
      })
      .catch(() => setErr('Could not load the report.')).finally(() => setLoading(false));
  };
  useEffect(() => { load(f); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (patch: Partial<Filters>) => setF((cur) => ({ ...cur, ...patch }));
  const sel = 'rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800';
  const t = r?.totals;

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-bold text-slate-900">AI errors</h2>
        <p className="text-xs text-slate-500 mt-1">Chats a Leader (or above) marked as an AI CS error or not. Error rate = confirmed errors ÷ AI conversations (chats the AI replied in, started in the period, test chats excluded). Click a row to open the chat and check it.</p>
      </div>
      <div className="rounded-xl border border-line bg-white p-3 shadow-sm">
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[11px] text-slate-500">From<input type="date" value={f.from} max={f.to} onChange={(e) => set({ from: e.target.value })} className={`${sel} block`} /></label>
          <label className="text-[11px] text-slate-500">To<input type="date" value={f.to} min={f.from} max={today} onChange={(e) => set({ to: e.target.value })} className={`${sel} block`} /></label>
          <label className="text-[11px] text-slate-500">Company
            <select value={f.company} onChange={(e) => set({ company: e.target.value })} className={`${sel} block`}><option value="">All</option>{brands.map((b) => <option key={b} value={b}>{b}</option>)}</select>
          </label>
          <label className="text-[11px] text-slate-500">Mark
            <select value={f.verdict} onChange={(e) => set({ verdict: e.target.value as Filters['verdict'] })} className={`${sel} block`}><option value="error">🚩 AI errors</option><option value="not_error">✓ Not an error</option><option value="all">All reviewed</option></select>
          </label>
          <button onClick={() => load(f)} disabled={loading} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">{loading ? 'Loading…' : 'Apply'}</button>
        </div>
        {err && <div className="mt-2 text-xs text-rose-600">{err}</div>}
      </div>

      {r && t && (
        <>
          <div ref={overviewRef} className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] text-slate-500">{dmy(r.from)} → {dmy(r.to)} ({getReportTz()}){f.company ? ` · ${f.company}` : ''}</p>
            <CopyImageButton target={overviewRef} caption={`AI errors · ${dmy(r.from)} – ${dmy(r.to)}${f.company ? ` · ${f.company}` : ''}`} file={`ai-errors-overview-${r.from}_${r.to}`} />
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Kpi label="Total AI conversations" value={t.aiConversations.toLocaleString()} sub="the AI replied · test chats excluded" />
            <Kpi label="Conversations with confirmed errors" value={t.errors.toLocaleString()} accent="#ef4444" />
            <Kpi label="AI CS error rate" value={`${t.errorRatePct}%`} accent={t.errorRatePct >= 5 ? '#ef4444' : t.errorRatePct > 0 ? '#f59e0b' : '#10b981'} sub={`confirmed errors ÷ AI conversations${t.samplePct != null && t.samplePct < 100 && t.estErrorRatePct != null ? ` · est. ${t.estErrorRatePct}% of all AI chats (sample review)` : ''}`} />
            <Kpi label="Reviewed" value={`${t.reviewedPct}%`} sub={`${t.reviewed} chats · ${t.notErrors} not an error${t.inReview != null && t.samplePct != null && t.samplePct < 100 ? ` · % of the ${t.inReview} selected for review` : ''}`} />
          </div>
          {r.byDay && r.byDay.length > 0 && (
            <div ref={dailyRef}>
              <Card title="Daily AI CS error rate" right={<CopyImageButton target={dailyRef} caption={`Daily AI CS error rate · ${dmy(r.from)} – ${dmy(r.to)}${f.company ? ` · ${f.company}` : ''}`} file={`ai-error-rate-daily-${r.from}_${r.to}`} />}>
                <p className="-mt-2 mb-3 text-xs text-slate-500">Confirmed error conversations ÷ AI conversations · <b className="text-slate-700">Lower is better</b></p>
                <DailyErrorChart days={r.byDay} tz={getReportTz()} />
              </Card>
            </div>
          )}
          </div>
          {r.byTopic && r.byTopic.length > 0 && (
            <div ref={topicsRef}>
              <Card title="Top topics — AI errors" right={<CopyImageButton target={topicsRef} caption={`Top topics — AI errors · ${dmy(r.from)} – ${dmy(r.to)}${f.company ? ` · ${f.company}` : ''}`} file={`ai-error-topics-${r.from}_${r.to}`} />}>
                <p className="-mt-2 mb-3 text-xs text-slate-500">Ranked by confirmed error conversations</p>
                <TopTopics topics={r.byTopic} categories={categories} onOpen={onOpen} />
              </Card>
            </div>
          )}
          <div className="grid lg:grid-cols-2 gap-3">
            <Card title="Errors by what went wrong">
              {!r.byCategory.length ? <div className="py-6 text-center text-sm text-slate-400">No errors marked.</div> : (
                <div className="space-y-1.5">
                  {r.byCategory.map((c) => {
                    const max = r.byCategory[0]!.count;
                    return (
                      <div key={c.category} className="flex items-center gap-2 text-sm">
                        <span className="w-48 shrink-0 text-slate-700">{c.label}</span>
                        <span className="h-2.5 flex-1 rounded-full bg-slate-100"><span className="block h-2.5 rounded-full bg-rose-500" style={{ width: `${(c.count / max) * 100}%` }} /></span>
                        <span className="w-8 text-right tabular-nums font-semibold text-slate-800">{c.count}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>
            <Card title="Error rate by company">
              {!r.byBrand.length ? <div className="py-6 text-center text-sm text-slate-400">No AI conversations.</div> : (
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-400"><th className="py-1.5">Company</th><th className="py-1.5 text-right">AI chats</th><th className="py-1.5 text-right">Errors</th><th className="py-1.5 text-right">Error rate</th></tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {r.byBrand.map((b) => (
                      <tr key={b.brand}><td className="py-1.5 font-medium text-slate-700">{b.brand}</td><td className="py-1.5 text-right tabular-nums">{b.aiConversations}</td><td className="py-1.5 text-right tabular-nums text-rose-700">{b.errors}</td><td className="py-1.5 text-right tabular-nums font-semibold">{b.errorRatePct}%</td></tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
          </div>
          <Card title={`Reviewed chats (${r.rows.length}${r.rows.length >= 500 ? ', latest 500' : ''})`}>
            {!r.rows.length ? <div className="py-6 text-center text-sm text-slate-400">No chats marked in this period.</div> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-400"><th className="py-1.5 pr-3">Chat</th><th className="py-1.5 pr-3">Mark</th><th className="py-1.5 pr-3">What went wrong</th><th className="py-1.5 pr-3">Issue identified</th><th className="py-1.5 pr-3">Expected result</th><th className="py-1.5 pr-3">Marked by</th><th className="py-1.5">ReqAI</th></tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {r.rows.map((x) => (
                      <tr key={x.conversationId} onClick={() => onOpen(x.conversationId)} className="cursor-pointer hover:bg-slate-50" title="Open the chat">
                        <td className="py-2 pr-3 whitespace-nowrap"><div className="flex items-center gap-1.5"><span className="font-semibold text-slate-800">#{x.conversationId}</span><BrandBadge name={x.brand} /></div><div className="text-[11px] text-slate-500">{x.customer} · {when(x.startedAt)}</div></td>
                        <td className="py-2 pr-3 whitespace-nowrap">{x.verdict === 'error' ? <span className="rounded-full bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-700">🚩 Error</span> : <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">✓ Not an error</span>}</td>
                        <td className="py-2 pr-3 text-xs text-slate-700">{x.verdict === 'error' ? (r.byCategory.find((c) => c.category === (x.category ?? 'none'))?.label ?? '—') : '—'}</td>
                        <td className="py-2 pr-3 text-sm text-slate-800 whitespace-pre-wrap break-words max-w-xs">{x.issue ?? <span className="text-slate-400">—</span>}{x.improvement && <div className="mt-1 text-xs text-slate-500"><span className="font-semibold">Improvement:</span> {x.improvement}</div>}</td>
                        <td className="py-2 pr-3 text-sm text-slate-800 whitespace-pre-wrap break-words max-w-xs">{x.note ?? <span className="text-slate-400">—</span>}</td>
                        <td className="py-2 pr-3 text-xs text-slate-600 whitespace-nowrap">{x.markedBy}<div className="text-[10px] text-slate-400">{when(x.markedAt)}</div></td>
                        <td className="py-2 text-xs whitespace-nowrap">{x.verdict !== 'error' ? '—' : <>
                          {x.reqaiStatus === 'sent' ? <span className="text-emerald-700">✓ sent</span> : x.reqaiStatus === 'failed' ? <span className="text-rose-600">failed</span> : <span className="text-slate-400">not set up</span>}
                          <button type="button" onClick={(e) => { e.stopPropagation(); void copyRow(x); }} title="Copy in the ReqAI format — Chat ID, Brand, Issue Identified, Requested Improvement, Expected Result"
                            className="ml-2 rounded-md border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50">{copiedId === x.conversationId ? '✓ Copied' : '📋 Copy'}</button>
                        </>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

'use client';
import React, { useEffect, useMemo, useState } from 'react';
import { api, MARKET, type FeedbackRow, type FeedbackSummary } from '../lib/api';
import { StatCard, Donut } from './charts';
import { AgentPerformanceReport } from './agent-reports';

type RatingFilter = 'all' | 'excellent' | 'good' | 'average';
const TABS: Array<{ id: RatingFilter; label: string }> = [
  { id: 'all', label: 'All ratings' },
  { id: 'excellent', label: '🤩 Excellent' },
  { id: 'good', label: '👍 Good' },
  { id: 'average', label: '😊 Average' },
];

const RATING_LABEL: Record<string, string> = { excellent: '🤩 Excellent', good: '👍 Good', average: '😊 Average' };
const FEATURE_LABEL: Record<string, string> = {
  fast_deposit_withdrawal: 'Fast Deposit / Withdrawal',
  gaming_experience: 'Gaming Experience',
  promotions_bonuses: 'Promotions & Bonuses',
  display_navigation: 'Display & Navigation',
};
const POSITIVE_LABEL: Record<string, string> = {
  quick_assistance: 'Quick assistance',
  friendly_interaction: 'Friendly interaction',
  issue_resolved: 'Issue resolved',
  easy_explanation: 'Easy-to-understand explanation',
  felt_valued: 'Felt valued as a customer',
};
const label = (map: Record<string, string>, v: string | null) => (v ? map[v] ?? v : '—');

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

type HandledFilter = 'all' | 'cs' | 'bot';
const HANDLED_TABS: Array<{ id: HandledFilter; label: string }> = [
  { id: 'all', label: 'Semua' },
  { id: 'cs', label: '🎧 Customer Care' },
  { id: 'bot', label: '🤖 Bot' },
];
export function Feedback() {
  const [rows, setRows] = useState<FeedbackRow[]>([]);
  const [summary, setSummary] = useState<Record<HandledFilter, FeedbackSummary> | null>(null);
  const [filter, setFilter] = useState<RatingFilter>('all');
  const [days, setDays] = useState(30);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [dates, setDates] = useState<{ from: string; to: string }>();
  const isJava = ['JAVA', 'JAVAFX'].includes(MARKET.toUpperCase());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [handled, setHandled] = useState<HandledFilter>('all');
  const [reload, setReload] = useState(0);
  const [showPerformance, setShowPerformance] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    Promise.all([api.feedback(days, undefined, undefined, undefined, dates), api.feedbackSummary(days, dates)])
      .then(([f, s]) => { if (alive) { setRows(f.feedback ?? []); setSummary(s.byHandler ?? null); setError(''); setLoading(false); } })
      .catch((e) => { if (alive) { setError(`Could not load feedback${e?.message ? ` — ${e.message}` : ''}`); setLoading(false); } });
    return () => { alive = false; };
  }, [days, dates, reload]);

  const byHandler = useMemo(() => handled === 'all' ? rows : rows.filter((r) => r.handledBy === handled), [rows, handled]);
  const shown = useMemo(() => filter === 'all' ? byHandler : byHandler.filter((r) => r.overallRating === filter), [byHandler, filter]);
  const stats = summary?.[handled];
  const count = (id: RatingFilter) => id === 'all' ? stats?.count ?? 0 : stats?.ratings[id] ?? 0;
  const ratingDist = (['excellent', 'good', 'average'] as const)
    .map((value) => ({ label: RATING_LABEL[value], value: count(value) }))
    .filter((entry) => entry.value > 0);

  return (
    <div className="space-y-5">
      {isJava && <div className="flex gap-2">
        <button type="button" aria-pressed={!showPerformance} className="rounded-lg border border-line px-3 py-1.5 text-sm aria-pressed:bg-indigo-50" onClick={() => setShowPerformance(false)}>Customer Feedback</button>
        <button type="button" aria-pressed={showPerformance} className="rounded-lg border border-line px-3 py-1.5 text-sm aria-pressed:bg-indigo-50" onClick={() => setShowPerformance(true)}>Performa CS</button>
      </div>}
      {isJava && showPerformance ? <AgentPerformanceReport /> : <>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard label="Responses" value={stats?.count ?? 0} sub={dates ? `${dates.from} – ${dates.to} WIB` : `last ${days} days`} icon="⭐" />
        <StatCard label="Avg rating" value={stats?.avgRating != null ? stats.avgRating.toFixed(1) : '—'} sub="5 = excellent" accent="#f59e0b" icon="🤩" />
        <StatCard label="Resolved" value={stats?.resolvedPct != null ? `${Math.round(stats.resolvedPct)}%` : '—'} accent="#10b981" icon="✅" />
        <StatCard label="Top feature" value={label(FEATURE_LABEL, stats?.topFeature ?? null)} accent="#6366f1" icon="🎰" />
      </div>

      <div className="bg-white border border-line rounded-xl shadow-card overflow-hidden">
        <div className="px-5 pt-5 border-b border-slate-200">
          <div className="flex items-start justify-between gap-4 mb-4">
            <div>
              <h2 className="text-lg font-bold text-slate-900">Customer Feedback</h2>
              <p className="text-xs text-slate-500 mt-1">Post-chat survey responses from the chat widget</p>
            </div>
            <div className="flex items-center gap-2">
              <div className="flex rounded-lg border border-line bg-slate-50 p-0.5">
                {HANDLED_TABS.map((t) => (
                  <button key={t.id} type="button" onClick={() => setHandled(t.id)} className={`rounded-md px-3 py-1.5 text-xs font-semibold ${handled === t.id ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}>
                    {t.label} ({summary?.[t.id].count ?? 0})
                  </button>
                ))}
              </div>
              <select value={days} onChange={(e) => { setDays(Number(e.target.value)); setDates(undefined); }} className="bg-slate-50 border border-line rounded-lg px-3 py-2 text-sm text-slate-800">
                <option value={7}>Last 7 days</option>
                <option value={30}>Last 30 days</option>
                <option value={90}>Last 90 days</option>
              </select>
              <button type="button" onClick={() => setReload((n) => n + 1)} disabled={loading} title="Muat ulang feedback" className="rounded-lg border border-line bg-white px-3 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50">↻ Refresh</button>
            </div>
          </div>
          {isJava && (
            <form className="mb-4 flex flex-wrap items-end gap-2 text-sm" onSubmit={(e) => { e.preventDefault(); setDates({ from, to }); }}>
              <label className="grid gap-1">Dari tanggal (WIB)<input className="rounded-lg border border-line px-2 py-1" type="date" value={from} max={to || undefined} required onChange={(e) => setFrom(e.target.value)} /></label>
              <label className="grid gap-1">Sampai tanggal (WIB)<input className="rounded-lg border border-line px-2 py-1" type="date" value={to} min={from || undefined} required onChange={(e) => setTo(e.target.value)} /></label>
              <button type="submit" className="rounded-lg border border-line px-3 py-1.5">Terapkan</button>
              {dates && <button type="button" className="px-2 py-1.5" onClick={() => { setFrom(''); setTo(''); setDates(undefined); }}>Reset</button>}
            </form>
          )}
          <div className="flex gap-8 overflow-x-auto">
            {TABS.map((tab) => (
              <button key={tab.id} onClick={() => setFilter(tab.id)} className={`whitespace-nowrap pb-3 text-sm font-semibold border-b-2 ${filter === tab.id ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-600 hover:text-slate-900'}`}>
                {tab.label} ({count(tab.id)})
              </button>
            ))}
          </div>
        </div>

        {error && <div className="m-5 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-5 py-3">Submitted</th>
                <th className="px-5 py-3">Brand</th>
                <th className="px-5 py-3">Ditangani</th>
                <th className="px-5 py-3">Rating</th>
                <th className="px-5 py-3">Resolved</th>
                <th className="px-5 py-3">Feature enjoyed</th>
                <th className="px-5 py-3">What made it positive</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shown.map((row) => (
                <tr key={row.id} className="hover:bg-slate-50/70">
                  <td className="px-5 py-4 text-slate-600 whitespace-nowrap">{formatDate(row.submittedAt)}</td>
                  <td className="px-5 py-4"><div className="font-semibold text-slate-800">{row.company ?? '—'}</div><div className="text-[11px] text-slate-400">Chat #{row.conversationId}</div></td>
                  <td className="px-5 py-4 whitespace-nowrap">{row.handledBy === 'cs' ? <span className="rounded bg-sky-50 px-1.5 py-0.5 text-xs font-semibold text-sky-700">🎧 {row.agentName ?? 'Customer Care'}</span> : <span className="rounded bg-violet-50 px-1.5 py-0.5 text-xs font-semibold text-violet-700">🤖 Bot</span>}</td>
                  <td className="px-5 py-4 whitespace-nowrap">{RATING_LABEL[row.overallRating] ?? row.overallRating}</td>
                  <td className="px-5 py-4">{row.resolved == null ? '—' : row.resolved ? '✅ Yes' : '❌ No'}</td>
                  <td className="px-5 py-4 text-slate-600">{label(FEATURE_LABEL, row.featureEnjoyed)}</td>
                  <td className="px-5 py-4 text-slate-600">{label(POSITIVE_LABEL, row.positiveReason)}</td>
                </tr>
              ))}
              {!loading && !shown.length && <tr><td colSpan={7} className="px-5 py-12 text-center text-slate-400">No feedback in this range.</td></tr>}
              {loading && <tr><td colSpan={7} className="px-5 py-12 text-center text-slate-400">Loading feedback…</td></tr>}
            </tbody>
          </table>
        </div>
      </div>

      {ratingDist.length > 0 && (
        <div className="bg-white border border-line rounded-xl shadow-card p-5">
          <h3 className="text-sm font-semibold text-slate-800 mb-4">Rating distribution</h3>
          <Donut data={ratingDist} />
        </div>
      )}
      </>}
    </div>
  );
}

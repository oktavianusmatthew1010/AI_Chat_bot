'use client';
// Likes & dislikes (owner request 2026-10-23) — the 👍 / 👎 members give in the
// web chat while it is active, with their comments. src/admin/chat-ratings.ts
// has the definitions.
import React, { useEffect, useState } from 'react';
import { MARKET } from '../lib/api';
import { Card } from './charts';
import { reportTimeZone, reportToday, getReportTz } from '../lib/report-tz';

type Rating = 'like' | 'dislike';
interface Tally { likes: number; dislikes: number; likePct: number }
interface Report {
  from: string; to: string; timezone: string; brands: string[];
  totals: { ratings: number; likes: number; dislikes: number; likePct: number; withComment: number; chats: number; ratedPct: number };
  byBrand: Array<Tally & { brand: string }>;
  byHandled: Array<Tally & { handledBy: 'chatbot' | 'human' }>;
  byAgent: Array<Tally & { agent: string }>;
  daily: Array<{ date: string; likes: number; dislikes: number }>;
  rows: Array<{ conversationId: number; chatId: string; at: string; brand: string; customer: string | null; username: string | null; rating: Rating; comment: string | null; handledBy: 'chatbot' | 'human'; agentName: string | null }>;
}
interface Filters { from: string; to: string; company: string; rating: 'all' | Rating; handled: 'all' | 'chatbot' | 'human'; includeTests: boolean }

const manilaToday = () => reportToday();
const dm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const dmy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const LIKE = '#10b981', DISLIKE = '#f43f5e';
function query(f: Filters): string {
  const p = new URLSearchParams({ from: f.from, to: f.to, rating: f.rating, handled: f.handled, includeTests: f.includeTests ? '1' : '0' });
  if (f.company) p.set('company', f.company);
  return p.toString();
}

function Kpi({ label, value, sub, accent }: { label: string; value: React.ReactNode; sub?: React.ReactNode; accent?: string }) {
  return (
    <div className="rounded-xl border border-line bg-white p-4 shadow-sm">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="mt-1 text-3xl font-bold tabular-nums" style={{ color: accent ?? '#0f172a' }}>{value}</div>
      {sub && <div className="mt-1 text-[11px] text-slate-500">{sub}</div>}
    </div>
  );
}

/** Likes / dislikes per day, stacked. */
function DailyBars({ daily }: { daily: Report['daily'] }) {
  const W = 960, H = 200, L = 36, R = 10, T = 12, B = 30;
  const max = Math.max(1, ...daily.map((d) => d.likes + d.dislikes));
  const slot = (W - L - R) / Math.max(1, daily.length);
  const bw = Math.min(28, slot * 0.7);
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const every = Math.max(1, Math.ceil(daily.length / 16));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto">
      {[0, 0.5, 1].map((f) => { const v = Math.round(max * f); return <g key={f}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="#e2e8f0" strokeDasharray="3 4" /><text x={L - 6} y={y(v) + 3} textAnchor="end" fontSize="10" fill="#64748b">{v}</text></g>; })}
      {daily.map((d, i) => {
        const x = L + i * slot + (slot - bw) / 2;
        return (
          <g key={d.date}>
            <title>{`${dmy(d.date)}: ${d.likes} like${d.likes === 1 ? '' : 's'}, ${d.dislikes} dislike${d.dislikes === 1 ? '' : 's'}`}</title>
            {d.likes > 0 && <rect x={x} y={y(d.likes)} width={bw} height={y(0) - y(d.likes)} rx="2" fill={LIKE} />}
            {d.dislikes > 0 && <rect x={x} y={y(d.likes + d.dislikes)} width={bw} height={y(d.likes) - y(d.likes + d.dislikes)} rx="2" fill={DISLIKE} />}
            {(i % every === 0 || i === daily.length - 1) && <text x={x + bw / 2} y={H - 10} textAnchor="middle" fontSize="10" fill="#64748b">{dm(d.date)}</text>}
          </g>
        );
      })}
    </svg>
  );
}

function TallyTable({ head, rows }: { head: string; rows: Array<Tally & { key: string }> }) {
  if (!rows.length) return <div className="py-6 text-center text-sm text-slate-400">No ratings.</div>;
  return (
    <table className="w-full text-sm">
      <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-400"><th className="py-1.5">{head}</th><th className="py-1.5 text-right">👍</th><th className="py-1.5 text-right">👎</th><th className="py-1.5 text-right">Like rate</th></tr></thead>
      <tbody className="divide-y divide-slate-100">
        {rows.map((r) => (
          <tr key={r.key}>
            <td className="py-1.5 font-medium text-slate-700">{r.key}</td>
            <td className="py-1.5 text-right tabular-nums text-emerald-700">{r.likes}</td>
            <td className="py-1.5 text-right tabular-nums text-rose-700">{r.dislikes}</td>
            <td className="py-1.5 text-right tabular-nums font-semibold text-slate-800">{r.likePct}%</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ChatRatingsReport({ onOpen }: { onOpen: (conversationId: number) => void }) {
  const today = manilaToday();
  const [f, setF] = useState<Filters>({ from: `${today.slice(0, 7)}-01`, to: today, company: '', rating: 'all', handled: 'all', includeTests: false });
  const [r, setR] = useState<Report | null>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const load = (fl: Filters) => {
    setLoading(true); setErr('');
    fetch(`/admin/api/markets/${MARKET}/reports/chat-ratings?${query(fl)}`, { credentials: 'include' })
      .then((x) => x.json()).then((j) => { if (j.ok) setR(j.report); else setErr(j.reason || 'Could not load the report.'); })
      .catch(() => setErr('Could not load the report.')).finally(() => setLoading(false));
  };
  useEffect(() => { load(f); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (patch: Partial<Filters>) => setF((cur) => ({ ...cur, ...patch }));
  const sel = 'rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800';

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-xl font-bold text-slate-900">Likes &amp; dislikes</h2>
        <p className="text-xs text-slate-500 mt-1">👍 / 👎 members give in the web chat while it is active (On chatbot or With human), with their comments. One rating per chat — the latest counts. Dates in {getReportTz()}.</p>
      </div>
      <div className="rounded-xl border border-line bg-white p-3 shadow-sm">
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[11px] text-slate-500">From<input type="date" value={f.from} max={f.to} onChange={(e) => set({ from: e.target.value })} className={`${sel} block`} /></label>
          <label className="text-[11px] text-slate-500">To<input type="date" value={f.to} min={f.from} max={today} onChange={(e) => set({ to: e.target.value })} className={`${sel} block`} /></label>
          <label className="text-[11px] text-slate-500">Company
            <select value={f.company} onChange={(e) => set({ company: e.target.value })} className={`${sel} block`}><option value="">All</option>{(r?.brands ?? []).map((b) => <option key={b} value={b}>{b}</option>)}</select>
          </label>
          <label className="text-[11px] text-slate-500">Rating
            <select value={f.rating} onChange={(e) => set({ rating: e.target.value as Filters['rating'] })} className={`${sel} block`}><option value="all">All</option><option value="like">👍 Like</option><option value="dislike">👎 Dislike</option></select>
          </label>
          <label className="text-[11px] text-slate-500">Rated while
            <select value={f.handled} onChange={(e) => set({ handled: e.target.value as Filters['handled'] })} className={`${sel} block`}><option value="all">All</option><option value="chatbot">On chatbot</option><option value="human">With human</option></select>
          </label>
          <label className="flex items-center gap-1 text-[11px] text-slate-500 pb-1.5"><input type="checkbox" checked={f.includeTests} onChange={(e) => set({ includeTests: e.target.checked })} /> include test chats</label>
          <button onClick={() => load(f)} disabled={loading} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">{loading ? 'Loading…' : 'Apply'}</button>
        </div>
        {err && <div className="mt-2 text-xs text-rose-600">{err}</div>}
      </div>

      {!r ? <div className="text-slate-500">{loading ? 'Loading…' : ''}</div> : (
        <>
          <p className="text-[11px] text-slate-500">{dmy(r.from)} → {dmy(r.to)}</p>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Kpi label="👍 Likes" value={r.totals.likes} accent={LIKE} />
            <Kpi label="👎 Dislikes" value={r.totals.dislikes} accent={DISLIKE} />
            <Kpi label="Like rate" value={`${r.totals.likePct}%`} sub={`of ${r.totals.ratings} rated chat${r.totals.ratings === 1 ? '' : 's'}`} />
            <Kpi label="Rated chats" value={`${r.totals.ratedPct}%`} sub={`${r.totals.ratings} of ${r.totals.chats} web chats · ${r.totals.withComment} with a comment`} />
          </div>
          <Card title="Likes & dislikes per day">
            <DailyBars daily={r.daily} />
            <div className="mt-1 flex gap-4 text-[11px] text-slate-500"><span><span className="inline-block h-2 w-2 rounded-sm mr-1" style={{ background: LIKE }} />Like</span><span><span className="inline-block h-2 w-2 rounded-sm mr-1" style={{ background: DISLIKE }} />Dislike</span></div>
          </Card>
          <div className="grid lg:grid-cols-3 gap-3">
            <Card title="By company"><TallyTable head="Company" rows={r.byBrand.map((x) => ({ ...x, key: x.brand }))} /></Card>
            <Card title="On chatbot vs with human"><TallyTable head="Rated while" rows={r.byHandled.map((x) => ({ ...x, key: x.handledBy === 'chatbot' ? 'On chatbot (AI)' : 'With human' }))} /></Card>
            <Card title="By agent (with human)"><TallyTable head="Agent" rows={r.byAgent.map((x) => ({ ...x, key: x.agent }))} /></Card>
          </div>
          <Card title={`Ratings & comments (${r.rows.length}${r.rows.length >= 500 ? ', latest 500' : ''})`}>
            {!r.rows.length ? <div className="py-6 text-center text-sm text-slate-400">No ratings in this period.</div> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-400"><th className="py-1.5 pr-3">Time</th><th className="py-1.5 pr-3">Rating</th><th className="py-1.5 pr-3">Company</th><th className="py-1.5 pr-3">Member</th><th className="py-1.5 pr-3">Rated while</th><th className="py-1.5">Comment</th></tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {r.rows.map((x) => (
                      <tr key={x.conversationId} onClick={() => onOpen(x.conversationId)} className="cursor-pointer hover:bg-slate-50" title="Open the chat">
                        <td className="py-2 pr-3 whitespace-nowrap text-xs text-slate-500">{new Date(x.at).toLocaleString('en-GB', { timeZone: reportTimeZone(), day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</td>
                        <td className="py-2 pr-3 text-lg">{x.rating === 'like' ? '👍' : '👎'}</td>
                        <td className="py-2 pr-3 text-xs font-semibold text-slate-700">{x.brand}</td>
                        <td className="py-2 pr-3 text-xs text-slate-700">{x.username ? `@${x.username}` : x.customer ?? '—'}</td>
                        <td className="py-2 pr-3 text-xs text-slate-600 whitespace-nowrap">{x.handledBy === 'chatbot' ? 'On chatbot' : `With ${x.agentName ?? 'human'}`}</td>
                        <td className="py-2 text-sm text-slate-800 whitespace-pre-wrap break-words">{x.comment ?? <span className="text-slate-400">—</span>}</td>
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

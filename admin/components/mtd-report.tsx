'use client';
// MTD Chat Report (owner request 2026-10-21) — src/admin/mtd-report.ts has the
// definitions. Filters → the page; the same filters → Excel (server) or PDF
// (the browser's print → "Save as PDF", only this report is printed).
import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, MARKET } from '../lib/api';
import { Card } from './charts';
import { captureBlob } from './copy-image';
import { openChatLink } from '../lib/chat-link';
import { reportTzQuery, reportToday, getReportTz } from '../lib/report-tz';

interface Report {
  from: string; to: string; prevFrom: string; prevTo: string; days: number; timezone: string;
  filters: { company: string; channel: string; shift: string; handled: string; includeTests: boolean };
  shiftHours: { dayStart: number; nightStart: number };
  totals: { chats: number; prevChats: number; deltaPct: number | null; avgPerDay: number; peakDay: { date: string; chats: number } | null; aiSettled: number; toHuman: number; aiSettledPct: number };
  daily: Array<{ date: string; chats: number; day: number; night: number; ai: number; human: number }>;
  hourly: Array<{ hour: number; chats: number }> | null;
  shifts: Record<'day' | 'night', { chats: number; prevChats: number; deltaPct: number | null; topics: TopicRow[] }>;
  topics: Array<TopicRow & { pct: number }>;
  byBrand: Array<{ key: string; chats: number; ai: number; human: number }>;
  brandDaily: { brands: string[]; rows: Array<{ date: string; byBrand: Record<string, number> }> };
  byChannel: Array<{ key: string; chats: number; ai: number; human: number }>;
  postChat: { forms: number; prevForms: number; deltaPct: number | null; submissionRate: number; resolvedYes: number; resolvedAnswered: number; resolvedPct: number; daily: Array<{ date: string; forms: number }>; hourly: Array<{ hour: number; forms: number }> | null };
  survey: Array<{ question: string; responses: number; options: Array<{ value: string; icon: string; label: string }>; rows: Array<{ brand: string; responses: number; counts: Record<string, number> }> }>;
}
interface Filters { from: string; to: string; company: string; channel: string; shift: string; handled: string; includeTests: boolean }

const manilaToday = () => reportToday();
const dm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const dmy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
const fmt = (n: number) => n.toLocaleString('en-US');
type TopicChat = { id: number; brand: string; human: boolean; text: string };
type TopicRow = { topic: string; key?: string; chats: number; ai: number; human: number; list?: TopicChat[] };
const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;
function query(f: Filters): string {
  const p = new URLSearchParams({ from: f.from, to: f.to, shift: f.shift, handled: f.handled, includeTests: f.includeTests ? '1' : '0' });
  if (f.company) p.set('company', f.company);
  if (f.channel) p.set('channel', f.channel);
  return p.toString();
}

function Delta({ pct }: { pct: number | null }) {
  if (pct == null) return <span className="text-slate-400">no previous data</span>;
  const up = pct >= 0;
  return <span className={up ? 'text-emerald-600' : 'text-rose-600'}>{up ? '▲' : '▼'} {Math.abs(pct)}% vs prev</span>;
}
function Kpi({ label, value, sub }: { label: string; value: React.ReactNode; sub: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-line bg-white p-4 shadow-sm break-inside-avoid">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="mt-1 text-3xl font-bold text-slate-900 tabular-nums">{value}</div>
      <div className="mt-1 text-[11px]">{sub}</div>
    </div>
  );
}

/** Area chart with a value under every point (a single point gets a bar-like marker, not a lone dot). */
function AreaChart({ points, unit = 'chats' }: { points: Array<{ label: string; full: string; value: number }>; unit?: string }) {
  const W = 960, H = 240, L = 44, R = 14, T = 14, B = 46;
  const max = Math.max(1, ...points.map((p) => p.value));
  const step = points.length > 1 ? (W - L - R) / (points.length - 1) : 0;
  const x = (i: number) => (points.length > 1 ? L + i * step : (L + W - R) / 2);
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i)},${y(p.value)}`).join(' ');
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f));
  const every = Math.max(1, Math.ceil(points.length / 16));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto">
      {ticks.map((t) => <g key={t}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="#e2e8f0" strokeDasharray="3 4" /><text x={L - 6} y={y(t) + 3} textAnchor="end" fontSize="10" fill="#64748b">{fmt(t)}</text></g>)}
      {points.length > 1 && <path d={`${line} L${x(points.length - 1)},${y(0)} L${x(0)},${y(0)} Z`} fill="#6366f1" opacity="0.12" />}
      {points.length > 1 && <path d={line} fill="none" stroke="#6366f1" strokeWidth="2.5" />}
      {points.map((p, i) => (
        <g key={p.full}>
          {points.length === 1 && <rect x={x(i) - 24} y={y(p.value)} width="48" height={y(0) - y(p.value)} rx="4" fill="#6366f1" opacity="0.85" />}
          <circle cx={x(i)} cy={y(p.value)} r="3" fill="#fff" stroke="#6366f1" strokeWidth="2"><title>{`${p.full}: ${fmt(p.value)} ${unit}`}</title></circle>
          <text x={x(i)} y={H - B + 14} textAnchor="middle" fontSize="10" fontWeight="700" fill="#0f172a">{fmt(p.value)}</text>
          {(i % every === 0 || i === points.length - 1) && <text x={x(i)} y={H - B + 30} textAnchor="middle" fontSize="10" fill="#64748b">{p.label}</text>}
        </g>
      ))}
    </svg>
  );
}

/** Day / Night stacked bars per day, total on top. */
function ShiftBars({ rows }: { rows: Report['daily'] }) {
  const W = 960, H = 220, L = 40, R = 10, T = 18, B = 34;
  const max = Math.max(1, ...rows.map((r) => r.day + r.night));
  const slot = (W - L - R) / Math.max(1, rows.length);
  const bw = Math.min(46, slot * 0.7);
  const y = (v: number) => (H - T - B) * (v / max);
  const every = Math.max(1, Math.ceil(rows.length / 16));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto">
      <line x1={L} x2={W - R} y1={H - B} y2={H - B} stroke="#cbd5e1" />
      {rows.map((r, i) => {
        const cx = L + slot * i + slot / 2;
        const hd = y(r.day), hn = y(r.night);
        return (
          <g key={r.date}>
            <title>{`${dmy(r.date)} — Day ${fmt(r.day)} · Night ${fmt(r.night)}`}</title>
            <rect x={cx - bw / 2} y={H - B - hd} width={bw} height={hd} fill="#f59e0b" />
            <rect x={cx - bw / 2} y={H - B - hd - hn} width={bw} height={hn} fill="#4f46e5" />
            <text x={cx} y={H - B - hd - hn - 4} textAnchor="middle" fontSize="9" fontWeight="700" fill="#0f172a">{fmt(r.day + r.night)}</text>
            {(i % every === 0 || i === rows.length - 1) && <text x={cx} y={H - B + 14} textAnchor="middle" fontSize="10" fill="#64748b">{dm(r.date)}</text>}
          </g>
        );
      })}
    </svg>
  );
}

const BRAND_COLORS = ['#1d45b0', '#16a34a', '#ea580c', '#db2777', '#0891b2', '#ca8a04', '#7c3aed', '#dc2626', '#059669', '#2563eb', '#9333ea', '#65a30d', '#e11d48', '#0d9488', '#64748b'];

/** Chat volume by brand: stacked bars per day (hover = every brand's count). */
function BrandBars({ data }: { data: Report['brandDaily'] }) {
  const W = 960, H = 240, L = 40, R = 10, T = 18, B = 34;
  const totals = data.rows.map((r) => Object.values(r.byBrand).reduce((a, n) => a + n, 0));
  const max = Math.max(1, ...totals);
  const slot = (W - L - R) / Math.max(1, data.rows.length);
  const bw = Math.min(46, slot * 0.7);
  const y = (v: number) => (H - T - B) * (v / max);
  const every = Math.max(1, Math.ceil(data.rows.length / 16));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto">
      <line x1={L} x2={W - R} y1={H - B} y2={H - B} stroke="#cbd5e1" />
      {data.rows.map((r, i) => {
        const cx = L + slot * i + slot / 2;
        let acc = 0;
        return (
          <g key={r.date}>
            <title>{`${dmy(r.date)}\n${data.brands.filter((b) => r.byBrand[b]).map((b) => `${b}: ${fmt(r.byBrand[b]!)}`).join('\n')}`}</title>
            {data.brands.map((b, k) => {
              const v = r.byBrand[b] ?? 0;
              if (!v) return null;
              const h = y(v); acc += h;
              return <rect key={b} x={cx - bw / 2} y={H - B - acc} width={bw} height={h} fill={BRAND_COLORS[k % BRAND_COLORS.length]} />;
            })}
            <text x={cx} y={H - B - y(totals[i]!) - 4} textAnchor="middle" fontSize="9" fontWeight="700" fill="#0f172a">{fmt(totals[i]!)}</text>
            {(i % every === 0 || i === data.rows.length - 1) && <text x={cx} y={H - B + 14} textAnchor="middle" fontSize="10" fill="#64748b">{dm(r.date)}</text>}
          </g>
        );
      })}
    </svg>
  );
}

// Each topic's bar is split into chats the AI settled (green) and chats handed
// to a human (amber), with the AI-settled share last — which topics the AI
// handles well and which it still passes on (owner 2026-10-27).
function TopicBars({ rows }: { rows: TopicRow[] }) {
  const max = Math.max(1, ...rows.map((r) => r.chats));
  // ReqAI TKT-0894: click a topic to see the chats behind it, each with an Open chat link.
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="space-y-1.5">
      {rows.length > 0 && (
        <div className="flex items-center gap-2 text-[11px] font-medium text-slate-500">
          <span className="w-40 shrink-0">Topic</span>
          <span className="flex-1 flex items-center gap-3">
            <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-sm bg-emerald-500" />By AI</span>
            <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-sm bg-amber-400" />To human</span>
          </span>
          <span className="w-14 text-right">Chats</span>
          <span className="w-12 text-right">By AI</span>
          <span className="w-14 text-right">To human</span>
          <span className="w-12 text-right" title="Share of the topic's chats the AI settled without a human">AI %</span>
        </div>
      )}
      {rows.map((r) => {
        const aiPct = r.chats ? Math.round((r.ai / r.chats) * 1000) / 10 : 0;
        return (
          <React.Fragment key={r.topic}>
          <div className={`flex items-center gap-2 text-xs ${r.list?.length ? 'cursor-pointer hover:bg-slate-50' : ''}`}
            onClick={() => r.list?.length && setOpen(open === r.topic ? null : r.topic)}>
            <span className="w-40 shrink-0 truncate text-slate-700" title={r.list?.length ? `${r.topic} — click to see the chats` : r.topic}>{r.list?.length ? (open === r.topic ? '▾ ' : '▸ ') : ''}{r.topic}</span>
            <div className="flex-1 h-3 rounded bg-slate-100" title={`${r.topic}: ${fmt(r.ai)} by AI · ${fmt(r.human)} to human`}>
              <div className="flex h-3 overflow-hidden rounded" style={{ width: `${(r.chats / max) * 100}%` }}>
                <div className="h-3 bg-emerald-500" style={{ width: `${r.chats ? (r.ai / r.chats) * 100 : 0}%` }} />
                <div className="h-3 flex-1 bg-amber-400" />
              </div>
            </div>
            <span className="w-14 text-right tabular-nums text-slate-600">{fmt(r.chats)}</span>
            <span className="w-12 text-right tabular-nums text-emerald-700">{fmt(r.ai)}</span>
            <span className="w-14 text-right tabular-nums text-amber-700">{fmt(r.human)}</span>
            <span className={`w-12 text-right tabular-nums font-semibold ${aiPct >= 70 ? 'text-emerald-700' : aiPct >= 50 ? 'text-slate-700' : 'text-rose-700'}`}>{aiPct}%</span>
          </div>
          {open === r.topic && r.list?.length ? (
            <div className="ml-4 mb-2 max-h-64 overflow-y-auto rounded-lg border border-line bg-white" data-no-capture="1">
              {r.list.map((c) => (
                <div key={c.id} className="flex items-center gap-2 border-b border-slate-100 px-2 py-1 text-[11px] last:border-0">
                  <span className="w-16 shrink-0 text-slate-500">{c.brand}</span>
                  <span className={`w-14 shrink-0 ${c.human ? 'text-amber-700' : 'text-emerald-700'}`}>{c.human ? 'To human' : 'By AI'}</span>
                  <span className="flex-1 truncate text-slate-600" title={c.text}>{c.text || '—'}</span>
                  <button type="button" onClick={(e) => { e.stopPropagation(); openChatLink(c.id); }} className="shrink-0 font-semibold text-blue-600 hover:underline">Open chat #{c.id}</button>
                </div>
              ))}
              {r.list.length < r.chats && <div className="px-2 py-1 text-[11px] text-slate-400">Showing the first {r.list.length} of {fmt(r.chats)} chats.</div>}
            </div>
          ) : null}
          </React.Fragment>
        );
      })}
      {!rows.length && <div className="text-xs text-slate-400">No chats.</div>}
    </div>
  );
}

/** One survey question: brand rows × answer options, cells shaded by share. */
function SurveyTable({ q }: { q: Report['survey'][number] }) {
  return (
    <div className="rounded-xl border border-line p-3 break-inside-avoid">
      <div className="flex items-baseline justify-between mb-1.5">
        <div className="text-sm font-semibold text-slate-800">{q.question}</div>
        <div className="text-[11px] text-slate-500">{fmt(q.responses)} response{q.responses === 1 ? '' : 's'}</div>
      </div>
      {q.responses === 0 ? <div className="text-xs text-slate-400">No answers in this period.</div> : (
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full text-xs">
            <thead><tr className="text-slate-500"><th className="py-1 text-left">Brand</th><th className="text-right pr-2">Responses</th>{q.options.map((o) => <th key={o.value} className="px-2 text-right font-medium whitespace-nowrap">{o.icon} {o.label}</th>)}</tr></thead>
            <tbody>
              {q.rows.map((r, i) => (
                <tr key={r.brand} className={`border-t border-line tabular-nums ${i === 0 ? 'font-semibold' : ''}`}>
                  <td className={`py-1.5 ${i === 0 ? 'text-indigo-700' : 'text-slate-800'}`}>{r.brand}</td>
                  <td className="text-right pr-2">{fmt(r.responses)}</td>
                  {q.options.map((o) => {
                    const n = r.counts[o.value] ?? 0;
                    const share = r.responses ? n / r.responses : 0;
                    return (
                      <td key={o.value} className="px-2 text-right whitespace-nowrap" style={{ background: n ? `rgba(99,102,241,${0.08 + share * 0.45})` : undefined }}>
                        {n ? <><span className="font-semibold">{fmt(n)}</span> <span className="text-[10px] text-slate-600">{Math.round(share * 1000) / 10}%</span></> : <span className="text-slate-300">—</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function SplitTable({ title, rows }: { title: string; rows: Report['byBrand'] }) {
  return (
    <table className="w-full text-xs">
      <thead><tr className="text-left text-slate-500"><th className="py-1">{title}</th><th className="text-right">Chats</th><th className="text-right">By AI</th><th className="text-right">To human</th></tr></thead>
      <tbody>
        {rows.map((r) => <tr key={r.key} className="border-t border-line"><td className="py-1.5 font-medium text-slate-800">{r.key}</td><td className="text-right tabular-nums">{fmt(r.chats)}</td><td className="text-right tabular-nums text-emerald-700">{fmt(r.ai)}</td><td className="text-right tabular-nums text-amber-700">{fmt(r.human)}</td></tr>)}
        {!rows.length && <tr><td colSpan={4} className="py-2 text-slate-400">No chats.</td></tr>}
      </tbody>
    </table>
  );
}

// ── Image capture (owner 2026-10-23) ─────────────────────────────────────────
const CaptionCtx = React.createContext<{ caption: string; file: string }>({ caption: '', file: 'mtd' });

/** A report card with its own "📋 Copy image" (owner 2026-10-23: one chart or
 *  table at a time, e.g. after filtering one brand). Clipboard blocked → the
 *  PNG downloads instead. */
function CopyCard({ title, right, children }: { title?: string; right?: React.ReactNode; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const { caption, file } = useContext(CaptionCtx);
  const [state, setState] = useState<'' | 'busy' | 'copied' | 'saved' | 'failed'>('');
  const copy = async () => {
    const el = ref.current;
    if (!el || state === 'busy') return;
    setState('busy');
    const blobP = captureBlob(el, `${title ?? ''}${caption ? ` · ${caption}` : ''}`);
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('no clipboard');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobP })]);
      setState('copied');
    } catch {
      try {
        const url = URL.createObjectURL(await blobP);
        const a = document.createElement('a');
        a.href = url; a.download = `${file}-${(title ?? 'card').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.png`; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
        setState('saved');
      } catch { setState('failed'); }
    }
    setTimeout(() => setState(''), 2500);
  };
  const label = state === 'busy' ? 'Copying…' : state === 'copied' ? '✓ Copied' : state === 'saved' ? '✓ Saved as PNG' : state === 'failed' ? 'Could not copy' : '📋 Copy image';
  return (
    <div ref={ref} className="break-inside-avoid">
      <Card title={title} right={<span className="flex items-center gap-2">
        <button type="button" data-no-capture="1" onClick={() => void copy()} disabled={state === 'busy'} title="Copy this card as an image — paste it into Word, email or chat"
          className="rounded-lg border border-sky-300 bg-sky-50 px-2.5 py-1 text-[11px] font-semibold text-sky-800 hover:bg-sky-100 disabled:opacity-50 print:hidden">{label}</button>
        {right}
      </span>}>{children}</Card>
    </div>
  );
}

export function MtdChatReport() {
  const today = manilaToday();
  const [f, setF] = useState<Filters>({ from: `${today.slice(0, 7)}-01`, to: today, company: '', channel: '', shift: 'all', handled: 'all', includeTests: false });
  const [r, setR] = useState<Report | null>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [brands, setBrands] = useState<string[]>([]);
  const [openShift, setOpenShift] = useState<'day' | 'night' | null>(null);
  useEffect(() => { api.reportBrands().then((x) => setBrands(x.brands ?? [])).catch(() => {}); }, []);
  const load = (fl: Filters) => {
    setLoading(true); setErr('');
    fetch(`/admin/api/markets/${MARKET}/reports/mtd-chats?${query(fl)}`, { credentials: 'include' })
      .then((x) => x.json()).then((j) => { if (j.ok) setR(j.report); else setErr(j.reason || 'Could not load the report.'); })
      .catch(() => setErr('Could not load the report.')).finally(() => setLoading(false));
  };
  useEffect(() => { load(f); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (patch: Partial<Filters>) => setF((cur) => ({ ...cur, ...patch }));
  const preset = (kind: 'mtd' | 'prev' | 'today' | '7d') => {
    const t = manilaToday();
    const first = `${t.slice(0, 7)}-01`;
    const next = kind === 'mtd' ? { from: first, to: t }
      : kind === 'today' ? { from: t, to: t }
      : kind === '7d' ? { from: new Date(Date.parse(`${t}T00:00:00Z`) - 6 * 86_400_000).toISOString().slice(0, 10), to: t }
      : (() => { const end = new Date(Date.parse(`${first}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10); return { from: `${end.slice(0, 7)}-01`, to: end }; })();
    const nf = { ...f, ...next }; setF(nf); load(nf);
  };
  // Report as an image (owner 2026-10-23): the whole report — only #mtd-report,
  // no menu, filters or page chrome. "Copy image" puts the PNG on the
  // clipboard, so it pastes straight into Word / chat; "Download" saves it.
  const [shooting, setShooting] = useState<'' | 'copy' | 'download'>('');
  const [copied, setCopied] = useState(false);
  const reportBlob = async (): Promise<Blob> => {
    const el = document.getElementById('mtd-report');
    if (!el) throw new Error('no report');
    return captureBlob(el);
  };
  const downloadImage = async () => {
    if (!r) return;
    setShooting('download'); setErr('');
    try {
      const url = URL.createObjectURL(await reportBlob());
      const a = document.createElement('a');
      a.href = url; a.download = `mtd-chat-report-${MARKET}-${r.from}_${r.to}.png`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      setErr('Could not create the image.');
    } finally { setShooting(''); }
  };
  const copyImage = async () => {
    if (!r) return;
    setShooting('copy'); setErr(''); setCopied(false);
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('no clipboard');
      // A promise inside ClipboardItem keeps the click's permission while the
      // image renders (Chrome / Edge / Safari).
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': reportBlob() })]);
      setCopied(true); setTimeout(() => setCopied(false), 2500);
    } catch {
      setErr('Could not copy the image — this browser blocked the clipboard. Use Download instead.');
    } finally { setShooting(''); }
  };
  const printPdf = () => {
    document.body.classList.add('print-mtd');
    const done = () => { document.body.classList.remove('print-mtd'); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    window.print();
  };
  const points = useMemo(() => (r?.hourly
    ? r.hourly.map((h) => ({ label: hh(h.hour), full: `${dmy(r.from)} ${hh(h.hour)}`, value: h.chats }))
    : (r?.daily ?? []).map((d) => ({ label: dm(d.date), full: dmy(d.date), value: d.chats }))), [r]);
  const sh = r?.shiftHours;
  const shiftLabel = (s: 'day' | 'night') => (sh ? (s === 'day' ? `${hh(sh.dayStart)}–${String(sh.nightStart - 1).padStart(2, '0')}:59` : `${hh(sh.nightStart)}–${String(sh.dayStart - 1).padStart(2, '0')}:59`) : '');
  const sel = 'rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800';

  return (
    <div className="space-y-4">
      {/* Filters (not printed) */}
      <div className="rounded-xl border border-line bg-white p-3 shadow-sm print:hidden">
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[11px] text-slate-500">From<input type="date" value={f.from} max={f.to} onChange={(e) => set({ from: e.target.value })} className={`${sel} block`} /></label>
          <label className="text-[11px] text-slate-500">To<input type="date" value={f.to} min={f.from} max={today} onChange={(e) => set({ to: e.target.value })} className={`${sel} block`} /></label>
          <label className="text-[11px] text-slate-500">Company
            <select value={f.company} onChange={(e) => set({ company: e.target.value })} className={`${sel} block`}><option value="">All</option>{brands.map((b) => <option key={b} value={b}>{b}</option>)}</select>
          </label>
          <label className="text-[11px] text-slate-500">Channel
            <select value={f.channel} onChange={(e) => set({ channel: e.target.value })} className={`${sel} block`}><option value="">All</option><option>Web chat</option><option>Telegram</option><option>LINE</option><option>LiveChat</option></select>
          </label>
          <label className="text-[11px] text-slate-500">Shift
            <select value={f.shift} onChange={(e) => set({ shift: e.target.value })} className={`${sel} block`}><option value="all">All</option><option value="day">Day</option><option value="night">Night</option></select>
          </label>
          <label className="text-[11px] text-slate-500">Handled by
            <select value={f.handled} onChange={(e) => set({ handled: e.target.value })} className={`${sel} block`}><option value="all">All</option><option value="ai">Settled by AI</option><option value="human">Handed to human</option></select>
          </label>
          <label className="flex items-center gap-1 text-[11px] text-slate-500 pb-1.5"><input type="checkbox" checked={f.includeTests} onChange={(e) => set({ includeTests: e.target.checked })} /> include test chats</label>
          <button onClick={() => load(f)} disabled={loading} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">{loading ? 'Loading…' : 'Apply'}</button>
          <div className="ml-auto flex gap-2">
            <a href={`/admin/api/markets/${MARKET}/reports/mtd-chats.xlsx?${query(f)}${reportTzQuery()}`} className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100">⬇ Excel</a>
            <button onClick={copyImage} disabled={!r || !!shooting} title="Copy the whole report as an image — paste it into Word, email or chat" className="rounded-lg border border-sky-300 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-800 hover:bg-sky-100 disabled:opacity-50">{shooting === 'copy' ? 'Copying…' : copied ? '✓ Copied' : '📋 Copy image'}</button>
            <button onClick={downloadImage} disabled={!r || !!shooting} title="Save the whole report as a PNG image" className="rounded-lg border border-sky-300 bg-sky-50 px-3 py-1.5 text-xs font-semibold text-sky-800 hover:bg-sky-100 disabled:opacity-50">{shooting === 'download' ? 'Saving…' : '📷 Image'}</button>
            <button onClick={printPdf} disabled={!r} className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-50">⬇ PDF</button>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5 text-[11px]">
          {([['mtd', 'Month to date'], ['prev', 'Last month'], ['7d', 'Last 7 days'], ['today', 'Today']] as const).map(([k, l]) => (
            <button key={k} onClick={() => preset(k)} className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-slate-600 hover:bg-slate-100">{l}</button>
          ))}
        </div>
        {err && <div className="mt-2 text-xs text-rose-600">{err}</div>}
      </div>

      {r && (
        <CaptionCtx.Provider value={{
          caption: `${MARKET} Market · ${dmy(r.from)} → ${dmy(r.to)} · Company: ${r.filters.company || 'All'} · Channel: ${r.filters.channel || 'All'} · Shift: ${r.filters.shift} · Handled by: ${r.filters.handled === 'all' ? 'All' : r.filters.handled === 'ai' ? 'AI' : 'human'}`,
          file: `mtd-${MARKET}-${r.from}_${r.to}${r.filters.company ? `-${r.filters.company}` : ''}`,
        }}>
        <div id="mtd-report" className="space-y-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">MTD Chat Report — {MARKET} Market</h2>
            <p className="text-[11px] text-slate-500">
              {dmy(r.from)} → {dmy(r.to)} ({r.days} day{r.days === 1 ? '' : 's'}, {getReportTz()}) · compared with {dmy(r.prevFrom)} → {dmy(r.prevTo)}
              {' · '}Company: {r.filters.company || 'All'} · Channel: {r.filters.channel || 'All'} · Shift: {r.filters.shift} · Handled by: {r.filters.handled === 'all' ? 'All' : r.filters.handled === 'ai' ? 'AI' : 'human'}{r.filters.includeTests ? ' · incl. test chats' : ''}
            </p>
            <p className="text-[10px] text-slate-400">Chats that reached the AI platform (web chat, Telegram): a conversation with a member message that day. Chats handled only in LiveChat are not included.</p>
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Kpi label="Total chats" value={fmt(r.totals.chats)} sub={<Delta pct={r.totals.deltaPct} />} />
            <Kpi label="Avg chats / day" value={fmt(r.totals.avgPerDay)} sub={<span className="text-slate-500">{dmy(r.from)} → {dmy(r.to)}</span>} />
            <Kpi label="Settled by AI" value={`${r.totals.aiSettledPct}%`} sub={<span className="text-slate-500">{fmt(r.totals.aiSettled)} by AI · {fmt(r.totals.toHuman)} to human</span>} />
            <Kpi label="Peak day" value={r.totals.peakDay ? fmt(r.totals.peakDay.chats) : '—'} sub={<span className="text-slate-500">{r.totals.peakDay ? dmy(r.totals.peakDay.date) : 'no chats'}</span>} />
          </div>

          <CopyCard title={r.hourly ? `${MARKET} Market — chats per hour (${dmy(r.from)})` : `${MARKET} Market — chats per day`}>
            <AreaChart points={points} />
          </CopyCard>

          <CopyCard title="Shift summary" right={<span className="text-[11px] text-slate-400">{getReportTz()} · click a shift for its topics</span>}>
            <div className="grid md:grid-cols-2 gap-3 items-start">
              {(['day', 'night'] as const).map((s) => (
                <button key={s} type="button" onClick={() => setOpenShift(openShift === s ? null : s)}
                  className={`text-left rounded-xl border p-3 ${s === 'day' ? 'border-amber-300 bg-amber-50/50' : 'border-indigo-300 bg-indigo-50/50'}`}>
                  <div className="text-sm font-semibold text-slate-800">{s === 'day' ? '☀ Day shift' : '🌙 Night shift'} <span className="text-[11px] font-normal text-slate-500">{shiftLabel(s)}</span></div>
                  <div className="mt-1 flex items-baseline gap-6">
                    <div><div className="text-2xl font-bold tabular-nums">{fmt(r.shifts[s].chats)}</div><div className="text-[11px] text-slate-500">chats</div></div>
                    <div className="min-w-0"><div className="text-sm font-semibold text-slate-800 truncate">{r.shifts[s].topics[0]?.topic ?? '—'}</div><div className="text-[11px] text-slate-500">top topic</div></div>
                  </div>
                  <div className="mt-1 text-[11px]"><Delta pct={r.shifts[s].deltaPct} /></div>
                  {(openShift === s) && <div className="mt-2"><TopicBars rows={r.shifts[s].topics} /></div>}
                  <div className="mt-1 text-[11px] font-semibold text-indigo-600 print:hidden">{openShift === s ? 'Hide topics ▲' : 'View topics ▼'}</div>
                </button>
              ))}
            </div>
            {!r.hourly && <>
              <div className="mt-4 mb-1 text-xs font-semibold text-slate-600">Chats per day by shift</div>
              <ShiftBars rows={r.daily} />
              <div className="flex justify-center gap-4 text-[11px] text-slate-600"><span><span className="inline-block w-3 h-3 bg-amber-500 align-middle mr-1" />Day</span><span><span className="inline-block w-3 h-3 bg-indigo-600 align-middle mr-1" />Night</span></div>
              <p className="mt-1 text-[10px] text-slate-400">Night = 00:00–06:59 and 19:00–23:59 of that date, so Day + Night = the day's chats.</p>
            </>}
          </CopyCard>

          <CopyCard title="Chat volume by brand" right={<span className="text-[11px] text-slate-400">hover a bar for every brand</span>}>
            <BrandBars data={r.brandDaily} />
            <div className="mt-1 flex flex-wrap justify-center gap-x-3 gap-y-1 text-[11px] text-slate-600">
              {r.brandDaily.brands.map((b, k) => <span key={b}><span className="inline-block w-3 h-3 align-middle mr-1 rounded-sm" style={{ background: BRAND_COLORS[k % BRAND_COLORS.length] }} />{b}</span>)}
            </div>
            <div className="mt-3 overflow-x-auto print:overflow-visible">
              <table className="text-[11px] whitespace-nowrap">
                <thead><tr className="text-slate-500"><th className="py-1 pr-3 text-left font-semibold">Brand — chats per day</th>{r.brandDaily.rows.map((d) => <th key={d.date} className="px-1.5 text-right font-medium">{dm(d.date)}</th>)}<th className="pl-2 text-right font-bold text-slate-700">Total</th></tr></thead>
                <tbody>
                  {r.brandDaily.brands.map((b, k) => (
                    <tr key={b} className="border-t border-line tabular-nums">
                      <td className="py-1 pr-3 font-medium text-slate-800"><span className="inline-block w-2.5 h-2.5 mr-1.5 rounded-sm align-middle" style={{ background: BRAND_COLORS[k % BRAND_COLORS.length] }} />{b}</td>
                      {r.brandDaily.rows.map((d) => <td key={d.date} className={`px-1.5 text-right ${d.byBrand[b] ? 'text-slate-700' : 'text-slate-300'}`}>{fmt(d.byBrand[b] ?? 0)}</td>)}
                      <td className="pl-2 text-right font-bold">{fmt(r.brandDaily.rows.reduce((a, d) => a + (d.byBrand[b] ?? 0), 0))}</td>
                    </tr>
                  ))}
                  <tr className="border-t-2 border-slate-300 tabular-nums font-bold">
                    <td className="py-1 pr-3">Total</td>
                    {r.brandDaily.rows.map((d) => <td key={d.date} className="px-1.5 text-right">{fmt(Object.values(d.byBrand).reduce((a, n) => a + n, 0))}</td>)}
                    <td className="pl-2 text-right">{fmt(r.totals.chats)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </CopyCard>

          <div className="grid lg:grid-cols-2 gap-4">
            <CopyCard title="Top topics"><TopicBars rows={r.topics.slice(0, 12)} /></CopyCard>
            <CopyCard title="By company"><SplitTable title="Company" rows={r.byBrand} /></CopyCard>
          </div>
          <CopyCard title="Post-chat forms" right={<span className="text-[11px] text-slate-400">the end-of-chat survey</span>}>
            <div className="grid sm:grid-cols-3 gap-3">
              <Kpi label="Post-chat forms" value={fmt(r.postChat.forms)} sub={<Delta pct={r.postChat.deltaPct} />} />
              <Kpi label="Submission rate" value={`${r.postChat.submissionRate}%`} sub={<span className="text-slate-500">{fmt(r.postChat.forms)} forms · {fmt(r.totals.chats)} chats</span>} />
              <Kpi label="Resolved in chat" value={`${r.postChat.resolvedPct}%`} sub={<span className="text-slate-500">{fmt(r.postChat.resolvedYes)} / {fmt(r.postChat.resolvedAnswered)} said yes</span>} />
            </div>
            <div className="mt-3">
              <AreaChart points={r.postChat.hourly
                ? r.postChat.hourly.map((h) => ({ label: hh(h.hour), full: `${dmy(r.from)} ${hh(h.hour)}`, value: h.forms }))
                : r.postChat.daily.map((d) => ({ label: dm(d.date), full: dmy(d.date), value: d.forms }))} unit="forms" />
            </div>
          </CopyCard>

          <CopyCard title="Top questions & answers" right={<span className="text-[11px] text-slate-400">end-of-chat survey · shift / handled-by filters don't apply</span>}>
            <div className="space-y-3">{r.survey.map((q) => <SurveyTable key={q.question} q={q} />)}</div>
          </CopyCard>

          <div className="grid lg:grid-cols-2 gap-4">
            <CopyCard title="By channel"><SplitTable title="Channel" rows={r.byChannel} /></CopyCard>
            <CopyCard title="Daily table">
              <div className="max-h-72 overflow-auto print:max-h-none print:overflow-visible">
                <table className="w-full text-xs">
                  <thead><tr className="text-left text-slate-500"><th className="py-1">Date</th><th className="text-right">Chats</th><th className="text-right">Day</th><th className="text-right">Night</th><th className="text-right">By AI</th><th className="text-right">To human</th></tr></thead>
                  <tbody>{r.daily.map((d) => <tr key={d.date} className="border-t border-line tabular-nums"><td className="py-1">{dmy(d.date)}</td><td className="text-right font-semibold">{fmt(d.chats)}</td><td className="text-right">{fmt(d.day)}</td><td className="text-right">{fmt(d.night)}</td><td className="text-right">{fmt(d.ai)}</td><td className="text-right">{fmt(d.human)}</td></tr>)}</tbody>
                </table>
              </div>
            </CopyCard>
          </div>
        </div>
        </CaptionCtx.Provider>
      )}
    </div>
  );
}

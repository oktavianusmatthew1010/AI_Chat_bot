'use client';
import { createPortal } from 'react-dom';
import { CompanyBusinessHoursEditor, MarketBusinessHoursCard } from './business-hours';
import { ChatsReportView } from './contacts';
import { LeadButton } from './leads';
import { ChatTickets, ticketStatusMeta } from './tickets';
import { downloadCsv } from './agent-reports';
import { CodarySyncCard } from './codary-sync';
import { SurveyFormEditor } from './survey-form';
import { KnowledgeReview } from './knowledge-review';
import { KnowledgeWeb } from './kb-web';
import { withKbDuplicateCheck } from './kb-duplicate';
import { confirmDialog, promptDialog } from '../lib/dialog';
import { showToast } from '../lib/toast';
import { AgentActivityReport, AgentPerformanceReport, ChatsHeatmapReport, ConcurrencyReport, ResponseTimesReport } from './agent-reports';
import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { CONV_CHANGED_EVENT, onChatsChanged, pollWhileVisible } from '../lib/live-events';
import { api, MARKET, type Role, type CorrectionCandidate, type HandoffRow, type KnowledgeChunk, type KbSearchResult, type SimulateResult, type CompanyRow, type FastReply, type CannedLang, type AiReview, type OaChatLink, type AiErrorTotals, AI_ERROR_CATEGORIES, reqAiReportText, copyText } from '../lib/api';
import { BarChart, Card, Donut, Gauge, LineChart, StatCard } from './charts';
import { agentFrt, silentGaps, fmtDur } from '../lib/frt';
import { BrandBadge, refreshBrandColors } from './brand-badge';
import { chatLink, chatIdFromUrl, openChatLink } from '../lib/chat-link';
import { MtdChatReport } from './mtd-report';
import { ChatRatingsReport } from './rating-report';
import { AiErrorsReport } from './ai-errors-report';

// URLs in an internal note are clickable (owner 2026-10-21): a dashboard chat
// link opens that chat in place; any other link opens in a new tab.
const NOTE_URL_RE = /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/g;
function NoteText({ text }: { text: string }) {
  const parts = text.split(NOTE_URL_RE);
  return (
    <>
      {parts.map((p, i) => {
        if (i % 2 === 0) return <React.Fragment key={i}>{p}</React.Fragment>;
        const chat = chatIdFromUrl(p);
        return (
          <a key={i} href={p} target="_blank" rel="noopener noreferrer" className="font-medium text-orange-800 underline break-all hover:text-orange-600"
            onClick={(e) => { if (chat != null) { e.preventDefault(); openChatLink(chat); } }}>
            {chat != null ? `💬 Chat #${chat}` : p}
          </a>
        );
      })}
    </>
  );
}
async function copyChatLink(id: number): Promise<void> {
  const url = chatLink(id);
  try { await navigator.clipboard.writeText(url); showToast(`Link to chat #${id} copied — paste it in an internal note.`); }
  catch { window.prompt('Copy the link to this chat:', url); } // clipboard blocked → copy by hand
}
import { CodaryPanel } from './codary-panel';
import { appendToDraft, codaryImageFile, codaryLangMatches, marketLocalLang, DEFAULT_LOCAL, type MarketLocal } from '../lib/codary-panel';
import { CannedResponsePicker, HashSuggestList, hashSuggestions, hashTokenAt, FastReplyBar, type HashSuggestion } from './canned-responses';
import { useTranscriptTranslation, TranslateToggle, TranslationLine, TranslateButton } from './translate';
import { AGENT_STATUS, AGENT_STATUS_ORDER } from '../lib/agent-status';
import { reportTimeZone, reportToday, reportTzText, getReportTz } from '../lib/report-tz';
import { PluginStudio } from './plugin-studio';

// ── Settings controls (MODULE-LEVEL so React keeps the same DOM nodes across
// re-renders — defining them inside <Settings> remounted the <input> on every
// change, which broke continuous slider dragging). They read cur/set/canEdit
// from context. ─────────────────────────────────────────────────────────────
type SetCtx = { cur: (k: string, def: any) => any; set: (k: string, v: any) => void; canEdit: boolean };
const SettingsCtx = createContext<SetCtx>({ cur: () => undefined, set: () => {}, canEdit: false });

function Sel({ k, opts, def }: { k: string; opts: [string, string][]; def: string }) {
  const { cur, set, canEdit } = useContext(SettingsCtx);
  return (
    <select value={cur(k, def)} disabled={!canEdit} onChange={(e) => set(k, e.target.value)} className="bg-slate-50 border border-line rounded-lg px-3 py-2 text-sm w-full text-slate-800">
      {opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
}
function Seg({ k, def, opts }: { k: string; def: any; opts: Array<[string | number, string]> }) {
  const { cur, set, canEdit } = useContext(SettingsCtx);
  return (
    <div className="inline-flex rounded-xl bg-slate-100 p-1 gap-1">
      {opts.map(([v, l]) => {
        const active = String(cur(k, def)) === String(v);
        return <button key={String(v)} type="button" disabled={!canEdit} onClick={() => set(k, v)}
          className={`px-3.5 py-1.5 rounded-lg text-sm font-semibold transition ${active ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>{l}</button>;
      })}
    </div>
  );
}
function Toggle({ k, def }: { k: string; def: boolean }) {
  const { cur, set, canEdit } = useContext(SettingsCtx);
  const on = Boolean(cur(k, def));
  return <button type="button" disabled={!canEdit} onClick={() => set(k, !on)}
    className={`relative w-12 h-7 rounded-full transition-colors ${on ? 'bg-indigo-600' : 'bg-slate-300'} ${!canEdit ? 'opacity-60' : ''}`}>
    <span className={`absolute top-0.5 left-0.5 w-6 h-6 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-5' : ''}`} />
  </button>;
}
// An on/off setting shown as "Active" / "Not active" (Auto FRT, TKT-1013); stored as a boolean.
function ActiveSel({ k, def }: { k: string; def: boolean }) {
  const { cur, set, canEdit } = useContext(SettingsCtx);
  const on = cur(k, def) === true;
  return (
    <select value={on ? 'active' : 'inactive'} disabled={!canEdit} onChange={(e) => set(k, e.target.value === 'active')}
      className={`border rounded-lg px-3 py-2 text-sm w-full font-semibold ${on ? 'bg-emerald-50 border-emerald-300 text-emerald-700' : 'bg-slate-50 border-line text-slate-600'}`}>
      <option value="active">Active</option>
      <option value="inactive">Not active</option>
    </select>
  );
}
function Slider({ k, def, min, max, step }: { k: string; def: number; min: number; max: number; step?: number; fmt?: (n: number) => string }) {
  const { cur, set, canEdit } = useContext(SettingsCtx);
  const v = Number(cur(k, def));
  const pct = Math.max(0, Math.min(100, ((v - min) / (max - min)) * 100));
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  return <div className="flex items-center gap-3">
    <input type="range" className="slider flex-1" style={{ ['--pct' as any]: `${pct}%` }} min={min} max={max} step={step ?? 1} value={v} disabled={!canEdit} onChange={(e) => set(k, Number(e.target.value))} />
    <input type="number" min={min} max={max} step={step ?? 1} value={v} disabled={!canEdit}
      onChange={(e) => { if (e.target.value === '') return; set(k, clamp(Number(e.target.value))); }}
      className="w-[72px] shrink-0 text-center text-sm font-bold text-slate-800 bg-slate-50 border border-line rounded-lg py-1.5 focus:border-indigo-500" />
  </div>;
}
function NumInput({ k, def, step, min, max }: { k: string; def: number; step?: number; min?: number; max?: number }) {
  const { cur, set, canEdit } = useContext(SettingsCtx);
  return <input type="number" value={cur(k, def)} step={step} min={min} max={max} disabled={!canEdit} onChange={(e) => set(k, Number(e.target.value))} className="bg-slate-50 border border-line rounded-lg px-3 py-2 text-sm w-full text-slate-800" />;
}
function Str({ k, placeholder }: { k: string; placeholder?: string }) {
  const { cur, set, canEdit } = useContext(SettingsCtx);
  return <input value={cur(k, '')} disabled={!canEdit} placeholder={placeholder} onChange={(e) => set(k, e.target.value)} className="bg-slate-50 border border-line rounded-lg px-3 py-2 text-sm w-full text-slate-800" />;
}
function Txt({ k, placeholder }: { k: string; placeholder?: string }) {
  const { cur, set, canEdit } = useContext(SettingsCtx);
  return <textarea value={cur(k, '')} disabled={!canEdit} placeholder={placeholder} rows={4} onChange={(e) => set(k, e.target.value)} className="bg-slate-50 border border-line rounded-lg px-3 py-2 text-sm w-full text-slate-800" />;
}

function useConfigMap() {
  const [map, setMap] = useState<Record<string, any>>({});
  const reload = async () => {
    const c = await api.config();
    const m: Record<string, any> = {};
    c.config.forEach((x) => { m[x.key] = x.value; });
    setMap(m);
  };
  useEffect(() => { void reload(); }, []);
  return { map, reload };
}

// ─── OVERVIEW ───────────────────────────────────────────────
// Friendly labels for the fixed intent taxonomy (src/pipeline/stages/intent.ts).
// Anything not listed (e.g. 'greeting', 'other') falls back to a humanized
// version of the raw intent code rather than needing every case listed here.
const INTENT_LABELS: Record<string, string> = {
  balance_inquiry: 'Balance inquiries',
  deposit_not_credited: 'Deposit not credited',
  withdrawal_delayed: 'Withdrawal delays',
  bonus_not_credited: 'Bonus not credited',
  free_spins_not_credited: 'Free spins not credited',
  password_reset: 'Password reset',
  kyc_verification: 'KYC verification',
  otp_not_received: 'OTP not received',
  account_locked: 'Account locked',
  balance_discrepancy: 'Balance discrepancy',
  promo_tnc: 'Promo terms & conditions',
  bet_not_settled: 'Bets not settled',
  change_contact: 'Change contact details',
  faq_how_to: 'General how-to questions',
  bonus_rollover: 'Bonus rollover rules',
};
// 5-category sentiment taxonomy (src/pipeline/stages/emotion.ts). Legacy
// 'negative' rows (written before this taxonomy existed) display as Frustrated.
const SENTIMENT_META: Record<string, { emoji: string; label: string }> = {
  positive: { emoji: '😊', label: 'Positive' },
  neutral: { emoji: '😐', label: 'Neutral' },
  frustrated: { emoji: '😞', label: 'Frustrated' },
  angry: { emoji: '😡', label: 'Angry' },
  critical: { emoji: '🚨', label: 'Critical' },
  negative: { emoji: '😞', label: 'Frustrated' },
};
function sentimentBadge(s: string | null | undefined): string {
  if (!s) return '';
  const m = SENTIMENT_META[s];
  return m ? ` · ${m.emoji} ${m.label}` : ` · ${s}`;
}

function intentLabel(intent: string): string {
  if (INTENT_LABELS[intent]) return INTENT_LABELS[intent];
  return intent.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function fmtBucketLabel(t: string, bucket: 'hour' | 'day'): string {
  // t is "YYYY-MM-DD HH24:00"
  const d = new Date(t.replace(' ', 'T') + ':00Z');
  if (isNaN(d.getTime())) return t;
  return bucket === 'hour'
    ? d.toLocaleTimeString(undefined, { hour: 'numeric', hour12: true })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

// Daily summary (owner request 2026-10-01): chats today, how many went to a
// human, how many the AI settled — overall and per brand / channel.
function DailySummaryCard({ market = MARKET }: { market?: string }) {
  const [date, setDate] = useState('');
  const [includeTests, setIncludeTests] = useState(false);
  const [d, setD] = useState<import('../lib/api').DailySummary | null>(null);
  const [err, setErr] = useState('');
  // Click any number → the chats behind it (owner request 2026-10-06).
  const [drill, setDrill] = useState<{ title: string; brand?: string; channel?: string; kind: 'all' | 'human' | 'ai' } | null>(null);
  const [openConv, setOpenConv] = useState<number | null>(null);
  const [canAct, setCanAct] = useState(false); // viewers get the chat read-only
  // Tickets raised that day → their list with live status (owner request 2026-10-07).
  const [ticketList, setTicketList] = useState<Awaited<ReturnType<typeof api.aiTickets>>['tickets'] | null | 'loading'>(null);
  const openTickets = () => { if (!d) return; setTicketList('loading'); api.aiTickets({ from: d.date, to: d.date }).then((r) => setTicketList(r.ok ? r.tickets : [])).catch(() => setTicketList([])); };
  useEffect(() => { api.me().then((m) => setCanAct(m.role === 'owner' || m.role === 'manager')).catch(() => {}); }, []);
  const load = () => { setErr(''); api.dailySummary(date || undefined, includeTests, market).then((r) => { setD(r.daily); if (!date) setDate(r.daily.date); }).catch(() => setErr('Could not load the daily summary')); };
  useEffect(load, [date, includeTests, market]);
  useEffect(() => { const id = setInterval(load, 60_000); return () => clearInterval(id); }, [date, includeTests, market]);
  const num = (n: number, cls: string, title: string, f: { brand?: string; channel?: string; kind: 'all' | 'human' | 'ai' }) => (
    <button type="button" disabled={!n} onClick={() => setDrill({ title, ...f })} title={n ? 'Show these chats' : undefined}
      className={`tabular-nums ${cls} ${n ? 'underline decoration-dotted underline-offset-2 hover:decoration-solid hover:text-indigo-600 cursor-pointer' : 'cursor-default'}`}>{n}</button>
  );
  const row = (dim: 'brand' | 'channel') => (r: import('../lib/api').DailySummaryRow) => (
    <tr key={r.key} className="border-b border-slate-100 last:border-0">
      <td className="py-1.5 text-slate-800">{r.key}</td>
      <td className="text-right">{num(r.chats, '', `${r.key} — all chats`, { [dim]: r.key, kind: 'all' })}</td>
      <td className="text-right">{num(r.escalated, 'text-amber-700', `${r.key} — escalated to human`, { [dim]: r.key, kind: 'human' })}</td>
      <td className="text-right">{num(r.aiSettled, 'text-emerald-700', `${r.key} — settled by AI`, { [dim]: r.key, kind: 'ai' })}</td>
      <td className="text-right tabular-nums text-slate-500">{r.chats ? Math.round((r.aiSettled / r.chats) * 100) : 0}%</td>
    </tr>
  );
  const table = (title: string, rows: import('../lib/api').DailySummaryRow[], dim: 'brand' | 'channel') => (
    <div>
      <div className="text-xs font-semibold text-slate-500 mb-1">{title}</div>
      <table className="w-full text-sm">
        <thead><tr className="text-slate-400 text-xs text-left border-b border-slate-200"><th className="py-1 font-medium"></th><th className="text-right font-medium">Chats</th><th className="text-right font-medium">To human</th><th className="text-right font-medium">AI settled</th><th className="text-right font-medium">AI %</th></tr></thead>
        <tbody>{rows.length ? rows.map(row(dim)) : <tr><td colSpan={5} className="py-3 text-center text-slate-400">No chats</td></tr>}</tbody>
      </table>
    </div>
  );
  const clickCard = (kind: 'all' | 'human' | 'ai', title: string, card: React.ReactNode) => (
    <button type="button" onClick={() => setDrill({ title, kind })} className="text-left rounded-xl transition hover:-translate-y-0.5 hover:shadow-md focus:outline-none focus:ring-2 focus:ring-indigo-200" title="Show these chats">{card}</button>
  );
  const list = (d?.list ?? []).filter((c) => (!drill?.brand || c.brand === drill.brand) && (!drill?.channel || c.channel === drill.channel)
    && (drill?.kind === 'all' || (drill?.kind === 'human' ? c.escalated : !c.escalated)));
  const exportCsv = () => downloadCsv(`daily-${d?.date}-${(drill?.title ?? 'chats').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.csv`, [
    ['Chat #', `First message (${getReportTz()})`, 'Customer', 'Brand', 'Channel', 'Result', 'Handoff reason', 'Agent', 'Last message'],
    ...list.map((c) => [c.conversationId, new Date(Date.parse(c.firstAt) + 8 * 3_600_000).toISOString().slice(0, 19).replace('T', ' '), c.customer, c.brand, c.channel, c.escalated ? 'To human' : 'AI settled', c.reason, c.agent, c.lastText]),
  ]);
  return (
    <>
      {openConv != null && <ConversationModal id={openConv} canEdit={canAct} onClose={() => setOpenConv(null)} />}
      {ticketList && openConv == null && (
        <div className="fixed inset-0 z-[55] flex items-center justify-center bg-slate-900/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) setTicketList(null); }}>
          <div className="flex max-h-[85vh] w-full max-w-4xl flex-col rounded-xl bg-white shadow-2xl">
            <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3">
              <div><div className="text-sm font-semibold text-slate-900">Tickets raised by the AI</div><div className="text-[11px] text-slate-400">{ticketList === 'loading' ? 'Loading live status…' : `${ticketList.length} ticket${ticketList.length === 1 ? '' : 's'}`} · {d?.date} ({getReportTz()}) · click a ticket to open it in the ticketing system, or a chat # to read it</div></div>
              <button type="button" onClick={() => setTicketList(null)} className="text-lg leading-none text-slate-400 hover:text-slate-700">✕</button>
            </div>
            <div className="overflow-y-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-white"><tr className="border-b border-slate-200 text-left text-xs text-slate-400">
                  <th className="px-5 py-2 font-medium">Ticket</th><th className="font-medium">Status</th><th className="font-medium">Chat</th><th className="font-medium">Member</th><th className="font-medium">Transaction ID</th><th className="pr-5 font-medium">Latest comment</th>
                </tr></thead>
                <tbody>
                  {ticketList !== 'loading' && ticketList.map((t) => { const st = ticketStatusMeta(t.live?.status); return (
                    <tr key={t.ticketRef} className="border-b border-slate-100 align-top">
                      <td className="px-5 py-2"><a href={t.url} target="_blank" rel="noopener noreferrer" className="font-mono font-semibold text-indigo-600 hover:underline">{t.ticketRef} ↗</a><div className="text-[10px] text-slate-400">{new Date(t.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div></td>
                      <td className="py-2"><span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${st.cls}`}>{st.label}</span></td>
                      <td className="py-2">{t.conversationId ? <button type="button" onClick={() => setOpenConv(t.conversationId)} className="font-medium text-indigo-600 hover:underline">#{t.conversationId}</button> : '—'}</td>
                      <td className="py-2"><div className="font-medium text-slate-800">{t.username ?? t.customer ?? '—'}</div><BrandBadge name={t.brand} size="xs" /></td>
                      <td className="py-2 font-mono text-xs text-slate-600">{t.transactionId ?? <span className="font-sans text-slate-400">none on record</span>}</td>
                      <td className="max-w-[16rem] truncate py-2 pr-5 text-xs text-slate-600" title={t.live?.lastComment?.body ?? ''}>{t.live?.lastComment ? `${t.live.lastComment.author}: ${t.live.lastComment.body}` : <span className="text-slate-400">No comments yet</span>}</td>
                    </tr>
                  ); })}
                  {ticketList !== 'loading' && !ticketList.length && <tr><td colSpan={6} className="py-8 text-center text-slate-400">No tickets raised by the AI on this day.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
      {/* Rendered OUTSIDE the Card: its entry animation creates a containing
          block that would trap a position:fixed overlay inside the card.
          Hidden while a chat from it is open; closing the chat returns to the list. */}
      {drill && d && openConv == null && (
        <div className="fixed inset-0 z-[55] flex items-center justify-center bg-slate-900/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) setDrill(null); }}>
          <div className="flex max-h-[85vh] w-full max-w-4xl flex-col rounded-xl bg-white shadow-2xl">
            <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3">
              <div><div className="text-sm font-semibold text-slate-900">{drill.title}</div><div className="text-[11px] text-slate-400">{list.length} chat{list.length === 1 ? '' : 's'} · {d.date} ({getReportTz()}) · click a chat to open it</div></div>
              <div className="flex items-center gap-2">
                <button type="button" onClick={exportCsv} disabled={!list.length} className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-700 disabled:opacity-40">⤓ Export CSV</button>
                <button type="button" onClick={() => setDrill(null)} className="text-lg leading-none text-slate-400 hover:text-slate-700">✕</button>
              </div>
            </div>
            <div className="overflow-y-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-white"><tr className="border-b border-slate-200 text-left text-xs text-slate-400">
                  <th className="px-5 py-2 font-medium">Time</th><th className="font-medium">Customer</th><th className="font-medium">Channel</th><th className="font-medium">Result</th><th className="pr-5 font-medium">Last message</th>
                </tr></thead>
                <tbody>
                  {list.map((c) => (
                    <tr key={c.conversationId} onClick={() => setOpenConv(c.conversationId)} className="cursor-pointer border-b border-slate-100 hover:bg-indigo-50/50">
                      <td className="whitespace-nowrap px-5 py-2 text-xs tabular-nums text-slate-500">{new Date(c.firstAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}<div className="text-[10px] text-slate-400">#{c.conversationId}</div></td>
                      <td className="py-2"><div className="font-medium text-slate-800">{c.customer}</div><BrandBadge name={c.brand} size="xs" /></td>
                      <td className="text-xs text-slate-500">{c.channel}</td>
                      <td className="text-xs">{c.escalated
                        ? <span><span className="rounded bg-amber-50 px-1.5 py-0.5 font-semibold text-amber-700">To human</span>{c.agent && <span className="ml-1 text-slate-500">👤 {c.agent}</span>}{c.reason && <div className="mt-0.5 text-[10px] text-slate-400">{c.reason}</div>}</span>
                        : <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-semibold text-emerald-700">AI settled</span>}</td>
                      <td className="max-w-[18rem] truncate pr-5 text-xs text-slate-600" title={c.lastText ?? ''}>{c.lastText ?? '—'}</td>
                    </tr>
                  ))}
                  {!list.length && <tr><td colSpan={5} className="py-8 text-center text-slate-400">No chats.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    <Card title="Daily summary" right={
      <div className="flex items-center gap-3 text-xs">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="border border-slate-300 rounded-lg px-2 py-1 text-slate-700" />
        <label className="flex items-center gap-1 text-slate-500"><input type="checkbox" checked={includeTests} onChange={(e) => setIncludeTests(e.target.checked)} /> include test chats</label>
      </div>
    }>
      {err ? <div className="text-red-600 text-sm">{err}</div> : !d ? <div className="text-slate-500 text-sm">Loading…</div> : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {clickCard('all', 'All chats', <StatCard label="Chats" value={d.chats} sub={`${d.date} · ${reportTzText()} · click for the list`} />)}
            {clickCard('human', 'Escalated to human', <StatCard label="Escalated to human" value={d.escalated} accent="#f59e0b" sub={`${d.escalatedPct}% of chats`} />)}
            {clickCard('ai', 'Settled by AI', <StatCard label="Settled by AI" value={d.aiSettled} accent="#10b981" sub={`${d.aiSettledPct}% of chats`} />)}
            <button type="button" onClick={openTickets} className="text-left rounded-xl transition hover:-translate-y-0.5 hover:shadow-md focus:outline-none focus:ring-2 focus:ring-indigo-200" title="Show the tickets">
              <StatCard label="Tickets raised" value={d.ticketsRaised ?? 0} accent="#6366f1" sub="WD DELAY · click for the list" />
            </button>
          </div>
          <div className="grid md:grid-cols-2 gap-6">
            {table('By brand', d.byBrand, 'brand')}
            {table('By channel', d.byChannel, 'channel')}
          </div>
        </div>
      )}
    </Card>
    </>
  );
}

// Overview → Top User Intents: the chats behind one row (owner 2026-10-29:
// "add the link url, so i can view the detail report"). Its own link,
// /?intent=<intent>&range=<range>, opens it again (Copy link).
function IntentChatsModal({ intent, range, onClose }: { intent: string; range: string; onClose: () => void }) {
  const [list, setList] = useState<Awaited<ReturnType<typeof api.intentChats>>['report']['chats'] | null>(null);
  const [err, setErr] = useState('');
  const [openConv, setOpenConv] = useState<number | null>(null);
  const [canAct, setCanAct] = useState(false); // viewers get the chat read-only
  const [copied, setCopied] = useState(false);
  useEffect(() => { api.me().then((m) => setCanAct(m.role === 'owner' || m.role === 'manager')).catch(() => {}); }, []);
  useEffect(() => { setList(null); setErr(''); api.intentChats(range, intent).then((r) => (r.ok ? setList(r.report.chats) : setErr(r.reason ?? 'Could not load the chats'))).catch(() => setErr('Could not load the chats')); }, [intent, range]);
  const link = typeof window === 'undefined' ? '' : `${window.location.origin}${window.location.pathname}?intent=${encodeURIComponent(intent)}&range=${range}`;
  const copy = () => { void navigator.clipboard?.writeText(link).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {}); };
  const ai = list?.filter((c) => !c.escalated).length ?? 0;
  if (openConv != null) return <ConversationModal id={openConv} canEdit={canAct} onClose={() => setOpenConv(null)} />;
  return (
    <div className="fixed inset-0 z-[55] flex items-center justify-center bg-slate-900/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="flex max-h-[85vh] w-full max-w-4xl flex-col rounded-xl bg-white shadow-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3">
          <div>
            <div className="text-sm font-semibold text-slate-900">{intentLabel(intent)}</div>
            <div className="text-[11px] text-slate-400">{list ? `${list.length} chat${list.length === 1 ? '' : 's'} · ${ai} settled by AI (${list.length ? Math.round((ai / list.length) * 1000) / 10 : 0}%) · last ${range} · click a chat to open it` : `last ${range}`}</div>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={copy} title={link} className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold text-slate-700">{copied ? '✓ Copied' : '🔗 Copy link'}</button>
            <button type="button" onClick={onClose} className="text-lg leading-none text-slate-400 hover:text-slate-700">✕</button>
          </div>
        </div>
        <div className="overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-white"><tr className="border-b border-slate-200 text-left text-xs text-slate-400">
              <th className="px-5 py-2 font-medium">Time</th><th className="font-medium">Customer</th><th className="font-medium">Result</th><th className="pr-5 font-medium">Last message</th>
            </tr></thead>
            <tbody>
              {list?.map((c) => (
                <tr key={c.conversationId} onClick={() => setOpenConv(c.conversationId)} className="cursor-pointer border-b border-slate-100 hover:bg-indigo-50/50">
                  <td className="whitespace-nowrap px-5 py-2 text-xs tabular-nums text-slate-500">{new Date(c.firstAt).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}<div className="text-[10px] text-slate-400">#{c.conversationId}</div></td>
                  <td className="py-2"><div className="font-medium text-slate-800">{c.customer}</div><BrandBadge name={c.brand} size="xs" /></td>
                  <td className="text-xs">{c.escalated
                    ? <span><span className="rounded bg-amber-50 px-1.5 py-0.5 font-semibold text-amber-700">To human</span>{c.agent && <span className="ml-1 text-slate-500">👤 {c.agent}</span>}{c.reason && <div className="mt-0.5 text-[10px] text-slate-400">{c.reason}</div>}</span>
                    : <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-semibold text-emerald-700">AI settled</span>}</td>
                  <td className="max-w-[18rem] truncate pr-5 text-xs text-slate-600" title={c.lastText ?? ''}>{c.lastText ?? '—'}</td>
                </tr>
              ))}
              {!list && <tr><td colSpan={4} className={`py-8 text-center ${err ? 'text-red-600' : 'text-slate-400'}`}>{err || 'Loading…'}</td></tr>}
              {list && !list.length && <tr><td colSpan={4} className="py-8 text-center text-slate-400">No chats.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function Overview() {
  const [range, setRange] = useState<'24h' | '7d' | '30d'>('7d');
  const [rep, setRep] = useState<any>(null);
  const [sources, setSources] = useState<number | null>(null);
  const [hl, setHl] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  // AI CS error rate (owner 2026-10-23): reviewed errors / AI conversations in the range.
  const [aiErr, setAiErr] = useState<AiErrorTotals | null>(null);
  // Top User Intents row → its chats; /?intent=…&range=… opens it from a link.
  const [intentOpen, setIntentOpen] = useState<string | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const i = q.get('intent'), r = q.get('range');
    if (r === '24h' || r === '7d' || r === '30d') setRange(r);
    if (i && /^[a-z0-9_]{1,64}$/.test(i)) setIntentOpen(i);
  }, []);
  const openIntent = (i: string) => { setIntentOpen(i); window.history.replaceState(null, '', `${window.location.pathname}?intent=${encodeURIComponent(i)}&range=${range}`); };
  const closeIntent = () => { setIntentOpen(null); window.history.replaceState(null, '', window.location.pathname); };
  const load = () => {
    setLoading(true);
    void api.reports(range).then((r) => { setRep(r.report); setLoading(false); }).catch(() => setLoading(false));
    void api.aiErrorRate(range).then((r) => setAiErr(r.totals)).catch(() => setAiErr(null));
    void api.knowledge().then((r) => setSources(r.sources.length)).catch(() => setSources(null));
  };
  useEffect(load, [range]);
  useEffect(() => {
    const tick = () => api.health().then((h) => setHl(h.health)).catch(() => {});
    void tick(); const id = setInterval(tick, 10000); return () => clearInterval(id);
  }, []);

  const t = rep?.totals;
  const bucket: 'hour' | 'day' = range === '24h' ? 'hour' : 'day';
  const csat = rep?.csat;
  const csatNegativeTotal = csat ? csat.frustrated + csat.angry + csat.critical : 0;
  const sentimentTotal = csat ? csat.positive + csat.neutral + csatNegativeTotal : 0;
  const negativeSentimentPct = sentimentTotal > 0 ? Math.round((csatNegativeTotal / sentimentTotal) * 100) : 0;
  const dist: Array<{ star: number; n: number }> = rep?.stars?.dist ?? [];
  const positiveFeedback = dist.filter((d) => d.star >= 4).reduce((s, d) => s + d.n, 0);
  const negativeFeedback = dist.filter((d) => d.star <= 2).reduce((s, d) => s + d.n, 0);

  const convPerDay: Array<{ t: string; count: number }> = rep?.conversationsPerDay ?? [];
  const avgConvPerBucket = convPerDay.length ? Math.round((convPerDay.reduce((s, d) => s + d.count, 0) / convPerDay.length) * 10) / 10 : 0;
  const answeredSeries = (rep?.volume ?? []).map((v: any) => ({ t: v.t, a: v.inbound > 0 ? Math.round((v.autoSent / v.inbound) * 1000) / 10 : 0 }));

  return (
    <div className="space-y-4">
      {intentOpen && <IntentChatsModal intent={intentOpen} range={range} onClose={closeIntent} />}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex gap-2 items-center flex-wrap">
          {(['24h', '7d', '30d'] as const).map((r) => (
            <button key={r} onClick={() => setRange(r)} className={`px-3 py-1.5 rounded-lg text-sm ${range === r ? 'bg-indigo-600 text-white' : 'bg-white text-slate-700 border border-slate-200'}`}>{r}</button>
          ))}
        </div>
        <button onClick={load} className="text-xs text-indigo-600 hover:text-indigo-500">↻ Refresh</button>
      </div>

      <DailySummaryCard />

      {loading || !rep ? <div className="text-slate-500 text-sm">Loading…</div> : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <StatCard label="Conversations" value={t.conversations} />
            <StatCard label="Messages / Conv" value={t.avgMessagesPerConversation} />
            <StatCard label="Successfully Answered" value={`${t.deflectionPct}%`} accent="#10b981" />
            <StatCard label="Negative Sentiment" value={`${negativeSentimentPct}%`} accent={negativeSentimentPct > 20 ? '#ef4444' : '#f59e0b'} sub={`of ${sentimentTotal} scored messages`} />
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <StatCard label="Positive Feedback" value={positiveFeedback} accent="#10b981" sub="4-5★ ratings" />
            <StatCard label="Negative Feedback" value={negativeFeedback} accent="#ef4444" sub="1-2★ ratings" />
            <StatCard label="Escalations" value={`${t.escalationPct}%`} accent="#f59e0b" sub="risk → human" />
            <StatCard label="Sources" value={sources ?? '—'} sub="knowledge base" />
          </div>
          {aiErr && (
            <div>
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">AI CS error rate · last {range}</div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <StatCard label="Total AI conversations" value={aiErr.aiConversations.toLocaleString()} sub={`${aiErr.reviewed} reviewed (${aiErr.reviewedPct}%) · test chats excluded`} />
                <StatCard label="Conversations with confirmed errors" value={aiErr.errors.toLocaleString()} accent="#ef4444" sub={`${aiErr.notErrors} reviewed as not an error`} />
                <StatCard label="AI CS error rate" value={`${aiErr.errorRatePct}%`} accent={aiErr.errorRatePct >= 5 ? '#ef4444' : aiErr.errorRatePct > 0 ? '#f59e0b' : '#10b981'} sub={`confirmed errors ÷ AI conversations${aiErr.samplePct != null && aiErr.samplePct < 100 && aiErr.estErrorRatePct != null ? ` · est. ${aiErr.estErrorRatePct}% of all AI chats (sample review)` : ''}`} />
              </div>
            </div>
          )}

          <Card title="Conversations Per Day" right={<span className="text-xs text-slate-500">{avgConvPerBucket} avg per {bucket}</span>}>
            <BarChart data={convPerDay.map((d) => ({ label: fmtBucketLabel(d.t, bucket), value: d.count }))} />
          </Card>

          <ConversationVolumeCard />

          <Card title="Questions Successfully Answered" right={<span className="text-xs text-slate-500">{t.deflectionPct}% overall</span>}>
            <LineChart data={answeredSeries.map((d: any) => ({ t: fmtBucketLabel(d.t, bucket), a: d.a }))} />
            <div className="text-[11px] text-slate-400 mt-1">% of inbound messages the AI answered automatically, per {bucket}</div>
          </Card>

          <Card title="Top User Intents">
            {!rep.topIntents?.length ? <div className="text-slate-500 text-sm">No conversations yet</div> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-[11px] uppercase tracking-wide text-slate-400 border-b border-line">
                      <th className="pb-2 font-medium">Intent</th>
                      <th className="pb-2 font-medium text-right">Conversations</th>
                      <th className="pb-2 font-medium text-right">AI Resolution</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rep.topIntents.map((r: any) => (
                      <tr key={r.intent} className="border-b border-line last:border-0">
                        <td className="py-2"><button type="button" onClick={() => openIntent(r.intent)} className="text-left text-indigo-600 hover:underline">{intentLabel(r.intent)}</button></td>
                        <td className="py-2 text-right"><button type="button" onClick={() => openIntent(r.intent)} className="text-slate-700 underline decoration-dotted underline-offset-2 hover:text-indigo-600">{r.conversations}</button></td>
                        <td className="py-2 text-right font-medium" style={{ color: r.resolutionPct >= 70 ? '#10b981' : r.resolutionPct >= 40 ? '#f59e0b' : '#ef4444' }}>{r.resolutionPct}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="text-[11px] text-slate-400 mt-2">One topic per chat (its most specific intent), test chats left out. AI Resolution = chats not handed to a human ÷ chats — the same count as the MTD report's Top topics. Click an intent to see its chats.</div>
          </Card>

          <div className="grid md:grid-cols-3 gap-3">
            <Card title="Live capacity">
              {hl ? <div className="flex justify-around items-center">
                <Gauge pct={hl.queue.headroomPct} label="headroom" />
                <div className="text-sm space-y-1">
                  <div className="text-slate-400">In-flight <span className="text-slate-900 font-medium">{hl.queue.inFlight}</span> / {hl.queue.concurrency}</div>
                  <div className="text-slate-400">Queue depth <span className="text-slate-900 font-medium">{hl.queue.depth}</span></div>
                  <div className="text-slate-400">Msgs/hr <span className="text-slate-900 font-medium">{hl.throughput.inboundLastHour}</span></div>
                </div>
              </div> : <div className="text-slate-500 text-sm">Loading…</div>}
            </Card>
            <Card title="Volume"><LineChart data={(rep?.volume ?? []).map((v: any) => ({ t: v.t, a: v.inbound, b: v.autoSent }))} /><Legend items={[['#2557d6', 'inbound'], ['#10b981', 'auto-sent']]} /></Card>
            <Card title="Handoff reasons">
              <div className="space-y-1.5 text-sm">
                {(rep?.handoffReasons ?? []).slice(0, 6).map((h: any) => (
                  <div key={h.reason} className="flex justify-between"><span className="text-slate-700">{h.reason}</span><span className="text-slate-500">{h.count}</span></div>
                ))}
                {(!rep?.handoffReasons?.length) && <div className="text-slate-500">No handoffs yet</div>}
              </div>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

function ConversationVolumeCard({ market = MARKET }: { market?: string }) {
  const [range, setRange] = useState<'24h' | '7d' | '30d' | 'custom'>('7d');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [data, setData] = useState<{ bucket: 'hour' | 'day'; series: Array<{ t: string; inbound: number; aiReplies: number; systemReplies: number }>; todayVsYesterday: { today: number; yesterday: number; pctChange: number | null } } | null>(null);
  const [loading, setLoading] = useState(true);

  const pickRange = (r: '24h' | '7d' | '30d' | 'custom') => {
    setRange(r);
    if (r === 'custom' && !from && !to) {
      const end = new Date();
      const start = new Date(end.getTime() - 6 * 86400000);
      setTo(end.toISOString().slice(0, 10));
      setFrom(start.toISOString().slice(0, 10));
    }
  };

  const load = () => {
    if (range === 'custom' && (!from || !to)) return;
    setLoading(true);
    void api.conversationVolume(range, range === 'custom' ? from : undefined, range === 'custom' ? to : undefined, market)
      .then((r) => { setData(r.data); setLoading(false); })
      .catch(() => setLoading(false));
  };
  useEffect(load, [range, from, to, market]);

  const cmp = data?.todayVsYesterday;
  const pct = cmp?.pctChange ?? null;
  const up = pct != null && pct >= 0;

  return (
    <Card
      title="Conversation Volume"
      right={cmp && (
        <div className="text-right text-xs">
          <div className="text-slate-500">Today <span className="font-semibold text-slate-800">{cmp.today}</span> · Yesterday <span className="font-semibold text-slate-800">{cmp.yesterday}</span></div>
          {pct != null && <div className={up ? 'text-emerald-600 font-semibold' : 'text-red-500 font-semibold'}>{up ? '↑' : '↓'} {Math.abs(pct)}%</div>}
        </div>
      )}
    >
      <div className="flex gap-2 mb-3 flex-wrap items-center">
        {(['24h', '7d', '30d', 'custom'] as const).map((r) => (
          <button key={r} onClick={() => pickRange(r)} className={`px-3 py-1.5 rounded-lg text-sm ${range === r ? 'bg-indigo-600 text-white' : 'bg-white text-slate-700 border border-slate-200'}`}>
            {r === '24h' ? 'Last 24 hours' : r === '7d' ? 'Last 7 days' : r === '30d' ? 'Last 30 days' : 'Custom'}
          </button>
        ))}
        {range === 'custom' && (
          <div className="flex items-center gap-1.5 text-sm">
            <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className="border border-line rounded-lg px-2 py-1 text-slate-700" />
            <span className="text-slate-400">to</span>
            <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="border border-line rounded-lg px-2 py-1 text-slate-700" />
          </div>
        )}
      </div>
      {loading || !data ? <div className="text-slate-500 text-sm">Loading…</div> : (
        <>
          <LineChart data={data.series.map((d) => ({ t: fmtBucketLabel(d.t, data.bucket), a: d.inbound, b: d.aiReplies, c: d.systemReplies }))} />
          <Legend items={[['#2557d6', 'Inbound'], ['#10b981', 'AI Replies'], ['#f59e0b', 'System / Handoff Replies']]} />
          <div className="text-[11px] text-slate-400 mt-1">"System / Handoff Replies" are deterministic bot scripts (risk alerts, KYC prompts, handoff acknowledgment) — not human-agent-typed replies; this system doesn't yet track those separately.</div>
        </>
      )}
    </Card>
  );
}

function Legend({ items }: { items: [string, string][] }) {
  return <div className="flex gap-3 mt-2 text-[11px] text-slate-400">{items.map(([c, l]) => <span key={l} className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm" style={{ background: c }} />{l}</span>)}</div>;
}

function SlaBlock({ title, sub, avg, p95, max, within, target, samples }: { title: string; sub: string; avg: number; p95: number; max: number; within: number; target: number; samples: number }) {
  const ok = within >= 90;
  const col = within >= 90 ? '#10b981' : within >= 75 ? '#f59e0b' : '#ef4444';
  return (
    <div className="rounded-lg bg-slate-50 border border-slate-200 p-4">
      <div className="text-sm font-medium text-slate-800">{title}</div>
      <div className="text-[11px] text-slate-500 mb-3">{sub}</div>
      {samples === 0 ? <div className="text-slate-500 text-sm">No data yet</div> : (
        <div className="flex items-center gap-5">
          <div>
            <div className="text-3xl font-semibold" style={{ color: col }}>{within}%</div>
            <div className="text-[11px] text-slate-500">within {target}s target</div>
          </div>
          <div className="text-sm space-y-1">
            <div className="flex justify-between gap-4"><span className="text-slate-400">Average</span><span className="text-slate-900">{avg}s</span></div>
            <div className="flex justify-between gap-4"><span className="text-slate-400">p95 (worst typical)</span><span className={p95 > target ? 'text-amber-600' : 'text-slate-900'}>{p95}s</span></div>
            <div className="flex justify-between gap-4"><span className="text-slate-400">Worst case (max)</span><span className={max > target ? 'text-red-500 font-medium' : 'text-slate-900'}>{max}s</span></div>
            <div className="flex justify-between gap-4"><span className="text-slate-400">Samples</span><span className="text-slate-500">{samples}</span></div>
          </div>
        </div>
      )}
      {samples > 0 && <div className={`text-[11px] mt-2 ${ok ? 'text-emerald-600' : 'text-amber-600'}`}>{ok ? '✓ Meeting SLA' : '⚠ Below SLA target'}</div>}
    </div>
  );
}

// ─── REPORTS ────────────────────────────────────────────────
export type ReportSection = 'saved' | 'summary' | 'mtd' | 'ratings' | 'aiErrors' | 'chats' | 'heatmap' | 'agents' | 'responseTimes' | 'concurrency' | 'activity' | 'customers' | 'insights' | 'ecommerce' | 'export' | 'reviews';

export function Reports({ canEdit, section = 'summary' }: { canEdit: boolean; section?: ReportSection }) {
  const [range, setRange] = useState('7d');
  const [rep, setRep] = useState<any>(null);
  const [openConv, setOpenConv] = useState<number | null>(null);
  // Date + company filters (owner request 2026-10-03). Custom = whole days in the report time zone.
  const manilaToday = reportToday();
  const [from, setFrom] = useState(reportToday(-6));
  const [to, setTo] = useState(manilaToday);
  const [brand, setBrand] = useState('');
  const [brands, setBrands] = useState<string[]>([]);
  const [repErr, setRepErr] = useState('');
  useEffect(() => { api.reportBrands().then((r) => setBrands(r.brands ?? [])).catch(() => {}); }, []);
  useEffect(() => {
    setRep(null); setRepErr('');
    const f = range === 'custom' ? { from, to, brand } : { brand };
    void api.reports(range, f).then((r) => { if (r.report) setRep(r.report); else setRepErr(r.reason ?? 'Could not load the report.'); }).catch(() => setRepErr('Could not load the report.'));
    // AI CS errors card (owner 2026-10-23): same period and company.
    setAiErr(null);
    void api.aiErrorRate(range, range === 'custom' ? { from, to, company: brand } : { company: brand }).then((r) => setAiErr(r.totals ?? null)).catch(() => setAiErr(null));
  }, [range, from, to, brand]);
  const [aiErr, setAiErr] = useState<AiErrorTotals | null>(null);
  const filterLabel = `${range === 'custom' ? (from === to ? from : `${from} → ${to}`) : range}${brand ? ` · ${brand}` : ' · all companies'}`;
  const filterBar = (
    <div className="flex flex-wrap items-center gap-2">
      {['24h', '7d', '30d', 'custom'].map((r) => (
        <button key={r} onClick={() => setRange(r)} className={`px-3 py-1.5 rounded-lg text-sm ${range === r ? 'bg-indigo-600 text-white' : 'bg-white text-slate-700 border border-slate-200'}`}>{r === 'custom' ? '📅 Custom' : r}</button>
      ))}
      {range === 'custom' && (
        <span className="flex items-center gap-1.5">
          <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm" />
          <span className="text-sm text-slate-400">to</span>
          <input type="date" value={to} min={from} max={manilaToday} onChange={(e) => e.target.value && setTo(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm" />
        </span>
      )}
      <select value={brand} onChange={(e) => setBrand(e.target.value)} title="Company"
        className={`rounded-lg border px-2.5 py-1.5 text-sm ${brand ? 'border-indigo-400 bg-indigo-50 font-semibold text-indigo-800' : 'border-slate-200 bg-white text-slate-700'}`}>
        <option value="">🏢 All companies</option>
        {brands.map((b) => <option key={b} value={b}>{b}</option>)}
      </select>
    </div>
  );
  const title = ({ saved: 'My saved views', summary: 'Summary', ratings: 'Likes & dislikes', aiErrors: 'AI errors', chats: 'Chats', heatmap: 'Total chats heatmap', agents: 'Agents', responseTimes: 'Chat response times', concurrency: 'Hourly agent concurrency', activity: 'Agent activity', customers: 'Customers', insights: 'Insights', ecommerce: 'Ecommerce', export: 'Export raw data', reviews: 'Reviews' } as Record<ReportSection, string>)[section];
  const downloadReport = () => {
    if (!rep) return;
    const blob = new Blob([JSON.stringify(rep, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = `aics-${range === 'custom' ? `${from}_${to}` : range}${brand ? `-${brand}` : ''}-report.json`; a.click();
    URL.revokeObjectURL(url);
  };
  // Chats: its own view with a date range + search (owner request 2026-10-02).
  if (section === 'mtd') return <MtdChatReport />;
  if (section === 'aiErrors') return <>{openConv != null && <ConversationModal id={openConv} canEdit={canEdit} onClose={() => setOpenConv(null)} />}<AiErrorsReport onOpen={setOpenConv} /></>;
  if (section === 'ratings') return <>{openConv != null && <ConversationModal id={openConv} canEdit={canEdit} onClose={() => setOpenConv(null)} />}<ChatRatingsReport onOpen={setOpenConv} /></>;
  if (section === 'chats') return <ChatsReportView canEdit={canEdit} />;
  if (section === 'heatmap') return <ChatsHeatmapReport />;
  if (section === 'responseTimes') return <ResponseTimesReport />;
  if (section === 'concurrency') return <ConcurrencyReport />;
  if (section === 'activity') return <AgentActivityReport />;
  if (section === 'agents') return <AgentPerformanceReport />;
  if (section !== 'summary') return (
    <div className="space-y-4">
      {openConv != null && <ConversationModal id={openConv} canEdit={canEdit} onClose={() => setOpenConv(null)} />}
      <div className="flex items-center justify-between gap-3">
        <div><h2 className="text-xl font-bold text-slate-900">{title}</h2><p className="text-xs text-slate-500 mt-1">Report view · {filterLabel}</p></div>
        {filterBar}
      </div>
      {repErr ? <div className="text-sm text-red-600">{repErr}</div> : !rep ? <div className="text-slate-500">Loading…</div> : section === 'saved' ? <Card title="My saved views"><div className="py-8 text-center text-sm text-slate-500">Saved report views will appear here.</div></Card>
        : section === 'customers' ? <div className="grid md:grid-cols-3 gap-3"><StatCard label="Customer rating" value={rep.stars.count ? `${rep.stars.avg.toFixed(1)} / 5` : '—'} /><StatCard label="Satisfaction" value={`${rep.csat.satisfactionPct}%`} /><StatCard label="Scored messages" value={rep.csat.positive + rep.csat.neutral + rep.csat.frustrated + rep.csat.angry + rep.csat.critical} /></div>
        : section === 'insights' ? <div className="grid md:grid-cols-2 gap-3"><Card title="Intent distribution"><Donut data={rep.intents.map((i: any) => ({ label: i.intent, value: i.count }))} /></Card><Card title="Language split"><Donut data={rep.languages.map((l: any) => ({ label: l.lang, value: l.count }))} /></Card></div>
        : section === 'reviews' ? <Card title={`Reviews requiring attention (${rep.badReviewCount})`}>{rep.badReviews?.length ? <div className="divide-y divide-slate-100">{rep.badReviews.map((b: any, i: number) => <button key={i} onClick={() => setOpenConv(b.conversationId)} className="w-full text-left py-3 flex gap-3 hover:bg-slate-50"><span className="text-xs text-red-600 w-40 shrink-0">{b.reason}</span><span className="text-sm text-slate-700 truncate">{b.snippet}</span></button>)}</div> : <div className="text-sm text-slate-500 py-6 text-center">No reviews require attention.</div>}</Card>
        : section === 'export' ? <Card title="Export report snapshot"><div className="flex items-center justify-between gap-4"><p className="text-sm text-slate-500">Download the complete {range} analytics dataset as JSON.</p><button onClick={downloadReport} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white">Download JSON</button></div></Card>
        : <Card title={title}><div className="py-8 text-center text-sm text-slate-500">No ecommerce data source is connected yet.</div></Card>}
    </div>
  );
  return (
    <div className="space-y-4">
      {openConv != null && <ConversationModal id={openConv} canEdit={canEdit} onClose={() => setOpenConv(null)} />}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {filterBar}
        <span className="text-xs text-slate-500">{filterLabel}</span>
      </div>
      {repErr ? <div className="text-sm text-red-600">{repErr}</div> : !rep ? <div className="text-slate-500">Loading…</div> : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-3">
            {/* Same definitions as the Overview daily summary (owner 2026-10-23). */}
            <StatCard label="Total chats" value={rep.totals.chats} sub={`${rep.totals.inbound} member messages · test chats excluded`} />
            <StatCard label="Settled by AI" value={`${rep.totals.aiSettledPct}%`} accent="#10b981" sub={`${rep.totals.aiSettled} chats`} />
            <StatCard label="Escalated to human" value={`${rep.totals.toHumanPct}%`} accent="#f59e0b" sub={`${rep.totals.toHuman} chats · ${rep.totals.escalations} risk`} />
            <StatCard label="Latency p95" value={`${rep.latency.p95}s`} />
            <StatCard label="AI CS errors" value={aiErr ? `${aiErr.errorRatePct}%` : '—'} accent={!aiErr ? '#64748b' : aiErr.errorRatePct >= 5 ? '#ef4444' : aiErr.errorRatePct > 0 ? '#f59e0b' : '#10b981'}
              sub={aiErr ? `${aiErr.errors} chat${aiErr.errors === 1 ? '' : 's'} with errors · of ${aiErr.aiConversations} AI chats` : 'loading…'} />
          </div>

          {/* Response-time SLA: FRT + ART */}
          <Card title="Response time vs SLA">
            <div className="grid md:grid-cols-2 gap-4">
              <SlaBlock title="First Response Time (FRT)" sub="customer's 1st message → AI's 1st reply"
                avg={rep.sla.frt.avg} p95={rep.sla.frt.p95} max={rep.sla.frt.max} within={rep.sla.frt.withinPct}
                target={rep.sla.frtTargetSec} samples={rep.sla.frt.samples} />
              <SlaBlock title="Average Response Time (ART)" sub="across every AI reply in the period"
                avg={rep.sla.art.avg} p95={rep.sla.art.p95} max={rep.sla.art.max} within={rep.sla.art.withinPct}
                target={rep.sla.artTargetSec} samples={rep.sla.art.samples} />
            </div>
          </Card>

          {/* Slowest responses — click to open the exact chat */}
          {rep.slowest?.length > 0 && (
            <Card title="Slowest responses — click to see the chat">
              <div className="divide-y divide-slate-100">
                {rep.slowest.map((s: any, i: number) => (
                  <button key={i} onClick={() => setOpenConv(s.conversationId)}
                    className="w-full text-left py-2.5 flex items-center gap-3 hover:bg-slate-50 rounded px-1 transition">
                    <span className={`text-sm font-semibold w-14 shrink-0 ${s.secs > rep.sla.artTargetSec ? 'text-red-500' : 'text-slate-700'}`}>{s.secs}s</span>
                    <span className="text-sm text-slate-700 truncate flex-1">{s.question || '(no question text)'}</span>
                    <span className="text-[11px] text-indigo-600 shrink-0">View chat →</span>
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-slate-400 mt-2">These are the {rep.slowest.length} slowest individual AI replies in the period. Click one to see the full conversation and what was asked.</p>
            </Card>
          )}

          {/* Peak concurrency + load-vs-performance */}
          <div className="grid md:grid-cols-3 gap-3">
            <Card title="Peak concurrent chats">
              <div className="text-center py-2">
                <div className="text-4xl font-semibold text-slate-900">{rep.peak.concurrent}</div>
                <div className="text-xs text-slate-500 mt-1">simultaneous chats the AI handled</div>
                {rep.peak.whenIso && <div className="text-[11px] text-slate-500 mt-2">at {new Date(rep.peak.whenIso).toLocaleString()}</div>}
                <div className={`mt-3 text-sm font-medium ${rep.peak.slaHeld ? 'text-emerald-600' : 'text-red-500'}`}>
                  {rep.peak.concurrent === 0 ? '—' : rep.peak.slaHeld
                    ? `✓ SLA held at peak (${rep.peak.respP95DuringPeak}s)`
                    : `⚠ Slowed at peak: ${rep.peak.respP95DuringPeak}s (target ${rep.sla.artTargetSec}s)`}
                </div>
              </div>
            </Card>
            <div className="md:col-span-2">
              <Card title="Load vs response time (FRT p95 per period)">
                <LineChart data={rep.loadCurve.map((c: any) => ({ t: c.t, a: c.chats, b: c.frtP95 }))} />
                <Legend items={[['#2557d6', 'chats answered'], ['#10b981', `FRT p95 (s) · target ${rep.sla.frtTargetSec}s`]]} />
                {rep.loadCurve.some((c: any) => c.breach) && (
                  <div className="text-[11px] text-amber-600 mt-2">⚠ {rep.loadCurve.filter((c: any) => c.breach).length} period(s) breached the FRT target — that's where the AI slowed under load.</div>
                )}
              </Card>
            </div>
          </div>

          {/* Customer star rating (active 1–5 at chat close) */}
          <div className="grid md:grid-cols-3 gap-3">
            <Card title="Customer rating (1–5★)" icon="⭐" tint="#f59e0b">
              <div className="text-center py-1">
                <div className="text-4xl font-bold" style={{ color: rep.stars?.count ? (rep.stars.avg >= 4 ? '#10b981' : rep.stars.avg >= 3 ? '#f59e0b' : '#ef4444') : '#64748b' }}>
                  {rep.stars?.count ? rep.stars.avg.toFixed(1) : '—'}<span className="text-lg text-slate-400"> / 5</span>
                </div>
                <div className="text-amber-400 text-lg leading-none">{rep.stars?.count ? '★'.repeat(Math.round(rep.stars.avg)) + '☆'.repeat(5 - Math.round(rep.stars.avg)) : '☆☆☆☆☆'}</div>
                <div className="text-xs text-slate-500 mt-1">{rep.stars?.count ?? 0} ratings</div>
              </div>
            </Card>
            <Card title="Rating breakdown" icon="📊" tint="#6366f1">
              <div className="space-y-1.5 pt-1">
                {[5, 4, 3, 2, 1].map((s) => {
                  const n = rep.stars?.dist?.find((d: any) => d.star === s)?.n ?? 0;
                  const pct = rep.stars?.count ? Math.round((n / rep.stars.count) * 100) : 0;
                  return <div key={s} className="flex items-center gap-2 text-xs">
                    <span className="w-6 text-slate-500">{s}★</span>
                    <div className="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden"><div className="h-full rounded-full bg-amber-400" style={{ width: `${pct}%` }} /></div>
                    <span className="w-8 text-right text-slate-500">{n}</span>
                  </div>;
                })}
              </div>
            </Card>
            <Card title="Recent comments" icon="💬" tint="#8b5cf6">
              <div className="space-y-2 max-h-40 overflow-auto">
                {(rep.stars?.comments ?? []).slice(0, 6).map((c: any, i: number) => (
                  <div key={i} className="text-xs">
                    <span className="text-amber-400">{'★'.repeat(c.score)}</span> <span className="text-slate-700">{c.comment}</span>
                  </div>
                ))}
                {!(rep.stars?.comments?.length) && <div className="text-xs text-slate-400">No comments yet.</div>}
              </div>
            </Card>
          </div>

          {/* CSAT: AI CX score + passive satisfaction + sentiment trend */}
          <div className="grid md:grid-cols-3 gap-3">
            <Card title="CX score (AI-judged quality)">
              <div className="text-center py-2">
                <div className="text-4xl font-semibold" style={{ color: rep.csat.cxAvg >= 4 ? '#10b981' : rep.csat.cxAvg >= 3 ? '#f59e0b' : rep.csat.cxScored ? '#ef4444' : '#64748b' }}>
                  {rep.csat.cxScored ? rep.csat.cxAvg.toFixed(1) : '—'}<span className="text-lg text-slate-500"> / 5</span>
                </div>
                <div className="text-xs text-slate-500 mt-1">{rep.csat.cxScored} replies scored</div>
              </div>
            </Card>
            <Card title="Satisfaction (player reactions)">
              <div className="text-center py-2">
                {(() => { const negTotal = rep.csat.frustrated + rep.csat.angry + rep.csat.critical; return (
                <div className="text-4xl font-semibold" style={{ color: rep.csat.satisfactionPct >= 75 ? '#10b981' : rep.csat.satisfactionPct >= 50 ? '#f59e0b' : (rep.csat.positive + negTotal) ? '#ef4444' : '#64748b' }}>
                  {(rep.csat.positive + negTotal) ? `${rep.csat.satisfactionPct}%` : '—'}
                </div>
                ); })()}
                <div className="text-xs text-slate-500 mt-1">😊 {rep.csat.positive} · 😐 {rep.csat.neutral} · 😞 {rep.csat.frustrated} · 😡 {rep.csat.angry} · 🚨 {rep.csat.critical}</div>
              </div>
            </Card>
            <Card title="Sentiment trend" right={<span className="text-[10px] text-slate-400">😊 positive vs 😞😡🚨 negative</span>}>
              <LineChart data={rep.sentimentTrend.map((s: any) => ({ t: s.t, a: s.positive, b: s.frustrated + s.angry + s.critical }))} height={120} />
              <Legend items={[['#10b981', '😊 positive'], ['#ef4444', '😞😡🚨 negative']]} />
            </Card>
          </div>

          <Card title="Sentiment breakdown" right={<span className="text-xs text-slate-500">{rep.csat.positive + rep.csat.neutral + rep.csat.frustrated + rep.csat.angry + rep.csat.critical} scored messages</span>}>
            <Donut data={[
              { label: '😊 Positive', value: rep.csat.positive },
              { label: '😐 Neutral', value: rep.csat.neutral },
              { label: '😞 Frustrated', value: rep.csat.frustrated },
              { label: '😡 Angry', value: rep.csat.angry },
              { label: '🚨 Critical', value: rep.csat.critical },
            ]} />
          </Card>

          {/* Bad reviews — chats where the player reacted badly or the AI scored low */}
          <Card title={`Bad reviews (${rep.badReviewCount}) — click to see the chat`}>
            {rep.badReviews?.length ? (
              <div className="divide-y divide-slate-100">
                {rep.badReviews.map((b: any, i: number) => (
                  <button key={i} onClick={() => setOpenConv(b.conversationId)}
                    className="w-full text-left py-2.5 flex items-center gap-3 hover:bg-slate-50 rounded px-1 transition">
                    <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-red-50 text-red-600 shrink-0 w-40 text-center">{b.reason}</span>
                    <span className="text-sm text-slate-700 truncate flex-1">{b.snippet || '(no text)'}</span>
                    <span className="text-[11px] text-indigo-600 shrink-0">View chat →</span>
                  </button>
                ))}
              </div>
            ) : <div className="text-sm text-slate-500 py-2">No bad reviews in this period 🎉 — no negative player reactions or low-quality AI replies.</div>}
            {rep.badReviews?.length >= 20 && <p className="text-[11px] text-slate-400 mt-2">Showing the 20 most recent. Total flagged: {rep.badReviewCount}.</p>}
          </Card>

          <div className="grid md:grid-cols-2 gap-3">
            <Card title="Volume"><LineChart data={rep.volume.map((v: any) => ({ t: v.t, a: v.inbound, b: v.autoSent }))} /><Legend items={[['#2557d6', 'inbound'], ['#10b981', 'auto-sent']]} /></Card>
            <Card title="LLM cost per period" right={<span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 text-xs font-bold">Total ${rep.costByDay.reduce((s: number, c: any) => s + (c.usd || 0), 0).toFixed(2)}</span>}><BarChart data={rep.costByDay.map((c: any) => ({ label: c.t.slice(5, 13), value: c.usd }))} format={(n) => `$${n.toFixed(3)}`} /></Card>
            <Card title="Intent distribution"><Donut data={rep.intents.map((i: any) => ({ label: i.intent, value: i.count }))} /></Card>
            <Card title="Language split"><Donut data={rep.languages.map((l: any) => ({ label: l.lang, value: l.count }))} /></Card>
            <Card title="Cost by model">
              <div className="space-y-1.5 text-sm">
                {rep.costByModel.map((m: any) => <div key={m.model} className="flex justify-between"><span className="text-slate-700">{m.model}</span><span className="text-slate-400">${m.usd.toFixed(3)} · {m.calls} calls</span></div>)}
                {!rep.costByModel.length && <div className="text-slate-500">No LLM calls in range</div>}
              </div>
            </Card>
            <Card title="Top handoff topics (SOP gaps)">
              <div className="space-y-1.5 text-sm">
                {rep.topHandoffIntents.map((h: any) => <div key={h.intent} className="flex justify-between"><span className="text-slate-700">{h.intent}</span><span className="text-slate-500">{h.count}</span></div>)}
                {!rep.topHandoffIntents.length && <div className="text-slate-500">No handoffs in range</div>}
              </div>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

// Keeps an open chat live (agent feedback 2026-09-24: a new customer message
// never appeared until the chat was reopened). Re-fetches every intervalMs
// while the tab is visible, and only auto-scrolls when a message arrived AND
// the agent was already at the bottom — so reading older messages isn't
// yanked away by the refresh.
function useLiveConversation(id: number, intervalMs: number) {
  const [conv, setConv] = useState<any>(null);
  const refresh = () => api.conversation(id).then((r) => setConv(r.conversation)).catch(() => {});
  useEffect(() => {
    const stop = pollWhileVisible(() => void refresh(), intervalMs);
    // The server pushed "the customer wrote here" → refresh now (live-events.ts).
    const onChanged = (e: Event) => { if ((e as CustomEvent<{ conversationId: number }>).detail?.conversationId === id) void refresh(); };
    window.addEventListener(CONV_CHANGED_EVENT, onChanged);
    return () => { stop(); window.removeEventListener(CONV_CHANGED_EVENT, onChanged); };
  }, [id, intervalMs]);
  return { conv, setConv, refresh };
}
// Sneak Peek (owner request 2026-10-03): the member's draft before they press
// Send, polled every 1.5s while a live chat is open and the tab is visible.
// When the draft disappears the message was sent (or cleared) → onSent()
// refreshes so the real message shows at once instead of on the next 3s tick.
function useSneakPeek(id: number, enabled: boolean, onSent: () => void): { text: string } | null {
  const [draft, setDraft] = useState<{ text: string } | null>(null);
  const had = useRef(false);
  useEffect(() => {
    setDraft(null); had.current = false;
    if (!enabled) return;
    let stop = false;
    const tick = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const r = await api.sneakPeek(id);
        if (stop || !r.ok) return;
        if (had.current && !r.draft) onSent();
        had.current = !!r.draft;
        setDraft(r.draft ? { text: r.draft.text } : null);
      } catch { /* transient */ }
    };
    void tick();
    const t = setInterval(tick, 1500);
    return () => { stop = true; clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, enabled]);
  return draft;
}

function SneakPeekBubble({ text, align = 'left', compact = false }: { text: string; align?: 'left' | 'right'; compact?: boolean }) {
  return (
    <div className={`flex ${align === 'left' ? 'justify-start' : 'justify-end'}`}>
      <div className={`max-w-[80%] rounded-xl border border-dashed border-amber-300 bg-amber-50/70 ${compact ? 'px-3 py-1.5 text-[13px]' : 'px-3.5 py-2 text-sm'} text-slate-600`}
        title="Sneak peek — the member is still typing; this has not been sent">
        <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-amber-700 mb-0.5">
          👀 Sneak peek <span className="inline-flex gap-0.5"><span className="h-1 w-1 rounded-full bg-amber-500 animate-pulse" /><span className="h-1 w-1 rounded-full bg-amber-500 animate-pulse [animation-delay:200ms]" /><span className="h-1 w-1 rounded-full bg-amber-500 animate-pulse [animation-delay:400ms]" /></span>
        </div>
        <div className="whitespace-pre-wrap italic break-words">{text}</div>
      </div>
    </div>
  );
}

function useStickToBottom(dep: unknown, count: number) {
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const lastCount = useRef(0);
  const onScroll = () => {
    const el = scroller.current;
    if (el) atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };
  useEffect(() => {
    const el = scroller.current;
    if (el && (atBottom.current || lastCount.current === 0)) el.scrollTo({ top: el.scrollHeight });
    lastCount.current = count;
  }, [dep, count]);
  return { scroller, onScroll };
}

// Short, scannable message time: "2:33:05 PM" today, "Sep 23, 2:33:05 PM" otherwise
// (agent feedback 2026-09-24: no timestamps / full dates on every bubble).
// How and when the chat ended, under the last message — one of the owner's
// three statuses (2026-10-14): Member left chat / Agent closed chat / Chat
// archived. The finer reason is in the tooltip.
const END_TONE: Record<string, string> = { member_left: 'text-amber-600', agent_closed: 'text-indigo-500', archived: 'text-slate-400' };
export function ChatEndLine({ ended }: { ended?: { status: string; label: string; detail: string | null; atIso: string | null } | null }) {
  if (!ended) return null;
  const when = ended.atIso ? new Date(ended.atIso).toLocaleString() : '';
  return (
    <div className="flex justify-end">
      <div className={`text-[11px] ${END_TONE[ended.status] ?? 'text-slate-400'}`} title={[ended.detail, when].filter(Boolean).join(' · ') || undefined}>
        {ended.label}{ended.atIso ? <span className="text-slate-400"> • {fmtMsgTime(ended.atIso)}</span> : null}
      </div>
    </div>
  );
}
/** Small chip for list rows (Archive / Traffic). */
const END_CHIP: Record<string, string> = { member_left: 'bg-amber-50 text-amber-700', agent_closed: 'bg-indigo-50 text-indigo-700', archived: 'bg-slate-100 text-slate-500' };
export function ChatEndChip({ ended }: { ended?: { status: string; label: string; detail: string | null } | null }) {
  if (!ended) return null;
  return <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${END_CHIP[ended.status] ?? END_CHIP.archived}`} title={ended.detail ?? undefined}>{ended.label}</span>;
}

export function fmtMsgTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const sameDay = d.toDateString() === new Date().toDateString();
  // Seconds always (owner request 2026-10-15: FRT is judged to the second).
  return sameDay
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })
    : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
}

// What the AI knew at handoff, pinned above the transcript so the agent
// doesn't start cold or re-ask questions (agent feedback 2026-09-24). Uses
// the LATEST handoff; open issues come from the live conversation state.
// Below lg the side panel is hidden, so the AI handoff summary sits above the
// messages: a solid, collapsed one-line bar (tap to expand) instead of a
// translucent sticky card that covered the conversation (owner screenshot
// 2026-10-01, mobile).
function MobileHandoffSummary({ conv }: { conv: any }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="lg:hidden sticky top-0 z-10 -mx-5 -mt-5 mb-1 px-5 pt-3 pb-2 bg-white">
      {open ? (
        <div>
          <HandoffContext conv={conv} />
          <button onClick={() => setOpen(false)} className="mt-1 w-full text-center text-[11px] font-semibold text-amber-700">Hide summary ▴</button>
        </div>
      ) : (
        <button onClick={() => setOpen(true)} className="w-full flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-900">
          <span>🧠 AI handoff summary</span><span className="font-normal text-amber-700">tap to view ▾</span>
        </button>
      )}
    </div>
  );
}

function HandoffContext({ conv }: { conv: any }) {
  const h = conv?.handoffs?.[conv.handoffs.length - 1];
  if (!h) return null;
  const pendingIssues: string[] = (conv.openIssues ?? []).map((i: any) => i.text).filter(Boolean);
  const issues = pendingIssues.length ? pendingIssues : (h.openIssues ?? []);
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 space-y-1">
      <div className="font-semibold flex items-center gap-1.5 flex-wrap">
        🧠 AI handoff summary
        <span className="font-normal text-amber-700">· {h.reason}{h.priority === 'vip' ? ' · VIP priority' : ''}{h.memberTier ? ` · tier ${h.memberTier}` : ''}{conv.identityStatus && conv.identityStatus !== 'none' ? ` · identity ${conv.identityStatus}` : ''} · {fmtMsgTime(h.createdAt)}</span>
      </div>
      {h.summary && <div className="whitespace-pre-wrap">{h.summary}</div>}
      {h.nextStep && <div><span className="font-semibold">Suggested next step:</span> {h.nextStep}</div>}
      {issues.length > 0 && <div><span className="font-semibold">Still pending:</span> {issues.join(' · ')}</div>}
      {h.draft && (
        <details className="pt-0.5">
          <summary className="cursor-pointer font-semibold">AI draft reply (not sent)</summary>
          <div className="mt-1 whitespace-pre-wrap rounded-lg bg-white/70 border border-amber-200 px-2.5 py-1.5 text-slate-700">{h.draft}</div>
        </details>
      )}
    </div>
  );
}

// Message attachments for the chat window and the dock: images inline
// (click to open full size), PDFs as a card that opens an in-page preview
// (no download needed — owner request 2026-09-25), any other file as a
// download link. Non-image files used to be dropped, and the dock showed no
// attachments at all.
export function MessageAttachments({ items, compact = false }: { items: Array<{ type?: string; url: string; filename?: string }> | null | undefined; compact?: boolean }) {
  const [pdf, setPdf] = useState<{ url: string; name: string } | null>(null);
  const [img, setImg] = useState<{ url: string; name: string } | null>(null);
  if (!items?.length) return null;
  return (
    <div className={`space-y-1.5 ${compact ? 'mb-1' : 'mb-2'}`}>
      {items.map((a, i) => (a.type ?? '').startsWith('image') ? (
        <button key={i} type="button" title="View image" onClick={() => setImg({ url: a.url, name: a.filename || 'image' })} className="block cursor-zoom-in">
          <img src={a.url} alt={a.filename || 'attachment'} loading="lazy" className={`max-w-full rounded-lg border border-black/10 ${compact ? 'max-h-32' : 'max-h-64'}`} />
        </button>
      ) : (a.type === 'application/pdf' || /\.pdf$/i.test(a.filename ?? '')) ? (
        <button key={i} type="button" title="Preview the PDF" onClick={() => setPdf({ url: a.url, name: a.filename || 'document.pdf' })}
          className="flex w-full items-center gap-1.5 rounded-lg border border-black/10 bg-white/80 px-2.5 py-1.5 text-left text-slate-700 hover:bg-white">
          📄 <span className="truncate underline">{a.filename || 'document.pdf'}</span>
          <span className="ml-auto shrink-0 text-xs text-slate-500">PDF · preview</span>
        </button>
      ) : (a.type ?? '').startsWith('audio') && a.url ? (
        // Customer voice note (JavaFX QA ADMWA-014).
        <div key={i} className="space-y-0.5">
          <audio src={a.url} controls preload="metadata" className="w-64 max-w-full" />
          <a href={a.url} download={a.filename || 'voice-note.ogg'} className="text-xs text-slate-500 underline hover:text-slate-700">⬇ Download audio</a>
        </div>
      ) : a.type === 'media/unavailable' ? (
        <div key={i} className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800">📎 The customer sent {a.filename === 'image' ? 'an image' : `a file (${a.filename || 'file'})`} that could not be downloaded from WhatsApp — ask them to send it again.</div>
      ) : a.type === 'video/too-large' ? (
        <div key={i} className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-800">🎬 A video over 10 MB was sent and not received — the member was asked for a screenshot instead.</div>
      ) : (a.type ?? '').startsWith('video') ? (
        // Member video (owner 2026-11-04, max 10 MB).
        // Plays here; the download link stays for the agent's records (ReqAI TKT-0752 follow-up).
        <div key={i} className="space-y-0.5">
          <video src={a.url} controls preload="metadata" playsInline className={`max-w-full rounded-lg border border-black/10 ${compact ? 'max-h-40' : 'max-h-72'}`} />
          <a href={a.url} download={a.filename || 'video.mp4'} className="text-xs text-slate-500 underline hover:text-slate-700">⬇ Download video</a>
        </div>
      ) : !a.url ? (
        // Never a download link without a file (it would save an empty "video.mp4").
        <div key={i} className="text-xs text-slate-500">📎 {a.filename || 'file'} (not received)</div>
      ) : (
        <a key={i} href={a.url} target="_blank" rel="noreferrer" download={a.filename || true}
          className="flex items-center gap-1.5 rounded-lg border border-black/10 bg-white/80 px-2.5 py-1.5 text-slate-700 hover:bg-white">
          📎 <span className="truncate underline">{a.filename || 'file'}</span>
        </a>
      ))}
      {pdf && <PdfPreview url={pdf.url} name={pdf.name} onClose={() => setPdf(null)} />}
      {img && <ImageLightbox url={img.url} name={img.name} onClose={() => setImg(null)} />}
    </div>
  );
}

// A thumbnail that opens ImageLightbox (same window) instead of a new tab.
function ZoomImage({ src, alt, className }: { src: string; alt: string; className: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" title="View image" onClick={() => setOpen(true)} className="block cursor-zoom-in">
        <img src={src} alt={alt} loading="lazy" className={className} />
      </button>
      {open && <ImageLightbox url={src} name={alt || 'image'} onClose={() => setOpen(false)} />}
    </>
  );
}

// Image viewer in the same window (owner request 2026-10-07: opening a chat
// image used to open a new tab/window). Above the conversation modal; Esc,
// the backdrop or × closes it; clicking the image toggles fit-to-screen /
// full size (scrollable) for reading small receipt text.
export function ImageLightbox({ url, name, onClose }: { url: string; name: string; onClose: () => void }) {
  const [full, setFull] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-slate-900/80" onClick={onClose} role="dialog" aria-label={name}>
      <div className="flex shrink-0 items-center gap-3 px-4 py-2.5 text-white" onClick={(e) => e.stopPropagation()}>
        <span className="truncate text-sm font-medium">🖼 {name}</span>
        <span className="text-[11px] text-white/60">{full ? 'Click the image to fit the screen' : 'Click the image for full size'}</span>
        <button type="button" onClick={onClose} aria-label="Close image" className="ml-auto shrink-0 rounded-md px-2 text-2xl leading-none text-white/80 hover:bg-white/10 hover:text-white">×</button>
      </div>
      <div className={`flex min-h-0 flex-1 p-4 ${full ? 'overflow-auto' : 'items-center justify-center overflow-hidden'}`}>
        <img src={url} alt={name} onClick={(e) => { e.stopPropagation(); setFull((f) => !f); }}
          className={full ? 'm-auto max-w-none cursor-zoom-out rounded-lg' : 'max-h-full max-w-full cursor-zoom-in rounded-lg object-contain shadow-2xl'} />
      </div>
    </div>
  );
}

// Full-screen PDF preview above the conversation modal (z-50), rendered by the
// browser's own PDF viewer in an iframe. The attachment route serves real PDFs
// inline (attachmentRendersInline in src/admin/reports.ts), so nothing is
// downloaded. Esc or the backdrop closes it; "Open in new tab" is the fallback
// for an external (LiveChat CDN) file its host won't let us embed.
function PdfPreview({ url, name, onClose }: { url: string; name: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/60 p-4" onClick={onClose}>
      <div className="flex h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3 border-b border-line px-4 py-2.5">
          <span className="truncate text-sm font-semibold text-slate-800">📄 {name}</span>
          <a href={url} target="_blank" rel="noreferrer" className="ml-auto shrink-0 text-xs font-medium text-indigo-600 hover:underline">Open in new tab</a>
          <button type="button" onClick={onClose} aria-label="Close preview" className="shrink-0 rounded-md px-2 text-lg leading-none text-slate-500 hover:bg-slate-100">×</button>
        </div>
        <iframe src={url} title={name} className="w-full flex-1 bg-slate-100" />
      </div>
    </div>
  );
}

// Agent reply box shared by the chat window and the dock. A <textarea>, not
// an <input>: agents write long, multi-line replies (agent feedback
// 2026-09-24). Enter sends, Shift+Enter inserts a newline, and it grows with
// the text up to a cap. A canned response is appended on a new line so its
// own line breaks survive.
// onAttach (optional): send an image or PDF — via the 📎 button, drag-and-drop onto
// the box, or pasting a screenshot. Images and PDFs, max 10 MB (checked here for a
// fast message, enforced again server-side). Nothing is sent on paste/drop/pick:
// the file is staged as a preview above the box (with any text that came on the
// same clipboard, e.g. a Codary response copied as picture + text) and goes out
// only on Enter / Send — image first, then the text; × or Esc discards it
// (owner bug report 2026-10-16: a Codary paste sent the picture straight away).
const ATTACH_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf'];
const ATTACH_MAX_BYTES = 10 * 1024 * 1024;
type ReplyTranslator = (text: string) => Promise<{ ok: boolean; reason?: string; text?: string | null }>;

// A touch-first device (phone / tablet): Enter makes a new line there.
function touchDevice(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(pointer: coarse)').matches && !window.matchMedia('(pointer: fine)').matches;
}
function ReplyComposer({ canEdit, sending, compact = false, placeholder, onSend, onAttach, autoTranslate, autoTranslateLang = 'tl', autoTranslateName, fastReplies, fastLang = 'en', insert, suggest }: {
  /** Name of the chat market's language for the 'tl' target (Indonesian, Bangla…); default Tagalog. */
  autoTranslateName?: string;
  canEdit: boolean;
  sending: boolean;
  compact?: boolean;
  placeholder: string;
  onSend: (text: string) => Promise<boolean>;
  onAttach?: (file: File, caption?: string) => Promise<boolean>;
  /** Set → the draft is translated while typing (into autoTranslateLang), and the translation is sent. */
  autoTranslate?: ReplyTranslator;
  autoTranslateLang?: CannedLang;
  /** Fast Replies offered right now (chips above the box; Use fills the box). */
  fastReplies?: FastReply[];
  fastLang?: CannedLang;
  /** Text (and image) from the Codary side panel (ReqAI TKT-0490); a new `seq` appends the text to the draft and stages the image. */
  insert?: { text: string; image?: string | null; seq: number } | null;
  /** "✨ Saran AI" (owner 2026-12-07): fetch a KB-grounded draft into the box. */
  suggest?: () => Promise<{ ok: boolean; reason?: string; suggestion?: string | null }>;
}) {
  const [draft, setDraft] = useState('');
  // AI suggestion: filled into the box with a "review before sending" banner;
  // `aiNote` explains when there is no suggestion (KB has nothing on it).
  const [aiBusy, setAiBusy] = useState(false);
  const [fromAi, setFromAi] = useState(false);
  const [aiNote, setAiNote] = useState('');
  const askSuggest = async () => {
    if (!suggest || aiBusy) return;
    setAiBusy(true); setAiNote('');
    try {
      const r = await suggest();
      if (!r.ok) { setAiNote(r.reason ?? 'Saran AI gagal dibuat.'); return; }
      if (!r.suggestion) { setAiNote(r.reason ?? 'Tidak ada saran.'); return; }
      setDraft(r.suggestion); setFromAi(true);
      requestAnimationFrame(() => { const el = box.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
    } catch (e) { setAiNote(String(e)); } finally { setAiBusy(false); }
  };
  // Codary text in the box → "Inserted from Codary - Review before sending"
  // until it is sent or the box is cleared.
  const [fromCodary, setFromCodary] = useState(false);
  // Only a NEW insert fills the box — never one replayed when the box remounts.
  const seenInsert = useRef(insert?.seq ?? 0);
  useEffect(() => {
    if (!insert || insert.seq === seenInsert.current) return;
    seenInsert.current = insert.seq;
    if (!canEdit) return;
    setDraft((d) => appendToDraft(d, insert.text));
    setFromCodary(true);
    requestAnimationFrame(() => { const el = box.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
    // The response's image too, staged like a pasted one: preview, ✕ to drop, sent only on Send (TKT-0490 follow-up).
    if (insert.image && onAttach) {
      const seqNow = insert.seq;
      void codaryImageFile(insert.image).then((f) => {
        if (seenInsert.current !== seqNow) return; // a newer insert replaced it
        if (f) attach(f); else setAttachError('Could not add the API image — use “⧉ Copy image” in the panel and paste it here.');
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [insert?.seq]);
  // Live Tagalog of the draft (owner 2026-10-17): fetched 600 ms after typing
  // stops; `src` is the draft it belongs to, so a stale one is never sent.
  // Translation failed → nothing is sent, so English never goes out by surprise.
  const [tl, setTl] = useState<{ src: string; text: string } | null>(null);
  // The preview belongs to one draft AND one language: switching "Send my
  // reply in" re-translates instead of sending the other language's text.
  const tlKey = (src: string) => `${autoTranslateLang}\u0000${src}`;
  const [tlBusy, setTlBusy] = useState(false);
  const [tlErr, setTlErr] = useState('');
  const tlSeq = useRef(0);
  const tlOn = !!autoTranslate;
  useEffect(() => {
    const src = draft.trim();
    const seq = ++tlSeq.current;
    if (!autoTranslate || !src) { setTl(null); setTlBusy(false); setTlErr(''); return; }
    if (tl?.src === tlKey(src)) return;
    setTlBusy(true);
    const t = setTimeout(() => {
      autoTranslate(src).then((r) => {
        if (seq !== tlSeq.current) return;
        if (r.ok) { setTl({ src: tlKey(src), text: r.text ?? src }); setTlErr(''); } else setTlErr(r.reason || 'translation failed');
      }).catch(() => { if (seq === tlSeq.current) setTlErr('network error'); })
        .finally(() => { if (seq === tlSeq.current) setTlBusy(false); });
    }, 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, tlOn, autoTranslateLang]);
  const [attachError, setAttachError] = useState('');
  const [staged, setStaged] = useState<{ file: File; url: string } | null>(null);
  const [zoomStaged, setZoomStaged] = useState(false);
  useEffect(() => () => { if (staged) URL.revokeObjectURL(staged.url); }, [staged]);
  const box = useRef<HTMLTextAreaElement>(null);
  // Owners/managers may delete a canned response from the "#" popup.
  const [isLeader, setIsLeader] = useState(false);
  useEffect(() => { api.me().then((m) => setIsLeader(m.role === 'owner' || m.role === 'manager')).catch(() => {}); }, []);
  // "#holding" typed in the box → matching canned responses (hashTokenAt).
  const [hash, setHash] = useState<{ start: number; query: string } | null>(null);
  const [hashItems, setHashItems] = useState<HashSuggestion[]>([]);
  const [hashActive, setHashActive] = useState(0);
  const [hashLoading, setHashLoading] = useState(false);
  const hashQuery = hash?.query;
  useEffect(() => {
    if (hashQuery === undefined) return;
    let stale = false;
    setHashLoading(true);
    const t = setTimeout(() => {
      api.cannedResponses(hashQuery).then((r) => { if (!stale) { setHashItems(hashSuggestions(r.responses ?? [])); setHashActive(0); } })
        .catch(() => {}).finally(() => { if (!stale) setHashLoading(false); });
    }, 150);
    return () => { stale = true; clearTimeout(t); };
  }, [hashQuery]);
  const syncHash = (text: string, caret: number) => setHash(canEdit ? hashTokenAt(text, caret) : null);
  const pickHash = (it: HashSuggestion) => {
    if (!hash) return;
    const caret = hash.start + 1 + hash.query.length;
    const next = draft.slice(0, hash.start) + it.text + draft.slice(caret);
    setDraft(next);
    setHash(null);
    requestAnimationFrame(() => { const el = box.current; if (el) { const at = hash.start + it.text.length; el.focus(); el.setSelectionRange(at, at); } });
  };
  const picker = useRef<HTMLInputElement>(null);
  const attach = (file: File | undefined | null) => {
    if (!file || !onAttach || sending) return;
    if (!ATTACH_TYPES.includes(file.type)) { setAttachError('Only images (PNG, JPG, GIF, WEBP) and PDFs can be sent.'); return; }
    if (file.size > ATTACH_MAX_BYTES) { setAttachError('File too large (max 10 MB).'); return; }
    setAttachError('');
    setStaged({ file, url: URL.createObjectURL(file) });
    requestAnimationFrame(() => box.current?.focus());
  };
  const unstage = () => { setStaged(null); setZoomStaged(false); requestAnimationFrame(() => box.current?.focus()); };
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, compact ? 120 : 220)}px`;
  }, [draft, compact]);
  const send = async () => {
    const text = draft.trim();
    if ((!text && !staged) || sending) return;
    if (staged && onAttach && !text) {
      if (!(await onAttach(staged.file))) return; // keep the preview so the agent can retry
      setStaged(null);
      return;
    }
    if (!text) return;
    let out = text;
    if (autoTranslate) {
      if (tl?.src === tlKey(text)) out = tl.text;
      else {
        ++tlSeq.current; // the pending preview (if any) is for an older draft
        setTlBusy(true);
        const r = await autoTranslate(text).catch(() => null);
        setTlBusy(false);
        if (!r?.ok) { setTlErr(r?.reason || 'network error'); return; }
        out = r.text ?? text;
        setTl({ src: tlKey(text), text: out });
      }
    }
    // Text + attachment (JavaFX QA ADMWA-007): one send — the text is the file's caption.
    const ok = staged && onAttach ? await onAttach(staged.file, out) : await onSend(out);
    if (ok && staged) setStaged(null);
    if (ok) { setDraft(''); setTl(null); setFromCodary(false); setFromAi(false); setAiNote(''); }
    // The cursor stays in the box after sending (UAT QA-CLI-030, like WhatsApp).
    requestAnimationFrame(() => box.current?.focus());
  };
  return (
    <div>
    {canEdit && !!fastReplies?.length && (
      <FastReplyBar replies={fastReplies} lang={fastLang} onUse={(text) => {
        setDraft((d) => (d.trim() ? `${d.replace(/\s+$/, '')}\n${text}` : text));
        requestAnimationFrame(() => { const el = box.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
      }} onSend={(text) => onSend(text)} />
    )}
    {attachError && <div className="text-[11px] text-red-600 mb-1">{attachError}</div>}
    {fromAi && draft.trim() && (
      <div className="mb-1.5 flex items-center gap-2 rounded-md border border-violet-200 bg-violet-50 px-2.5 py-1 text-[11px] font-medium text-violet-800">
        <span>✨ Saran AI dari Knowledge Base — periksa &amp; edit sebelum mengirim</span>
        <button type="button" onClick={() => setFromAi(false)} aria-label="Dismiss" className="ml-auto text-violet-400 hover:text-violet-800">✕</button>
      </div>
    )}
    {aiNote && (
      <div className="mb-1.5 flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] text-slate-600">
        <span>✨ {aiNote}</span>
        <button type="button" onClick={() => setAiNote('')} aria-label="Dismiss" className="ml-auto text-slate-400 hover:text-slate-700">✕</button>
      </div>
    )}
    {fromCodary && draft.trim() && (
      <div className="mb-1.5 flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-800">
        <span>📋 Inserted from the API - Review before sending</span>
        <button type="button" onClick={() => setFromCodary(false)} aria-label="Dismiss" className="ml-auto text-amber-500 hover:text-amber-800">✕</button>
      </div>
    )}
    {staged && (
      <div className="mb-2 flex items-center gap-3 rounded-lg border border-indigo-200 bg-indigo-50/60 p-2">
        {staged.file.type.startsWith('image/')
          ? <button type="button" title="Click to zoom" onClick={() => setZoomStaged(true)} className="shrink-0 cursor-zoom-in">
              <img src={staged.url} alt={staged.file.name || 'Pasted image'} className="h-20 max-w-[10rem] rounded-md border border-line bg-white object-contain hover:ring-2 hover:ring-indigo-300 transition" />
            </button>
          : <div className="flex h-20 w-16 items-center justify-center rounded-md border border-line bg-white text-2xl">📄</div>}
        <div className="min-w-0 flex-1 text-xs text-slate-600">
          <div className="truncate font-medium text-slate-800">{staged.file.name || 'Pasted image'}</div>
          <div>Not sent yet — click the image to zoom, check it, then press <b>Enter</b> / <b>Send</b>{draft.trim() ? ' (sends the image, then your text)' : ''}. <b>Esc</b> to cancel.</div>
        </div>
        <button type="button" onClick={unstage} disabled={sending} aria-label="Cancel attachment"
          className="shrink-0 rounded-md px-2 py-1 text-xs font-medium text-slate-600 hover:bg-white hover:text-red-600">✕ Cancel</button>
        {/* Closing the zoom hands focus back to the box, so Enter sends and Esc there cancels. */}
        {zoomStaged && <ImageLightbox url={staged.url} name={staged.file.name || 'Pasted image'}
          onClose={() => { setZoomStaged(false); requestAnimationFrame(() => box.current?.focus()); }} />}
      </div>
    )}
    <div className={`relative flex items-end ${compact ? 'gap-1.5' : 'gap-2'}`}>
      {hash && <HashSuggestList items={hashItems} active={hashActive} loading={hashLoading} onPick={pickHash} onHover={setHashActive} />}
      {canEdit && <CannedResponsePicker compact={compact} canEdit={canEdit} canDelete={isLeader} onInsert={(text) => setDraft((d) => (d.trim() ? `${d.replace(/\s+$/, '')}\n${text}` : text))} />}
      {canEdit && suggest && (
        <button type="button" title="Saran AI: buat draf balasan dari Knowledge Base (tidak langsung terkirim)" disabled={sending || aiBusy} onClick={() => void askSuggest()}
          className={`shrink-0 rounded-lg border border-violet-200 text-violet-600 hover:bg-violet-50 hover:border-violet-300 disabled:opacity-40 ${compact ? 'w-7 h-7 text-xs' : 'w-8 h-8 text-sm'} ${aiBusy ? 'animate-pulse' : ''}`}>✨</button>
      )}
      {canEdit && onAttach && (
        <>
          <button type="button" title="Send an image or PDF (or drag / paste one into the box)" disabled={sending} onClick={() => picker.current?.click()}
            className={`shrink-0 rounded-lg border border-line text-slate-500 hover:text-indigo-600 hover:border-indigo-300 disabled:opacity-40 ${compact ? 'w-7 h-7 text-xs' : 'w-8 h-8 text-sm'}`}>📎</button>
          <input ref={picker} type="file" accept={ATTACH_TYPES.join(',')} className="hidden"
            onChange={(e) => { attach(e.target.files?.[0]); e.target.value = ''; }} />
        </>
      )}
      <div className="flex-1 min-w-0">
        <textarea
          onPaste={(e) => {
            const f = Array.from(e.clipboardData.files ?? [])[0];
            if (!f || !onAttach) return;
            // Stage the file; keep any text copied with it (the default paste is cancelled, so insert it at the caret ourselves).
            e.preventDefault();
            const pasted = e.clipboardData.getData('text/plain');
            if (pasted.trim()) {
              const el = e.currentTarget;
              const a = el.selectionStart ?? draft.length, b = el.selectionEnd ?? a;
              setDraft(draft.slice(0, a) + pasted + draft.slice(b));
              requestAnimationFrame(() => { const at = a + pasted.length; box.current?.setSelectionRange(at, at); });
            }
            attach(f);
          }}
          onDragOver={(e) => { if (onAttach) e.preventDefault(); }}
          onDrop={(e) => { const f = e.dataTransfer.files?.[0]; if (f && onAttach) { e.preventDefault(); attach(f); } }}
          ref={box}
          rows={1}
          value={draft}
          // readOnly (not disabled) while sending: a disabled box drops the focus,
          // so the agent had to click it again after every message (UAT QA-CLI-030).
          disabled={!canEdit}
          readOnly={sending}
          enterKeyHint={touchDevice() ? 'enter' : 'send'}
          onChange={(e) => { setDraft(e.target.value); syncHash(e.target.value, e.target.selectionStart ?? e.target.value.length); }}
          onClick={(e) => syncHash(e.currentTarget.value, e.currentTarget.selectionStart ?? 0)}
          onBlur={() => setHash(null)}
          onKeyDown={(e) => {
            // The "#" list owns ↑/↓/Enter/Tab/Esc while it is open.
            if (hash && !e.nativeEvent.isComposing) {
              if (e.key === 'ArrowDown' && hashItems.length) { e.preventDefault(); setHashActive((i) => (i + 1) % hashItems.length); return; }
              if (e.key === 'ArrowUp' && hashItems.length) { e.preventDefault(); setHashActive((i) => (i - 1 + hashItems.length) % hashItems.length); return; }
              if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey && hashItems[hashActive]) { e.preventDefault(); pickHash(hashItems[hashActive]!); return; }
              if (e.key === 'Escape') { e.preventDefault(); setHash(null); return; }
            }
            if (e.key === 'Escape' && staged) { e.preventDefault(); unstage(); return; }
            // A held-down Enter fires repeats — only the first press sends (#62237).
            // On a phone / tablet Enter is a new line and the ➤ button sends,
            // like WhatsApp mobile (UAT QA-CLI-030); a keyboard: Enter sends,
            // Shift+Enter is a new line.
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !touchDevice()) { e.preventDefault(); if (!e.repeat) void send(); }
          }}
          onKeyUp={(e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') syncHash(e.currentTarget.value, e.currentTarget.selectionStart ?? 0); }}
          placeholder={placeholder}
          // 16px on phones: iOS zooms the page into any smaller input (UAT QA-CLI-030).
          className={`w-full resize-none rounded-lg border border-line leading-snug disabled:opacity-50 min-h-[40px] ${compact ? 'px-2.5 py-1.5 text-base md:text-xs' : 'px-3 py-2 text-base md:text-sm'}`}
        />
        {tlOn && canEdit && (
          <div className="mt-1 rounded-md border border-indigo-200 bg-indigo-50/60 px-2.5 py-1.5 text-xs text-indigo-900">
            <div className="text-[10px] font-semibold text-indigo-700">🌐 Auto-translate on — the customer gets this {autoTranslateLang === 'en' ? 'English' : (autoTranslateName ?? 'Tagalog')}:</div>
            {tlErr
              ? <div className="text-red-600">Translation failed ({tlErr}) — not sent. Press Enter to retry, or set “Send my reply in” to As typed.</div>
              : !draft.trim()
                ? <div className="italic text-slate-500">Type your reply…</div>
                : tl && tl.src === tlKey(draft.trim())
                  ? <div className="whitespace-pre-wrap">{tl.text}</div>
                  : <div className="italic text-slate-500">{tlBusy ? 'Translating…' : '…'}</div>}
          </div>
        )}
        {!compact && draft.length > 0 && !staged && (
          <div className="text-[10px] text-slate-400 mt-0.5">{touchDevice() ? 'Enter for a new line · tap ➤ to send' : 'Enter to send · Shift+Enter for a new line'} · {draft.length} chars</div>
        )}
      </div>
      <button
        disabled={!canEdit || sending || (!draft.trim() && !staged)}
        onClick={() => void send()}
        className={`shrink-0 rounded-lg bg-indigo-600 text-white font-semibold disabled:opacity-40 disabled:cursor-not-allowed ${compact ? 'text-xs px-3 py-1.5' : 'text-sm px-4 py-2'}`}
      >
        {sending ? (compact ? '…' : 'Sending…') : 'Send'}
      </button>
    </div>
    </div>
  );
}

// Who is handling this chat — top of the inbox's right column (owner request
// 2026-10-01). Loaded per selected chat (avatars can be large, so they are not
// part of the 10 s list poll).
const AGENT_STATUS_LABEL: Record<string, { label: string; cls: string }> = Object.fromEntries(
  AGENT_STATUS_ORDER.map((k) => [k, { label: AGENT_STATUS[k].label, cls: AGENT_STATUS[k].soft }]),
);
// CRM username (owner request 2026-10-02): CS records the member's username so
// all of their chats can be found again (Traffic search, Contact List).
// Right-panel sections can be minimised, and the whole panel hidden, so it
// never squeezes the chat (owner request 2026-10-03). Remembered per browser.
function usePanelPref(key: string, def: boolean): [boolean, (v: boolean) => void] {
  const [v, setV] = useState(def);
  useEffect(() => {
    try { const s = window.localStorage.getItem(`aics.panel.${key}`); if (s === '1' || s === '0') setV(s === '1'); } catch { /* storage blocked */ }
  }, [key]);
  const set = (nv: boolean) => { setV(nv); try { window.localStorage.setItem(`aics.panel.${key}`, nv ? '1' : '0'); } catch { /* storage blocked */ } };
  return [v, set];
}

function PanelSection({ id, title, children, extra }: { id: string; title: string; children: React.ReactNode; extra?: React.ReactNode }) {
  const [open, setOpen] = usePanelPref(`section.${id}`, true);
  return (
    <div className="border-b border-line/70 pb-3 last:border-b-0">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open}
        className="w-full flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400 hover:text-slate-700 mb-1.5">
        <span className="flex items-center gap-1.5">{title}{!open && extra}</span>
        <span className="text-[10px]">{open ? '▾' : '▸'}</span>
      </button>
      {open && children}
    </div>
  );
}

// AI CS error review (owner 2026-10-23): Leader and above (and owner/manager
// logins) mark whether the AI handled this chat wrongly — category + note; an
// error is also reported to ReqAI. Everyone else sees the mark, read-only.
function AiReviewSection({ convId, brand, review, onSaved }: { convId: number; brand: string | null; review: AiReview | null; onSaved: () => void }) {
  const [can, setCan] = useState(false);
  useEffect(() => { api.me().then((m) => setCan(!!m.canReviewAi)).catch(() => {}); }, []);
  const [editing, setEditing] = useState(false);
  const [verdict, setVerdict] = useState<'error' | 'not_error'>(review?.verdict ?? 'error');
  const [category, setCategory] = useState(review?.category ?? '');
  const [note, setNote] = useState(review?.note ?? '');
  const [issue, setIssue] = useState(review?.issue ?? '');
  const [improvement, setImprovement] = useState(review?.improvement ?? '');
  const [copied, setCopied] = useState(false);
  const copyReport = async () => {
    if (!review) return;
    if (await copyText(reqAiReportText({ conversationId: convId, brand, category: review.category, issue: review.issue, improvement: review.improvement, note: review.note }))) { setCopied(true); setTimeout(() => setCopied(false), 2000); }
  };
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const start = (v: 'error' | 'not_error') => { setVerdict(v); setCategory(review?.category ?? ''); setNote(review?.note ?? ''); setIssue(review?.issue ?? ''); setImprovement(review?.improvement ?? ''); setMsg(''); setEditing(true); };
  const save = async () => {
    if (verdict === 'error' && !category) { setMsg('Pick what went wrong.'); return; }
    if (verdict === 'error' && !issue.trim()) { setMsg('Write the issue identified — what the AI did wrong.'); return; }
    if (verdict === 'error' && !note.trim()) { setMsg('Write the expected result — what the AI should have done.'); return; }
    setBusy(true); setMsg('');
    const r = await api.setAiReview(convId, { verdict, category: verdict === 'error' ? category : null, note, issue: verdict === 'error' ? issue : null, improvement: verdict === 'error' ? improvement : null }).catch(() => ({ ok: false, reason: 'Could not save.' } as { ok: boolean; reason?: string }));
    setBusy(false);
    if (!r.ok) { setMsg(r.reason ?? 'Could not save.'); return; }
    setEditing(false); onSaved();
  };
  const clear = async () => {
    setBusy(true);
    const r = await api.clearAiReview(convId).catch(() => ({ ok: false }));
    setBusy(false);
    if (r.ok) { setEditing(false); onSaved(); }
  };
  const catLabel = (id: string | null) => AI_ERROR_CATEGORIES.find((c) => c.id === id)?.label ?? 'Not categorised';
  const reqai = review?.reqaiStatus === 'sent' ? '✓ reported to ReqAI' : review?.reqaiStatus === 'failed' ? '⚠ ReqAI report failed — save again to retry' : review?.reqaiStatus === 'off' ? 'ReqAI not set up here' : null;
  const chip = review ? (review.verdict === 'error'
    ? <span className="normal-case rounded-full bg-rose-50 px-1.5 py-0.5 font-semibold text-rose-700">🚩 Error</span>
    : <span className="normal-case rounded-full bg-emerald-50 px-1.5 py-0.5 font-semibold text-emerald-700">✓ OK</span>) : null;
  return (
    <PanelSection id="aiReview" title="AI CS review" extra={chip}>
      {review && !editing && (
        <div className={`rounded-lg border px-2.5 py-2 ${review.verdict === 'error' ? 'border-rose-200 bg-rose-50/70' : 'border-emerald-200 bg-emerald-50/70'}`}>
          <div className={`font-semibold ${review.verdict === 'error' ? 'text-rose-700' : 'text-emerald-700'}`}>{review.verdict === 'error' ? `🚩 AI error · ${catLabel(review.category)}` : '✓ Not an AI error'}</div>
          {review.verdict === 'error' && review.issue && <div className="mt-1 whitespace-pre-wrap text-slate-700"><span className="font-semibold">Issue identified: </span>{review.issue}</div>}
          {review.verdict === 'error' && review.improvement && <div className="mt-1 whitespace-pre-wrap text-slate-700"><span className="font-semibold">Requested improvement: </span>{review.improvement}</div>}
          {review.note && <div className="mt-1 whitespace-pre-wrap text-slate-700">{review.verdict === 'error' && <span className="font-semibold">Expected result: </span>}{review.note}</div>}
          {review.verdict === 'error' && <button type="button" onClick={() => void copyReport()} title="Copy in the ReqAI format — Chat ID, Brand, Issue Identified, Requested Improvement, Expected Result" className="mt-1.5 rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50">{copied ? '✓ Copied' : '📋 Copy for ReqAI'}</button>}
          <div className="mt-1 text-[10px] text-slate-500">by {review.markedBy} · {fmtMsgTime(review.atIso)}{review.verdict === 'error' && reqai ? ` · ${reqai}` : ''}</div>
          {/* TKT-1023: the ReqAI ticket made from this mark (setting "Create a ReqAI ticket from Mark AI error"). */}
          {review.reqaiTicket?.status === 'created' && (
            <div className="mt-1 text-[11px] font-semibold text-indigo-700">🎫 ReqAI ticket {review.reqaiTicket.url
              ? <a href={review.reqaiTicket.url} target="_blank" rel="noreferrer" className="underline">{review.reqaiTicket.code ?? 'created'}</a>
              : (review.reqaiTicket.code ?? 'created')}</div>
          )}
          {review.verdict === 'error' && review.reqaiTicket?.status === 'failed' && (
            <div className="mt-1 text-[11px] font-semibold text-amber-700" title={review.reqaiTicket.error ?? ''}>⚠ ReqAI ticket not created — save again to retry</div>
          )}
        </div>
      )}
      {!review && !editing && <div className="text-slate-400">Not reviewed yet.</div>}
      {can && !editing && (
        <div className="mt-2 flex gap-1.5">
          <button type="button" onClick={() => start('error')} className="flex-1 rounded-lg border border-rose-300 bg-white px-2 py-1.5 font-semibold text-rose-700 hover:bg-rose-50">🚩 Mark as error</button>
          <button type="button" onClick={() => start('not_error')} className="flex-1 rounded-lg border border-emerald-300 bg-white px-2 py-1.5 font-semibold text-emerald-700 hover:bg-emerald-50">✓ Not an error</button>
        </div>
      )}
      {can && editing && (
        <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-2.5">
          <div className="flex gap-1.5">
            <button type="button" onClick={() => setVerdict('error')} className={`flex-1 rounded-md px-2 py-1 font-semibold ${verdict === 'error' ? 'bg-rose-600 text-white' : 'bg-slate-100 text-slate-600'}`}>🚩 Error</button>
            <button type="button" onClick={() => setVerdict('not_error')} className={`flex-1 rounded-md px-2 py-1 font-semibold ${verdict === 'not_error' ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600'}`}>✓ Not an error</button>
          </div>
          {verdict === 'error' && (
            <select value={category} onChange={(e) => setCategory(e.target.value)} className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800">
              <option value="">What went wrong?</option>
              {AI_ERROR_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
          )}
          {verdict === 'error' && <>
            <div className="text-[11px] font-semibold text-slate-600">Issue identified</div>
            <textarea value={issue} onChange={(e) => setIssue(e.target.value)} rows={3} maxLength={1000} placeholder="What the member said and what the AI did wrong"
              className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-xs text-slate-800" />
            <div className="text-[11px] font-semibold text-slate-600">Requested improvement <span className="font-normal text-slate-400">(optional)</span></div>
            <textarea value={improvement} onChange={(e) => setImprovement(e.target.value)} rows={2} maxLength={1000} placeholder="How the AI should handle this kind of case"
              className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-xs text-slate-800" />
            <div className="text-[11px] font-semibold text-slate-600">Expected result (English)</div>
          </>}
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={1000}
            placeholder={verdict === 'error' ? 'What the AI should have replied / done (sent to ReqAI)' : 'Note (optional)'}
            className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-xs text-slate-800" />
          {msg && <div className="text-rose-600">{msg}</div>}
          <div className="flex items-center gap-1.5">
            <button type="button" disabled={busy} onClick={() => void save()} className="rounded-md bg-indigo-600 px-3 py-1.5 font-semibold text-white disabled:opacity-50">{busy ? 'Saving…' : verdict === 'error' ? 'Save & report' : 'Save'}</button>
            <button type="button" disabled={busy} onClick={() => setEditing(false)} className="rounded-md px-2 py-1.5 text-slate-500 hover:bg-slate-100">Cancel</button>
            {review && <button type="button" disabled={busy} onClick={() => void clear()} className="ml-auto rounded-md px-2 py-1.5 text-slate-400 hover:text-rose-600" title="Remove the review">Remove</button>}
          </div>
        </div>
      )}
    </PanelSection>
  );
}

function MemberUsernameField({ convId, value, suggestion, canEdit, onSaved }: { convId: number; value: string | null; suggestion: string | null; canEdit: boolean; onSaved: () => void }) {
  const [v, setV] = useState(value ?? '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  useEffect(() => { setV(value ?? ''); setMsg(''); }, [convId, value]);
  const save = async (next = v) => {
    setBusy(true); setMsg('');
    try {
      const r = await api.setMemberUsername(convId, next.trim());
      setMsg(r.ok ? 'Saved' : (r.reason || 'Could not save'));
      if (r.ok) onSaved();
    } finally { setBusy(false); }
  };
  return (
    <div>
      <div className="flex gap-1.5">
        <input value={v} onChange={(e) => setV(e.target.value)} disabled={!canEdit || busy} placeholder="Member username"
          onKeyDown={(e) => { if (e.key === 'Enter') void save(); }}
          className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800" />
        <button disabled={!canEdit || busy || v.trim() === (value ?? '')} onClick={() => void save()} className="rounded-lg bg-indigo-600 px-2.5 py-1.5 text-[11px] font-semibold text-white disabled:opacity-40">Save</button>
      </div>
      {!value && suggestion && canEdit && <button onClick={() => { setV(suggestion); void save(suggestion); }} className="mt-1 text-[11px] text-indigo-600 hover:underline">Use “{suggestion}” (from the chat)</button>}
      {msg && <div className={`mt-1 text-[11px] ${msg === 'Saved' ? 'text-emerald-600' : 'text-red-600'}`}>{msg}</div>}
      <div className="mt-1 text-[10px] text-slate-400">Searchable in Traffic and the Contact List.</div>
    </div>
  );
}

/** Name / Email / Account no. — read-only until "Edit" (JAVA QA ADMWA-026). */
function VisitorDetails({ convId, visitor, canEdit, onSaved }: { convId: number; visitor: { name?: string; email?: string; accountNo?: string | null } | null; canEdit: boolean; onSaved: () => void }) {
  const [form, setForm] = useState<{ name: string; email: string; accountNo: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const fields = [['name', 'Name'], ['email', 'Email'], ['accountNo', 'Account no.']] as const;
  const save = async () => {
    if (!form) return;
    setBusy(true); setErr('');
    const r = await api.setVisitorDetails(convId, form).catch(() => ({ ok: false, reason: 'network error' } as { ok: boolean; reason?: string }));
    setBusy(false);
    if (!r.ok) { setErr(r.reason || 'Could not save'); return; }
    setForm(null); onSaved();
  };
  if (!form) return (
    <>
      {fields.map(([k, label]) => visitor?.[k] && <div key={k}><span className="text-slate-400">{label}:</span> <span className="select-all">{visitor[k]}</span></div>)}
      {canEdit && <button type="button" className="text-[11px] text-indigo-600 hover:underline"
        onClick={() => { setErr(''); setForm({ name: visitor?.name ?? '', email: visitor?.email ?? '', accountNo: visitor?.accountNo ?? '' }); }}>Edit name, email, account no.</button>}
    </>
  );
  return (
    <form className="space-y-1.5 rounded-lg border border-slate-200 p-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      {fields.map(([k, label]) => (
        <label key={k} className="block text-[11px] text-slate-500">{label}
          <input value={form[k]} disabled={busy} maxLength={120} onChange={(e) => setForm({ ...form, [k]: e.target.value })}
            className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800" />
        </label>
      ))}
      {err && <div role="alert" className="text-[11px] text-red-600">{err}</div>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className="rounded-lg bg-indigo-600 px-2.5 py-1.5 text-[11px] font-semibold text-white disabled:opacity-40">Save</button>
        <button type="button" disabled={busy} onClick={() => setForm(null)} className="text-[11px] text-slate-500 hover:underline">Cancel</button>
      </div>
    </form>
  );
}

function AgentProfileCard({ agentId, fallbackName, status }: { agentId: number | null; fallbackName: string | null; status?: string }) {
  const [a, setA] = useState<{ name: string; status: string; avatarUrl: string | null; groupName: string | null; openChats: number; maxConcurrentChats: number; login: string | null } | null>(null);
  useEffect(() => {
    setA(null);
    if (agentId == null) return;
    let alive = true;
    const load = () => api.agentCard(agentId).then((r) => { if (alive && r.ok) setA(r.agent); }).catch(() => {});
    void load();
    const id = setInterval(load, 15_000);
    return () => { alive = false; clearInterval(id); };
  }, [agentId]);
  const st = a ? AGENT_STATUS_LABEL[a.status] : null;
  // Status buttons (owner request 2026-10-01): owners/managers change any
  // agent via the team API; an agent changes their own via their profile
  // (the team API refuses agents, so fall back to it).
  const [busy, setBusy] = useState(false);
  const [statusErr, setStatusErr] = useState('');
  const setStatus = async (status: 'accepting' | 'not_accepting' | 'off_duty') => {
    if (agentId == null || busy || a?.status === status) return;
    setBusy(true); setStatusErr('');
    try {
      let r: { ok: boolean; reason?: string } = await api.updateTeamAgent(agentId, { status });
      if (!r.ok) {
        // Their own "not accepting" needs a reason (TKT-0764): it is picked in the profile menu.
        const own = status === 'not_accepting' ? { ok: false, reason: 'Choose a reason in your profile menu (bottom left) to stop accepting chats.' }
          : await api.updateAgentProfile({ status }).catch(() => ({ ok: false, reason: 'not allowed' }) as { ok: boolean; reason?: string });
        r = own.ok && (own as { agent?: { id: number } }).agent?.id === agentId ? own : { ok: false, reason: 'You can only change your own status.' };
      }
      if (!r.ok) setStatusErr(r.reason || 'Could not change the status.');
      const fresh = await api.agentCard(agentId).catch(() => null);
      if (fresh?.ok) setA(fresh.agent);
    } finally { setBusy(false); }
  };
  return (
    <div>
      {a ? (
        <div className="rounded-xl border border-line bg-white p-3">
          <div className="flex items-center gap-2.5">
            {a.avatarUrl
              ? <img src={a.avatarUrl} alt="" className="h-11 w-11 rounded-full object-cover" />
              : <div className="h-11 w-11 rounded-full bg-blue-100 text-blue-700 flex items-center justify-center font-bold">{a.name.slice(0, 1).toUpperCase()}</div>}
            <div className="min-w-0">
              <div className="font-semibold text-slate-800 truncate">{a.name}</div>
              {a.login && <div className="text-[11px] text-slate-400 truncate">@{a.login}</div>}
            </div>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {st && <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${st.cls}`}>{st.label}</span>}
            {a.groupName && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">Team {a.groupName}</span>}
          </div>
          <div className="mt-2 text-[11px] text-slate-500">Open chats: <b className="text-slate-700">{a.openChats}</b> / {a.maxConcurrentChats}</div>
          <div className="mt-2.5 grid grid-cols-3 gap-1">
            {AGENT_STATUS_ORDER.map((value) => (
              <button key={value} disabled={busy} onClick={() => void setStatus(value)}
                className={`rounded-lg border px-1 py-1 text-[10px] font-bold tracking-wide transition disabled:opacity-50 ${a.status === value ? AGENT_STATUS[value].solid : `${AGENT_STATUS[value].soft} hover:brightness-95`}`}>
                {AGENT_STATUS[value].short}
              </button>
            ))}
          </div>
          {statusErr && <div className="mt-1.5 text-[11px] text-red-600">{statusErr}</div>}
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-slate-300 p-3 text-slate-500">
          {fallbackName ? <>Answered by <b className="text-slate-700">{fallbackName}</b> (not an assigned agent)</>
            : status === 'waiting' ? 'No agent yet — waiting for an available agent.'
            : status === 'chatbot' ? 'No agent yet — the AI is handling this chat.'
            : 'No agent on this chat.'}
        </div>
      )}
    </div>
  );
}

// `inline`: rendered as the center+right panes of the Traffic inbox (no
// overlay, no ✕) instead of a pop-up — same content and actions either way.
// `customer`: extra profile lines for the right column (Traffic row data).
export function ConversationModal({ id, canEdit, onClose, hideContent = false, inline = false, customer, panelExtra, headerExtra }: { headerExtra?: React.ReactNode; id: number; canEdit: boolean; onClose: () => void; hideContent?: boolean; inline?: boolean; panelExtra?: React.ReactNode; customer?: { name: string; brand: string | null; channel: string; agentName: string | null; agentId?: number | null; status?: string; startedAt: string } }) {
  const { conv, setConv } = useLiveConversation(id, 10_000);
  const tr = useTranscriptTranslation(id, hideContent ? undefined : conv?.messages, conv?.localLang);
  // Previous / next chat with this customer (owner 2026-10-23, #59439): opens
  // that chat on top, with all its messages; closing it comes back here.
  const [otherChat, setOtherChat] = useState<number | null>(null);
  useEffect(() => { setOtherChat(null); }, [id]);
  const custChats: Array<{ id: number; startedAt: string; brand: string | null; channel: string }> = conv?.customerChats ?? [];
  const chatIdx = custChats.findIndex((c) => c.id === id);
  const prevChat = chatIdx > 0 ? custChats[chatIdx - 1]! : null;
  const nextChat = chatIdx >= 0 && chatIdx < custChats.length - 1 ? custChats[chatIdx + 1]! : null;
  const chatWhen = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: reportTimeZone(), day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  const otherChatButton = (c: { id: number; startedAt: string }, dir: 'prev' | 'next') => (
    <div className="flex justify-center py-1">
      <button type="button" onClick={() => setOtherChat(c.id)} title={`Open chat #${c.id} with this customer`}
        className="rounded-full border border-slate-200 bg-white px-4 py-1.5 text-xs font-semibold text-blue-600 shadow-sm hover:bg-blue-50">
        {dir === 'prev' ? '↑ Previous chat with this customer' : '↓ Next chat with this customer'}
        <span className="ml-1.5 font-normal text-slate-400">#{c.id} · {chatWhen(c.startedAt)}{dir === 'prev' && chatIdx > 1 ? ` · ${chatIdx} earlier chats` : ''}</span>
      </button>
    </div>
  );
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const [closing, setClosing] = useState(false);
  const [closeError, setCloseError] = useState('');
  const [resuming, setResuming] = useState(false);
  const [resumeError, setResumeError] = useState('');
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState('');
  // Past chat → back in Traffic, open, assigned to this agent (owner request 2026-10-07).
  const [reopening, setReopening] = useState(false);
  const reopen = async () => {
    if (reopening) return;
    if (!(await confirmDialog({ title: 'Reopen this chat?', message: 'It goes back to Traffic as an open chat assigned to you, with the AI paused, so you can follow up with the customer. A web-chat customer only sees your message if their chat window is still open; a Telegram customer always gets it.', okLabel: 'Reopen', tone: 'primary' }))) return;
    setReopening(true);
    setClaimError('');
    try {
      const r = await api.reopenConversation(id);
      if (!r.ok) setClaimError(r.reason || 'Could not reopen this chat.');
      else showToast('Chat reopened — it is in Traffic and assigned to you.');
      await load();
    } finally {
      setReopening(false);
    }
  };
  const takeChat = async () => {
    if (claiming) return;
    setClaiming(true);
    setClaimError('');
    try {
      const r = await api.claimConversation(id);
      if (!r.ok) setClaimError(r.reason || 'Could not take this chat.');
      await load();
    } finally {
      setClaiming(false);
    }
  };
  const peek = useSneakPeek(id, !!conv && !conv.closed && !hideContent, () => { void load(); });
  const { scroller, onScroll } = useStickToBottom(conv, (conv?.messages?.length ?? 0) + (pending ? 1 : 0) + (peek ? 1 : 0));
  // First open shows "Loading…"; later reloads (after send/close/resume) are silent.
  const load = () => api.conversation(id).then((r) => { setConv(r.conversation); setLoading(false); }).catch(() => setLoading(false));
  const [showPanel, setShowPanel] = usePanelPref('details', true);
  // Side panel tab: chat Details, or the Codary responses (ReqAI TKT-0490).
  const [panelTab, setPanelTab] = useState<'details' | 'codary'>('details');
  const [codaryInsert, setCodaryInsert] = useState<{ text: string; image?: string | null; seq: number } | null>(null);
  const [codaryZoom, setCodaryZoom] = useState<string | null>(null);
  useEffect(() => { setCodaryInsert(null); setCodaryZoom(null); }, [id]);
  useEffect(() => { setLoading(true); setCloseError(''); setResumeError(''); void load(); }, [id]);
  const doClose = async () => {
    if (closing) return;
    setClosing(true);
    setCloseError('');
    try {
      const r = await api.closeConversation(id);
      if (r.ok) await load();
      else setCloseError(r.reason || 'Could not close this conversation.');
    } finally {
      setClosing(false);
    }
  };
  // Top-of-header "End Chat" — the only manual close in the console (the
  // footer's "Mark as Closed" was removed 2026-10-14). An in-app confirm dialog (lib/dialog — not the browser's
  // own popup) is the safety check, so a stray click can't end a live chat.
  const endChatNow = async () => {
    if (await confirmDialog({ title: 'End this chat?', message: 'It will be closed for the customer in LiveChat too, and you’ll be freed up for the next waiting customer.', okLabel: 'End chat', tone: 'danger' })) void doClose();
  };
  const resumeBot = async () => {
    if (resuming) return;
    setResuming(true);
    setResumeError('');
    try {
      const r = await api.resumeBot(id);
      if (r.ok) await load();
      else setResumeError(r.reason || 'Could not resume the bot.');
    } finally {
      setResuming(false);
    }
  };
  // Auto-translate (owner request 2026-10-17): with "Translate to English" on
  // (a Tagalog-speaking customer), the agent types English and sees the
  // Tagalog while typing; that Tagalog is what is sent (ReplyComposer).
  // Owner 2026-10-19: the agent picks it ("Send my reply in"); Auto = the old rule.
  const replyTarget = tr.replyTarget;
  // One send at a time (owner 2026-10-24, #62237: a burst of Enter presses sent
  // the same reply 21 times — `sending` state only updates on the next render,
  // so a ref locks it at once). The server also drops repeats (conversation-reply.ts).
  const sendingRef = useRef(false);
  const sendReply = async (text: string): Promise<boolean> => {
    if (sendingRef.current) return false;
    sendingRef.current = true;
    setSending(true);
    setSendError('');
    setPending(text); // shown instantly as a "Sending…" bubble
    try {
      const r = await api.sendConversationReply(id, text);
      if (r.ok) { await load(); return true; }
      setSendError(r.reason || 'Could not send that reply.'); await load(); // a dead-chat failure flips conv.closed server-side
      return false;
    } finally {
      setPending(null);
      setSending(false);
      sendingRef.current = false;
    }
  };
  // Supervise + internal notes (owner request 2026-10-01): notes go to the
  // handling agent and supervisors only — never to the customer or the AI.
  const [noteText, setNoteText] = useState('');
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteErr, setNoteErr] = useState('');
  const sendNote = async () => {
    const t = noteText.trim();
    if (!t || noteBusy) return;
    setNoteBusy(true); setNoteErr('');
    try {
      const r = await api.addConversationNote(id, t);
      if (r.ok) { setNoteText(''); await load(); } else setNoteErr(r.reason || 'Could not save the note.');
    } finally { setNoteBusy(false); }
  };
  // Take over (owner request 2026-10-01): the taker becomes the handler; the
  // customer keeps seeing the previous agent's name.
  const [takingOver, setTakingOver] = useState(false);
  // JavaFX QA ADM-018 / ADM-023 (2026-12-08): while the AI handles the chat
  // (nobody took it, AI not paused — also right after "Resume bot") the reply
  // box is locked; a reply used to silently take the chat from the AI.
  const aiHolds = !!conv && !conv.closed && !conv.aiPaused && conv.assignedAgentId == null;
  const takeOver = async () => {
    if (takingOver) return;
    // No agent yet → no "from …" (RRFX TC-TKO-003: the dialog read "the current agent").
    const prev = customer?.agentName ?? conv?.customerAgentName ?? null;
    if (!(await confirmDialog({ title: prev ? `Take over this chat from ${prev}?` : 'Take over this chat?', message: 'You become the handling agent.', okLabel: 'Take over' }))) return;
    setTakingOver(true); setNoteErr('');
    try {
      let r = await api.takeOverConversation(id);
      // Someone else already took it over (one take-over at a time): owners / managers may override.
      if (!r.ok && r.alreadyTakenBy && r.canForce && await confirmDialog({ title: `${r.alreadyTakenBy} already took over this chat`, message: `Take it from ${r.alreadyTakenBy}? They stop being the handling agent.`, okLabel: 'Take over anyway', tone: 'danger' })) {
        r = await api.takeOverConversation(id, true);
      }
      if (!r.ok) setNoteErr(r.reason || 'Could not take over this chat.');
      await load();
    } finally { setTakingOver(false); }
  };
  // Auto-assign (JavaFX QA ADM-019): the system picks an online, accepting agent of the brand's team.
  const [autoAssigning, setAutoAssigning] = useState(false);
  const autoAssign = async () => {
    if (autoAssigning) return;
    setAutoAssigning(true); setNoteErr('');
    try {
      const r = await api.autoAssignConversation(id).catch(() => ({ ok: false, reason: 'network error' } as { ok: boolean; reason?: string; agentName?: string | null }));
      if (!r.ok) setNoteErr(r.reason || 'Auto-assign gagal.');
      else showToast(`Chat di-assign otomatis ke ${r.agentName ?? 'agen'}.`);
      await load();
    } finally { setAutoAssigning(false); }
  };
  // Hand over to another agent (supervisor/manager, owner request 2026-10-01).
  const [targets, setTargets] = useState<Array<{ id: number; name: string; status: string; openChats: number; cap: number; sameTeam: boolean }> | null>(null);
  useEffect(() => {
    if (!conv?.canHandOver) { setTargets(null); return; }
    api.transferTargets(id).then((r) => setTargets(r.ok ? r.agents : [])).catch(() => setTargets([]));
  }, [id, conv?.canHandOver, conv?.assignedAgentId]);
  const handOver = async (agentId: number) => {
    const t = targets?.find((x) => x.id === agentId);
    if (!t || !(await confirmDialog({ title: `Hand this chat over to ${t.name}?`, message: `${t.name} becomes the handling agent.`, okLabel: 'Hand over' }))) return;
    setNoteErr('');
    const r = await api.handOverConversation(id, agentId);
    if (!r.ok) setNoteErr(r.reason || 'Could not hand over this chat.');
    await load();
  };
  // TKT-0625: one member, one agent — move this chat to the agent who has the member's other chat.
  const moveToSameMember = async (otherId: number, agentName: string) => {
    if (!(await confirmDialog({ title: `Move this chat to ${agentName}?`, message: `${agentName} already has this member's chat #${otherId}. The customer will still see "${conv?.customerAgentName ?? customer?.agentName ?? 'the current agent'}".`, okLabel: 'Move chat' }))) return;
    setNoteErr('');
    const r = await api.moveToSameMemberAgent(id, otherId);
    if (!r.ok) setNoteErr(r.reason || 'Could not move this chat.');
    await load();
  };
  const STATUS_SHORT: Record<string, string> = Object.fromEntries(AGENT_STATUS_ORDER.map((k) => [k, AGENT_STATUS[k].short]));
  const toggleSupervise = async () => {
    setNoteErr('');
    const r = conv?.supervising ? await api.stopSupervising(id) : await api.superviseConversation(id);
    if (!r.ok) setNoteErr(r.reason || 'Could not change supervising.');
    await load();
  };
  // Agent FRT (handoff → first agent message) and silent gaps (admin/lib/frt.ts).
  const handoffIsos: string[] = (conv?.handoffs ?? []).map((h: any) => h.createdAt);
  const frtTarget: number = conv?.frtTargetSec ?? 10;
  const gapMin: number = conv?.silentGapSec ?? 60;
  const reassigns: Array<{ atIso: string; fromName: string | null; toName: string | null; afterSec: number; connectionLost?: boolean }> = conv?.reassignments ?? [];
  const frtMarks = conv ? agentFrt(conv.messages ?? [], handoffIsos, frtTarget, reassigns.map((r) => r.atIso)) : [];
  const frtAt = new Map(frtMarks.map((f) => [f.msgIndex, f]));
  const gaps = conv ? silentGaps(conv.messages ?? [], handoffIsos, conv.ended?.atIso, gapMin) : [];
  // The "⏱ Silent gap" lines in the timeline are hidden for now (owner 2026-10-21:
  // "remove first"); the Details panel still counts them. true = show again.
  const SHOW_SILENT_GAP_LINES = false;
  const gapBefore = new Map(SHOW_SILENT_GAP_LINES ? gaps.map((g) => [g.beforeIndex, g]) : []);
  const gapLine = (sec: number, end: boolean) => (
    <div className="flex items-center gap-2 py-0.5" title={`No message for ${fmtDur(sec)} (silent gap ≥ ${fmtDur(gapMin)})`}>
      <div className="flex-1 border-t border-dashed border-rose-200" />
      <div className="text-[10px] font-semibold text-rose-500 whitespace-nowrap">⏱ Silent gap {fmtDur(sec)}{end ? ' before the chat ended' : ''}</div>
      <div className="flex-1 border-t border-dashed border-rose-200" />
    </div>
  );
  const notesBetween = (from: string | null, to: string | null): any[] => (conv?.notes ?? []).filter((n: any) => (!from || n.whenIso >= from) && (!to || n.whenIso < to));
  // "Chat assigned to Joy because Alice hasn't replied in 1 minute" (owner 2026-10-21).
  const reassignsBetween = (from: string | null, to: string | null) => reassigns.filter((r) => (!from || r.atIso >= from) && (!to || r.atIso < to));
  // After a lost connection: "Chat assigned to CS B because CS A lost their internet connection" (ReqAI TKT-0766).
  const reassignLine = (r: { atIso: string; fromName: string | null; toName: string | null; afterSec: number; connectionLost?: boolean }, k: number) => {
    const who = r.fromName ?? 'the agent';
    const wait = r.connectionLost ? 'lost their internet connection'
      : `hasn't replied in ${r.afterSec >= 60 && r.afterSec % 60 === 0 ? `${r.afterSec / 60} minute${r.afterSec === 60 ? '' : 's'}` : `${r.afterSec} seconds`}`;
    return (
      <div key={`ra-${r.atIso}-${k}`} className="flex justify-center py-0.5">
        <div className="rounded-full bg-slate-100 px-3 py-1 text-[11px] text-slate-500" title="The FRT restarts at 0 for the new agent from this moment.">
          {r.toName ? `Chat assigned to ${r.toName} because ${who} ${wait}` : `Chat returned to the queue because ${who} ${wait}`} · {fmtMsgTime(r.atIso)}
        </div>
      </div>
    );
  };
  // The member's 👍/👎 from the web chat, at the time they rated (owner 2026-10-23).
  const rating: { atIso: string; rating: 'like' | 'dislike'; comment: string | null; chatStatus: string; agentName: string | null } | null = conv?.rating ?? null;
  const ratingBetween = (from: string | null, to: string | null) => (rating && (!from || rating.atIso >= from) && (!to || rating.atIso < to) ? [rating] : []);
  const ratingLine = (r: NonNullable<typeof rating>) => (
    <div key={`rate-${r.atIso}`} className="flex flex-col items-center gap-0.5 py-0.5 text-[11px] text-slate-500" title={r.chatStatus === 'human' ? `Rated while with ${r.agentName ?? 'a human agent'}` : 'Rated while on chatbot'}>
      <div className={`rounded-full px-3 py-1 ${r.rating === 'like' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{r.rating === 'like' ? '👍' : '👎'} Member rated the customer service as {r.rating === 'like' ? 'good' : 'bad'} · {fmtMsgTime(r.atIso)}</div>
      {r.comment && <div className="max-w-[85%] text-center whitespace-pre-wrap">Member left the following comment: <span className="text-slate-700">{r.comment}</span></div>}
    </div>
  );
  const noteBubble = (n: any) => (
    <div key={`note-${n.id}`} className="flex justify-center">
      <div className="max-w-[85%] rounded-xl border border-orange-200 bg-orange-50 px-3.5 py-2 text-sm text-orange-950">
        <div className="whitespace-pre-wrap"><NoteText text={n.text} /></div>
        <div className="text-[10px] mt-1 text-orange-700">🔒 Internal note · {n.authorName} · {fmtMsgTime(n.whenIso)} · customer can't see this</div>
      </div>
    </div>
  );
  const sendAttachment = async (file: File, caption?: string): Promise<boolean> => {
    setSending(true);
    setSendError('');
    setPending(`📎 ${file.name || 'image'}${caption ? ` — ${caption}` : ''}`);
    try {
      const r = await api.sendConversationAttachment(id, file, caption).catch(() => ({ ok: false, reason: 'network error' }));
      if (!r.ok) setSendError(r.reason || 'Could not send that image.');
      await load();
      return r.ok;
    } finally {
      setPending(null);
      setSending(false);
    }
  };
  const body = (
      <div className={inline ? 'bg-white h-full flex flex-col min-w-0' : 'bg-white rounded-xl shadow-xl border border-line w-full max-w-6xl h-[90vh] flex flex-col'} onClick={(e) => e.stopPropagation()}>
        {otherChat != null && <ConversationModal key={otherChat} id={otherChat} canEdit={canEdit} hideContent={hideContent} onClose={() => setOtherChat(null)} />}
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-5 py-3 border-b border-line">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-900 flex items-center gap-1.5 flex-wrap">
              {/* Customer name + brand first, so CS knows the member's brand at a glance (owner request 2026-10-03). */}
              {conv?.customerName && <span className="truncate max-w-[40vw]" title={conv.memberUsername || conv.statedUsername ? 'Member username' : 'Username not known yet — record it in the Username field'}>{conv.customerName}</span>}
              {/* Bigger brand name in the chat header (owner 2026-10-21). */}
              <BrandBadge name={conv?.brand} size="lg" />
              <span className={conv?.customerName ? 'text-xs font-medium text-slate-400' : ''}>{conv?.customerName ? `#${id}` : `Conversation #${id}`}</span>
              {/* No "Sandbox test" tag (owner 2026-11-07): web-widget chats are real members' chats. */}
              {chatIdx > 0 && <button type="button" onClick={() => setOtherChat(prevChat!.id)} title="This customer has chatted before — open the previous chat"
                className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-700 hover:bg-amber-100">↩ Returning · {chatIdx} earlier chat{chatIdx === 1 ? '' : 's'}</button>}
            </div>
            {conv && <div className="text-[11px] text-slate-400 truncate max-w-[60vw] md:max-w-[26rem]" title={conv.chatId ?? ''}><span className="hidden md:inline">chat {conv.chatId ?? '—'}{conv.identityStatus && conv.identityStatus !== 'none' ? ` · identity ${conv.identityStatus}` : ''}</span>{conv.closed ? <span className="md:before:content-['_·_']">closed</span> : ''}</div>}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2 ml-auto">
            {headerExtra}
            {claimError && <span className="text-xs text-red-600">{claimError}</span>}
            {/* Why Auto-assign / Take over / Hand over did nothing (QA ADM-019): this text used to show only while supervising. */}
            {noteErr && !conv?.supervising && <span role="alert" className="text-xs text-red-600">{noteErr}</span>}
            {conv && !conv.closed && conv.canHandOver && conv.assignedAgentId == null && (
              <button disabled={autoAssigning} onClick={() => void autoAssign()} title="Sistem memilih CS yang online & Accepting di tim brand ini"
                className="rounded-lg border border-emerald-300 bg-white text-emerald-700 text-xs font-semibold px-3 py-1.5 hover:bg-emerald-50 disabled:opacity-40">
                {autoAssigning ? 'Assigning…' : '⚡ Auto-assign'}
              </button>
            )}
            {conv && !conv.closed && conv.canHandOver && targets && targets.length > 0 && (
              <select value="" onChange={(e) => { if (e.target.value) void handOver(Number(e.target.value)); }} title="Hand this chat over to another agent"
                className="rounded-lg border border-orange-300 bg-white text-orange-800 text-xs font-semibold px-2 py-1.5 w-36">
                <option value="">↪ Hand over to…</option>
                {targets.map((t) => <option key={t.id} value={t.id} disabled={t.status === 'off_duty'}>{t.name} · {STATUS_SHORT[t.status] ?? t.status} · {t.openChats}/{t.cap}{t.sameTeam ? '' : ' · other team'}</option>)}
              </select>
            )}
            {conv && !conv.closed && conv.canTakeOver && (
              <button disabled={takingOver} onClick={() => void takeOver()} title="Become the handling agent for this chat"
                className="rounded-lg bg-orange-500 text-white text-xs font-semibold px-3 py-1.5 disabled:opacity-40">
                {takingOver ? 'Taking over…' : '⇄ Take over'}
              </button>
            )}
            {conv && (conv.supervising || (!conv.closed && conv.canSupervise)) && (
              <button onClick={() => void toggleSupervise()} title="Watch this chat and talk to the handling agent with internal notes"
                className={`rounded-lg text-xs font-semibold px-3 py-1.5 ${conv.supervising ? 'bg-orange-100 text-orange-800 border border-orange-300' : 'bg-white text-orange-700 border border-orange-300 hover:bg-orange-50'}`}>
                {conv.supervising ? 'Stop supervising' : '👁 Supervise'}
              </button>
            )}
            {conv && canEdit && <LeadButton conversationId={id} />}
            {conv && (
              <button type="button" onClick={() => void copyChatLink(id)} title="Copy a link to this chat — paste it in an internal note so an agent can open it"
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50">🔗</button>
            )}
            {conv?.canReopen && (
              <button disabled={reopening} onClick={() => void reopen()} title="Reopen this past chat for a follow-up with the customer"
                className="rounded-lg bg-indigo-600 text-white text-xs font-semibold px-3 py-1.5 disabled:opacity-40">
                {reopening ? 'Reopening…' : '↩ Reopen for follow-up'}
              </button>
            )}
            {conv?.canClaim && (
              <button
                disabled={claiming}
                onClick={() => void takeChat()}
                title="Assign this chat to you and pause the AI"
                className="rounded-lg bg-emerald-600 text-white text-xs font-semibold px-3 py-1.5 disabled:opacity-40"
              >
                {claiming ? 'Taking…' : 'Take this chat'}
              </button>
            )}
            {conv && !conv.closed && (
              <button
                disabled={!canEdit || closing}
                onClick={() => endChatNow()}
                className="rounded-lg bg-rose-600 text-white text-xs font-semibold px-3 py-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {closing ? 'Ending…' : 'End Chat'}
              </button>
            )}
            {conv && (
              <button type="button" onClick={() => setShowPanel(!showPanel)} title={showPanel ? 'Hide the details panel' : 'Show agent, customer & chat details'}
                className={`hidden lg:inline-flex rounded-lg border text-xs font-semibold px-2.5 py-1.5 ${showPanel ? 'border-slate-300 bg-slate-100 text-slate-700' : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'}`}>
                {showPanel ? 'Details ⟩' : '⟨ Details'}
              </button>
            )}
            {!inline && <button onClick={onClose} className="text-slate-400 hover:text-slate-700 text-lg leading-none">✕</button>}
          </div>
        </div>
        <div className="flex-1 min-h-0 flex">
        <div className="flex-1 min-w-0 flex flex-col">
        {/* Same member, another open chat with another agent (ReqAI TKT-0625). */}
        {conv && !conv.closed && (conv.sameMemberOpen ?? []).map((o: { id: number; agentId: number; agentName: string }) => (
          <div key={o.id} className="flex flex-wrap items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
            <span>⚠ The same member has another open chat <button type="button" onClick={() => openChatLink(o.id)} className="font-semibold underline decoration-dotted">#{o.id}</button> with <b>{o.agentName}</b>.</span>
            {conv.canMoveToSameMember && (
              <button type="button" onClick={() => void moveToSameMember(o.id, o.agentName)}
                className="ml-auto rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700">↪ Move this chat to {o.agentName}</button>
            )}
          </div>
        ))}
        {conv && !hideContent && <TranslateToggle localName={tr.local.name} on={tr.on} onChange={tr.setOn} target={tr.toggleTarget} error={tr.error}
          choice={tr.choice} onChoice={tr.setChoice} replyChoice={tr.replyChoice} onReplyChoice={tr.setReplyChoice} canReply={canEdit && !conv.reviewOnly} custLang={tr.custLang} />}
        <div ref={scroller} onScroll={onScroll} className="flex-1 min-h-0 overflow-y-auto p-5 space-y-3">
          {loading ? <div className="text-slate-500 text-sm">Loading…</div> : !conv ? <div className="text-slate-500 text-sm">Not found.</div> : (
            <>
              {!hideContent && conv.handoffs?.length > 0 && <MobileHandoffSummary conv={conv} />}
              {conv.takenOverBy && (
                <div className="rounded-lg border border-orange-200 bg-orange-50 px-3 py-2 text-xs text-orange-900">
                  ⇄ Moved{conv.takenOverFrom ? <> from <b>{conv.takenOverFrom}</b></> : null} to <b>{conv.takenOverBy}</b>
                  {conv.customerAgentName ? <> — the customer still sees <b>{conv.customerAgentName}</b></> : null}
                </div>
              )}
              {prevChat && otherChatButton(prevChat, 'prev')}
              {conv.messages.length > 0 && notesBetween(null, conv.messages[0].whenIso).map(noteBubble)}
              {conv.messages.length > 0 && reassignsBetween(null, conv.messages[0].whenIso).map(reassignLine)}
              {conv.messages.length > 0 && ratingBetween(null, conv.messages[0].whenIso).map(ratingLine)}
              {conv.messages.map((m: any, i: number) => (
                <React.Fragment key={i}>
                  {gapBefore.has(i) && gapLine(gapBefore.get(i)!.sec, false)}
                  {(i === 0 || m.sessionIndex !== conv.messages[i - 1].sessionIndex) && (
                    <div className="flex items-center gap-2 py-1">
                      <div className="flex-1 border-t border-line" />
                      <div className="text-[10px] font-medium text-slate-400 whitespace-nowrap">
                        Session {m.sessionIndex} · {new Date(m.whenIso).toLocaleString()}
                      </div>
                      <div className="flex-1 border-t border-line" />
                    </div>
                  )}
                  <div className={`group flex gap-1.5 ${m.role === 'customer' ? 'justify-start' : 'justify-end'}`}>
                    <div className={`max-w-[80%] rounded-xl px-3.5 py-2 text-sm ${m.role === 'customer' ? 'bg-slate-100 text-slate-800' : m.role === 'agent' ? 'bg-indigo-600 text-white' : 'bg-white border border-indigo-200 text-slate-800'}`}>
                      {hideContent ? (
                        <div className={`italic ${m.role === 'agent' ? 'text-indigo-200' : 'text-slate-400'}`}>Message hidden</div>
                      ) : (
                        <>
                          <MessageAttachments items={m.attachments} />
                          {m.text && <div className="whitespace-pre-wrap">{m.text}</div>}
                          <TranslationLine line={tr.lineFor(m.id, m.text)} dark={m.role === 'agent'} />
                        </>
                      )}
                      <div className={`text-[10px] mt-1 ${m.role === 'agent' ? 'text-indigo-200' : 'text-slate-400'}`}>
                        {m.role === 'customer' ? 'Customer' : m.role === 'agent' ? `👤 ${m.authorName || 'Agent'}` : (m.autoSent ? '🤖 AI (auto-sent)' : '🤖 AI (draft)')}
                        {m.cxScore != null ? ` · CX ${m.cxScore}/5` : ''}{sentimentBadge(m.sentiment)} · <span title={new Date(m.whenIso).toLocaleString()}>{fmtMsgTime(m.whenIso)}</span>
                        {frtAt.has(i) && (() => { const f = frtAt.get(i)!; return (
                          <span title={`First response time: ${reassigns.some((r) => Math.abs(new Date(r.atIso).getTime() - new Date(f.handoffIso).getTime()) < 1000) ? 'reassigned' : 'handoff'} ${fmtMsgTime(f.handoffIso)} → this message. Target ${frtTarget}s.`}
                            className={`ml-1.5 rounded px-1 py-px font-semibold ${f.over ? 'bg-rose-500 text-white' : 'bg-emerald-400 text-emerald-950'}`}>FRT {fmtDur(f.sec)}{f.over ? ' ✗' : ' ✓'}</span>
                        ); })()}
                      </div>
                    </div>
                    {!hideContent && m.id && m.text?.trim() && <TranslateButton active={!!tr.shown[m.id]} before={m.role !== 'customer'} target={tr.targetOf(m.text)} localName={tr.local.name} onClick={() => tr.toggleOne(m.id, m.text)} />}
                  </div>
                  {notesBetween(m.whenIso, conv.messages[i + 1]?.whenIso ?? null).map(noteBubble)}
                  {reassignsBetween(m.whenIso, conv.messages[i + 1]?.whenIso ?? null).map(reassignLine)}
                  {ratingBetween(m.whenIso, conv.messages[i + 1]?.whenIso ?? null).map(ratingLine)}
                </React.Fragment>
              ))}
              {conv.messages.length === 0 && (conv.notes ?? []).map(noteBubble)}
              {gapBefore.has(conv.messages.length) && gapLine(gapBefore.get(conv.messages.length)!.sec, true)}
              <ChatEndLine ended={conv.ended} />
              {nextChat && otherChatButton(nextChat, 'next')}
              {peek && <SneakPeekBubble text={peek.text} />}
              {pending && (
                <div className="flex justify-end">
                  <div className="max-w-[80%] rounded-xl px-3.5 py-2 text-sm bg-indigo-600/70 text-white">
                    <div className="whitespace-pre-wrap">{pending}</div>
                    <div className="text-[10px] mt-1 text-indigo-100">Sending…</div>
                  </div>
                </div>
              )}
              {(conv.aiPaused || conv.handoffs?.length > 0) && (
                <div className="mt-2 rounded-lg bg-amber-50 border border-amber-200 p-3 text-xs text-amber-800">
                  <div className="font-medium mb-1 flex items-center justify-between gap-2">
                    <span>{conv.aiPaused ? 'Handed off to a human — AI is paused on this chat' : 'Handed off to a human'}</span>
                    {conv.aiPaused && !conv.closed && (
                      <button
                        disabled={!canEdit || resuming}
                        onClick={() => void resumeBot()}
                        className="shrink-0 rounded-lg bg-amber-700 text-white text-[11px] font-semibold px-2.5 py-1 disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        {resuming ? 'Resuming…' : 'Resume bot'}
                      </button>
                    )}
                  </div>
                  {resumeError && <div className="text-red-700 mb-1">{resumeError}</div>}
                  {!hideContent && conv.handoffs?.map((h: any, i: number) => <div key={i}>• {h.reason} · {fmtMsgTime(h.createdAt)}</div>)}
                </div>
              )}
            </>
          )}
        </div>
        {conv && conv.closed ? (
          <div className="border-t border-line px-5 py-3 shrink-0 text-xs text-slate-500 bg-slate-50">
            This chat is closed — the customer already left or it timed out. It won't accept a reply; see it in the Conversations menu's "Closed" tab.
          </div>
        ) : conv && (
          <>
            {/* The footer's "Chat session has already ended" + "Mark as Closed" was
                removed (CS feedback 2026-10-14: nobody used it; they click End Chat). */}
            {closeError && <div className="px-5 pt-2 text-xs text-red-600 shrink-0">{closeError}</div>}
          {/* A supervisor (not the handling agent) only writes internal notes. */}
          {conv.reviewOnly && !conv.supervising && (
            <div className="border-t border-line bg-slate-50 px-5 py-2.5 text-xs text-slate-500 shrink-0">
              📖 Read-only — a past chat of your team.{conv.canReopen ? ' Use “Reopen for follow-up” to message the customer.' : ''}
            </div>
          )}
          {!(conv.supervising && !conv.isHandler && conv.assignedAgentId != null) && !conv.reviewOnly && (
          <div className="border-t border-line px-5 py-3 shrink-0">
            {sendError && <div className="text-xs text-red-600 mb-2">{sendError}</div>}
            {canEdit && !replyTarget && (
              <div className="text-[11px] text-slate-500 mb-1.5">✍️ Your reply is sent as typed — no translation. Pick a language in “Send my reply in” above to translate it.</div>
            )}
            {aiHolds && canEdit && <div className="text-[11px] text-amber-700 mb-1.5">🤖 AI sedang menangani chat ini. Klik <b>Take over</b> dulu untuk membalas nasabah.</div>}
            <ReplyComposer canEdit={canEdit && !aiHolds} sending={sending} onSend={sendReply} onAttach={sendAttachment}
              autoTranslate={replyTarget ? (t) => api.translateReply(id, t, replyTarget) : undefined} autoTranslateLang={replyTarget ?? undefined} autoTranslateName={conv?.localLang?.name}
              // Fast Reply: the customer's language — Tagalog when the toggle would translate to English.
              fastReplies={conv.fastReplies?.replies} fastLang={replyTarget ?? tr.custLang} insert={codaryInsert}
              suggest={() => api.suggestReply(id)}
              placeholder={aiHolds ? 'AI sedang menangani chat ini — Take over untuk membalas' : canEdit ? (replyTarget ? `Type your reply — it is sent in ${replyTarget === 'tl' ? (conv?.localLang?.name ?? 'Tagalog') : 'English'}…` : 'Type a reply to send to this customer…') : 'Only owner/manager can reply'} />
          </div>
          )}
          {/* Internal notes (owner 2026-10-20): only the SUPERVISOR writes them.
              The supervised agent sees just "Supervised by …" and reads the
              notes in the chat; an agent alone with the member sees nothing
              here — no second box under the reply box to send into by mistake. */}
          {(conv.supervising || (conv.supervisors?.length ?? 0) > 0) && (
            <div className={`border-t border-orange-200 bg-orange-50/70 px-5 shrink-0 ${conv.supervising ? 'py-2.5' : 'py-2'}`}>
              {conv.supervisors?.length > 0 && <div className={`text-[11px] text-orange-700 ${conv.supervising ? 'mb-1' : ''}`}>👁 Supervised by {conv.supervisors.join(', ')}{!conv.supervising && <span className="text-orange-500"> · their internal notes show in the chat</span>}</div>}
              {conv.supervising && <>
              {noteErr && <div className="text-xs text-red-600 mb-1">{noteErr}</div>}
              <div className="flex gap-2">
                <textarea value={noteText} onChange={(e) => setNoteText(e.target.value)} rows={1}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void sendNote(); } }}
                  placeholder="Type an internal note, the customer won't see this message"
                  className="flex-1 resize-none rounded-lg border border-orange-200 bg-white px-3 py-2 text-sm text-slate-800 placeholder:text-orange-400" />
                <button disabled={noteBusy || !noteText.trim()} onClick={() => void sendNote()} className="rounded-lg bg-orange-500 px-3 py-2 text-xs font-semibold text-white disabled:opacity-40">{noteBusy ? 'Saving…' : 'Note'}</button>
              </div>
              </>}
            </div>
          )}
          </>
        )}
        </div>
        {/* Side panel on wide screens: chat details + what the AI knew at
            handoff, next to the conversation instead of above it. */}
        {conv && showPanel && (
          <aside className={`hidden lg:flex ${panelTab === 'codary' ? 'w-80 xl:w-96' : 'w-72 xl:w-80'} shrink-0 flex-col gap-3 border-l border-line bg-slate-50/60 p-4 overflow-y-auto text-xs text-slate-600`}>
            <div className="flex items-center justify-between -mt-1">
              <div className="flex rounded-lg border border-slate-200 bg-white p-0.5">
                {(['codary', 'details'] as const).map((t) => (
                  <button key={t} type="button" onClick={() => setPanelTab(t)}
                    className={`rounded-md px-2.5 py-0.5 text-[11px] font-semibold ${panelTab === t ? 'bg-indigo-600 text-white' : 'text-slate-500 hover:text-slate-800'}`}>
                    {t === 'codary' ? 'API' : 'Details'}
                  </button>
                ))}
              </div>
              <button type="button" onClick={() => setShowPanel(false)} title="Hide the details panel" className="rounded-md px-1.5 py-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700">✕</button>
            </div>
            {panelTab === 'codary' && (
              <CodaryPanel brand={conv.brand ?? customer?.brand ?? null} lang={tr.custLang === 'en' ? 'en' : 'tl'} local={conv.localLang ?? undefined}
                canInsert={canEdit && !conv.closed && !conv.reviewOnly && !(conv.supervising && !conv.isHandler && conv.assignedAgentId != null)}
                onInsert={(text, image) => setCodaryInsert({ text, image, seq: Date.now() })} onZoom={setCodaryZoom} />
            )}
            {codaryZoom && <ImageLightbox url={codaryZoom} name="API image" onClose={() => setCodaryZoom(null)} />}
            {panelTab === 'details' && <>
            {customer && <PanelSection id="agent" title="Agent"><AgentProfileCard agentId={customer.agentId ?? null} fallbackName={customer.agentName} status={customer.status} /></PanelSection>}
            {customer && (
              <PanelSection id="customer" title="Customer">
                <div className="flex items-center gap-2 mb-2">
                  <div className="h-9 w-9 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center font-bold">{(customer.name || '?').slice(0, 1).toUpperCase()}</div>
                  <div className="min-w-0"><div className="font-semibold text-slate-800 truncate" title={customer.name}>{customer.name}</div><div className="text-[11px] text-slate-400">{customer.brand ?? 'No brand'} · {customer.channel}</div></div>
                </div>
                <div className="space-y-1">
                  <div><span className="text-slate-400">Agent:</span> {customer.agentName ?? 'not assigned'}</div>
                  <div><span className="text-slate-400">In chat since:</span> {fmtMsgTime(customer.startedAt)}</div>
                </div>
              </PanelSection>
            )}
            <PanelSection id="username" title="Username" extra={conv.memberUsername ? <span className="normal-case font-semibold text-indigo-600">@{conv.memberUsername}</span> : null}>
              <MemberUsernameField convId={id} value={conv.memberUsername ?? null} suggestion={conv.statedUsername ?? null} canEdit={canEdit} onSaved={() => void load()} />
            </PanelSection>
            <ChatTickets conversationId={id} />
            <AiReviewSection key={`${id}-${conv.aiReview?.atIso ?? ''}`} convId={id} brand={conv.brand ?? null} review={conv.aiReview ?? null} onSaved={() => void load()} />
            <PanelSection id="details" title="Chat details">
              <div className="space-y-1">
                <div><span className="text-slate-400">Channel:</span> {conv.channel === 'telegram' ? 'Telegram' : conv.channel === 'line' ? 'LINE' : conv.channel === 'whatsapp' ? 'WhatsApp' : conv.channel ?? '—'}</div>
                {conv.channel === 'line' && <LineOaLinkField convId={id} canEdit={canEdit} />}
                {conv.phone && <div><span className="text-slate-400">Phone:</span> <span className="font-medium text-slate-800 select-all">{conv.phone}</span></div>}
                {!conv.phone && conv.waId && <div title="WhatsApp hides this customer's number (privacy id)"><span className="text-slate-400">WhatsApp ID:</span> <span className="select-all">{conv.waId}</span></div>}
                <VisitorDetails key={id} convId={id} visitor={conv.visitor ?? null} canEdit={canEdit} onSaved={() => void load()} />
                {conv.device && <div><span className="text-slate-400">Device:</span> {conv.device}</div>}
                <div><span className="text-slate-400">Identity:</span> {conv.identityStatus ?? 'unknown'}</div>
                <div><span className="text-slate-400">Status:</span> {conv.closed ? 'closed' : conv.aiPaused ? 'with a human (AI paused)' : 'AI handling'}</div>
                <div><span className="text-slate-400">Messages:</span> {conv.messages?.length ?? 0}</div>
                {conv.messages?.length > 0 && <div><span className="text-slate-400">Started:</span> {fmtMsgTime(conv.messages[0].whenIso)}</div>}
                {handoffIsos.length > 0 && (
                  <div title={`Handoff → the CS agent's first message. Target ${frtTarget}s.`}>
                    <span className="text-slate-400">FRT:</span>{' '}
                    {frtMarks.length
                      ? frtMarks.map((f, k) => <span key={k} className={`font-semibold ${f.over ? 'text-rose-600' : 'text-emerald-600'}`}>{k ? ', ' : ''}{fmtDur(f.sec)}{f.over ? ' ✗' : ' ✓'}</span>)
                      : <span className="text-slate-500">no agent reply yet</span>}
                    <span className="text-slate-400"> (target {frtTarget}s)</span>
                  </div>
                )}
                {handoffIsos.length > 0 && (
                  <div title={`Stretches of ${fmtDur(gapMin)} or more with no message, after the handoff.`}>
                    <span className="text-slate-400">Silent gaps ≥ {fmtDur(gapMin)}:</span>{' '}
                    <span className={gaps.length ? 'font-semibold text-rose-600' : 'text-emerald-600'}>{gaps.length}</span>
                    {gaps.length > 0 && <span className="text-slate-500"> (longest {fmtDur(Math.max(...gaps.map((g) => g.sec)))})</span>}
                  </div>
                )}
              </div>
            </PanelSection>
            {!hideContent && conv.handoffs?.length > 0 && (
              <PanelSection id="handoff" title="AI handoff">
                <HandoffContext conv={conv} />
              </PanelSection>
            )}
            {panelExtra}
            </>}
          </aside>
        )}
        </div>
      </div>
  );
  if (inline) return body;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={onClose}>
      {body}
    </div>
  );
}

// ─── CONVERSATIONS (operator handoff queue) ────────────────────────────
// The operator's worklist of chats the AI handed to a human — distinct from
// Reports' analytics drill-downs. Polls every 15s so a new Telegram handoff
// shows up without a manual refresh.
export function Conversations({ canEdit }: { canEdit: boolean }) {
  const [rows, setRows] = useState<HandoffRow[] | null>(null);
  const [filter, setFilter] = useState<'awaiting' | 'open' | 'closed'>('awaiting');
  const [openId, setOpenId] = useState<number | null>(null);
  const load = () => api.handoffs().then((r) => setRows(r.handoffs)).catch(() => setRows([]));
  // Live push (live-events.ts) → a new handover shows now, not on the next 15 s poll.
  useEffect(() => { void load(); const stop = pollWhileVisible(load, 30_000); const off = onChatsChanged(load); return () => { stop(); off(); }; }, []);
  // A team chat nobody has taken yet goes to the top (oldest waiting first),
  // then everything else newest-first as before.
  const shown = (rows ?? [])
    .filter((r) => filter === 'closed' ? r.closed : filter === 'open' ? !r.closed : r.awaitingReply)
    .sort((a, b) => (a.unassigned && !a.closed ? 0 : 1) - (b.unassigned && !b.closed ? 0 : 1)
      || (a.unassigned && b.unassigned ? a.handoffAt.localeCompare(b.handoffAt) : 0));
  const closedCount = (rows ?? []).filter((r) => r.closed).length;
  return (
    <div className="space-y-4">
      {openId != null && <ConversationModal id={openId} canEdit={canEdit} onClose={() => { setOpenId(null); void load(); }} />}
      <div className="flex gap-2">
        {(['awaiting', 'open', 'closed'] as const).map((f) => (
          <button key={f} onClick={() => setFilter(f)} className={`px-3 py-1.5 rounded-lg text-sm ${filter === f ? 'bg-indigo-600 text-white' : 'bg-white text-slate-700 border border-slate-200'}`}>
            {f === 'awaiting' ? 'Awaiting reply' : f === 'open' ? 'All open' : `Closed${closedCount ? ` (${closedCount})` : ''}`}
          </button>
        ))}
      </div>
      <Card title={`Handed off to a human (${shown.length})`}>
        {rows == null ? (
          <div className="text-slate-500 text-sm p-2">Loading…</div>
        ) : shown.length === 0 ? (
          <div className="text-slate-500 text-sm p-2">
            {filter === 'awaiting' ? 'Nothing waiting on a reply right now.' : filter === 'closed' ? 'No closed chats — nothing has timed out or ended yet.' : 'No handoffs yet.'}
          </div>
        ) : (
          <div className="divide-y divide-line -mx-5">
            {shown.map((r) => (
              <button key={r.id} onClick={() => setOpenId(r.id)} className="w-full text-left px-5 py-3 flex items-center gap-3 hover:bg-slate-50">
                <span className="shrink-0 max-w-[11rem] truncate text-sm font-semibold text-slate-800" title={`#${r.id}`}>{r.customerName}</span>
                <BrandBadge name={r.brand} className="shrink-0" />
                <span className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-semibold ${r.channel === 'telegram' ? 'bg-sky-50 text-sky-700' : r.channel === 'line' ? 'bg-green-50 text-green-700' : r.channel === 'whatsapp' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
                  {r.channel === 'telegram' ? 'Telegram' : r.channel === 'line' ? 'LINE' : r.channel === 'whatsapp' ? 'WhatsApp' : 'LiveChat'}
                </span>
                
                {r.unassigned && !r.closed && <span className="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-50 text-rose-700">Waiting — take it</span>}
                {r.closed
                  ? <span className="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-500">Closed</span>
                  : r.awaitingReply && <span className="shrink-0 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-700">Awaiting reply</span>}
                <span className="flex-1 min-w-0 truncate text-sm text-slate-700">{r.lastText}</span>
                <span className="shrink-0 text-[11px] text-slate-400">{r.reason}</span>
                <span className="shrink-0 text-[11px] text-slate-400" title={new Date(r.lastAt).toLocaleString()}>{fmtMsgTime(r.lastAt)}</span>
              </button>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

// ─── HANDOFF DOCK (Facebook-Messenger-style popups for new handoffs) ──────
// Mounted once at the page root (like TestConsole) so a fresh AI→human
// handoff surfaces no matter which tab is open: a toast announces it, then
// a small chat window docks bottom-right so the admin can reply without
// leaving whatever they're doing. "New" is detected client-side from
// handoffAt (the handoff_audit row's created_at) rather than awaitingReply —
// awaitingReply can already be false the instant a handoff lands, if the
// pipeline's own stub reply was the last message written.
const handoffSeenKey = () => `aics_handoff_seen_${MARKET}`;
const HANDOFF_SEEN_CAP = 500;

function loadSeenHandoffs(): Set<string> {
  try {
    const raw = localStorage.getItem(handoffSeenKey());
    return new Set(raw ? JSON.parse(raw) : []);
  } catch {
    return new Set();
  }
}
function saveSeenHandoffs(seen: Set<string>) {
  try {
    localStorage.setItem(handoffSeenKey(), JSON.stringify(Array.from(seen).slice(-HANDOFF_SEEN_CAP)));
  } catch {
    // private-mode / storage full — worst case a handoff gets re-announced next load
  }
}

// Agents (owner request 2026-10-07): pop a handoff only once it is ASSIGNED
// to this agent. The feed also lists the team's unassigned queue (for the
// "waiting for a human" list), and popping those made every agent on the
// team get the same incoming-chat card. An unassigned row is not marked
// seen, so it pops for whoever it is assigned to later. Owners/managers
// still see every handoff.
export function HandoffDock({ canEdit, isAgent = false }: { canEdit: boolean; isAgent?: boolean }) {
  const [toasts, setToasts] = useState<Array<{ key: string; id: number; text: string; isSandbox: boolean }>>([]);
  const [fullView, setFullView] = useState<number | null>(null);
  const seenRef = useRef<Set<string> | null>(null);
  const primedRef = useRef(false);

  useEffect(() => {
    seenRef.current = loadSeenHandoffs();
    // Empty localStorage means this browser has never seen a handoff before —
    // seed the baseline silently instead of re-announcing the whole backlog.
    primedRef.current = seenRef.current.size > 0;
    const poll = () => {
      api.handoffs().then((r) => {
        const seen = seenRef.current!;
        const fresh: HandoffRow[] = [];
        for (const row of r.handoffs) {
          if (isAgent && row.unassigned) continue;
          const key = `${row.id}:${row.handoffAt}`;
          if (seen.has(key)) continue;
          if (primedRef.current) fresh.push(row);
          seen.add(key);
        }
        if (fresh.length || !primedRef.current) saveSeenHandoffs(seen);
        if (fresh.length) {
          setToasts((t) => [...t, ...fresh.map((row) => ({ key: `${row.id}:${row.handoffAt}`, id: row.id, text: row.lastText || row.reason, isSandbox: row.isSandbox }))]);
        }
        primedRef.current = true;
      }).catch(() => {});
    };
    poll();
    const stop = pollWhileVisible(poll, 30_000);
    const off = onChatsChanged(poll); // live push: the handover toast shows now, not on the next poll
    return () => { stop(); off(); };
  }, [isAgent]);

  useEffect(() => {
    if (!toasts.length) return;
    const t = setTimeout(() => setToasts((ts) => ts.slice(1)), 6000);
    return () => clearTimeout(t);
  }, [toasts]);

  // The small docked chat windows were removed (owner request 2026-10-14):
  // a handoff toast now opens the chat in the full view.
  const openFromToast = (toastId: number, key: string) => {
    setToasts((ts) => ts.filter((x) => x.key !== key));
    setFullView(toastId);
  };

  return (
    <>
      <div className="fixed top-5 right-5 z-[60] flex flex-col gap-2 items-end pointer-events-none">
        {toasts.map((t) => (
          <button key={t.key} onClick={() => openFromToast(t.id, t.key)}
            className="pointer-events-auto max-w-[320px] bg-white border border-line rounded-xl shadow-xl px-4 py-3 text-left hover:-translate-y-0.5 transition">
            <div className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
              💬 New handoff — conversation #{t.id}
            </div>
            <div className="text-[11px] text-slate-500 truncate mt-0.5">{t.text}</div>
          </button>
        ))}
      </div>
      {fullView !== null && <ConversationModal id={fullView} canEdit={canEdit} onClose={() => setFullView(null)} />}
    </>
  );
}

// ─── HEALTH ─────────────────────────────────────────────────
export function Health({ canEdit: _canEdit }: { canEdit: boolean }) {
  const [hl, setHl] = useState<any>(null);
  useEffect(() => { const tick = () => api.health().then((h) => setHl(h.health)).catch(() => {}); void tick(); const id = setInterval(tick, 10000); return () => clearInterval(id); }, []);
  const v = hl?.scaling?.verdict as ('healthy' | 'watch' | 'scale' | undefined);
  const vColor = v === 'scale' ? '#ef4444' : v === 'watch' ? '#f59e0b' : '#10b981';
  const vLabel = v === 'scale' ? 'SCALE NOW' : v === 'watch' ? 'WATCH' : 'HEALTHY';
  return (
    <div className="space-y-4">
      <div className="grid md:grid-cols-3 gap-3">
        <Card title="Concurrency headroom">{hl ? <div className="flex justify-center"><Gauge pct={hl.queue.headroomPct} label="free slots" /></div> : '…'}
          {hl && <div className="text-center text-xs text-slate-400 mt-1">{hl.queue.inFlight} in-flight / {hl.queue.concurrency} max · queue {hl.queue.depth}</div>}</Card>
        <Card title="Throughput & latency">{hl ? <div className="text-sm space-y-2 mt-2">
          <Row k="Inbound / hour" v={hl.throughput.inboundLastHour} />
          <Row k="Replies / hour" v={hl.throughput.repliesLastHour} />
          <Row k="Latency p50" v={`${hl.latency.p50}s`} />
          <Row k="Latency p95" v={`${hl.latency.p95}s`} />
          <Row k="Busiest hour (24h)" v={`${hl.peak.busiestHourCount} msgs`} />
        </div> : '…'}</Card>
        <Card title="Process">{hl ? <div className="text-sm space-y-2 mt-2">
          <Row k="Uptime" v={`${Math.floor(hl.process.uptimeSec / 3600)}h ${Math.floor((hl.process.uptimeSec % 3600) / 60)}m`} />
          <Row k="Memory (RSS)" v={`${hl.process.rssMb} MB`} />
        </div> : '…'}</Card>
      </div>
      <Card title="AI capacity — when to scale">
        {hl?.scaling ? (
          <div>
            <div className="flex items-center gap-3 mb-4">
              <span className="px-3 py-1 rounded-full text-xs font-semibold" style={{ background: `${vColor}22`, color: vColor, border: `1px solid ${vColor}66` }}>{vLabel}</span>
              <span className="text-sm text-slate-700">{hl.scaling.recommendation}</span>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <StatCard label="Peak concurrent (24h)" value={hl.scaling.peakConcurrent24h} sub="simultaneous chats" />
              <StatCard label="AI limit" value={`${hl.scaling.concurrencyCap} chats`} sub="parallel capacity" />
              <StatCard label="Utilization at peak" value={`${hl.scaling.utilizationPct}%`} accent={vColor} sub="peak ÷ limit" />
              <StatCard label="Response at peak" value={hl.scaling.peakConcurrent24h === 0 ? '—' : `${hl.scaling.respP95DuringPeak}s`}
                accent={hl.scaling.slaHeldAtPeak ? '#10b981' : '#ef4444'} sub={`SLA ${hl.scaling.artTargetSec}s`} />
            </div>
            <div className="mt-3">
              <div className="h-2.5 rounded-full bg-slate-50 overflow-hidden">
                <div className="h-full rounded-full" style={{ width: `${Math.min(100, hl.scaling.utilizationPct)}%`, background: vColor }} />
              </div>
              <div className="flex justify-between text-[11px] text-slate-500 mt-1"><span>0</span><span>peak {hl.scaling.peakConcurrent24h} of {hl.scaling.concurrencyCap}</span><span>limit</span></div>
            </div>
            <p className="text-[11px] text-slate-500 mt-3">Peak concurrent = the most chats the AI processed at the same instant in the last 24h (true overlap, not an estimate). "Response at peak" is the p95 reply time of the chats in-flight during that moment — if it climbs above the SLA, the AI is slowing under load. To raise the limit: increase <b>Queue concurrency</b> in Settings, or add another droplet for this market. Auto-refreshes every 10s.</p>
          </div>
        ) : <div className="text-slate-500 text-sm">Loading…</div>}
      </Card>
    </div>
  );
}
function Row({ k, v }: { k: string; v: React.ReactNode }) { return <div className="flex justify-between"><span className="text-slate-400">{k}</span><span className="text-slate-900 font-medium">{v}</span></div>; }

// ─── SETTINGS ───────────────────────────────────────────────
export function Settings({ canEdit }: { canEdit: boolean }) {
  const { map, reload } = useConfigMap();
  const [draft, setDraft] = useState<Record<string, any>>({});
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const [testMsg, setTestMsg] = useState('');
  const [saveErr, setSaveErr] = useState('');
  const [savedAt, setSavedAt] = useState(0);

  const cur = (k: string, def: any) => (k in draft ? draft[k] : (map[k] ?? def));
  const set = (k: string, v: any) => setDraft((d) => ({ ...d, [k]: v }));
  const dirty = Object.keys(draft).filter((k) => JSON.stringify(draft[k]) !== JSON.stringify(map[k] ?? null));
  const saveAll = async () => {
    if (!dirty.length) return;
    setSaving(true);
    // A rejected value (e.g. an invalid Lark webhook — RRFX QA TC-SET-007) stays
    // in the draft with the server's reason; the rest still saves.
    const failed: Record<string, unknown> = {};
    const reasons: string[] = [];
    for (const k of dirty) {
      const r: any = await api.setConfig(k, draft[k]).catch(() => ({ ok: false, reason: 'network error' }));
      if (r?.ok === false) { failed[k] = draft[k]; reasons.push(r.reason ?? k); }
    }
    await reload(); setDraft(failed); setSaving(false); setSavedAt(Date.now());
    const okN = dirty.length - reasons.length;
    if (reasons.length) { setSaveErr(reasons.join(' · ')); setTimeout(() => setSaveErr(''), 10000); }
    if (okN) { setMsg(`Saved ${okN} change${okN > 1 ? 's' : ''} ✓`); setTimeout(() => setMsg(''), 2500); }
  };

  const testAlert = async () => {
    setTestMsg('Sending…');
    const r: any = await api.alertTest().catch(() => ({ ok: false, reason: 'network error' }));
    if (r?.ok) setTestMsg('✅ Test alert sent — check your group chat.');
    else if (r?.results?.length) setTestMsg('⚠ ' + r.results.map((x: any) => `${x.name}: ${x.ok ? 'ok' : x.error}`).join(' · '));
    else setTestMsg('⚠ ' + (r?.reason ?? 'failed'));
    setTimeout(() => setTestMsg(''), 12000);
  };

  return (
    <SettingsCtx.Provider value={{ cur, set, canEdit }}>
    <div className="space-y-5">
      {/* Action bar — batch Save / Reset */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <p className="text-sm text-slate-500">Tune persona, go-live behavior, and capacity to match your goals.</p>
        <div className="flex items-center gap-2.5">
          {msg && <span className="text-xs text-emerald-600 font-semibold">{msg}</span>}
          {saveErr && <span className="text-xs text-red-600 font-semibold max-w-md">⚠ Tidak tersimpan: {saveErr}</span>}
          {dirty.length > 0 && <span className="text-xs text-amber-600 font-semibold">{dirty.length} unsaved</span>}
          <button onClick={() => setDraft({})} disabled={!dirty.length} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-line bg-white text-slate-600 text-sm font-semibold hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed">↺ Reset</button>
          <button onClick={saveAll} disabled={!canEdit || !dirty.length || saving} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-semibold shadow-soft hover:opacity-95 active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed transition">✓ {saving ? 'Saving…' : 'Save changes'}</button>
        </div>
      </div>
      {!canEdit && <div className="text-amber-600 text-sm">Read-only (your role can view but not change settings).</div>}

      <div className="grid lg:grid-cols-3 gap-5">
        {/* Main column */}
        <div className="lg:col-span-2 space-y-5">
          <Card title="How the AI talks" icon="🧑" tint="#6366f1">
            <Field label="Who does the AI present as?" hint="“AI assistant” is honest (says it’s an AI if asked). Female/Male makes it talk like a human agent. ⚠️ Some places legally require telling customers they’re talking to a bot — your call."><Sel k="ai_persona" def="ai" opts={[['ai', 'AI assistant (transparent)'], ['female', 'Female agent'], ['male', 'Male agent']]} /></Field>
            <Field label="Bot name" hint="Shown as the chat window title (unless Plugin Studio sets its own title), and as the sender name when the persona is Female/Male. e.g. Maria, Anna, Mark. Leave blank for “<Company> Support”."><Str k="ai_name" placeholder="e.g. Maria" /></Field>
            <p className="text-[11px] text-slate-500 -mt-1">Avatar bot: menu <b>Markets</b> › tabel Companies › kolom <b>Chat look</b> › <b>Edit</b> (logo/foto). Avatar operator: <b>Team › Agents</b> — klik ikon 📷 di samping nama agen (atau agen mengatur sendiri di profilnya).</p>
            <p className="text-[11px] text-slate-500">Link Google Play dan App Store: <b>Markets</b> › <b>Companies</b> › <b>Plugin &amp; API</b>. Link tampil setelah chat selesai.</p>
            <Field label="How warm should it sound?" hint="From polite & efficient to very warm and friendly."><Sel k="tone_preset" def="warmer" opts={[['professional', 'Professional (efficient)'], ['standard', 'Standard (friendly)'], ['warmer', 'Warmer (recommended)'], ['very_warm', 'Very warm']]} /></Field>
            <Field label="How freely can it answer?" hint="Strict = only from your uploaded SOPs. Open = chats freely. Balanced is a safe middle."><Sel k="guard_level" def="balanced" opts={[['strict', 'Strict — only from SOPs'], ['balanced', 'Balanced (recommended)'], ['flexible', 'Flexible'], ['open', 'Open — most chatty']]} /></Field>
            <Field label="Reply format" hint="Concise = short, to-the-point. Full agent = greeting → answer → closing question, like a senior agent."><Seg k="reply_style" def="concise" opts={[['concise', 'Concise'], ['full_agent', 'Full agent']]} /></Field>
            <Field label="Closing message — added to the end of every reply" hint="e.g. your anti-scam reminder + a closing question. Leave blank for none."><Txt k="closing_message" placeholder={'🔒 No official WhatsApp…\n✅ Live Chat / Telegram only…\n⚠️ Never deposit to outside banks…\n\nMay I know if I’ve fully addressed your concern? 😊'} /></Field>
          </Card>

          <Card title="AI Memory — house rules it always remembers" icon="🧠" tint="#8b5cf6" right={<Toggle k="ai_memory_enabled" def={true} />}>
            <p className="text-[12px] text-slate-500 mb-2">Write short rules and corrections here and the AI keeps them in mind on <b>every</b> reply — like a sticky-note memory. Use it to teach it your way once and have it stick. <b>Toggle (top-right)</b> turns all rules on/off. Keep it short; big info still goes in <b>Knowledge</b>.</p>
            <Txt k="ai_memory" placeholder={'✅ ALWAYS:\n- Reply in the customer’s language (English or Tagalog).\n- Daily Free bonus max is ₱888; needs 2 deposits since registration.\n\n🚫 NEVER:\n- Don’t repeat the same promo when asked for others — list the rest.\n- Don’t promise exact payout times.\n\n⭐ PREFER:\n- Be warm, use “po”, end with “anything else?”'} />
            <p className="text-[11px] text-slate-400 mt-1">It can change tone, wording and behaviour — but it can never invent promos/amounts or skip the safety rules.</p>
          </Card>

          <Card title="Memory & feel" icon="💬" tint="#06b6d4">
            <Field label="Show a “typing…” bubble while it writes" hint="Makes it feel like a real agent is typing a reply."><Toggle k="typing_indicator" def={true} /></Field>
            <Field label="How much of the chat it remembers" hint="200 = the whole conversation (recommended). Lower it to remember only the recent messages (cheaper, but forgets earlier ones)."><Slider k="memory_max_turns" def={200} min={4} max={200} step={1} /></Field>
            <Field label="Start fresh after this many minutes idle" hint="If the same chat goes quiet this long and the customer returns, the AI treats it as a new session (drops the old topic). They can still say “I told you earlier…” to pull it back."><Slider k="session_gap_minutes" def={60} min={5} max={240} step={5} /></Field>
            <Field label="Nudge after this many minutes of silence" hint="If the customer goes quiet this long after the AI's last reply, it proactively asks “anything else I can help with?”"><Slider k="idle_followup_minutes" def={5} min={1} max={120} step={1} /></Field>
            <Field label="Auto-close if still silent (minutes after the nudge)" hint="AI chats: if there's still no reply this many minutes after the nudge above, the chat is auto-closed."><Slider k="idle_close_after_minutes" def={30} min={1} max={120} step={1} /></Field>
            <Field label="Auto-close message (blank = default)" hint="Sent to the customer when the chat auto-closes after the nudge. Blank = the built-in message in the chat's language. A message typed here is sent as written to every chat."><Txt k="idle_close_message" placeholder={'Saya tidak menerima respons apa pun dari Anda, dan chat akan ditutup otomatis. Jika masih ada pertanyaan, silakan menghubungi kami kembali. 🙏'} /></Field>
            <Field label="Human chats: auto-close if the customer is silent (minutes)" hint="When a human agent is handling the chat and the customer doesn't reply this many minutes after the agent's last message, the chat is auto-closed."><Slider k="human_idle_close_minutes" def={5} min={1} max={120} step={1} /></Field>
            <Field label="Waiting for an agent: hand back to the AI after (minutes)" hint="If a customer handed to a human still has no agent reply after this many minutes (the red reply timer), the AI takes the chat back and says CS is serving a queue — “Sambil menunggu, ada yang bisa saya bantu?”. Once per chat; risk escalations and chats with the AI switched off always stay with a human. 0 = off."><Slider k="queue_wait_resume_minutes" def={2} min={0} max={30} step={1} /></Field>
            <Field label="Human chats: auto-resume the bot if no agent replies (minutes)" hint="When a chat is with a human but no agent has written for this many minutes, the bot takes it back (same as clicking Resume bot); if the customer was waiting they're told the AI is back. Ended chats always resume the bot. Risk escalations always stay with a human. 0 = off."><Slider k="human_idle_resume_minutes" def={30} min={0} max={240} step={5} /></Field>
            <Field label="Human chats: auto-resume the bot when both sides go quiet (minutes)" hint="After an agent has replied, if neither the customer nor the agent writes for this many minutes, the bot takes the chat back. Chats still waiting for their first agent reply use the setting above. Risk escalations always stay with a human. 0 = off."><Slider k="human_chat_idle_resume_minutes" def={5} min={0} max={60} step={1} /></Field>
            <Field label="Ask for a 1–5 ⭐ rating when the chat closes" hint="When the customer says thanks/bye, the AI asks them to rate the chat 1–5 (a comment is optional). Ratings show on Reports."><Toggle k="csat_enabled" def={true} /></Field>
            <Field label="Rating request message (blank = default)" hint="What the AI sends to ask for the rating. Blank = the built-in default in the chat's language (Tagalog or English); a message typed here is sent as written to every chat."><Txt k="csat_prompt" placeholder={'Salamat po! 😊 Bago po kayo umalis — paano po ninyo ire-rate ang chat na ito? Mag-reply lang po ng 1–5 ⭐ (5 = napakahusay)…'} /></Field>
            <Field label="Form rating (web chat)" hint="The rating card after a chat. Default follows this market's business type and language; edit and save it here (separate Save button)."><SurveyFormEditor canEdit={canEdit} /></Field>
          </Card>

          <Card title="Tombol di chat" icon="🔘" tint="#0ea5e9">
            <Field label="Suggestion button setelah setiap jawaban" hint="Semua = seluruh menu Suggested Services. Terkait topik = hanya pertanyaan dari topik yang ditanyakan customer (tanya deposit → tombol seputar deposit); jika topiknya tidak ada di menu, beberapa pertanyaan acak. Tidak ada = tanpa tombol setelah jawaban (menu tetap tampil di sapaan awal). Web chat."><Seg k="suggestion_mode" def="all" opts={[['all', 'Semua'], ['related', 'Terkait topik'], ['none', 'Tidak ada']]} /></Field>
            <Field label="Jumlah tombol (Terkait topik)" hint="Berapa pertanyaan terkait yang ditampilkan."><Slider k="suggestion_count" def={3} min={1} max={8} step={1} /></Field>
            <Field label="Tombol “Tidak, tutup chat” setelah setiap jawaban" hint="Customer bisa mengakhiri chat dengan satu ketukan."><Toggle k="end_chat_button" def={true} /></Field>
            <Field label="Tombol “Ya, Live Agent”" hint="Selalu = setelah setiap jawaban. Smart = saat customer kesal atau mengulang pertanyaan yang sama. Hanya saat diminta = hanya saat customer meminta agen/CS/admin/operator/manusia (mis. “mau bicara dengan CS”, “live agent”). Tombol hanya muncul jika ada agen yang sedang online."><Sel k="live_agent_button_mode" def="always" opts={[['always', 'Selalu'], ['smart', 'Smart'], ['on_request', 'Hanya saat diminta']]} /></Field>
          </Card>

          <Card title="Capacity & spending" icon="⚡" tint="#f59e0b">
            <Field label="How many chats at once" hint="Max conversations the AI handles in parallel before queuing."><Slider k="queue_concurrency" def={20} min={1} max={100} step={1} /></Field>
            <Field label="Daily AI spending limit (USD)" hint="If reached, new chats go to a human until the next day — a safety cap on cost."><NumInput k="daily_budget_usd" def={50} step={5} min={1} /></Field>
            <Field label="AI CS Review sample (%)" hint="AI CS Review always includes chats with a risk flag, complaint, KYC / OTP, low rating, 5+ AI replies, a withdrawal delay / rejection or a Secret Code question. Of the other chats, only this share is put in the review queue (picked at random, the same chats every time). 100 = review every chat. The error rate is estimated from the reviewed chats (TKT-0623)."><NumInput k="ai_review_sample_pct" def={30} step={5} min={0} max={100} /></Field>
          </Card>

          <Card title="Speed goals" icon="⏱️" tint="#10b981">
            <Field label="Target: first reply time (seconds)" hint="Your goal for how fast the first reply goes out."><Slider k="sla_frt_target" def={12} min={1} max={60} step={1} /></Field>
            <Field label="Target: average reply time (seconds)" hint="Your goal for average speed — drives the verdicts on Reports & Health."><Slider k="sla_art_target" def={15} min={1} max={60} step={1} /></Field>
          </Card>

          <Card title="Abilities & safety" icon="🛡️" tint="#a855f7">
            <div className="grid sm:grid-cols-2 gap-x-6">
              <Field label="Read customer screenshots" hint="Understand images they send (receipts, errors)."><Toggle k="vision_enabled" def={true} /></Field>
              <Field label="Confirm screenshot details with customer" hint="Before acting on a payment screenshot, ask the customer to confirm the transaction no./amount/method the AI read off it."><Toggle k="receipt_confirm_enabled" def={true} /></Field>
              <Field label="Tidy up uploaded documents" hint="Auto-format SOPs you upload (facts kept exactly)."><Toggle k="knowledge_autoclean" def={true} /></Field>
              <Field label="Grade reply quality" hint="Scores each reply 1–5 for the quality reports."><Toggle k="cx_score_enabled" def={true} /></Field>
              <Field label="VIP team group ID" hint="LiveChat group VIPs route to. 0 = normal queue."><NumInput k="vip_group_id" def={0} step={1} min={0} /></Field>
              <Field label="Agents work in this console" hint="On: handoffs go to the console's own queue and are NOT sent to LiveChat agents. If nobody on the brand's team is accepting, the chat still goes to LiveChat. Off = also send every handoff to LiveChat (previous behaviour)."><Toggle k="console_agent_routing" def={false} /></Field>
              <Field label="AI chatbot on" hint="Off: the AI stops answering in this market — every chat goes straight to the CS team (like an Inactive brand)."><Toggle k="ai_enabled" def={true} /></Field>
              <Field label="Live support (CS) on" hint="Off: chats are not handed to the CS team; the customer is told live chat is unavailable and the AI keeps helping. Risk cases (disputes, threats, self-harm…) still always go to a human."><Toggle k="live_support_enabled" def={true} /></Field>
              <Field label="AI tetap menjawab saat CS tidak aktif" hint="Active: saat CS offline, di luar jam operasional, atau Live support Off, pertanyaan yang biasanya diteruskan ke CS tetap dijawab AI — hanya jika jawabannya ada di KB dan lolos pemeriksaan bukti. Pertanyaan data akun dan kasus risiko tetap ke manusia. Not active: nasabah diberi tahu CS tidak tersedia (perilaku lama)."><ActiveSel k="ai_answer_when_cs_off" def={false} /></Field>
              <Field label="Agent name the customer sees after a take-over / hand-over" hint="First agent = the customer keeps seeing the name of the agent who had the chat first. Current agent = the name changes to whoever handles the chat now (e.g. CS Java → CS Java 2)."><Seg k="customer_agent_name_mode" def="first" opts={[['first', 'First agent'], ['current', 'Current agent']]} /></Field>
              <Field label="Send to LiveChat if not taken within (minutes)" hint="With console routing on: a waiting chat nobody has taken after this long is also sent to LiveChat agents. 0 = never."><NumInput k="console_queue_fallback_minutes" def={5} step={1} min={0} /></Field>
              <Field label="Auto FRT" hint="Sends one welcome message when a human agent is assigned. For JAVA, the welcome follows the conversation language."><ActiveSel k="auto_frt_enabled" def={false} /></Field>
              {['JAVA', 'JAVAFX'].includes(MARKET.toUpperCase()) && <>
                <Field label="Minta data awal di WhatsApp"><Toggle k="wa_ask_contact" def={true} /></Field>
                <Field label="Kirim formulir feedback di WhatsApp"><Toggle k="wa_feedback_survey" def={true} /></Field>
              </>}
              <Field label="Create a ReqAI ticket from Mark AI error" hint="Active: when a leader saves 🚩 Mark as error on a chat, a ReqAI ticket is created automatically in the Chat Bot AI CS Platform program (title #chat ID; Chat ID, Brand, Issue Identified, Requested Improvement, Expected Result), one ticket per chat — the ticket number shows on the chat's AI CS review. Not active: leaders raise the ticket in ReqAI by hand."><ActiveSel k="ai_error_reqai_ticket" def={false} /></Field>
              <Field label="Double-check answers (reranker)" hint="Re-scores your knowledge matches so the best one wins — more accurate replies. Turn off to save credits (one fewer AI call per reply)."><Toggle k="reranker_enabled" def={true} /></Field>
              <Field label="Learn how customers phrase things" hint="On upload, the AI also generates example customer questions so it finds the right SOP even when customers word it oddly. Applies to new / re-uploaded docs."><Toggle k="knowledge_synth_questions" def={true} /></Field>
              <Field label="Handle multiple questions in one message" hint="When a customer raises more than one issue at once, the AI answers the most important one first and remembers the rest instead of dropping them — then follows up on its own next turn. New feature: keep off until you've tried it in the sandbox."><Toggle k="multi_issue_enabled" def={false} /></Field>
            </div>
            <Field label="How exact a saved-reply match must be" hint="Higher = only near-exact matches send your templates word-for-word; lower = templates fire more often."><Slider k="template_match_threshold" def={0.7} min={0.3} max={1} step={0.05} /></Field>
            <Field label="Turn off specific auto-escalations" hint="Leave blank to keep all safety escalations on. Type ids to disable, e.g. regulator, dispute. (self_harm & underage can never be turned off.)"><Str k="disabled_risk_categories" placeholder="regulator, dispute, fraud_victim" /></Field>
          </Card>

          <Card title="Account self-service (Back Office)" icon="🔐" tint="#0ea5e9">
            <p className="text-[12px] text-slate-500 mb-2">Let the AI answer a customer’s own account questions (balance, last deposit, latest OTP) straight from the Back Office — but only after it has <b>verified their identity</b>. Both switches start <b>OFF</b>. Turn them on only once the live connection is confirmed.</p>
            <Field label="Let the AI answer account questions from the Back Office" hint="Master switch. When ON, a customer who passes the identity check gets their real balance / deposit status from the AI. When OFF, they’re passed to a human (the safe default)."><Toggle k="bo_auto_answer_enabled" def={false} /></Field>
            <Field label="Check delayed withdrawals in the Back Office" hint="When a member says their withdrawal is delayed, the AI asks for the username, confirms it in the BO, reads the latest withdrawal and answers: normal delay (wait 10–30 minutes + ticket number), bank limit (ask for another e-wallet + reconfirm ownership) or invalid details (ask for the correct details) — the last two then go to a teammate. Anything else goes to a teammate with what the AI saw. OFF = ask username, then a teammate. Independent of the master switch above (no balance or amounts are shown)."><Toggle k="bo_withdrawal_check_enabled" def={true} /></Field>
            <Field label="Check delayed deposits in the Back Office" hint="When a member says a deposit isn't credited and sends their username + deposit receipt, the AI confirms the username in the BO, reads the receipt (valid payment receipt, amount) and looks for a BO deposit of that amount in the last 3 days. Approved (completed) → the AI tells the member the deposit has been credited and keeps the chat. Anything else (not found, still processing, no match, unreadable receipt) → a teammate, with what the AI compared. OFF = always a teammate."><Toggle k="bo_deposit_check_enabled" def={true} /></Field>
            <Field label="Raise a ticket for a delayed withdrawal" hint="When the BO shows the withdrawal still pending (no internal note), the AI tells the member to wait 10–30 minutes, raises a WD DELAY ticket to PAYMENT MYR/PHP/PKR in the ticketing system (tickets.96ghq.com) and gives the member the ticket number. One ticket per withdrawal — asking again reuses it. If a ticket can't be raised, a teammate is asked to raise it."><Toggle k="wd_ticket_enabled" def={true} /></Field>
            <Field label="Allow the AI to read a customer’s OTP after identity check" hint="When ON, a verified customer who didn’t receive their code can be read the latest OTP. Requires the identity check to have matched on their phone number. Every time it reads an OTP is logged. Keep OFF unless you want this."><Toggle k="bo_otp_read_enabled" def={false} /></Field>
          </Card>

          <MarketBusinessHoursCard canEdit={canEdit} />

          <Card title="Health alerts (Lark / Telegram)" icon="🔔" tint="#ec4899">
            <p className="text-[12px] text-slate-500 mb-3">Get pinged in your group chat when a reply is too slow or the AI errors. Turn on, add a channel, Save changes, then send a test.</p>
            <div className="grid md:grid-cols-2 gap-x-6">
              <Field label="Send health alerts"><Toggle k="alerts_enabled" def={false} /></Field>
              <Field label="Alert me if a reply takes longer than (seconds)"><Slider k="alert_slow_threshold_sec" def={15} min={1} max={120} step={1} /></Field>
              <Field label="Lark webhook URL"><Str k="alert_lark_webhook" placeholder="https://open.larksuite.com/…/hook/…" /></Field>
              <Field label="Telegram bot token"><Str k="alert_telegram_token" placeholder="123456:ABC-DEF…" /></Field>
              <Field label="Telegram chat ID"><Str k="alert_telegram_chat_id" placeholder="-1001234567890" /></Field>
            </div>
            {canEdit && <div className="mt-1 flex items-center gap-3">
              <button onClick={testAlert} className="px-4 py-1.5 bg-slate-800 text-white rounded-lg text-sm font-medium hover:bg-slate-700">Send test alert</button>
              {testMsg && <span className="text-xs text-slate-600">{testMsg}</span>}
            </div>}
          </Card>
        </div>

        {/* Side column */}
        <div className="space-y-5">
          <Card title="Accuracy ↔ Economy" icon="🎚️" tint="#6366f1">
            <p className="text-[12px] text-slate-500 mb-3">One-tap presets. <b>Accuracy</b> double-checks every answer (reranker on) for the most correct replies. <b>Economy</b> uses fewer AI calls to save credits. Fine-tune individual settings below either way. Pick one, then <b>Save changes</b>.</p>
            {canEdit ? (
              <div className="flex gap-2">
                <button type="button" onClick={() => { set('reranker_enabled', true); set('knowledge_synth_questions', true); set('retrieval_score_floor', 0.3); set('confidence_threshold', 0.7); }}
                  className="flex-1 px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-semibold hover:opacity-90">🎯 Accuracy</button>
                <button type="button" onClick={() => { set('reranker_enabled', false); set('knowledge_synth_questions', false); set('retrieval_score_floor', 0.35); set('confidence_threshold', 0.72); }}
                  className="flex-1 px-4 py-2 rounded-xl bg-slate-100 text-slate-700 text-sm font-semibold hover:bg-slate-200">💰 Economy</button>
              </div>
            ) : <p className="text-xs text-slate-400">View only.</p>}
            <div className="mt-3 text-[11px] text-slate-500">Now: double-check <b>{String(Boolean(cur('reranker_enabled', true)))}</b> · learn-phrasing <b>{String(Boolean(cur('knowledge_synth_questions', true)))}</b> · relevance floor <b>{Number(cur('retrieval_score_floor', 0.3))}</b></div>
          </Card>
          <Card title="How much it answers on its own" icon="📡" tint="#10b981">
            <Field label="Auto-send level" hint="0 = AI only drafts, a human sends every reply. 1 = AI sends everything itself. Raise this gradually as you trust it."><Slider k="auto_send_rate" def={0} min={0} max={1} step={0.05} /></Field>
            <Field label="Answer general questions from the FAQ" hint="On: questions that don't fit a standard topic (e.g. “Apa itu RRFX?”, “Apa itu leverage?”) are answered from your knowledge base too. Account, balance, transaction and complaint questions still go to a human."><Toggle k="faq_general_auto" def={false} /></Field>
            <Field label="How sure before it sends" hint="If the AI isn’t at least this confident, it hands the chat to a human instead of guessing."><Slider k="confidence_threshold" def={0.7} min={0} max={1} step={0.05} /></Field>
            <Field label="How relevant your knowledge must be" hint="Ignores weakly-related docs. Higher = stricter (more handoffs); lower = answers more, may stretch a loose match."><Slider k="retrieval_score_floor" def={0.3} min={0} max={1} step={0.05} /></Field>
            <div className="mt-1 flex items-start gap-2 rounded-xl bg-indigo-50 border border-indigo-100 p-3">
              <span className="text-indigo-500">🛡️</span>
              <p className="text-[11px] text-slate-600">Adjust carefully. More automation + lower thresholds = faster but riskier; less automation + higher = safer but more handoffs.</p>
            </div>
          </Card>
          <LivePreview typing={Boolean(cur('typing_indicator', true))} savedAt={savedAt} unsaved={dirty.length > 0} />
          <SmartRecs cfg={{ ...map, ...draft }} />
        </div>
      </div>
    </div>
    </SettingsCtx.Provider>
  );
}

// RRFX QA TC-SET-001: the real opening line + name per company from the SAVED
// settings (was a fixed "Hi! How can I help you today?"). Refreshes after Save.
function LivePreview({ typing, savedAt, unsaved }: { typing: boolean; savedAt: number; unsaved: boolean }) {
  const [p, setP] = useState<Awaited<ReturnType<typeof api.personaPreview>> | null>(null);
  const [err, setErr] = useState('');
  const [pick, setPick] = useState('');
  useEffect(() => { setErr(''); api.personaPreview().then((r) => { setP(r); setPick((x) => x || r.companies[0]?.company || ''); }).catch((e) => setErr(String(e?.message ?? e))); }, [savedAt]);
  const c = p?.companies.find((x) => x.company === pick) ?? p?.companies[0];
  const name = c?.shownName ?? (p?.persona === 'ai' ? 'AI Assistant' : '');
  return (
    <Card title="Live preview" icon="✨" tint="#8b5cf6" right={p && p.companies.length > 1 ? (
      <select value={c?.company ?? ''} onChange={(e) => setPick(e.target.value)} className="rounded-md border border-slate-300 bg-white px-1.5 py-0.5 text-[11px]">
        {p.companies.map((x) => <option key={x.company} value={x.company}>{x.company}</option>)}
      </select>) : undefined}>
      {unsaved && <div className="mb-2 text-[11px] text-amber-700">Ada perubahan belum disimpan — preview menampilkan pengaturan tersimpan. Klik Save untuk melihat hasilnya.</div>}
      {err && <div className="mb-2 text-[11px] text-red-600">{err}</div>}
      <div className="rounded-xl bg-slate-50 border border-line p-3 space-y-2.5">
        <div className="flex items-end gap-2">
          <div className="w-7 h-7 rounded-full bg-indigo-600 text-white flex items-center justify-center text-xs shrink-0">{(name || 'A').slice(0, 1).toUpperCase()}</div>
          <div className="min-w-0">
            {name && <div className="mb-0.5 text-[10px] font-semibold text-slate-500">{name}</div>}
            <div className="bg-white border border-line rounded-xl rounded-bl-sm px-3 py-2 text-sm text-slate-700 shadow-sm whitespace-pre-wrap">{!p ? 'Memuat…' : c?.greeting || 'Hi! How can I help you today?'}</div>
          </div>
        </div>
        {typing && (
          <div className="flex items-end gap-2">
            <div className="w-7 h-7 rounded-full bg-indigo-600 text-white flex items-center justify-center text-xs shrink-0">A</div>
            <div className="bg-white border border-line rounded-xl rounded-bl-sm px-3 py-2.5 shadow-sm flex gap-1">
              <span className="typing-dot w-1.5 h-1.5 rounded-full bg-slate-400" />
              <span className="typing-dot w-1.5 h-1.5 rounded-full bg-slate-400" />
              <span className="typing-dot w-1.5 h-1.5 rounded-full bg-slate-400" />
            </div>
          </div>
        )}
      </div>
      {c?.status && c.status !== 'active' && (
        <p className="mt-2 text-[11px] font-semibold text-red-700">Chatbot {c.company} berstatus {c.status === 'inactive' ? 'Inactive' : 'Disabled'} (Team › Chatbots) — AI tidak membalas, semua chat langsung diteruskan ke CS. Aktifkan kembali agar persona ini dipakai.</p>
      )}
      {c?.ownName && p?.persona !== 'ai' && (
        <p className="mt-2 text-[11px] text-amber-700">{c.company} memakai nama AI sendiri “{c.ownName}” (Markets › Companies › Chat look) — itu yang dilihat nasabah, bukan Bot name di Settings. Kosongkan nama di sana agar mengikuti Settings.</p>
      )}
      {p?.persona === 'ai' && <p className="mt-2 text-[11px] text-slate-500">Persona “AI assistant”: nasabah melihat label AI, bukan nama orang.</p>}
    </Card>
  );
}

function SmartRecs({ cfg }: { cfg: Record<string, any> }) {
  const checks = [
    { ok: Number(cfg.auto_send_rate ?? 0) > 0, tip: 'Auto-send is 0 — the AI only drafts; a human still sends every reply.' },
    { ok: cfg.alerts_enabled === true, tip: 'Turn on health alerts (Lark/Telegram) so you’re paged on slow replies/errors.' },
    { ok: (typeof cfg.closing_message === 'string' && cfg.closing_message.trim() !== ''), tip: 'Add a closing message (anti-scam footer + closing question).' },
    { ok: cfg.vision_enabled !== false, tip: 'Keep vision on so the AI can read player screenshots.' },
    { ok: cfg.reply_style === 'full_agent', tip: 'Try “Full agent” reply style for warmer, more complete answers.' },
  ];
  const score = Math.round((checks.filter((c) => c.ok).length / checks.length) * 100);
  const tips = checks.filter((c) => !c.ok).slice(0, 2);
  const ring = score >= 80 ? '#10b981' : score >= 50 ? '#f59e0b' : '#ef4444';
  return (
    <Card title="Smart recommendations" icon="✨" tint="#f59e0b">
      <div className="flex items-center gap-4">
        <div className="relative w-16 h-16 shrink-0">
          <svg viewBox="0 0 36 36" className="w-16 h-16 -rotate-90">
            <circle cx="18" cy="18" r="15.5" fill="none" stroke="#eef0f6" strokeWidth="4" />
            <circle cx="18" cy="18" r="15.5" fill="none" stroke={ring} strokeWidth="4" strokeLinecap="round" strokeDasharray={`${(score / 100) * 97.4} 97.4`} />
          </svg>
          <div className="absolute inset-0 flex items-center justify-center text-sm font-bold text-slate-800">{score}%</div>
        </div>
        <div className="text-sm text-slate-600">
          {score >= 80 ? 'Your configuration looks great! A few tweaks could still improve resolution speed and confidence.' : 'A few tweaks could improve resolution speed, safety, and confidence.'}
        </div>
      </div>
      {tips.length > 0 && (
        <ul className="mt-3 space-y-2">
          {tips.map((t, i) => (
            <li key={i} className="flex items-start gap-2 text-[12px] text-slate-600">
              <span className="text-amber-500 mt-px">●</span>{t.tip}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <div className="mb-3.5">
    <label className="text-[13px] font-semibold text-slate-700 block mb-1.5">{label}</label>
    {children}
    {hint && <p className="text-[11px] text-slate-400 mt-1 leading-snug">{hint}</p>}
  </div>;
}

// ─── USERS ──────────────────────────────────────────────────
// Public host of the customer chat pages (/chatbot-{company}); set
// NEXT_PUBLIC_CHAT_ORIGIN at build time for another deployment.
const PUBLIC_CHAT_ORIGIN = (process.env.NEXT_PUBLIC_CHAT_ORIGIN || 'https://cs-chat.96ghq.com').replace(/\/+$/, '');
// `market` (Market menu, 2026-10-20): whose companies to show. `live` = this
// server answers that market's chats, so its /chatbot-<name> URL works; for any
// other market the URL is not shown (it would open a chat in the wrong market).
// `followFrom`: a market using another market's AI can follow that market's companies' content.
export function Companies({ market = MARKET, live = true, followFrom }: { market?: string; live?: boolean; followFrom?: string | null } = {}) {
  // The Settings AI name/persona — the fallback shown in each company's editor.
  const [aiDefault, setAiDefault] = useState<{ name: string; persona: string }>({ name: '', persona: 'ai' });
  useEffect(() => { api.config().then((r) => { const get = (k: string) => r.config.find((x) => x.key === k)?.value; setAiDefault({ name: String(get('ai_name') ?? '').trim(), persona: String(get('ai_persona') ?? 'ai') }); }).catch(() => {}); }, []);
  const [companies, setCompanies] = useState<CompanyRow[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  // 🔌 Plugin & API studio (owner 2026-11-23) — the company it is open for.
  const [plugin, setPlugin] = useState<string | null>(null);
  const [isOwnerRole, setIsOwnerRole] = useState(false);
  useEffect(() => { api.me().then((m) => setIsOwnerRole(m.role === 'owner')).catch(() => {}); }, []);
  const [nu, setNu] = useState({ name: '', sourceCompany: '' });
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const reload = () => api.companies(market).then((r) => setCompanies(r.companies)).catch(() => setCompanies([]));
  useEffect(() => { setCompanies([]); setEditing(null); reload(); }, [market]);
  const [followable, setFollowable] = useState<string[]>([]);
  useEffect(() => { if (followFrom) api.companies(followFrom).then((r) => setFollowable(r.companies.map((c) => c.name))).catch(() => setFollowable([])); else setFollowable([]); }, [followFrom]);
  const toast = (t: string) => showToast(t); // on-screen popup (lib/toast)
  const fail = (t: string) => showToast(t, 'error');

  const add = async () => {
    setErr('');
    if (!nu.name) { fail('Company name is required.'); return; }
    const r = await api.addCompany(nu.name, nu.sourceCompany || undefined, market);
    if (!r.ok) { fail(r.reason ?? 'Could not add company.'); return; }
    setNu({ name: '', sourceCompany: '' }); reload(); toast(`Company "${nu.name}" added.`);
  };
  const del = async (c: { name: string }) => {
    if (!(await confirmDialog({ title: `Delete "${c.name}"?`, message: 'Its chat URL will stop working.', okLabel: 'Delete', tone: 'danger' }))) return;
    await api.deleteCompany(c.name, market); reload(); toast(`${c.name} deleted.`);
  };
  // The chat pages are served by the bot (cs-chat), not by this dashboard
  // (dash-chat): building the link from window.location.origin produced
  // dash-chat.96ghq.com/chatbot-BayPH, a 404 for every company (2026-09-30).
  const urlFor = (name: string) => PUBLIC_CHAT_ORIGIN + '/chatbot-' + encodeURIComponent(name);
  // Filter (owner request 2026-10-19): search + follows + welcome.
  const [cq, setCq] = useState('');
  const [cFollow, setCFollow] = useState<'' | 'own' | 'follows'>('');
  const [cWelcome, setCWelcome] = useState<'' | 'custom' | 'default'>('');
  const cNeedle = cq.trim().toLowerCase();
  const shownCompanies = companies.filter((c) => (!cNeedle || [c.name, c.aiName ?? '', c.sourceCompany ?? ''].some((v) => v.toLowerCase().includes(cNeedle)))
    && (!cFollow || (cFollow === 'follows' ? !!c.sourceCompany : !c.sourceCompany))
    && (!cWelcome || (cWelcome === 'custom' ? !!c.welcomeMessage : !c.welcomeMessage)));
  const filterSel = 'text-xs border border-slate-300 rounded-lg px-2 py-1.5 text-slate-700 bg-white';
  const copyUrl = (name: string) => {
    navigator.clipboard?.writeText(urlFor(name)).then(() => toast('URL copied.')).catch(() => {});
  };

  return (
    <div className="space-y-4">
      <Card title={`Add company · ${market}`}>
        <div className="flex flex-wrap gap-2 items-end">
          <Inp label="Name" value={nu.name} onChange={(v) => setNu({ ...nu, name: v })} />
          <div><label className="text-xs text-slate-500 block mb-1">Follow this company's content (optional)</label>
            <select value={nu.sourceCompany} onChange={(e) => setNu({ ...nu, sourceCompany: e.target.value })} className="bg-white border border-slate-300 rounded-lg px-2 py-1.5 text-sm text-slate-900">
              <option value="">— None (own content) —</option>
              {companies.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
              {followable.length > 0 && <optgroup label={`${followFrom} companies`}>{followable.map((n) => <option key={`f-${n}`} value={n}>{n}</option>)}</optgroup>}
            </select></div>
          <button onClick={add} className="px-4 py-1.5 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-500">Add company</button>
        </div>
      </Card>

      <Card title={`Companies (${shownCompanies.length === companies.length ? companies.length : `${shownCompanies.length} of ${companies.length}`})`} right={
        <div className="flex flex-wrap items-center gap-2">
          <input value={cq} onChange={(e) => setCq(e.target.value)} placeholder="Search company or AI name…" className="w-52 text-xs border border-slate-300 rounded-lg px-2.5 py-1.5 text-slate-900" />
          <select value={cFollow} onChange={(e) => setCFollow(e.target.value as typeof cFollow)} className={filterSel} title="Content">
            <option value="">All content</option><option value="own">Own content</option><option value="follows">Follows another</option>
          </select>
          <select value={cWelcome} onChange={(e) => setCWelcome(e.target.value as typeof cWelcome)} className={filterSel} title="Welcome message">
            <option value="">All welcomes</option><option value="custom">Custom welcome</option><option value="default">Default welcome</option>
          </select>
          {(cq || cFollow || cWelcome) && <button type="button" onClick={() => { setCq(''); setCFollow(''); setCWelcome(''); }} className="text-xs text-indigo-600 hover:text-indigo-500">Clear</button>}
        </div>
      }>
        <table className="w-full text-sm">
          <thead><tr className="text-slate-400 text-left text-xs border-b border-slate-200"><th className="py-2 font-medium">Company</th><th className="font-medium">Follows</th><th className="font-medium">Chat look</th><th className="font-medium">Chat URL</th><th></th></tr></thead>
          <tbody>
            {!shownCompanies.length && <tr><td colSpan={5} className="py-6 text-center text-sm text-slate-400">{companies.length ? 'No company matches the filter.' : 'No companies yet.'}</td></tr>}
            {shownCompanies.map((c) => (
              <React.Fragment key={c.name}>
              <tr className="border-b border-slate-100 last:border-0">
                <td className="py-2.5 text-slate-800 font-medium">{c.name}</td>
                <td className="text-slate-500">{c.sourceCompany ?? '—'}</td>
                <td>
                  <button onClick={() => setEditing(editing === c.name ? null : c.name)} title="Welcome message & profile image" className="flex items-center gap-2 text-xs text-slate-600 hover:text-indigo-600">
                    <CompanyAvatar name={c.name} version={live ? c.avatarVersion : null} size={28} />
                    <span>{c.aiName ? <b className="font-semibold text-slate-700">{c.aiName}</b> : <span className="text-slate-400">{aiDefault.name || 'AI'} (default)</span>} · {c.welcomeMessage ? 'Custom welcome' : 'Default welcome'}</span>
                    <span className="text-indigo-600 font-medium">{editing === c.name ? 'Close' : 'Edit'}</span>
                  </button>
                </td>
                <td className="text-slate-500 font-mono text-xs">{live ? urlFor(c.name) : <span className="font-sans text-slate-400" title="This server only answers chats for its own market">Not live — market has no chatbot yet</span>}</td>
                <td className="text-right whitespace-nowrap">
                  {live && <button onClick={() => setPlugin(c.name)} className="mr-3 rounded-lg bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100">Plugin & API</button>}
                  {live && <button onClick={() => copyUrl(c.name)} className="text-xs text-indigo-600 hover:text-indigo-500 font-medium mr-3">Copy URL</button>}
                  <button onClick={() => del(c)} className="text-xs text-red-500 hover:text-red-600">Delete</button>
                </td>
              </tr>
              {editing === c.name && (
                <tr className="border-b border-slate-100 bg-slate-50/60">
                  <td colSpan={5} className="p-4">
                    <CompanyBrandingEditor company={c} market={market} aiDefault={aiDefault} onSaved={(t) => { reload(); toast(t); }} onError={fail} />
                  </td>
                </tr>
              )}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </Card>

      {msg && <div className="text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 text-sm">{msg}</div>}
      {err && <div className="text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-sm">{err}</div>}
      {plugin && (
        <PluginStudio market={market} serverMarket={(followFrom ?? market).toUpperCase()} company={plugin} chatOrigin={PUBLIC_CHAT_ORIGIN} canManageKeys={isOwnerRole}
          avatarVersion={companies.find((x) => x.name === plugin)?.avatarVersion ?? null} onClose={() => setPlugin(null)} />
      )}
    </div>
  );
}
// Per-company chat branding (owner request 2026-10-03): the bot's opening welcome
// message and profile image on that company's chat page.
function CompanyAvatar({ name, version, src, size }: { name: string; version: string | null; src?: string | null; size: number }) {
  const url = src ?? (version ? `${PUBLIC_CHAT_ORIGIN}/chatbot/brand-avatar?company=${encodeURIComponent(name)}&v=${version}` : null);
  return url
    ? <img src={url} alt="" style={{ width: size, height: size }} className="rounded-full object-cover border border-slate-200 bg-white shrink-0" />
    : <span style={{ width: size, height: size }} className="rounded-full bg-slate-100 border border-slate-200 flex items-center justify-center text-sm shrink-0">🤖</span>;
}
function CompanyBrandingEditor({ company, market, aiDefault, onSaved, onError }: { company: CompanyRow; market: string; aiDefault: { name: string; persona: string }; onSaved: (msg: string) => void; onError: (msg: string) => void }) {
  const [welcome, setWelcome] = useState(company.welcomeMessage ?? '');
  const [aiName, setAiName] = useState(company.aiName ?? '');
  const [badge, setBadge] = useState((company.badgeColor ?? '#000000').toLowerCase());
  // undefined = keep the current image, null = remove it, string = new upload.
  const [avatar, setAvatar] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const pick = (f: File | undefined) => {
    if (!f) return;
    if (!/^image\/(png|jpe?g|webp|gif)$/i.test(f.type)) { onError('Profile image must be a PNG, JPG, WebP or GIF.'); return; }
    if (f.size > 1_000_000) { onError('Profile image is too large (max 1 MB).'); return; }
    const r = new FileReader(); r.onload = () => setAvatar(String(r.result)); r.readAsDataURL(f);
  };
  const save = async () => {
    setBusy(true);
    const r = await api.companyBranding(company.name, { welcomeMessage: welcome.trim() || null, aiName: aiName.trim() || null, badgeColor: badge, ...(avatar !== undefined ? { chatAvatar: avatar } : {}) }, market).catch(() => ({ ok: false, reason: 'Could not save.' }));
    setBusy(false);
    if (!r.ok) { onError(r.reason ?? 'Could not save.'); return; }
    setAvatar(undefined); setSaved(true); window.setTimeout(() => setSaved(false), 4000);
    refreshBrandColors();
    onSaved(`Saved successfully — ${company.name} AI name, welcome message, image & badge colour updated.`);
  };
  const hasImage = avatar === undefined ? !!company.avatarVersion : !!avatar;
  return (
    <div className="flex flex-col md:flex-row gap-5">
      <div className="flex flex-col items-center gap-2 shrink-0">
        <CompanyAvatar name={company.name} version={avatar === null ? null : company.avatarVersion} src={avatar || undefined} size={72} />
        <label className="text-xs text-indigo-600 font-medium cursor-pointer hover:text-indigo-500">
          Upload image
          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
        {hasImage && <button onClick={() => setAvatar(null)} className="text-xs text-red-500 hover:text-red-600">Remove image</button>}
        <span className="text-[10px] text-slate-400 text-center">Square, max 1 MB</span>
      </div>
      <div className="flex-1 min-w-0">
        {/* Per-company AI name (owner request 2026-10-05); empty = the Settings name. */}
        <label className="text-xs text-slate-500 block mb-1">AI agent name</label>
        <input value={aiName} onChange={(e) => setAiName(e.target.value)} maxLength={40}
          placeholder={aiDefault.name ? `${aiDefault.name} (default from Settings)` : 'Default from Settings'}
          className="w-64 max-w-full bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-sm text-slate-900" />
        <p className="text-[11px] text-slate-400 mt-1 mb-3">
          Shown exactly as typed above the AI’s messages in this company’s chat (e.g. “Mika – CS Support”), and used when a customer asks the AI’s name. Empty = the name in Settings{aiDefault.name ? ` (${aiDefault.name})` : ''}.
          {aiDefault.persona === 'ai' && <span className="text-amber-600"> Settings → AI persona is “transparent AI”, so no name is shown until it is set to female or male.</span>}
        </p>
        {/* Company name badge colour (owner 2026-10-21): chat header, Traffic, Archive, Tickets. */}
        <label className="text-xs text-slate-500 block mb-1">Badge colour</label>
        <div className="flex flex-wrap items-center gap-2 mb-1">
          <input type="color" value={badge} onChange={(e) => setBadge(e.target.value.toLowerCase())} className="h-8 w-10 cursor-pointer rounded border border-slate-300 bg-white p-0.5" aria-label="Badge colour" />
          {['#000000', '#1d4ed8', '#7c3aed', '#db2777', '#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0d9488'].map((c) => (
            <button key={c} type="button" onClick={() => setBadge(c)} title={c}
              className={`h-6 w-6 rounded-full border ${badge === c ? 'ring-2 ring-offset-1 ring-indigo-500 border-white' : 'border-slate-300'}`} style={{ background: c }} />
          ))}
          <span className="ml-1 inline-block rounded-md px-2.5 py-1 text-sm font-bold uppercase tracking-wide" style={{ background: badge, color: (() => { const n = parseInt(badge.slice(1), 16); return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 > 0.6 ? '#0f172a' : '#ffffff'; })() }}>{company.name}</span>
        </div>
        <p className="text-[11px] text-slate-400 mb-3">The colour of the {company.name} name badge in the chat header, Traffic, Archive and Tickets. Default black.</p>
        <label className="text-xs text-slate-500 block mb-1">Welcome message</label>
        <textarea value={welcome} onChange={(e) => setWelcome(e.target.value)} rows={3} maxLength={500}
          placeholder={`Hi, my name is {agent}, thank you for contacting ${company.name} Support, and I'm happy to help you today.`}
          className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900" />
        <p className="text-[11px] text-slate-400 mt-1">Empty = the default message shown above. <code>{'{agent}'}</code> = the AI's name, <code>{'{company}'}</code> = {company.name}. Sent as the first message of a chat; a customer who greets in Tagalog still gets the Tagalog greeting.</p>
        <div className="mt-3 flex gap-2">
          <button disabled={busy} onClick={save} className="px-4 py-1.5 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-500 disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
          {saved && <span className="self-center text-sm font-semibold text-emerald-600">✓ Saved successfully</span>}
        </div>
        <CompanyBusinessHoursEditor company={company.name} />
      </div>
    </div>
  );
}
function Inp({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return <div><label className="text-xs text-slate-500 block mb-1">{label}</label><input value={value} onChange={(e) => onChange(e.target.value)} className="bg-white border border-slate-300 rounded-lg px-2 py-1.5 text-sm text-slate-900" /></div>;
}

// ─── KNOWLEDGE ──────────────────────────────────────────────
const KNOWLEDGE_CARDS: Array<{ key: string; title: string; help: string; accept?: string }> = [
  { key: 'sop', title: 'SOP & Handbook', help: 'Your CS standard operating procedures and agent handbook. The AI answers ONLY from this knowledge.' },
  { key: 'template', title: 'Reply Templates', help: 'Canned/approved replies. The AI grounds its wording on the closest matching template.' },
  { key: 'bo_flow', title: 'BO-access Flow', help: 'When and how CS should access the back office (e.g. verify identity → check deposit → reply).' },
  { key: 'transcript', title: 'Chat Transcripts (history)', help: 'Past PH CS LiveChat conversations as examples. PII (names, emails, phones, amounts, refs) is auto-scrubbed before storage.' },
];

export function Knowledge({ canEdit }: { canEdit: boolean }) {
  const [sources, setSources] = useState<Array<{ source: string; category: string | null; companies?: string[]; chunks: number; updatedAt: string }>>([]);
  const [openSource, setOpenSource] = useState<{ source: string; category: string | null } | null>(null);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const reload = () => api.knowledge().then((r) => setSources(r.sources)).catch(() => {});
  useEffect(() => { reload(); }, []);
  const toast = (t: string) => showToast(t); // on-screen popup (lib/toast)
  const fail = (t: string) => showToast(t, 'error');

  return (
    <div className="space-y-4">
      {openSource && <KnowledgeDetailModal source={openSource.source} category={openSource.category} onClose={() => setOpenSource(null)} />}
      <KnowledgeSearch onOpen={(src, cat) => setOpenSource({ source: src, category: cat })} />
      <div className="text-sm text-slate-500">Upload your knowledge so the AI can answer like your team. Drag a file (.txt, .md, .csv, .xlsx, .docx, .pdf) or paste text. Re-uploading the same <b>source name</b> replaces it.</div>
      <div className="grid lg:grid-cols-2 gap-4">
        {KNOWLEDGE_CARDS.map((c) => (
          <KnowledgeCard key={c.key} cat={c.key} title={c.title} help={c.help} canEdit={canEdit}
            sources={sources.filter((s) => s.category === c.key)}
            onView={(src) => setOpenSource({ source: src, category: c.key })}
            onDone={(t) => { toast(t); reload(); }} onFail={fail} onDelete={async (src) => { const r: any = await api.deleteKnowledge(src); r?.ok === false ? fail(r.reason ?? 'Delete failed') : toast(`Removed “${src}”.`); reload(); }} />
        ))}
      </div>
      {msg && <div className="text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 text-sm">{msg}</div>}
      {err && <div className="text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-sm">{err}</div>}
    </div>
  );
}

// Owner 2026-12-10: search ALL uploaded knowledge of this market, show which
// file each hit is in, and flag duplicates (same / similar content in 2+ places).
function KnowledgeSearch({ onOpen }: { onOpen: (source: string, category: string | null) => void }) {
  const [q, setQ] = useState('');
  const [res, setRes] = useState<KbSearchResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [onlyDup, setOnlyDup] = useState(false);
  useEffect(() => {
    const t = q.trim();
    if (t.length < 2) { setRes(null); setErr(''); return; }
    let live = true;
    setBusy(true);
    const h = setTimeout(() => {
      api.knowledgeSearch(t).then((r) => { if (live) { setRes(r.result); setErr(''); } })
        .catch(() => { if (live) setErr('Pencarian gagal.'); })
        .finally(() => { if (live) setBusy(false); });
    }, 350);
    return () => { live = false; clearTimeout(h); };
  }, [q]);
  const terms = q.toLowerCase().split(/\s+/).filter((w) => w.length >= 2);
  const mark = (text: string) => {
    if (!terms.length) return text;
    const re = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
    return text.split(re).map((part, i) => (i % 2 ? <mark key={i} className="bg-amber-200 rounded px-0.5">{part}</mark> : part));
  };
  const groups = res?.groups ?? [];
  const items = (res?.items ?? []).filter((x) => !onlyDup || x.dup != null);
  const dupFiles = new Set(groups.flatMap((g) => g.sources)).size;
  return (
    <Card title="Cari di Knowledge Base">
      <div className="text-sm text-slate-500 mb-2">Cari kata di semua file knowledge market ini, misalnya <b>deposit</b>. Hasil menunjukkan file asalnya dan menandai isi yang <b>duplikat</b> di lebih dari satu tempat.</div>
      <input className="w-full border border-slate-300 rounded-lg px-3 py-2 text-sm" placeholder="Ketik kata kunci… (min. 2 huruf)" value={q} onChange={(e) => setQ(e.target.value)} />
      {busy && <div className="text-xs text-slate-400 mt-2">Mencari…</div>}
      {err && <div className="text-xs text-red-600 mt-2">{err}</div>}
      {res && !busy && (
        <div className="mt-3 space-y-3">
          <div className="text-sm flex flex-wrap items-center gap-2">
            <span>Ditemukan <b>{res.total}</b> hasil di <b>{res.sources.length}</b> file{res.truncated ? ' (dibatasi 300 per jenis, persempit kata kunci)' : ''}.</span>
            {groups.length > 0
              ? <span className="text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-0.5">⚠ {groups.length} kelompok duplikat di {dupFiles} file</span>
              : res.total > 0 && <span className="text-emerald-700 bg-emerald-50 border border-emerald-200 rounded px-2 py-0.5">Tidak ada duplikat</span>}
            {groups.length > 0 && <label className="text-xs flex items-center gap-1"><input type="checkbox" checked={onlyDup} onChange={(e) => setOnlyDup(e.target.checked)} /> Hanya duplikat</label>}
          </div>
          {res.sources.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {res.sources.map((s) => (
                <button key={s.source} className="text-xs border border-slate-300 rounded-full px-2 py-0.5 hover:bg-slate-100" onClick={() => onOpen(s.source, s.category)} title="Buka file">
                  📄 {s.source} <b>({s.hits})</b>
                </button>
              ))}
            </div>
          )}
          <div className="max-h-[480px] overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
            {items.map((x) => {
              const g = x.dup != null ? groups[x.dup] : undefined;
              const others = g ? g.sources.filter((s) => s !== x.source) : [];
              return (
                <div key={x.id} className={`p-3 text-sm ${g ? 'bg-amber-50/60' : ''}`}>
                  <div className="flex flex-wrap items-center gap-1.5 mb-1">
                    <button className="text-xs font-medium text-blue-700 hover:underline" onClick={() => onOpen(x.source, x.category)}>📄 {x.source}</button>
                    {x.category && <span className="text-[11px] text-slate-500 bg-slate-100 rounded px-1.5">{x.category}</span>}
                    {x.company && <span className="text-[11px] text-slate-500 bg-slate-100 rounded px-1.5">{x.company}</span>}
                    {g && (
                      <span className="text-[11px] text-amber-900 bg-amber-200 rounded px-1.5" title={g.kind === 'same' ? 'Isi sama' : 'Isi mirip'}>
                        Duplikat #{(x.dup ?? 0) + 1} · {g.kind === 'same' ? 'sama' : 'mirip'} · {g.items.length}×
                        {others.length > 0 ? ` · juga di: ${others.join(', ')}` : ' · dalam file yang sama'}
                      </span>
                    )}
                  </div>
                  {x.title && <div className="font-medium text-slate-800">{mark(x.title)}</div>}
                  <div className="text-slate-600 whitespace-pre-wrap">{mark(x.snippet)}</div>
                </div>
              );
            })}
            {items.length === 0 && <div className="p-3 text-sm text-slate-400">Tidak ada hasil.</div>}
          </div>
        </div>
      )}
    </Card>
  );
}

export function KnowledgeBase({ canEdit }: { canEdit: boolean }) {
  const [tab, setTab] = useState<'knowledge' | 'review' | 'web' | 'health' | 'learning' | 'training' | 'codary'>('knowledge');
  const tabs: Array<{ id: typeof tab; label: string; hint: string }> = [
    { id: 'knowledge', label: 'Knowledge', hint: 'Uploads' },
    { id: 'review', label: 'Review knowledge', hint: 'Draft dan revisi' },
    { id: 'web', label: 'Website', hint: 'Read from a site' },
    { id: 'health', label: 'Health', hint: 'Coverage & metrics' },
    { id: 'learning', label: 'Learning', hint: 'Missed questions' },
    { id: 'training', label: 'Training', hint: 'Reply review' },
    { id: 'codary', label: 'API', hint: 'Browse the source' },
  ];

  return (
    <div className="space-y-5">
      <div className="border-b border-line">
        <div className="flex gap-1 overflow-x-auto">
          {tabs.map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`px-4 py-3 text-left border-b-2 transition min-w-[150px] ${
                  active
                    ? 'border-indigo-600 text-indigo-700'
                    : 'border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300'
                }`}
              >
                <span className="block text-sm font-semibold">{t.label}</span>
                <span className="block text-[11px]">{t.hint}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Sync with Codary (owner request 2026-10-05) — on the Knowledge and Codary tabs, editors only. */}
      {canEdit && (tab === 'knowledge' || tab === 'codary') && <CodarySyncCard />}
      {tab === 'knowledge' && <Knowledge canEdit={canEdit} />}
      {tab === 'review' && <KnowledgeReview canEdit={canEdit} />}
      {tab === 'web' && <KnowledgeWeb canEdit={canEdit} />}
      {tab === 'health' && <KnowledgeHealth />}
      {tab === 'learning' && <Learning />}
      {tab === 'training' && <Corrections />}
      {tab === 'codary' && <CodaryBrowser />}
    </div>
  );
}

// ─── CODARY BROWSER ──────────────────────────────────────────
// Read-only view onto Codary's own CMS content (categories → pages →
// sections/variants), so the owner can look something up without leaving the
// dashboard. Never feeds the reply pipeline.
function CodaryBrowser() {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [categories, setCategories] = useState<Array<{ id: number; name: string }> | null>(null);
  const [category, setCategory] = useState<{ id: number; name: string } | null>(null);
  const [pages, setPages] = useState<Array<{ id: number; name: string }> | null>(null);
  const [page, setPage] = useState<{ id: number; name: string } | null>(null);
  const [content, setContent] = useState<{
    sections: Array<{ id: number; name: string }>;
    subtabs: Array<{ id: number; section_id: number; name: string }>;
    variants: Array<{ section_id: number; subtab_id: number | null; brand_id: number | null; language: string; body: string; image_path: string | null; image_url: string | null }>;
  } | null>(null);
  const [brands, setBrands] = useState<Array<{ id: number; name: string }> | null>(null);
  const [brandId, setBrandId] = useState<number | null>(null); // null = all companies
  const [lang, setLang] = useState<'all' | 'en' | 'tl'>('all');
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchErr, setSearchErr] = useState('');
  const [searchResults, setSearchResults] = useState<{
    pageMatches: Array<{ id: number; name: string; category_id: number }>;
    contentMatches: Array<{ section_id: number; section_name: string; page_id: number; page_name: string; category_id: number; subtab_id: number | null; brand_id: number | null; language: string; body: string }>;
  } | null>(null);
  const searchTerm = query.trim();
  // Codary's own `language` field isn't a clean enum (seen values include
  // "English", "Tagalog", and oddities like "EXTRA MILES" or "Do not send:")
  // — match loosely and let "All languages" catch whatever doesn't fit.
  // 'tl' = the selected market's own language (Bangla / Urdu / Spanish outside PH).
  const [local, setLocal] = useState<MarketLocal>(DEFAULT_LOCAL);
  useEffect(() => {
    api.markets().then((r) => { const m = r.markets?.find((x) => x.code === MARKET); if (m) setLocal(marketLocalLang(m.code, m.name, m.defaultLang)); }).catch(() => {});
  }, []);
  const matchesLang = (v: string): boolean => codaryLangMatches(lang, v, local);

  useEffect(() => {
    api.codaryStatus().then((r) => setConfigured(r.configured)).catch(() => setConfigured(false));
  }, []);

  useEffect(() => {
    if (!configured) return;
    api.codaryBrands().then((r) => { if (r.ok) setBrands(r.brands); }).catch(() => {});
  }, [configured]);

  const loadCategories = () => {
    setErr(''); setLoading(true);
    api.codaryCategories()
      .then((r) => { if (r.ok) setCategories(r.categories); else setErr(r.reason || 'Failed to load categories'); })
      .catch(() => setErr('Failed to load categories'))
      .finally(() => setLoading(false));
  };
  useEffect(() => { if (configured) loadCategories(); }, [configured]);

  const openCategory = (c: { id: number; name: string }) => {
    setCategory(c); setPage(null); setContent(null); setPages(null); setErr(''); setLoading(true);
    api.codaryPages(c.id)
      .then((r) => { if (r.ok) setPages(r.pages); else setErr(r.reason || 'Failed to load pages'); })
      .catch(() => setErr('Failed to load pages'))
      .finally(() => setLoading(false));
  };

  const openPage = (p: { id: number; name: string }) => {
    setPage(p); setContent(null); setErr(''); setLoading(true);
    api.codaryPageContent(p.id)
      .then((r) => { if (r.ok) setContent({ sections: r.sections, subtabs: r.subtabs, variants: r.variants }); else setErr(r.reason || 'Failed to load page'); })
      .catch(() => setErr('Failed to load page'))
      .finally(() => setLoading(false));
  };

  // Jump straight from a search hit into the drill-down view, reusing the
  // same navigation state so the breadcrumb and Back behavior stay correct.
  const goToPage = (pageId: number, pageName: string, categoryId: number) => {
    setQuery(''); setSearchResults(null);
    setCategory(categories?.find((c) => c.id === categoryId) ?? { id: categoryId, name: `Category #${categoryId}` });
    setPages(null);
    openPage({ id: pageId, name: pageName });
  };

  useEffect(() => {
    if (!configured || searchTerm.length < 2) { setSearchResults(null); setSearchErr(''); setSearching(false); return; }
    setSearching(true);
    const t = setTimeout(() => {
      api.codarySearch(searchTerm)
        .then((r) => { if (r.ok) { setSearchResults(r); setSearchErr(''); } else { setSearchResults(null); setSearchErr(r.reason || 'Search failed'); } })
        .catch(() => { setSearchResults(null); setSearchErr('Search failed'); })
        .finally(() => setSearching(false));
    }, 300);
    return () => clearTimeout(t);
  }, [configured, searchTerm]);

  if (configured === null) return <div className="text-slate-500 text-sm">Checking API connection…</div>;
  if (!configured) {
    return (
      <Card title="API">
        <div className="text-sm text-slate-600">
          API isn't connected yet. Add <code className="bg-slate-100 px-1 rounded">CODARY_EMAIL</code> and{' '}
          <code className="bg-slate-100 px-1 rounded">CODARY_PASSWORD</code> to the server's <code className="bg-slate-100 px-1 rounded">.env</code>, then reload.
        </div>
      </Card>
    );
  }

  const subtabName = (id: number | null) => (id == null ? null : content?.subtabs.find((s) => s.id === id)?.name ?? null);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2 text-sm text-slate-500 flex-wrap">
          <button onClick={() => { setCategory(null); setPage(null); setContent(null); }} className="hover:text-indigo-600 font-medium">Categories</button>
          {category && <><span>/</span><button onClick={() => openCategory(category)} className="hover:text-indigo-600 font-medium">{category.name}</button></>}
          {page && <><span>/</span><span className="text-slate-800 font-medium">{page.name}</span></>}
          {loading && <span className="text-slate-400">· loading…</span>}
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <div className="relative">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search pages & content…"
              className="w-56 px-3 py-1.5 pr-7 text-sm rounded-lg border border-slate-200 focus:border-indigo-400 focus:outline-none"
            />
            {query && (
              <button onClick={() => setQuery('')} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-xs">✕</button>
            )}
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {(['all', 'en', 'tl'] as const).map((l) => (
              <button key={l} onClick={() => setLang(l)} className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition ${lang === l ? 'bg-teal-600 text-white border-teal-600' : 'bg-white text-slate-600 border-slate-200 hover:border-teal-300'}`}>
                {l === 'all' ? 'All languages' : l === 'en' ? 'English' : local.name}
              </button>
            ))}
          </div>
          {brands && brands.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap">
              <button onClick={() => setBrandId(null)} className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition ${brandId === null ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-300'}`}>
                All companies
              </button>
              {brands.map((b) => (
                <button key={b.id} onClick={() => setBrandId(b.id)} className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition ${brandId === b.id ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-300'}`}>
                  {b.name}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {err && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">⚠ {err}</div>}

      {searchTerm.length >= 2 ? (
        <Card title={`Search results for "${searchTerm}"`}>
          {searching && <div className="text-slate-500 text-sm p-2">Searching…</div>}
          {searchErr && <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2 mb-2">⚠ {searchErr}</div>}
          {!searching && !searchErr && searchResults && (() => {
            const contentHits = searchResults.contentMatches.filter((m) =>
              matchesLang(m.language) && (brandId == null || m.brand_id == null || m.brand_id === brandId));
            if (searchResults.pageMatches.length === 0 && contentHits.length === 0) {
              return <div className="text-slate-500 text-sm p-2">No matches.</div>;
            }
            return (
              <div className="space-y-4">
                {searchResults.pageMatches.length > 0 && (
                  <div>
                    <div className="text-xs font-semibold text-slate-500 mb-1.5 px-1">Pages</div>
                    <div className="divide-y divide-line -mx-5">
                      {searchResults.pageMatches.map((p) => (
                        <button key={p.id} onClick={() => goToPage(p.id, p.name, p.category_id)} className="w-full text-left px-5 py-2.5 hover:bg-slate-50">
                          <span className="block text-sm font-medium text-slate-700">{p.name}</span>
                          <span className="block text-xs text-slate-400">{categories?.find((c) => c.id === p.category_id)?.name ?? ''}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                {contentHits.length > 0 && (
                  <div>
                    <div className="text-xs font-semibold text-slate-500 mb-1.5 px-1">Content</div>
                    <div className="space-y-2">
                      {contentHits.map((m, i) => (
                        <button key={i} onClick={() => goToPage(m.page_id, m.page_name, m.category_id)} className="w-full text-left rounded-lg border border-line-soft bg-slate-50/60 p-3 hover:border-indigo-300 hover:bg-indigo-50/40 transition">
                          <div className="flex items-center gap-2 mb-1 flex-wrap text-xs text-slate-400">
                            <span>{categories?.find((c) => c.id === m.category_id)?.name ?? ''}</span>
                            <span>/</span>
                            <span className="text-slate-600 font-medium">{m.page_name}</span>
                            <span>/</span>
                            <span>{m.section_name}</span>
                            <span className="ml-auto text-[10px] font-semibold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700">{m.language}</span>
                          </div>
                          <div className="text-sm text-slate-800">{m.body.length > 180 ? `${m.body.slice(0, 180)}…` : m.body}</div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        </Card>
      ) : (
      <>
      {!category && (
        <Card title={`Categories (${categories?.length ?? 0})`}>
          {!categories ? <div className="text-slate-500 text-sm p-2">Loading…</div> : (
            <div className="grid sm:grid-cols-2 md:grid-cols-3 gap-2">
              {categories.map((c) => (
                <button key={c.id} onClick={() => openCategory(c)} className="text-left px-3.5 py-3 rounded-xl border border-line bg-white hover:border-indigo-300 hover:bg-indigo-50/40 transition text-sm font-medium text-slate-700">
                  {c.name}
                </button>
              ))}
            </div>
          )}
        </Card>
      )}

      {category && !page && (
        <Card title={`Pages in "${category.name}" (${pages?.length ?? 0})`}>
          {!pages ? <div className="text-slate-500 text-sm p-2">Loading…</div> : pages.length === 0 ? (
            <div className="text-slate-500 text-sm p-2">No pages under this category.</div>
          ) : (
            <div className="divide-y divide-line -mx-5">
              {pages.map((p) => (
                <button key={p.id} onClick={() => openPage(p)} className="w-full text-left px-5 py-3 hover:bg-slate-50 text-sm font-medium text-slate-700">
                  {p.name}
                </button>
              ))}
            </div>
          )}
        </Card>
      )}

      {page && content && (
        <div className="space-y-3">
          {content.sections.length === 0 && <div className="text-slate-500 text-sm">No sections on this page.</div>}
          {content.sections.map((sec) => {
            // brand_id null = applies to every company, same convention as our
            // own knowledge_media/sop_chunks scoping — never hide a generic
            // variant just because a specific company is selected.
            const vs = content.variants.filter((v) =>
              v.section_id === sec.id
              && (brandId == null || v.brand_id == null || v.brand_id === brandId)
              && matchesLang(v.language));
            if (!vs.length) return null;
            return (
              <Card key={sec.id} title={sec.name}>
                <div className="space-y-3">
                  {vs.map((v, i) => (
                    <div key={i} className="rounded-lg border border-line-soft bg-slate-50/60 p-3">
                      <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700">{v.language}</span>
                        {subtabName(v.subtab_id) && <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">{subtabName(v.subtab_id)}</span>}
                        {v.brand_id != null && <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-teal-50 text-teal-700">{brands?.find((b) => b.id === v.brand_id)?.name ?? `brand #${v.brand_id}`}</span>}
                        {v.image_path && !v.image_url && <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-50 text-amber-700" title={v.image_path}>📷 has image (path only — not yet resolvable to a viewable URL)</span>}
                      </div>
                      <div className="text-sm text-slate-800 whitespace-pre-wrap">{v.body}</div>
                      {v.image_url && (
                        <div className="mt-2 inline-block"><ZoomImage src={v.image_url} alt="image" className="max-w-[280px] rounded-lg border border-line-soft hover:ring-2 hover:ring-indigo-300 transition cursor-zoom-in" /></div>
                      )}
                    </div>
                  ))}
                </div>
              </Card>
            );
          })}
        </div>
      )}
      </>
      )}
    </div>
  );
}

// ─── KNOWLEDGE BASE HEALTH ───────────────────────────────────
function KnowledgeHealth() {
  type Health = { coveragePct: number; questionsAnswered: number; noAnswerQuestions: number; lowConfidenceAnswers: number; topMissing: Array<{ label: string; count: number }> };
  const [health, setHealth] = useState<Health | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const reload = () => {
    setLoading(true);
    api.kbHealth(30)
      .then((r) => { setHealth(r.health); setLoading(false); })
      .catch(() => { setErr('Could not load knowledge health'); setLoading(false); });
  };
  useEffect(() => { reload(); }, []);

  if (loading) return <div className="text-slate-500 text-sm">Analyzing the last 30 days…</div>;
  if (err || !health) return <Card title="Knowledge Base Health"><div className="text-sm text-red-600">{err || 'No data'}</div></Card>;

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div className="text-sm text-slate-500">Knowledge Performance — last 30 days</div>
        <button onClick={reload} className="text-xs text-indigo-600 hover:text-indigo-500 shrink-0 ml-3">↻ Refresh</button>
      </div>

      <Card title="Knowledge Performance">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 items-center">
          <div className="flex justify-center md:justify-start">
            <Gauge pct={health.coveragePct} label="coverage" />
          </div>
          <StatCard label="Questions answered" value={health.questionsAnswered} accent="#10b981" />
          <StatCard label="No-answer questions" value={health.noAnswerQuestions} accent="#ef4444" />
          <StatCard label="Low-confidence answers" value={health.lowConfidenceAnswers} accent="#f59e0b" />
        </div>
      </Card>

      <Card title="Top missing knowledge">
        {health.topMissing.length === 0 ? (
          <div className="text-sm text-slate-500">No recurring gaps in the last 30 days 🎉</div>
        ) : (
          <div className="space-y-2">
            {health.topMissing.map((m, i) => (
              <div key={i} className="flex items-center justify-between gap-3 text-sm">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-slate-400 w-4 shrink-0">{i + 1}.</span>
                  <span className="text-slate-800 truncate">{m.label}</span>
                </div>
                <span className="text-slate-400 shrink-0">{m.count}</span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

// ─── LEARNING (self-improvement loop) ───────────────────────
export function Learning() {
  const [gaps, setGaps] = useState<Array<{ key: string; question: string; count: number; samples: string[]; intent: string | null }>>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const reload = () => { setLoading(true); api.gaps().then((r) => { setGaps(r.gaps); setLoading(false); }).catch(() => { setErr('Could not load gaps'); setLoading(false); }); };
  useEffect(() => { reload(); }, []);
  const toast = (t: string) => showToast(t); // on-screen popup (lib/toast)
  const fail = (t: string) => showToast(t, 'error');
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="text-sm text-slate-500">Questions from the last 30 days the AI couldn't answer well (handoffs / low-quality replies), grouped by topic. Draft an answer, edit it, then <b>Approve &amp; train</b> — the AI will answer it next time.</div>
        <button onClick={reload} className="text-xs text-indigo-600 hover:text-indigo-500 shrink-0 ml-3">↻ Refresh</button>
      </div>
      {loading ? <div className="text-slate-500 text-sm">Analyzing conversations…</div>
        : gaps.length === 0 ? <Card title="No gaps found 🎉"><div className="text-sm text-slate-500">The AI answered everything it was asked, or there isn't enough traffic yet. Check back after more chats.</div></Card>
        : gaps.map((g) => <GapRow key={g.key} gap={g} onDone={(t) => { toast(t); setGaps((cur) => cur.filter((x) => x.key !== g.key)); }} onFail={fail} />)}
      {msg && <div className="text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 text-sm">{msg}</div>}
      {err && <div className="text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-sm">{err}</div>}
    </div>
  );
}

function GapRow({ gap, onDone, onFail }: { gap: { question: string; count: number; samples: string[]; intent: string | null }; onDone: (t: string) => void; onFail: (t: string) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [heading, setHeading] = useState('');
  const [answer, setAnswer] = useState('');
  const [cat, setCat] = useState('sop');
  const draft = async () => {
    setBusy(true);
    const r: any = await api.draftGap(gap.question, gap.samples).catch(() => ({ ok: false }));
    setBusy(false);
    if (!r?.ok || !r.draft) { onFail('Could not draft an answer'); return; }
    setHeading(r.draft.heading); setAnswer(r.draft.answer); setOpen(true);
  };
  const approve = async () => {
    if (!answer.trim()) { onFail('Answer is empty'); return; }
    setBusy(true);
    const source = (heading || gap.question).slice(0, 40).replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    const r: any = await withKbDuplicateCheck(heading || gap.question, (c) => api.uploadKnowledgeText(cat, source, `# ${heading || gap.question}\n${answer}`, c)).catch(() => ({ ok: false }));
    setBusy(false);
    if (r?.cancelled) return;
    if (r?.ok === false) { onFail(r.reason ?? 'Could not save'); return; }
    onDone(`Trained the AI on “${heading || gap.question}” (${r.ingested} chunk${r.variant ? `, answer variant “${r.variant.label}”` : ''}).`);
  };
  return (
    <Card>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-medium text-slate-800">{gap.question}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">asked ~{gap.count}× {gap.intent ? `· intent: ${gap.intent}` : ''}{gap.samples.length > 1 ? ` · e.g. “${gap.samples[1]}”` : ''}</div>
        </div>
        {!open && <button onClick={draft} disabled={busy} className="px-3 py-1.5 bg-indigo-600 text-white rounded-lg text-xs font-medium hover:bg-indigo-500 disabled:opacity-50 shrink-0">{busy ? 'Drafting…' : 'Draft answer'}</button>}
      </div>
      {open && (
        <div className="mt-3 space-y-2 border-t border-slate-100 pt-3">
          <div className="text-[11px] text-amber-600">Review the draft — fill any [PLACEHOLDERS] with your real values before approving.</div>
          <input value={heading} onChange={(e) => setHeading(e.target.value)} placeholder="Title" className="w-full bg-white border border-slate-300 rounded-lg px-2 py-1.5 text-sm text-slate-900" />
          <textarea value={answer} onChange={(e) => setAnswer(e.target.value)} rows={5} className="w-full bg-white border border-slate-300 rounded-lg px-2 py-1.5 text-sm text-slate-900" />
          <div className="flex items-center gap-2">
            <select value={cat} onChange={(e) => setCat(e.target.value)} className="bg-white border border-slate-300 rounded-lg px-2 py-1.5 text-sm text-slate-700">
              <option value="sop">Save as SOP</option><option value="template">Save as Reply Template</option>
            </select>
            <button onClick={approve} disabled={busy} className="px-4 py-1.5 bg-emerald-600 text-white rounded-lg text-sm font-medium hover:bg-emerald-500 disabled:opacity-50">{busy ? 'Saving…' : 'Approve & train'}</button>
            <button onClick={() => setOpen(false)} className="text-xs text-slate-500 hover:text-slate-700">Cancel</button>
          </div>
        </div>
      )}
    </Card>
  );
}

// Upload completeness (src/ingest/coverage.ts): every meaningful line of the file is checked against the stored chunks.
function coverageNote(c?: { lines: number; recovered: number }): string {
  if (!c || !c.lines) return '';
  return c.recovered
    ? ` ✓ ${c.lines}/${c.lines} baris tersimpan (${c.recovered} baris disimpan apa adanya karena tidak terbaca otomatis).`
    : ` ✓ ${c.lines}/${c.lines} baris tersimpan.`;
}
function KnowledgeCard({ cat, title, help, canEdit, sources, onView, onDone, onFail, onDelete }: {
  cat: string; title: string; help: string; canEdit: boolean;
  sources: Array<{ source: string; companies?: string[]; chunks: number; updatedAt: string }>;
  onView: (src: string) => void;
  onDone: (t: string) => void; onFail: (t: string) => void; onDelete: (src: string) => void;
}) {
  const [source, setSource] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [questionsOf, setQuestionsOf] = useState<string | null>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);
  // JavaFX QA ADM-040: a ready CSV in the columns the FAQ fast path reads
  // (src/retrieval/faq.ts QUESTION_COL / ANSWER_COL / CATEGORY_COL).
  const downloadTemplate = () => downloadCsv('template-knowledge-faq.csv', [
    ['Pertanyaan', 'Jawaban', 'Kategori'],
    ['Bagaimana cara melakukan deposit?', 'Login ke member area, pilih menu Deposit, lalu ikuti langkahnya.', 'Deposit'],
    ['Berapa lama proses withdrawal?', 'Withdrawal diproses pada hari kerja, biasanya 1x24 jam.', 'Withdrawal'],
  ]);

  const saveText = async () => {
    if (!text.trim()) { onFail('Paste some text first.'); return; }
    // A name is required (RRFX UAT TC-KB-004): every paste used to land as
    // "<cat>-pasted", so a second paste silently replaced the first.
    if (!source.trim()) { onFail('Source name is required — give this text a name first.'); return; }
    setBusy(true);
    const r: any = await withKbDuplicateCheck(source.trim(), (c) => api.uploadKnowledgeText(cat, source.trim(), text, c)).catch(() => ({ ok: false, reason: 'network error' }));
    setBusy(false);
    if (r?.cancelled) return; // text kept in the box so it can be edited
    if (r?.ok === false) { onFail(r.reason ?? 'Upload failed'); return; }
    setText(''); setSource('');
    onDone(`${title}: ${r.ingested} chunk(s) added${r.variant ? ` as answer variant “${r.variant.label}”` : ''}${r.skipped ? `, ${r.skipped} skipped (PII)` : ''}.${coverageNote(r.coverage)}`);
  };
  const onFile = async (f: File) => {
    setBusy(true);
    const r: any = await withKbDuplicateCheck(source || f.name, (c) => api.uploadKnowledgeFile(cat, source || f.name, f, c)).catch(() => ({ ok: false, reason: 'network error' }));
    setBusy(false);
    if (fileRef.current) fileRef.current.value = '';
    if (r?.cancelled) return;
    if (r?.ok === false) { onFail(r.reason ?? 'Upload failed'); return; }
    setSource('');
    onDone(`${title}: “${r.source ?? f.name}” → ${r.ingested} chunk(s)${r.skipped ? `, ${r.skipped} skipped (PII)` : ''}.${coverageNote(r.coverage)}`);
  };

  return (
    <Card title={title}>
      <p className="text-[11px] text-slate-500 mb-3">{help}</p>
      <div className="space-y-2">
        <input value={source} onChange={(e) => setSource(e.target.value)} disabled={!canEdit} placeholder="Source name (e.g. deposit-sop)"
          className="w-full bg-white border border-slate-300 rounded-lg px-2 py-1.5 text-sm text-slate-900" />
        <div className="flex items-center gap-2">
          <input ref={fileRef} type="file" accept=".txt,.md,.csv,.xlsx,.docx,.pdf" disabled={!canEdit || busy}
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void onFile(f); }}
            className="text-xs text-slate-600 file:mr-2 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-indigo-600 file:text-white file:text-xs file:font-medium" />
          {busy && <span className="text-xs text-slate-400">Processing…</span>}
        </div>
        <button type="button" onClick={downloadTemplate} className="text-[11px] font-medium text-indigo-600 hover:text-indigo-500">⤓ Download template CSV (Pertanyaan, Jawaban, Kategori)</button>
        <textarea value={text} onChange={(e) => setText(e.target.value)} disabled={!canEdit} placeholder="…or paste text here" rows={4}
          className="w-full bg-white border border-slate-300 rounded-lg px-2 py-1.5 text-sm text-slate-900" />
        {canEdit && <button onClick={saveText} disabled={busy} className="px-4 py-1.5 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-500 disabled:opacity-50">Save pasted text</button>}
      </div>
      {sources.length > 0 && (
        <div className="mt-4 border-t border-slate-100 pt-3 space-y-1.5">
          <div className="text-[11px] uppercase tracking-wide text-slate-400 font-medium">Uploaded</div>
          {sources.map((s) => (
            <div key={s.source} className="flex items-center justify-between gap-2 text-sm">
              <span className="text-slate-700 truncate">{s.source} <span className="text-slate-400">· {s.chunks} chunk(s)</span></span>
              <span className="flex items-center gap-3 shrink-0">
                <button type="button" onClick={() => onView(s.source)} className="text-xs text-indigo-600 hover:text-indigo-500">View</button>
                <button type="button" onClick={() => setQuestionsOf(s.source)} className="text-xs text-indigo-600 hover:text-indigo-500">Pertanyaan</button>
                {canEdit && <button onClick={async () => {
                  // Confirm first (RRFX TC-KB-006 / JavaFX QA-ADM-042): one click removed a whole source, e.g. a production FAQ.csv.
                  if (await confirmDialog({ title: `Delete “${s.source}”?`, message: `All ${s.chunks} chunk(s) from this source are removed and the AI stops using them. This cannot be undone.`, okLabel: 'Delete', tone: 'danger' })) onDelete(s.source);
                }} className="text-xs text-red-500 hover:text-red-600">Delete</button>}
              </span>
            </div>
          ))}
        </div>
      )}
      {questionsOf && <SourceQuestionsModal source={questionsOf} canEdit={canEdit} onClose={() => setQuestionsOf(null)} onChanged={(t) => onDone(t)} />}
    </Card>
  );
}

// JavaFX QA ADM-042: the questions of one uploaded source, one by one, each
// removable on its own (confirm first) instead of deleting the whole sheet.
function SourceQuestionsModal({ source, canEdit, onClose, onChanged }: { source: string; canEdit: boolean; onClose: () => void; onChanged: (t: string) => void }) {
  type Q = { question: string; category: string | null; answer: string; chunks: number; faq: boolean };
  const [rows, setRows] = useState<Q[] | null>(null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const load = () => api.knowledgeQuestions(source).then((r) => r.ok ? setRows(r.questions ?? []) : setErr(r.reason ?? 'Gagal memuat.')).catch(() => setErr('Gagal memuat.'));
  useEffect(() => { void load(); }, [source]);
  const del = async (x: Q) => {
    if (!(await confirmDialog({ title: 'Hapus pertanyaan ini?', message: `“${x.question}” dihapus dari “${source}” — AI berhenti memakai jawabannya. Pertanyaan lain di sumber ini tetap. Tidak bisa dibatalkan.`, okLabel: 'Hapus', tone: 'danger' }))) return;
    const r = await api.deleteKnowledgeQuestion(source, x.question).catch(() => ({ ok: false, reason: 'network error' } as { ok: boolean; reason?: string }));
    if (!r.ok) { showToast(r.reason ?? 'Gagal menghapus.', 'error'); return; }
    onChanged(`Pertanyaan dihapus dari “${source}”.`);
    void load();
  };
  const t = q.trim().toLowerCase();
  const shown = (rows ?? []).filter((x) => !t || x.question.toLowerCase().includes(t) || (x.category ?? '').toLowerCase().includes(t));
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={onClose}>
      <div className="flex max-h-[85dvh] w-full max-w-3xl flex-col rounded-xl bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3">
          <div className="min-w-0"><div className="truncate font-semibold text-slate-900">Pertanyaan — {source}</div><div className="text-xs text-slate-500">{rows ? `${rows.length} pertanyaan` : 'Memuat…'}</div></div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600">✕</button>
        </div>
        <div className="px-5 pt-3"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari pertanyaan / kategori…" className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" /></div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
          {err ? <div className="text-sm text-red-600">{err}</div> : !rows ? <div className="text-sm text-slate-400">Memuat…</div> : !shown.length ? <div className="text-sm text-slate-400">Tidak ada pertanyaan.</div> : (
            <ol className="space-y-1.5">
              {shown.map((x, i) => (
                <li key={x.question} className="rounded-lg border border-slate-100 px-3 py-2">
                  <div className="flex items-start justify-between gap-3">
                    <button type="button" onClick={() => setOpen(open === x.question ? null : x.question)} className="min-w-0 text-left text-sm text-slate-800">
                      <span className="mr-1 text-slate-400">{i + 1}.</span>{x.question}
                      {x.category && <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">{x.category}</span>}
                    </button>
                    {canEdit && <button type="button" onClick={() => void del(x)} className="shrink-0 text-xs text-red-500 hover:text-red-600">Hapus</button>}
                  </div>
                  {open === x.question && <div className="mt-2 whitespace-pre-wrap rounded bg-slate-50 p-2 text-xs text-slate-600">{x.answer}</div>}
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ── Corrections / Training ────────────────────────────────────────────────
// Trainers review what the AI actually auto-sent to customers and, when a reply
// wasn't ideal, turn it into new Knowledge or an AI-Memory rule that flows
// straight back into the bot. This catches replies the AI was CONFIDENTLY wrong
// about — the ones the Learning (gaps) page never sees, because the AI thought
// it had answered fine.
function KnowledgeDetailModal({ source, category, onClose }: { source: string; category: string | null; onClose: () => void }) {
  const [chunks, setChunks] = useState<KnowledgeChunk[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [langTab, setLangTab] = useState<'all' | 'en' | 'tl'>('all');
  const [company, setCompany] = useState('All');
  const [section, setSection] = useState('All');
  const [query, setQuery] = useState('');
  useEffect(() => {
    setLoading(true);
    setErr('');
    api.knowledgeDetail(source)
      .then((r) => { setChunks(r.chunks ?? []); setLoading(false); })
      .catch(() => { setErr('Could not load knowledge details'); setLoading(false); });
  }, [source]);

  const chunkLang = (c: KnowledgeChunk): 'en' | 'tl' => {
    const s = `${c.heading ?? ''}\n${c.text}`;
    return /\b(TAG|Tagalog)\b|\b(po|opo|salamat|maaari|paki|pakibigay|maghintay|kayo|sayo|hindi)\b/i.test(s) ? 'tl' : 'en';
  };
  const sectionOf = (c: KnowledgeChunk): string => {
    const h = c.heading || 'General';
    const m = h.match(/^(.+?)\s+-\s+(?:English|Tagalog|ENG|TAG)\s+-\s+/i);
    return (m?.[1] ?? h.split(' - ')[0] ?? 'General').trim();
  };
  const counts = {
    all: chunks.length,
    en: chunks.filter((c) => chunkLang(c) === 'en').length,
    tl: chunks.filter((c) => chunkLang(c) === 'tl').length,
  };
  const companies = ['All', ...Array.from(new Set(chunks.map((c) => c.company).filter(Boolean) as string[])).sort((a, b) => a.localeCompare(b))];
  const sections = ['All', ...Array.from(new Set(chunks
    .filter((c) => langTab === 'all' || chunkLang(c) === langTab)
    .filter((c) => company === 'All' || c.company === company)
    .map(sectionOf))).sort((a, b) => a.localeCompare(b))];
  const visible = chunks.filter((c) => {
    if (langTab !== 'all' && chunkLang(c) !== langTab) return false;
    if (company !== 'All' && c.company !== company) return false;
    if (section !== 'All' && sectionOf(c) !== section) return false;
    const q = query.trim().toLowerCase();
    if (q && !`${c.heading ?? ''}\n${c.text}`.toLowerCase().includes(q)) return false;
    return true;
  });
  useEffect(() => { setSection('All'); }, [langTab, company, source]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4">
      <div className="w-full max-w-4xl max-h-[86vh] bg-white rounded-xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden">
        <div className="shrink-0 px-5 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="text-[11px] uppercase tracking-wide text-slate-400 font-semibold">{category ?? 'knowledge'} source</div>
            <div className="text-lg font-semibold text-slate-900 truncate">{source}</div>
            <div className="text-xs text-slate-500 mt-0.5">{loading ? 'Loading...' : `${visible.length} shown / ${chunks.length} stored chunk(s)`}</div>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-700 text-xl leading-none">x</button>
        </div>
        {!loading && !err && chunks.length > 0 && (
          <div className="shrink-0 px-5 py-3 border-b border-slate-100 bg-white space-y-3">
            <div className="flex items-center gap-2 flex-wrap">
              {([
                ['all', 'All', counts.all],
                ['en', 'English', counts.en],
                ['tl', 'Tagalog', counts.tl],
              ] as const).map(([id, label, count]) => (
                <button key={id} type="button" onClick={() => setLangTab(id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${langTab === id ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-300'}`}>
                  {label} <span className={langTab === id ? 'text-indigo-100' : 'text-slate-400'}>{count}</span>
                </button>
              ))}
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search chunks..."
                className="ml-auto min-w-[220px] flex-1 max-w-sm bg-slate-50 border border-slate-300 rounded-lg px-3 py-1.5 text-xs text-slate-900" />
            </div>
            {companies.length > 1 && (
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {companies.map((name) => (
                  <button key={name} type="button" onClick={() => setCompany(name)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap border transition ${company === name ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-indigo-50 text-indigo-700 border-indigo-100 hover:border-indigo-300'}`}>
                    {name}
                  </button>
                ))}
              </div>
            )}
            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              {sections.map((s) => (
                <button key={s} type="button" onClick={() => setSection(s)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap border transition ${section === s ? 'bg-slate-900 text-white border-slate-900' : 'bg-slate-50 text-slate-600 border-slate-200 hover:border-slate-400'}`}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="flex-1 overflow-y-auto p-5 bg-slate-50">
          {loading && <div className="text-sm text-slate-500">Loading knowledge...</div>}
          {err && <div className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{err}</div>}
          {!loading && !err && chunks.length === 0 && <div className="text-sm text-slate-500">No chunks found for this source.</div>}
          {!loading && !err && chunks.length > 0 && visible.length === 0 && <div className="text-sm text-slate-500">No chunks match these filters.</div>}
          {!loading && !err && chunks.length > 0 && (
            <div className="space-y-3">
              {visible.map((c, i) => (
                <div key={c.id} className="bg-white border border-slate-200 rounded-lg p-4">
                  <div className="flex items-start justify-between gap-3 mb-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 truncate">{c.heading || `Chunk ${i + 1}`}</div>
                      <div className="text-[11px] text-slate-400">#{c.id} - {chunkLang(c) === 'tl' ? 'Tagalog' : 'English'} - {c.company ?? 'All companies'} - {sectionOf(c)} - {c.category ?? category ?? 'knowledge'} - {new Date(c.createdAt).toLocaleString()}</div>
                    </div>
                    <span className="text-[11px] text-slate-400 shrink-0">{i + 1} / {visible.length}</span>
                  </div>
                  <div className="text-sm text-slate-700 whitespace-pre-wrap leading-relaxed">{c.text}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function Corrections() {
  const [days, setDays] = useState(7);
  const [onlyLow, setOnlyLow] = useState(false);
  const [cands, setCands] = useState<CorrectionCandidate[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const [history, setHistory] = useState<Array<{ kind: string; heading: string | null; correction: string | null; by: string | null; at: string }>>([]);
  const reload = () => {
    setLoading(true);
    api.correctionCandidates(days, onlyLow).then((r) => { setCands(r.candidates ?? []); setLoading(false); }).catch(() => { setErr('Could not load replies'); setLoading(false); });
    api.corrections().then((r) => setHistory(r.corrections ?? [])).catch(() => {});
  };
  useEffect(() => { reload(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [days, onlyLow]);
  const toast = (t: string) => showToast(t); // on-screen popup (lib/toast)
  const fail = (t: string) => showToast(t, 'error');
  const done = (t: string, botEventId: string) => { toast(t); setCands((cur) => cur.filter((x) => x.botEventId !== botEventId)); api.corrections().then((r) => setHistory(r.corrections ?? [])).catch(() => {}); };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="text-sm text-slate-500 max-w-2xl">
          Real replies the AI <b>auto-sent</b> to customers. Skim them: if one is fine, hit <b>Looks good</b> to clear it. If one wasn&apos;t ideal, hit <b>Not ideal → fix</b> and either save the correct answer as <b>Knowledge</b> or add a short <b>house rule</b> — the AI uses it on the very next chat.
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <div className="inline-flex rounded-xl bg-slate-100 p-1 gap-1">
            {[[1, '24h'], [7, '7d'], [30, '30d']].map(([v, l]) => (
              <button key={v} onClick={() => setDays(v as number)} className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${days === v ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>{l}</button>
            ))}
          </div>
          <button onClick={() => setOnlyLow((v) => !v)} title="Show only replies customers rated poorly or the AI judged weak"
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${onlyLow ? 'bg-amber-50 text-amber-700 border-amber-200' : 'bg-white text-slate-500 border-slate-200 hover:text-slate-700'}`}>
            {onlyLow ? '★ Low-rated only' : 'All replies'}
          </button>
          <button onClick={reload} className="text-xs text-indigo-600 hover:text-indigo-500">↻ Refresh</button>
        </div>
      </div>

      {loading ? <div className="text-slate-500 text-sm">Loading recent replies…</div>
        : cands.length === 0 ? <Card title="Nothing to review 🎉"><div className="text-sm text-slate-500">No un-reviewed AI auto-replies in this window{onlyLow ? ' (low-rated filter is on — try “All replies”)' : ''}. Widen the range or check back after more chats.</div></Card>
        : cands.map((c) => <CandidateRow key={c.botEventId} cand={c} onDone={done} onFail={fail} />)}

      {msg && <div className="text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 text-sm">{msg}</div>}
      {err && <div className="text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-sm">{err}</div>}

      {history.length > 0 && (
        <Card title="What we've taught it" icon="🎓" tint="#8b5cf6">
          <div className="space-y-2">
            {history.map((h, i) => (
              <div key={i} className="flex items-start justify-between gap-3 text-sm border-b border-slate-100 last:border-0 pb-2 last:pb-0">
                <div className="min-w-0">
                  <span className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-bold mr-1.5 ${h.kind === 'knowledge' ? 'bg-indigo-50 text-indigo-700' : 'bg-violet-50 text-violet-700'}`}>{h.kind === 'knowledge' ? 'KNOWLEDGE' : 'RULE'}</span>
                  <span className="text-slate-700">{h.heading || h.correction}</span>
                  {h.heading && h.correction && <div className="text-[11px] text-slate-400 truncate mt-0.5">{h.correction}</div>}
                </div>
                <span className="text-[11px] text-slate-400 shrink-0">{h.by ?? '—'} · {h.at}</span>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}

function cxBadge(cx: number | null): { label: string; cls: string } {
  if (cx == null) return { label: 'unrated', cls: 'bg-slate-100 text-slate-500' };
  if (cx <= 2) return { label: `CX ${cx}★ low`, cls: 'bg-red-50 text-red-600' };
  if (cx <= 3) return { label: `CX ${cx}★`, cls: 'bg-amber-50 text-amber-700' };
  return { label: `CX ${cx}★`, cls: 'bg-emerald-50 text-emerald-700' };
}

function CandidateRow({ cand, onDone, onFail }: { cand: CorrectionCandidate; onDone: (t: string, botEventId: string) => void; onFail: (t: string) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<'knowledge' | 'memory'>('knowledge');
  const [heading, setHeading] = useState('');
  const [correction, setCorrection] = useState('');
  const badge = cxBadge(cand.cxScore);

  const dismiss = async () => {
    setBusy(true);
    const r: any = await api.applyCorrection({ kind: 'dismiss', botEventId: cand.botEventId, conversationId: cand.conversationId, customerText: cand.customerText ?? undefined, aiReply: cand.aiReply }).catch(() => ({ ok: false }));
    setBusy(false);
    if (r?.ok === false) { onFail(r.reason ?? 'Could not save'); return; }
    onDone('Marked good — cleared from the list.', cand.botEventId);
  };
  const apply = async () => {
    if (!correction.trim()) { onFail(kind === 'knowledge' ? 'Type the correct answer first.' : 'Type the rule first.'); return; }
    setBusy(true);
    const r: any = await api.applyCorrection({
      kind, botEventId: cand.botEventId, conversationId: cand.conversationId,
      customerText: cand.customerText ?? undefined, aiReply: cand.aiReply,
      heading: kind === 'knowledge' ? (heading || cand.customerText || undefined) : undefined,
      correction,
    }).catch(() => ({ ok: false }));
    setBusy(false);
    if (r?.ok === false) { onFail(r.reason ?? 'Could not save'); return; }
    onDone(kind === 'knowledge' ? 'Saved as Knowledge — the AI will use it next time.' : 'Added as a house rule — the AI now always follows it.', cand.botEventId);
  };

  return (
    <Card>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          {cand.customerText && <div className="text-[11px] text-slate-400 mb-1">Customer asked:</div>}
          {cand.customerText && <div className="text-sm text-slate-700 mb-2 bg-slate-50 rounded-lg px-3 py-2">{cand.customerText}</div>}
          <div className="text-[11px] text-slate-400 mb-1">AI replied:</div>
          <div className="text-sm text-slate-800 bg-indigo-50/40 rounded-lg px-3 py-2 whitespace-pre-wrap">{cand.aiReply}</div>
          <div className="text-[11px] text-slate-400 mt-1.5 flex items-center gap-2">
            <span className={`px-1.5 py-0.5 rounded font-semibold ${badge.cls}`}>{badge.label}</span>
            <span>#{cand.conversationId} · {cand.createdAt}</span>
          </div>
        </div>
        {!open && (
          <div className="flex flex-col gap-1.5 shrink-0">
            <button onClick={dismiss} disabled={busy} className="px-3 py-1.5 bg-emerald-600 text-white rounded-lg text-xs font-medium hover:bg-emerald-500 disabled:opacity-50">Looks good</button>
            <button onClick={() => setOpen(true)} disabled={busy} className="px-3 py-1.5 bg-white border border-amber-300 text-amber-700 rounded-lg text-xs font-medium hover:bg-amber-50 disabled:opacity-50">Not ideal → fix</button>
          </div>
        )}
      </div>
      {open && (
        <div className="mt-3 space-y-2 border-t border-slate-100 pt-3">
          <div className="inline-flex rounded-xl bg-slate-100 p-1 gap-1">
            <button onClick={() => setKind('knowledge')} className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${kind === 'knowledge' ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>Correct answer (Knowledge)</button>
            <button onClick={() => setKind('memory')} className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${kind === 'memory' ? 'bg-white text-violet-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>House rule (AI Memory)</button>
          </div>
          {kind === 'knowledge' ? (
            <>
              <div className="text-[11px] text-slate-500">Save the answer the AI <i>should</i> have given. It becomes searchable Knowledge tied to this question.</div>
              <input value={heading} onChange={(e) => setHeading(e.target.value)} placeholder={cand.customerText ? `Title (default: “${cand.customerText.slice(0, 40)}”)` : 'Title'} className="w-full bg-white border border-slate-300 rounded-lg px-2 py-1.5 text-sm text-slate-900" />
              <textarea value={correction} onChange={(e) => setCorrection(e.target.value)} rows={5} placeholder="The correct, complete answer the AI should give for this kind of question…" className="w-full bg-white border border-slate-300 rounded-lg px-2 py-1.5 text-sm text-slate-900" />
            </>
          ) : (
            <>
              <div className="text-[11px] text-slate-500">Add a short always-on rule (e.g. “Never promise a specific payout time — say 1–3 business days.”). The AI follows it on every chat.</div>
              <textarea value={correction} onChange={(e) => setCorrection(e.target.value)} rows={3} placeholder="One clear rule the AI should always follow…" className="w-full bg-white border border-slate-300 rounded-lg px-2 py-1.5 text-sm text-slate-900" />
            </>
          )}
          <div className="flex items-center gap-2">
            <button onClick={apply} disabled={busy} className="px-4 py-1.5 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-500 disabled:opacity-50">{busy ? 'Saving…' : kind === 'knowledge' ? 'Save & train' : 'Add rule'}</button>
            <button onClick={() => setOpen(false)} disabled={busy} className="text-xs text-slate-500 hover:text-slate-700">Cancel</button>
          </div>
        </div>
      )}
    </Card>
  );
}

// ─── TEST CONSOLE ────────────────────────────────────────────────────────────
// Slide-out drawer that dry-runs the REAL reply pipeline (via /simulate) so the
// owner can probe the bot right after training / tweaking settings. Sends nothing
// to any customer. Renders its own floating toggle so the page mounts it once.
// Same set the sandbox chatbot-plugin.js widget offers, so testing here and
// there feels consistent.
const TEST_CONSOLE_EMOJIS = ['😀', '😂', '😍', '😘', '🙏', '👍', '👎', '😢', '😡', '🎉', '❤️', '🔥', '💰', '🎰', '🍀', '😎', '🤔', '😅', '🙌', '👏', '💯', '😴', '🥳', '😇'];

// Tab-scoped test-session id (mirrors the public chatbot-plugin.js widget) so
// two tabs of "Test the AI" — or this panel + the public widget — each get
// their own sandbox conversation instead of sharing one.
function getSandboxSessionId(): string {
  const genId = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));
  try {
    let id = sessionStorage.getItem('aics_sandbox_session_id');
    if (!id) { id = genId(); sessionStorage.setItem('aics_sandbox_session_id', id); }
    return id;
  } catch {
    return genId();
  }
}

type TestTurn =
  | { kind: 'test'; id: number; q: string; at: string; rAt?: string; r?: SimulateResult; err?: string }
  | { kind: 'agent'; id: number; text: string; whenIso: string };

export function TestConsole() {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const lang = 'auto' as const;
  const [busy, setBusy] = useState(false);
  const [turns, setTurns] = useState<TestTurn[]>([]);
  const [showEmoji, setShowEmoji] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const emojiWrapRef = useRef<HTMLDivElement>(null);
  const nextIdRef = useRef(0);
  const sandboxConvIdRef = useRef<number | null>(null);
  const lastAgentIsoRef = useRef('');
  const sessionIdRef = useRef<string | null>(null);
  if (sessionIdRef.current == null) sessionIdRef.current = getSandboxSessionId();
  useEffect(() => { scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' }); }, [turns, busy]);
  useEffect(() => {
    if (!showEmoji) return;
    const onClick = (e: MouseEvent) => { if (emojiWrapRef.current && !emojiWrapRef.current.contains(e.target as Node)) setShowEmoji(false); };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, [showEmoji]);
  // If this sandbox chat got handed off, a human can pick it up from
  // Conversations / the handoff dock — poll for their reply so it shows up
  // right here too, instead of only being visible on another tab.
  useEffect(() => {
    const poll = () => {
      const convId = sandboxConvIdRef.current;
      if (convId == null) return;
      api.conversation(convId).then((r) => {
        const fresh = (r.conversation?.messages ?? []).filter((m: any) => m.role === 'agent' && m.whenIso > lastAgentIsoRef.current);
        if (!fresh.length) return;
        fresh.sort((a: any, b: any) => (a.whenIso < b.whenIso ? -1 : 1));
        lastAgentIsoRef.current = fresh[fresh.length - 1].whenIso;
        setTurns((t) => [...t, ...fresh.map((m: any) => ({ kind: 'agent' as const, id: (nextIdRef.current += 1), text: m.text, whenIso: m.whenIso }))]);
      }).catch(() => {});
    };
    const t = setInterval(poll, 6000);
    return () => clearInterval(t);
  }, []);
  const insertEmoji = (emoji: string) => {
    const ta = textareaRef.current;
    if (ta && document.activeElement === ta) {
      const start = ta.selectionStart ?? text.length;
      const end = ta.selectionEnd ?? text.length;
      setText(text.slice(0, start) + emoji + text.slice(end));
      requestAnimationFrame(() => { ta.focus(); ta.selectionStart = ta.selectionEnd = start + emoji.length; });
    } else {
      setText((t) => t + emoji);
      ta?.focus();
    }
    setShowEmoji(false);
  };

  const run = async (override?: string) => {
    const q = (override ?? text).trim();
    if (!q || busy) return;
    const id = (nextIdRef.current += 1);
    setText('');
    setTurns((t) => [...t, { kind: 'test', id, q, at: new Date().toISOString() }]);
    setBusy(true);
    const res: any = await api.simulate(q, lang, sessionIdRef.current!).catch(() => ({ ok: false, reason: 'request failed' }));
    setBusy(false);
    if (res?.ok && res.result?.conversationId != null && sandboxConvIdRef.current == null) {
      // First time we learn the sandbox conversation's id — start the clock
      // for "new" agent replies from now, so a past tester's leftover reply
      // doesn't suddenly appear as if it just arrived.
      sandboxConvIdRef.current = res.result.conversationId;
      lastAgentIsoRef.current = new Date().toISOString();
    }
    setTurns((t) => t.map((turn) => {
      if (turn.kind !== 'test' || turn.id !== id) return turn;
      const rAt = new Date().toISOString();
      return res?.ok && res.result ? { ...turn, rAt, r: res.result as SimulateResult } : { ...turn, rAt, err: res?.reason ?? 'failed' };
    }));
  };

  return (
    <>
      {/* On a phone it sits higher and icon-only, so it never covers a chat's
          send button (UAT QA-CLI-030). */}
      <button onClick={() => setOpen((o) => !o)} title="Tes AI" aria-label="Tes AI"
        className="fixed bottom-28 right-3 md:bottom-5 md:right-5 z-40 flex items-center gap-2 p-3 md:px-4 md:py-3 rounded-full md:rounded-xl bg-indigo-600 text-white text-sm font-semibold shadow-soft hover:-translate-y-0.5 transition opacity-90 md:opacity-100">
        <span className="md:hidden text-xs font-semibold">AI</span><span className="hidden md:inline">Tes AI</span>
      </button>
      <div className={`fixed inset-y-0 right-0 z-50 w-full max-w-[440px] bg-white border-l border-line shadow-2xl flex flex-col transition-transform duration-200 ${open ? 'translate-x-0' : 'translate-x-full'}`}>
        <div className="h-16 shrink-0 px-5 flex items-center justify-between border-b border-line bg-white">
          <div>
            <div className="text-sm font-semibold text-slate-900">Tes AI</div>
            <div className="text-[11px] text-slate-500">Uji coba · tidak ada pesan yang dikirim ke customer</div>
          </div>
          <div className="flex items-center gap-3">
            {turns.length > 0 && <button onClick={() => { setTurns([]); lastAgentIsoRef.current = new Date().toISOString(); void api.clearSandbox(sessionIdRef.current!); }} className="text-[11px] text-slate-400 hover:text-slate-700">Hapus</button>}
            <button onClick={() => setOpen(false)} className="text-slate-400 hover:text-slate-700 text-xl leading-none">×</button>
          </div>
        </div>
        <div ref={scroller} className="flex-1 overflow-y-auto p-4 space-y-4 bg-slate-50">
          {turns.length === 0 && (
            <div className="text-center text-slate-400 text-sm mt-10 px-6 leading-relaxed">
              Tanyakan seperti customer bertanya — misalnya <span className="text-slate-600 font-medium">“bagaimana cara buka akun?”</span> — lalu lihat balasan persisnya, apakah terkirim otomatis atau diteruskan ke agen, dan screenshot apa yang dilampirkan. AI membalas dalam bahasa yang dipakai customer (Indonesia → Indonesia, English → English).
            </div>
          )}
          {turns.map((t, i) => t.kind === 'agent' ? (
            <div key={t.id} className="space-y-1">
              <div className="text-[10px] text-violet-500 font-semibold px-1">👤 Diambil alih agen · <span className="font-normal text-violet-400">{fmtMsgTime(t.whenIso)}</span></div>
              <div className="max-w-[85%] bg-violet-50 border border-violet-200 text-violet-900 rounded-xl rounded-bl-sm px-3.5 py-2 text-sm shadow-sm whitespace-pre-wrap">{t.text}</div>
            </div>
          ) : (
            <div key={t.id} className="space-y-2">
              <div className="flex flex-col items-end gap-0.5"><div className="max-w-[85%] bg-indigo-600 text-white rounded-xl rounded-br-sm px-3.5 py-2 text-sm shadow-sm whitespace-pre-wrap">{t.q}</div><div className="text-[10px] text-slate-400 px-1">{fmtMsgTime(t.at)}</div></div>
              {t.err && <div className="text-red-600 text-xs bg-red-50 border border-red-200 rounded-lg px-3 py-2">⚠ {t.err}</div>}
              {t.r && <ResultBubble r={t.r} />}
              {t.rAt && <div className="text-[10px] text-slate-400 px-1 -mt-1">AI · {fmtMsgTime(t.rAt)}</div>}
              {/* The "No, close chat" / "Yes, Live Agent" shortcut renders as
                  its own card bubble (question + buttons inside), the way
                  LiveChat shows a cards rich_message. Only the LATEST turn's
                  card stays tappable. */}
              {t.r?.humanShortcut && (
                <div className="max-w-[92%] bg-white border border-slate-200 rounded-xl rounded-bl-sm px-3.5 py-3 text-sm text-slate-800 shadow-sm">
                  {t.r.humanShortcutTitle && <div className="whitespace-pre-wrap">{t.r.humanShortcutTitle}</div>}
                  <div className="flex flex-wrap gap-2 mt-2.5">
                    {[t.r.humanShortcutClose, t.r.humanShortcut].filter((l): l is string => !!l).map((label) => (
                      <button key={label} type="button" disabled={i !== turns.length - 1 || busy} onClick={() => void run(label)}
                        className="bg-slate-200 text-slate-700 rounded-full px-4 py-1.5 text-[13px] font-bold hover:bg-slate-300 disabled:opacity-50 disabled:cursor-not-allowed">
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {/* Only the LATEST turn's quick replies stay tappable — a stale
                  Yes/No from an earlier turn no longer reflects pending state. */}
              {!!t.r?.quickReplies?.length && i === turns.length - 1 && !busy && (
                <div className="flex flex-wrap gap-1.5">
                  {t.r?.quickReplies?.map((label) => (
                    <button key={label} type="button" onClick={() => void run(label)}
                      className="border border-indigo-200 bg-indigo-50 text-indigo-700 rounded-full px-3 py-1 text-xs font-semibold hover:bg-indigo-100">
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
          {busy && <div className="flex items-center gap-2 text-slate-400 text-xs"><span className="w-2 h-2 rounded-full bg-indigo-400 animate-pulse" /> AI sedang menjawab…</div>}
        </div>
        <div className="shrink-0 border-t border-line p-3 bg-white">
          <div className="flex items-center gap-2 mb-2">
            {/* The old Auto / English / Taglish buttons never changed the reply (the
                pipeline decides from the message). Owner 2026-11-23: Indonesian UI;
                the reply follows the customer's language. */}
            <span className="text-[11px] text-slate-400">Bahasa balasan</span>
            <span className="text-[11px] px-2 py-0.5 rounded-full border bg-indigo-600 text-white border-indigo-600">Otomatis — ikut bahasa customer</span>
          </div>
          <div className="flex items-end gap-2">
            <div className="relative shrink-0" ref={emojiWrapRef}>
              <button type="button" onClick={() => setShowEmoji((v) => !v)} title="Choose an emoji" aria-label="Choose an emoji"
                className="w-9 h-9 rounded-xl border border-slate-300 bg-white text-lg text-slate-500 hover:bg-slate-50">☺</button>
              {showEmoji && (
                <div className="absolute bottom-full left-0 mb-2 w-56 grid grid-cols-6 gap-1 bg-white border border-slate-200 rounded-xl shadow-lg p-2 z-10">
                  {TEST_CONSOLE_EMOJIS.map((e) => (
                    <button key={e} type="button" onClick={() => insertEmoji(e)} className="text-lg p-1 rounded-md hover:bg-slate-100">{e}</button>
                  ))}
                </div>
              )}
            </div>
            <textarea ref={textareaRef} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void run(); } }}
              rows={2} placeholder="Ketik pertanyaan customer…" className="flex-1 resize-none bg-white border border-slate-300 rounded-xl px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-200" />
            <button onClick={() => void run()} disabled={busy || !text.trim()} className="shrink-0 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white rounded-xl px-4 py-2.5 text-sm font-semibold">Kirim</button>
          </div>
        </div>
      </div>
    </>
  );
}

function ResultBubble({ r }: { r: SimulateResult }) {
  const auto = r.action === 'auto_send';
  return (
    <div className="max-w-[92%] space-y-2">
      <div className="flex items-center gap-2 flex-wrap">
        {auto
          ? <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700">✓ Terkirim otomatis ke customer</span>
          : <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-700">→ Diteruskan ke agen{r.reason ? ` · ${humanReason(r.reason)}` : ''}</span>}
        {r.risk && <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-red-100 text-red-700">⚠ risk: {r.risk.category}</span>}
      </div>
      <div className="bg-white border border-slate-200 rounded-xl rounded-bl-sm px-3.5 py-2.5 text-sm text-slate-800 shadow-sm whitespace-pre-wrap">{r.reply || <span className="text-slate-400 italic">(tidak ada balasan)</span>}</div>
      {r.screenshots && r.screenshots.length > 0 && (
        <div>
          <div className="text-[11px] text-slate-500 mb-1">📷 {r.screenshots.length} screenshot{r.screenshots.length > 1 ? 's' : ''} the customer receives (tap to enlarge){r.screenshots[0].caption ? ` · ${r.screenshots[0].caption}` : ''}</div>
          <div className="flex flex-col gap-2">
            {r.screenshots.map((s, i) => (
              <ZoomImage key={i} src={s.dataUri} alt={s.caption ?? 'screenshot'} className="w-[230px] max-w-full h-auto rounded-lg border border-slate-200 hover:ring-2 hover:ring-indigo-300 transition cursor-zoom-in" />
            ))}
          </div>
        </div>
      )}
      <div className="text-[10px] text-slate-400 flex items-center gap-1.5 flex-wrap">
        <span>{r.action}</span><span>·</span><span>intent: {r.intent}</span><span>·</span><span>{TEST_LANG_LABEL[r.lang] ?? r.lang}</span><span>·</span><span>{r.confidence == null ? 'tidak dinilai (balasan baku)' : `keyakinan ${(r.confidence * 100).toFixed(0)}%`}</span><span>·</span><span>{r.grounded ? 'berdasar knowledge' : 'tanpa knowledge'}</span><span>-</span><span>{r.source}</span>
        {r.hits[0]?.heading ? <><span>·</span><span>matched: {r.hits[0].heading}</span></> : null}
      </div>
    </div>
  );
}

const TEST_LANG_LABEL: Record<string, string> = { id: 'Bahasa Indonesia', en: 'English', tl: 'Tagalog', ms: 'Bahasa Melayu', th: 'Thai', es: 'Español', bn: 'Bangla', ur: 'Urdu' };
function humanReason(reason: string): string {
  if (reason.startsWith('risk:')) return 'risiko: ' + reason.slice(5);
  const map: Record<string, string> = {
    'needs-account-data': 'perlu data akun',
    'low-retrieval': 'tidak ada knowledge yang cocok',
    'intent-not-allowlisted': 'topik tidak dijawab otomatis',
    'low-confidence': 'keyakinan rendah',
    'pipeline-error': 'error sistem',
    'ramp-held': 'auto-send belum aktif',
  };
  return map[reason] ?? reason;
}

// A LINE chat ↔ its chat.line.biz chat (owner 2026-11-13): once linked, AI and
// agent text replies to this member go out free through chat.line.biz.
function LineOaLinkField({ convId, canEdit }: { convId: number; canEdit: boolean }) {
  const [link, setLink] = useState<OaChatLink | null>(null);
  const [val, setVal] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.lineOaLink(convId).then((r) => setLink(r.link)).catch(() => {}); }, [convId]);
  if (!link?.available) return null;
  const save = async (v: string | null) => {
    setBusy(true);
    const r = await api.saveLineOaLink(convId, v).catch(() => ({ ok: false, reason: 'Network error' } as { ok: boolean; reason?: string; link?: OaChatLink }));
    setBusy(false);
    if (r.ok && r.link) { setLink(r.link); setVal(''); showToast(v ? 'Linked — replies to this member now go through chat.line.biz.' : 'Unlinked.'); }
    else showToast(r.reason ?? 'Could not save the link.', 'error');
  };
  return (
    <div className="mt-1 rounded-md border border-green-200 bg-green-50/50 p-2 space-y-1">
      <div className="text-[11px] text-slate-500">chat.line.biz {link.enabled ? '' : '(not active in Team > LINE)'}</div>
      {link.oaChatId
        ? <div className="flex items-center gap-2 text-[11px]">
            <a className="text-indigo-600 underline truncate" href={`https://chat.line.biz/${link.botId}/chat/${link.oaChatId}`} target="_blank" rel="noreferrer">Linked ✓ open in chat.line.biz</a>
            {canEdit && <button type="button" disabled={busy} onClick={() => void save(null)} className="text-slate-400 hover:text-rose-600">unlink</button>}
          </div>
        : canEdit && <div className="flex gap-1">
            <input value={val} onChange={(e) => setVal(e.target.value)} placeholder="Paste this member's chat.line.biz chat link" className="flex-1 min-w-0 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px]" />
            <button type="button" disabled={busy || !val.trim()} onClick={() => void save(val.trim())} className="rounded bg-indigo-600 px-2 py-0.5 text-[11px] text-white disabled:opacity-50">Link</button>
          </div>}
    </div>
  );
}

'use client';
// Ticket Number (owner request 2026-10-07): every ticket the AI raised in the
// ticketing system, linked to its chat, with live status for follow-up.
import React, { useEffect, useRef, useState } from 'react';
import { api, type TicketAttachment, type TicketCommentT, type TicketFull, type TicketForm } from '../lib/api';
import { showToast } from '../lib/toast';
import { Card } from './charts';
import { ConversationModal, ImageLightbox } from './views';
import { downloadCsv } from './agent-reports';
import { BrandBadge } from './brand-badge';
import { reportToday, getReportTz } from '../lib/report-tz';
import { ChatSupportTickets } from './support-tickets';
import type { SupportTicketMeta } from '../lib/api';

// Status values of the ticketing system's Status field (its API docs).
export const TICKET_STATUS: Record<string, { label: string; cls: string }> = {
  OPEN: { label: 'Open', cls: 'bg-sky-50 text-sky-700' },
  IN_PROGRESS: { label: 'PYM PROCESSING', cls: 'bg-amber-50 text-amber-700' },
  COMP_PROCESSING: { label: 'COMP PROCESSING', cls: 'bg-amber-50 text-amber-700' },
  CS_TO_FOLLOW_UP: { label: 'CS TO FOLLOW UP', cls: 'bg-red-50 text-red-700' },
  PYM_TO_FOLLOW_UP: { label: 'PYM TO FOLLOW UP', cls: 'bg-orange-50 text-orange-700' },
  SOLVED: { label: 'CS TEAM SOLVED', cls: 'bg-emerald-50 text-emerald-700' },
  PYM_SOLVED: { label: 'PYM TEAM SOLVED', cls: 'bg-emerald-50 text-emerald-700' },
  COMP_TEAM_SOLVED: { label: 'COMP TEAM SOLVED', cls: 'bg-emerald-50 text-emerald-700' },
  ONSITE_TEAM_DONE: { label: 'QA TEAM DONE', cls: 'bg-emerald-50 text-emerald-700' },
  UNSOLVED_TICKET: { label: 'UNSOLVED', cls: 'bg-red-50 text-red-700' },
  X_VOID_TICKET: { label: 'VOID', cls: 'bg-slate-100 text-slate-500' },
  CLOSED: { label: 'Closed', cls: 'bg-slate-100 text-slate-600' },
  under_monitoring: { label: 'Under monitoring', cls: 'bg-violet-50 text-violet-700' },
};
export const ticketStatusMeta = (s: string | null | undefined) => (s ? TICKET_STATUS[s] ?? { label: s, cls: 'bg-slate-100 text-slate-600' } : { label: '—', cls: 'bg-slate-100 text-slate-400' });
const SOLVED = new Set(['SOLVED', 'PYM_SOLVED', 'COMP_TEAM_SOLVED', 'ONSITE_TEAM_DONE', 'CLOSED', 'X_VOID_TICKET']);
const manilaToday = () => reportToday();
const shift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
// Missing WD hold outcome (wd_tickets.mwd_state, withdrawal-flow.md §5.7).
const MWD_STATE: Record<string, { label: string; cls: string; tip: string }> = {
  waiting: { label: '⏳ Holding for receipt', cls: 'text-amber-700', tip: 'Member asked to hold 5 minutes while Payment attaches the receipt' },
  sent: { label: '✓ Receipt sent to member', cls: 'text-emerald-700', tip: 'Receipt amount matched — the AI sent it with the "successfully released" message' },
  mismatch: { label: '⚠ Receipt needs checking', cls: 'text-red-700', tip: 'Receipt unreadable or a different amount — a teammate took the chat' },
  timeout: { label: '⌛ No receipt in 5 min', cls: 'text-orange-700', tip: 'A teammate took the chat' },
  human: { label: '👤 Teammate has the chat', cls: 'text-slate-600', tip: 'A teammate took the chat during the hold — nothing sent by the AI' },
  closed: { label: 'Chat ended during hold', cls: 'text-slate-500', tip: '' },
};
// Ticket closed → member notice (wd_tickets.close_notify, ticketing-integration.md §6c).
const CLOSE_NOTIFY: Record<string, { label: string; cls: string; tip: string }> = {
  sent: { label: '📣 Member told it is closed', cls: 'text-emerald-700', tip: 'The AI told the member the ticket is resolved and closed' },
  pending_return: { label: '⏳ Will tell member on return', cls: 'text-amber-700', tip: 'Their chat had ended — the AI tells them the next time they chat (up to 14 days)' },
  alerted: { label: '⚠ Closed unresolved — not told', cls: 'text-red-700', tip: 'VOID / UNSOLVED: ops alerted, the AI did not message the member' },
  expired: { label: 'Member did not come back', cls: 'text-slate-500', tip: 'Closed, but the member had no chat within 14 days' },
};
const TEST_STATUS_OPTIONS = ['OPEN', 'IN_PROGRESS', 'SOLVED', 'PYM_SOLVED', 'CLOSED', 'UNSOLVED_TICKET', 'X_VOID_TICKET'];
const QUERY_TYPE: Record<string, string> = { wd_delay: 'WD DELAY', missing_wd: 'MISSING WD', dp_not_credited: 'DP NOT CREDITED' };
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');

export function TicketsPage({ canEdit }: { canEdit: boolean }) {
  const [from, setFrom] = useState(shift(manilaToday(), -6));
  const [to, setTo] = useState(manilaToday());
  const [query, setQuery] = useState('');
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<Awaited<ReturnType<typeof api.aiTickets>>['tickets'] | null>(null);
  const [err, setErr] = useState('');
  const [filter, setFilter] = useState<'all' | 'open' | 'solved'>('all');
  const [openConv, setOpenConv] = useState<number | null>(null);
  const [openTicket, setOpenTicket] = useState<string | null>(null);
  useEffect(() => { const t = setTimeout(() => setQ(query.trim()), 400); return () => clearTimeout(t); }, [query]);
  const load = () => { setErr(''); api.aiTickets({ from, to, q }).then((r) => (r.ok ? setRows(r.tickets) : setErr(r.reason ?? 'Could not load tickets'))).catch(() => setErr('Could not load tickets')); };
  useEffect(() => { setRows(null); load(); const t = setInterval(load, 60_000); return () => clearInterval(t); }, [from, to, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = (rows ?? []).filter((r) => filter === 'all' || (filter === 'solved' ? SOLVED.has(r.live?.status ?? '') : !SOLVED.has(r.live?.status ?? '')));
  const open = (rows ?? []).filter((r) => !SOLVED.has(r.live?.status ?? '')).length;
  const exportCsv = () => downloadCsv(`ai-tickets-${from}_${to}.csv`, [
    ['Ticket', 'Query type', `Raised (${getReportTz()})`, 'Status', 'Department', 'Assignee', 'Chat #', 'Customer', 'Username', 'Brand', 'Transaction ID', 'Last update', 'Latest comment', 'Receipt / hold', 'Link'],
    ...shown.map((r) => [r.ticketRef, QUERY_TYPE[r.queryType] ?? r.queryType, new Date(Date.parse(r.createdAt) + 8 * 3_600_000).toISOString().slice(0, 16).replace('T', ' '), ticketStatusMeta(r.live?.status).label, r.live?.departmentName ?? r.live?.department, r.live?.assignees.join(' / '), r.conversationId, r.customer, r.username, r.brand, r.transactionId, r.live?.updatedAt, r.live?.lastComment ? `${r.live.lastComment.author}: ${r.live.lastComment.body}` : '', r.mwdState ? `${MWD_STATE[r.mwdState]?.label ?? r.mwdState}${r.mwdNote ? ` (${r.mwdNote})` : ''}` : '', r.url]),
  ]);
  return (
    <div className="space-y-4">
      {openConv != null && <ConversationModal id={openConv} canEdit={canEdit} onClose={() => setOpenConv(null)} />}
      {openTicket && <TicketDetail refNo={openTicket} onClose={() => { setOpenTicket(null); load(); }} onOpenChat={(id) => { setOpenTicket(null); setOpenConv(id); }} />}
      <div className="grid grid-cols-3 gap-3">
        {([['all', 'Tickets raised by the AI', rows?.length ?? '…', 'text-slate-900'], ['open', 'Still open', rows ? open : '…', open ? 'text-amber-600' : 'text-slate-900'], ['solved', 'Solved / closed', rows ? rows.length - open : '…', 'text-emerald-600']] as const).map(([k, l, v, c]) => (
          <button key={k} type="button" onClick={() => setFilter(k)} className={`rounded-xl border bg-white p-4 text-left transition ${filter === k ? 'border-indigo-400 ring-2 ring-indigo-100' : 'border-slate-200 hover:border-slate-300'}`}>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{l}</div>
            <div className={`mt-1 text-2xl font-bold ${c}`}>{v}</div>
          </button>
        ))}
      </div>
      <Card title="Ticket Number" right={
        <div className="flex flex-wrap items-center gap-2">
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Ticket no, username, transaction ID, chat #" className="w-64 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs" />
          <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs" />
          <span className="text-xs text-slate-400">to</span>
          <input type="date" value={to} min={from} max={manilaToday()} onChange={(e) => e.target.value && setTo(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs" />
          <button type="button" onClick={exportCsv} disabled={!shown.length} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 disabled:opacity-40">⤓ Export CSV</button>
        </div>
      }>
        {err ? <div className="text-sm text-red-600">{err}</div> : !rows ? <div className="py-6 text-center text-sm text-slate-400">Loading tickets (with live status)…</div> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] text-sm">
              <thead><tr className="border-b border-slate-200 text-left text-xs text-slate-400">
                <th className="py-2 font-medium">Ticket</th><th className="font-medium">Status</th><th className="font-medium">Chat</th><th className="font-medium">Member</th><th className="font-medium">Transaction ID</th><th className="font-medium">Payment team</th><th className="font-medium">Latest comment</th>
              </tr></thead>
              <tbody>
                {shown.map((r) => {
                  const st = ticketStatusMeta(r.live?.status);
                  return (
                    <tr key={r.ticketRef} className="border-b border-slate-100 align-top">
                      <td className="py-2.5 pr-2">{r.test ? <span className="font-mono text-sm font-semibold text-slate-700">{r.ticketRef}</span> : <><button type="button" onClick={() => setOpenTicket(r.ticketRef)} className="font-mono text-sm font-semibold text-indigo-600 hover:underline" title="Show the ticket here — details, comments, add a comment">{r.ticketRef}</button> <a href={r.url} target="_blank" rel="noopener noreferrer" className="text-xs text-slate-400 hover:text-indigo-600" title="Open in the ticketing app">↗</a></>}{r.test && <> <span className="rounded bg-amber-100 px-1.5 py-px text-[9px] font-bold text-amber-800" title="Staging test ticket — not in the ticketing app, nothing reached Payment">TEST · STAGING</span> <select aria-label="Set test status" value={r.live?.status ?? 'OPEN'} onChange={async (e) => { const v = e.target.value; const res = await api.setTestTicketStatus(r.ticketRef, v); if (!res.ok) showToast(res.reason ?? 'Could not set the status.', 'error'); else showToast(`${r.ticketRef} → ${ticketStatusMeta(v).label}`); load(); }} className="mt-1 block rounded border border-amber-300 bg-amber-50 px-1 py-0.5 text-[10px] text-amber-900" title="Staging only: set this test ticket's status. Solved / Closed → the AI follows up in the chat (or on the member's next chat) within about a minute.">{TEST_STATUS_OPTIONS.map((o) => <option key={o} value={o}>Test status: {ticketStatusMeta(o).label}</option>)}</select></>}<div className="text-[11px] text-slate-400">{when(r.createdAt)}{r.reused ? ' · existing ticket reused' : ''}{r.raisedBy ? ` · by ${r.raisedBy}` : ' · by AI'}</div><span className={`mt-0.5 inline-block rounded px-1.5 py-px text-[9px] font-bold ${r.queryType === 'missing_wd' ? 'bg-rose-50 text-rose-700' : r.queryType === 'dp_not_credited' ? 'bg-sky-50 text-sky-700' : 'bg-slate-100 text-slate-600'}`}>{QUERY_TYPE[r.queryType] ?? r.queryType.replace(/_/g, ' ').toUpperCase()}</span></td>
                      <td className="py-2.5 pr-2"><span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${st.cls}`}>{st.label}</span>{r.live?.updatedAt && <div className="mt-0.5 text-[10px] text-slate-400">updated {when(r.live.updatedAt)}</div>}{r.closeNotify && CLOSE_NOTIFY[r.closeNotify] && <div className={`mt-0.5 text-[11px] font-semibold ${CLOSE_NOTIFY[r.closeNotify]!.cls}`} title={CLOSE_NOTIFY[r.closeNotify]!.tip}>{CLOSE_NOTIFY[r.closeNotify]!.label}</div>}</td>
                      <td className="py-2.5 pr-2">{r.conversationId ? <button type="button" onClick={() => setOpenConv(r.conversationId)} className="font-medium text-indigo-600 hover:underline">#{r.conversationId}</button> : '—'}<div className="text-[11px] text-slate-400">{r.channel ?? ''}{r.chatState === 'closed' ? ' · closed' : ''}</div></td>
                      <td className="py-2.5 pr-2"><div className="font-medium text-slate-800">{r.username ?? r.customer ?? '—'}</div><BrandBadge name={r.brand} size="xs" /></td>
                      <td className="py-2.5 pr-2 font-mono text-xs text-slate-600">{r.transactionId ?? <span className="font-sans text-slate-400">none on record</span>}{r.amount != null && <div className="font-sans text-[11px] text-slate-500">₱{r.amount.toLocaleString()}</div>}{r.mwdState && <div className={`font-sans text-[11px] font-semibold ${MWD_STATE[r.mwdState]?.cls ?? 'text-slate-500'}`} title={[MWD_STATE[r.mwdState]?.tip, r.mwdNote].filter(Boolean).join(' — ')}>{MWD_STATE[r.mwdState]?.label ?? r.mwdState}</div>}</td>
                      <td className="py-2.5 pr-2 text-xs text-slate-600">{r.live?.departmentName ?? r.live?.department ?? '—'}{r.live?.assignees.length ? <div className="text-slate-400">👤 {r.live.assignees.join(', ')}</div> : null}</td>
                      <td className="max-w-[18rem] py-2.5 text-xs text-slate-600">{r.live?.lastComment ? <><span className="font-semibold text-slate-700">{r.live.lastComment.author}:</span> <span title={r.live.lastComment.body}>{r.live.lastComment.body.length > 120 ? `${r.live.lastComment.body.slice(0, 120)}…` : r.live.lastComment.body}</span><div className="text-[10px] text-slate-400">{when(r.live.lastComment.at)} · {r.live.commentCount} comment{r.live.commentCount === 1 ? '' : 's'}</div></> : <span className="text-slate-400">No comments yet</span>}</td>
                    </tr>
                  );
                })}
                {!shown.length && <tr><td colSpan={7} className="py-8 text-center text-slate-400">{rows.length ? 'No tickets in this filter.' : 'No tickets raised by the AI in this period.'}</td></tr>}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-2 text-[11px] text-slate-400">Status, assignee and comments are read live from the ticketing system (refreshed every minute). Click a ticket number to see its details and comments here (and add a comment), ↗ to open it in the ticketing app, or a chat # to read the conversation.</div>
      </Card>
    </div>
  );
}

// Small block for the chat's details panel: this chat's ticket(s), and the
// "Create ticket" button (2026-10-12) for whoever may raise one here — the
// form data loads on mount and a 403 just hides the button.
// No external ticketing API on this server → local support tickets instead (owner 2026-12-06).
export function ChatTickets({ conversationId }: { conversationId: number }) {
  const [meta, setMeta] = useState<SupportTicketMeta | null | undefined>(undefined);
  useEffect(() => { api.supportTicketMeta().then((m) => setMeta(m)).catch(() => setMeta(null)); }, []);
  if (meta === undefined) return null;
  if (meta?.local) return <ChatSupportTickets conversationId={conversationId} meta={meta} />;
  return <ApiChatTickets conversationId={conversationId} />;
}
function ApiChatTickets({ conversationId }: { conversationId: number }) {
  const [t, setT] = useState<Awaited<ReturnType<typeof api.conversationTickets>>['tickets']>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [form, setForm] = useState<TicketForm | null>(null);
  const [creating, setCreating] = useState(false);
  const loadTickets = () => api.conversationTickets(conversationId).then((r) => setT(r.ok ? r.tickets : [])).catch(() => setT([]));
  useEffect(() => {
    void loadTickets();
    setForm(null);
    api.ticketForm(conversationId).then((r) => setForm(r.ok && r.form ? r.form : null)).catch(() => setForm(null));
  }, [conversationId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!t.length && !form) return null;
  return (
    <div className="rounded-lg border border-indigo-100 bg-indigo-50/50 px-2.5 py-2">
      <div className="flex items-center gap-2">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-indigo-500">Ticket</div>
        {form && <button type="button" onClick={() => setCreating(true)} className="ml-auto rounded-md border border-indigo-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50" title="Raise a ticket in the ticketing system for this chat">+ Create ticket</button>}
      </div>
      {t.map((x) => { const st = ticketStatusMeta(x.status); return (
        <div key={x.ticketRef} className="mt-1 flex flex-wrap items-center gap-1.5">
          {x.test ? <span className="font-mono text-xs font-semibold text-slate-700">{x.ticketRef}</span> : <>
          <button type="button" onClick={() => setOpen(x.ticketRef)} title="Show the ticket — details, comments" className="font-mono text-xs font-semibold text-indigo-700 hover:underline">{x.ticketRef}</button>
          <a href={x.url} target="_blank" rel="noopener noreferrer" title="Open in the ticketing app" className="text-[10px] text-slate-400 hover:text-indigo-600">↗</a></>}
          {x.test ? <span className="rounded bg-amber-100 px-1.5 py-px text-[9px] font-bold text-amber-800" title="Staging test ticket — not in the ticketing app, nothing reached Payment">TEST · STAGING</span> : <span className={`rounded px-1.5 py-px text-[10px] font-semibold ${st.cls}`}>{st.label}</span>}
        </div>
      ); })}
      {!t.length && <div className="mt-1 text-[11px] text-slate-400">No ticket for this chat yet.</div>}
      {open && <TicketDetail refNo={open} onClose={() => setOpen(null)} />}
      {creating && form && <CreateTicketModal conversationId={conversationId} form={form} onClose={() => setCreating(false)} onCreated={(ref) => { setCreating(false); void loadTickets(); setOpen(ref); }} />}
    </div>
  );
}

const inputCls = 'w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 focus:border-indigo-400 focus:outline-none';
function CreateTicketModal({ conversationId, form, onClose, onCreated }: { conversationId: number; form: TicketForm; onClose: () => void; onCreated: (ref: string) => void }) {
  const [queryType, setQueryType] = useState('');
  const [department, setDepartment] = useState('');
  const [username, setUsername] = useState(form.username ?? '');
  const [brand, setBrand] = useState(form.brand ?? '');
  const [transactionId, setTransactionId] = useState('');
  const [amount, setAmount] = useState('');
  const [gateway, setGateway] = useState('');
  const [level, setLevel] = useState('');
  const [remarks, setRemarks] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [dup, setDup] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const total = picked.length + files.length;
  // BO cross-check (owner 2026-10-20): for a DP / WD ticket the Transaction ID
  // is picked from the member's BO deposits / withdrawals (the server refuses
  // any other); the most likely one is pre-selected and fills amount/gateway/level.
  type BoRows = Awaited<ReturnType<typeof api.ticketBo>>;
  const [bo, setBo] = useState<BoRows | null>(null);
  const [boBusy, setBoBusy] = useState(false);
  const applyTxn = (ref: string, rows: BoRows['rows'], lvl?: string | null) => {
    setTransactionId(ref);
    const t = rows.find((r) => r.orderRef === ref);
    if (t) {
      if (t.amount != null) setAmount(String(t.amount));
      if (t.gateway && form.gateways.includes(t.gateway)) setGateway(t.gateway);
    }
    if (lvl && form.levels.includes(lvl)) setLevel((cur) => cur || lvl);
  };
  useEffect(() => {
    if (!queryType || username.trim().length < 2 || !brand) { setBo(null); return; }
    let alive = true;
    setBoBusy(true);
    const t = window.setTimeout(() => {
      api.ticketBo(conversationId, { username: username.trim(), brand, queryType })
        .then((r) => {
          if (!alive) return;
          setBo(r.kind ? r : null);
          if (r.kind && r.rows.length) applyTxn(r.suggested ?? r.rows[0]!.orderRef, r.rows, r.level);
          else if (r.kind) setTransactionId('');
        })
        .catch(() => { if (alive) setBo(null); })
        .finally(() => { if (alive) setBoBusy(false); });
    }, 400);
    return () => { alive = false; window.clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryType, username, brand]);
  const pickType = (k: string) => { setQueryType(k); setDepartment(form.queryTypes.find((q) => q.key === k)?.dept ?? ''); setDup(null); };
  const addFiles = (list: FileList | File[] | null) => {
    const ok = Array.from(list ?? []).filter((f) => /^image\//.test(f.type) || f.type === 'application/pdf');
    setFiles((cur) => [...cur, ...ok].slice(0, Math.max(0, 4 - picked.length)));
  };
  const togglePick = (key: string) => setPicked((cur) => (cur.includes(key) ? cur.filter((k) => k !== key) : total >= 4 ? cur : [...cur, key]));
  const submit = async (force = false) => {
    setErr(''); setBusy(true);
    const r = await api.createChatTicket(conversationId, {
      queryType, department, username, brand, transactionId, amount, gateway, level, remarks, notifyMember: notify, force,
      chatImages: picked.map((k) => { const [m, i] = k.split(':'); return { messageId: Number(m), index: Number(i) }; }),
    }, files).catch(() => ({ ok: false, reason: 'Network error' } as { ok: boolean; reason?: string; existing?: string; ref?: string; notified?: boolean; notifyError?: string }));
    setBusy(false);
    if (r.ok && r.ref) {
      showToast(r.notified ? `Ticket ${r.ref} created — the member was given the number.` : r.notifyError ? `Ticket ${r.ref} created. The number could not be sent to the member (${r.notifyError}).` : `Ticket ${r.ref} created.`);
      onCreated(r.ref);
      return;
    }
    if (r.existing) { setDup(r.existing); return; }
    setErr(r.reason ?? 'Could not create the ticket.');
  };
  const label = (txt: string, req = false) => <span className="mb-0.5 block text-[11px] font-semibold text-slate-500">{txt}{req && <span className="text-red-500"> *</span>}</span>;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={onClose}>
      <div className="flex max-h-full w-full max-w-xl flex-col rounded-xl bg-white shadow-2xl" onClick={(e) => e.stopPropagation()} onPaste={(e) => addFiles(e.clipboardData?.files ?? null)}>
        <div className="flex items-center border-b border-slate-200 px-5 py-3">
          <div className="text-base font-bold text-slate-900">Create ticket <span className="font-normal text-slate-400">· chat #{conversationId}</span></div>
          <button type="button" onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 text-2xl leading-none text-slate-500 hover:bg-slate-100">×</button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {form.existing.length > 0 && <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">This chat already has: {form.existing.map((x) => `${x.ticketRef} (${humanize(x.queryType)})`).join(', ')}</div>}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block">{label('Query type', true)}
              <select value={queryType} onChange={(e) => pickType(e.target.value)} className={inputCls}>
                <option value="">— pick —</option>
                {form.queryTypes.map((q) => <option key={q.key} value={q.key}>{q.label}</option>)}
              </select></label>
            <label className="block">{label('Department', true)}
              <select value={department} onChange={(e) => setDepartment(e.target.value)} className={inputCls}>
                <option value="">— pick —</option>
                {form.departments.map((d) => <option key={d.code} value={d.code}>{d.name}</option>)}
              </select></label>
            <label className="block">{label('Member / User ID', true)}<input value={username} onChange={(e) => setUsername(e.target.value)} className={inputCls} placeholder="username" /></label>
            <label className="block">{label('Brand', true)}
              <select value={brand} onChange={(e) => setBrand(e.target.value)} className={inputCls}>
                <option value="">— pick —</option>
                {form.brands.map((b) => <option key={b} value={b}>{b.toUpperCase()}</option>)}
              </select></label>
            {bo?.kind ? (
              <label className="block sm:col-span-2">{label(`Transaction ID — from the BO (${bo.kind === 'deposit' ? 'deposits' : 'withdrawals'})`, bo.rows.length > 0)}
                {bo.rows.length ? (
                  <select value={transactionId} onChange={(e) => applyTxn(e.target.value, bo.rows, bo.level)} className={inputCls}>
                    {bo.rows.map((r) => (
                      <option key={r.orderRef} value={r.orderRef}>
                        {r.orderRef} · {r.status.toUpperCase()} · {r.amount != null ? `₱${r.amount.toLocaleString()}` : '—'} · {new Date(r.requestedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}{r.orderRef === bo.suggested ? ' · suggested' : ''}
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className={`rounded-lg border px-2.5 py-1.5 text-xs ${bo.notFound ? 'border-red-200 bg-red-50 text-red-700' : 'border-slate-200 bg-slate-50 text-slate-600'}`}>
                    {boBusy ? 'Checking the BO…' : bo.message ?? `No ${bo.kind === 'deposit' ? 'deposit' : 'withdrawal'} on record in the BO for this member — the ticket goes without a Transaction ID.`}
                  </div>
                )}
                {bo.rows.length > 0 && <span className="mt-0.5 block text-[10px] text-slate-400">Checked in the BO for {username}. Amount, gateway and level are filled from the chosen transaction.</span>}
              </label>
            ) : (
              <label className="block">{label('Transaction ID')}<input value={transactionId} onChange={(e) => setTransactionId(e.target.value)} className={inputCls} placeholder={boBusy ? 'Checking the BO…' : ''} /></label>
            )}
            <label className="block">{label('Amount')}<input value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" className={inputCls} /></label>
            <label className="block">{label('Payment gateway')}
              <select value={gateway} onChange={(e) => setGateway(e.target.value)} className={inputCls}>
                <option value="">—</option>
                {form.gateways.map((g) => <option key={g} value={g}>{humanize(g)}</option>)}
              </select></label>
            <label className="block">{label('Level')}
              <select value={level} onChange={(e) => setLevel(e.target.value)} className={inputCls}>
                <option value="">—</option>
                {form.levels.map((l) => <option key={l} value={l}>{humanize(l)}</option>)}
              </select></label>
          </div>
          <label className="block">{label('Remarks for the team', true)}<textarea value={remarks} onChange={(e) => setRemarks(e.target.value)} rows={4} className={inputCls} placeholder="Hi PYM Team, kindly assist to check…" /></label>
          <div>
            {label(`Attachments (${total}/4)`)}
            {form.images.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {form.images.map((im) => { const key = `${im.messageId}:${im.index}`; const on = picked.includes(key); return (
                  <button key={key} type="button" onClick={() => togglePick(key)} title={`From the customer, ${new Date(im.at).toLocaleString()}`}
                    className={`relative flex h-16 w-16 items-center justify-center overflow-hidden rounded-lg border-2 bg-slate-50 text-[9px] text-slate-500 ${on ? 'border-indigo-500' : 'border-slate-200'}`}>
                    {im.preview ? <img src={im.preview} alt={im.filename} className="h-full w-full object-cover" /> : <span className="px-1 break-all">{im.filename}</span>}
                    {on && <span className="absolute right-0.5 top-0.5 rounded-full bg-indigo-600 px-1 text-[10px] font-bold text-white">✓</span>}
                  </button>
                ); })}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {files.map((f, i) => <span key={i} className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-700">{f.name} <button type="button" onClick={() => setFiles((cur) => cur.filter((_, k) => k !== i))} className="text-slate-400 hover:text-red-600">×</button></span>)}
              {total < 4 && <button type="button" onClick={() => fileRef.current?.click()} className="rounded-lg border border-dashed border-slate-300 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50">📎 Add file (or paste)</button>}
              <input ref={fileRef} type="file" accept="image/*,application/pdf" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
            </div>
            {form.images.length > 0 && <div className="mt-1 text-[10px] text-slate-400">Click the customer&apos;s images above to attach them.</div>}
          </div>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} disabled={!form.chatOpen} />
            Send the ticket number to the member{!form.chatOpen && <span className="text-xs text-slate-400"> (chat has ended)</span>}
          </label>
          {dup && (
            <div className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
              This chat already has a {humanize(queryType)} ticket: <span className="font-mono font-semibold">{dup}</span>.
              <div className="mt-1.5 flex gap-2">
                <button type="button" onClick={() => onCreated(dup)} className="rounded-md border border-amber-300 bg-white px-2 py-0.5 text-xs font-semibold">Open {dup}</button>
                <button type="button" onClick={() => void submit(true)} disabled={busy} className="rounded-md bg-amber-600 px-2 py-0.5 text-xs font-semibold text-white">Create another anyway</button>
              </div>
            </div>
          )}
          {err && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{err}</div>}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100">Cancel</button>
          <button type="button" disabled={busy || !queryType || !department || !username.trim() || !brand || !remarks.trim()} onClick={() => void submit(false)}
            className="rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">{busy ? 'Creating…' : 'Create ticket'}</button>
        </div>
      </div>
    </div>
  );
}

// ── Ticket detail inside AICS (owner request 2026-10-07) ─────────────────────
// "Show the detail and update without opening the ticketing app." Everything
// on the ticket (fields, attachments, comments + replies with their files),
// read live through the API; "update" = comment / reply with files — the API
// has no endpoint to change status, department, fields or assignees.
const QUERY_TYPE_LABEL: Record<string, string> = { wd_delay: 'WD DELAY', missing_wd: 'MISSING WD', dp_not_credited: 'DP NOT CREDITED' };
const LEVEL_LABEL: Record<string, string> = { ftd: 'FTD', std: 'STD', f_6td: '6TD', '6td': '6TD', f_10td: '10TD', vip: 'VIP', sapphire: 'SAPPHIRE VIP', nar: 'NAR' };
const humanize = (v: string) => (QUERY_TYPE_LABEL[v] ?? LEVEL_LABEL[v] ?? v.replace(/_/g, ' ').toUpperCase());
const fmtWhen = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
const fmtSize = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function TicketFiles({ refNo, files, onImage }: { refNo: string; files: TicketAttachment[]; onImage: (url: string, name: string) => void }) {
  if (!files.length) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-2">
      {files.map((f) => {
        const url = api.ticketFileUrl(refNo, f.path);
        return /^image\//.test(f.mime)
          ? <button key={f.path} type="button" title={`${f.name} · ${fmtSize(f.size)}`} onClick={() => onImage(url, f.name)} className="cursor-zoom-in">
              <img src={url} alt={f.name} loading="lazy" className="h-24 max-w-[160px] rounded-lg border border-slate-200 object-cover" />
            </button>
          : <a key={f.path} href={url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50">📄 {f.name} <span className="text-slate-400">{fmtSize(f.size)}</span></a>;
      })}
    </div>
  );
}

function FieldValue({ f, refNo, onImage }: { f: TicketFull['fields'][number]; refNo: string; onImage: (url: string, name: string) => void }) {
  const v = f.value;
  if (f.type === 'ATTACHMENT') return Array.isArray(v) && v.length ? <TicketFiles refNo={refNo} files={v as TicketAttachment[]} onImage={onImage} /> : <span className="text-slate-400">—</span>;
  if (v == null || v === '' || (Array.isArray(v) && !v.length)) return <span className="text-slate-400">—</span>;
  if (f.key === 'status') { const st = ticketStatusMeta(String(v)); return <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${st.cls}`}>{st.label}</span>; }
  if (f.type === 'CURRENCY' || f.type === 'NUMBER') return <span>{f.type === 'CURRENCY' ? '₱' : ''}{Number(v).toLocaleString()}</span>;
  if (f.type === 'SELECT') return <span>{humanize(String(v))}</span>;
  if (Array.isArray(v)) return <span>{v.map((x) => humanize(String(x))).join(', ')}</span>;
  if (f.type === 'LONGTEXT') return <div className="whitespace-pre-wrap break-words">{String(v)}</div>;
  return <span className="break-all">{String(v)}</span>;
}

export function TicketDetail({ refNo, onClose, onOpenChat }: { refNo: string; onClose: () => void; onOpenChat?: (id: number) => void }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.ticketDetail>> | null>(null);
  const [err, setErr] = useState('');
  const [img, setImg] = useState<{ url: string; name: string } | null>(null);
  const [text, setText] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [replyTo, setReplyTo] = useState<TicketCommentT | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const load = () => api.ticketDetail(refNo).then((r) => { if (r.ok) { setData(r); setErr(''); } else setErr(r.reason ?? 'Could not load the ticket.'); }).catch(() => setErr('Could not load the ticket.'));
  useEffect(() => { void load(); const t = window.setInterval(load, 30_000); return () => window.clearInterval(t); }, [refNo]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !img) onClose(); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, [img, onClose]);
  const t = data?.ticket;
  const status = t?.fields.find((f) => f.key === 'status')?.value as string | undefined;
  const st = ticketStatusMeta(status);
  const shown = (t?.fields ?? []).filter((f) => !['status', 'query_type'].includes(f.key) && !(f.value == null || f.value === '' || (Array.isArray(f.value) && !f.value.length)));
  const pick = (list: FileList | null) => {
    const add = Array.from(list ?? []).filter((f) => /^image\//.test(f.type) || f.type === 'application/pdf');
    setFiles((cur) => [...cur, ...add].slice(0, 4));
  };
  const post = async () => {
    if (busy || (!text.trim() && !files.length)) return;
    setBusy(true);
    try {
      const r = await api.ticketComment(refNo, text.trim(), replyTo?.id ?? null, files);
      if (!r.ok) { showToast(r.reason ?? 'Could not post the comment.', 'error'); return; }
      setText(''); setFiles([]); setReplyTo(null);
      showToast(replyTo ? 'Reply posted to the ticket.' : 'Comment posted to the ticket.');
      await load();
    } finally { setBusy(false); }
  };
  const Comment = ({ c, isReply = false }: { c: TicketCommentT; isReply?: boolean }) => (
    <div className={isReply ? 'ml-6 mt-2 border-l-2 border-slate-200 pl-3' : 'rounded-xl border border-slate-200 bg-white p-3'}>
      <div className="flex items-center gap-2 text-xs">
        <span className="font-semibold text-slate-800">{c.author || 'Someone'}</span>
        <span className="text-slate-400">{fmtWhen(c.createdAt)}</span>
        {!isReply && data?.canComment && !c.deleted && <button type="button" onClick={() => setReplyTo(c)} className="ml-auto text-[11px] font-semibold text-indigo-600 hover:underline">↩ Reply</button>}
      </div>
      {c.deleted ? <div className="mt-1 text-xs italic text-slate-400">Comment deleted</div> : c.body && <div className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-700">{c.body}</div>}
      <TicketFiles refNo={refNo} files={c.attachments} onImage={(url, name) => setImg({ url, name })} />
      {c.replies.map((r) => <Comment key={r.id} c={r} isReply />)}
    </div>
  );
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40" onClick={onClose}>
      <div className="flex h-full w-full max-w-3xl flex-col bg-slate-50 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-5 py-3">
          <span className="font-mono text-lg font-bold text-slate-900">{refNo}</span>
          {status && <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${st.cls}`}>{st.label}</span>}
          {data?.queryType && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">{humanize(data.queryType)}</span>}
          <div className="ml-auto flex items-center gap-2">
            {data?.conversationId && onOpenChat && <button type="button" onClick={() => onOpenChat(data.conversationId!)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50">Chat #{data.conversationId}</button>}
            {data?.url && <a href={data.url} target="_blank" rel="noopener noreferrer" className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50">Ticketing app ↗</a>}
            <button type="button" onClick={onClose} aria-label="Close" className="rounded-md px-2 text-2xl leading-none text-slate-500 hover:bg-slate-100">×</button>
          </div>
        </div>
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {err && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{err}</div>}
          {!t && !err && <div className="py-10 text-center text-sm text-slate-400">Loading the ticket…</div>}
          {t && <>
            <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-white p-4 text-xs md:grid-cols-4">
              <div><div className="text-slate-400">Department</div><div className="font-semibold text-slate-800">{t.departmentName ?? t.department ?? '—'}</div></div>
              <div><div className="text-slate-400">Assignee</div><div className="font-semibold text-slate-800">{t.assignees.join(', ') || '—'}</div></div>
              <div><div className="text-slate-400">Raised</div><div className="font-semibold text-slate-800">{fmtWhen(t.createdAt)}{t.createdBy ? ` · ${t.createdBy}` : ''}</div></div>
              <div><div className="text-slate-400">Last update</div><div className="font-semibold text-slate-800">{fmtWhen(t.updatedAt)}</div></div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Details</div>
              <dl className="grid grid-cols-1 gap-x-6 gap-y-2.5 text-sm md:grid-cols-2">
                {shown.map((f) => (
                  <div key={f.key} className={f.type === 'LONGTEXT' || f.type === 'ATTACHMENT' ? 'md:col-span-2' : ''}>
                    <dt className="text-[11px] text-slate-400">{f.label}</dt>
                    <dd className="text-slate-800"><FieldValue f={f} refNo={refNo} onImage={(url, name) => setImg({ url, name })} /></dd>
                  </div>
                ))}
              </dl>
            </div>
            <div>
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Comments ({t.comments.length})</div>
              <div className="space-y-2">
                {t.comments.length ? t.comments.map((c) => <Comment key={c.id} c={c} />) : <div className="rounded-xl border border-dashed border-slate-300 py-6 text-center text-xs text-slate-400">No comments yet.</div>}
              </div>
            </div>
          </>}
        </div>
        {t && data?.canComment && (
          <div className="border-t border-slate-200 bg-white px-5 py-3"
            onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); pick(e.dataTransfer.files); }}>
            {replyTo && <div className="mb-1.5 flex items-center gap-2 text-xs text-indigo-700">↩ Replying to <b>{replyTo.author}</b><button type="button" onClick={() => setReplyTo(null)} className="text-slate-400 hover:text-slate-600">✕</button></div>}
            {files.length > 0 && <div className="mb-1.5 flex flex-wrap gap-1.5">{files.map((f, i) => <span key={i} className="flex items-center gap-1 rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-700">📎 {f.name}<button type="button" onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))} className="text-slate-400 hover:text-red-500">✕</button></span>)}</div>}
            <div className="flex items-end gap-2">
              <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} placeholder={replyTo ? 'Write a reply…' : 'Write a comment to the ticket (e.g. the member has confirmed)…'}
                onPaste={(e) => { if (e.clipboardData.files.length) { e.preventDefault(); pick(e.clipboardData.files); } }}
                onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void post(); } }}
                className="flex-1 resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-800 placeholder:text-slate-400" />
              <input ref={fileRef} type="file" multiple accept="image/png,image/jpeg,image/webp,application/pdf" className="hidden" onChange={(e) => { pick(e.target.files); e.target.value = ''; }} />
              <button type="button" title="Attach images or PDFs (max 4)" onClick={() => fileRef.current?.click()} className="rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-600 hover:bg-slate-50">📎</button>
              <button type="button" disabled={busy || (!text.trim() && !files.length)} onClick={() => void post()} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-40">{busy ? 'Posting…' : replyTo ? 'Reply' : 'Comment'}</button>
            </div>
            <div className="mt-1 text-[10px] text-slate-400">Posted to the ticketing system with your name in front. Status, department and assignee can only be changed in the ticketing app (its API doesn’t allow it). Ctrl+Enter to send · drop or paste images.</div>
          </div>
        )}
      </div>
      {img && <ImageLightbox url={img.url} name={img.name} onClose={() => setImg(null)} />}
    </div>
  );
}

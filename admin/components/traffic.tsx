'use client';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { playAlertFile, preloadSounds, type AlertSound } from '../lib/sounds';
import { CHATS_CHANGED_EVENT, announceChanged, connectLiveEvents, onChatsChanged, pollWhileVisible } from '../lib/live-events';
import { api, type TrafficRow, type TrafficStatus } from '../lib/api';
import { replyState, type ReplyState } from '../lib/reply-timer';
import { ConversationModal, ChatEndChip } from './views';
import { BrandBadge } from './brand-badge';

// Owner 2026-10-23: + "My chats" / "My team chats" (agents only), "Left" tab removed
// (ended chats still show under All customers).
type Filter = 'all' | TrafficStatus | 'archive' | 'mine' | 'team';
const TABS: Array<{ id: Filter; label: string; agentOnly?: boolean }> = [
  { id: 'all', label: 'All customers' },
  { id: 'mine', label: 'My chats', agentOnly: true },
  { id: 'team', label: 'My team chats', agentOnly: true },
  { id: 'chatbot', label: 'On chatbot' },
  { id: 'human', label: 'With human' },
  { id: 'waiting', label: 'Waiting for human' },
];
// JavaFX QA ADM-025 (2026-12-08): an ended / left chat leaves the live tabs at
// once (CS don't need to refresh to clear it). It still shows when searching or
// filtering by date, and in the Archive.
const matches = (r: TrafficRow, f: Filter, lookingBack = false) => f === 'archive'
  || ((lookingBack || r.status !== 'left') && (f === 'all' || (f === 'mine' ? !!r.mine : f === 'team' ? !!r.teamChat : r.status === f)));

const STATUS: Record<TrafficStatus, { label: string; dot: string; badge: string }> = {
  chatbot: { label: 'On chatbot', dot: 'bg-emerald-500', badge: 'bg-emerald-50 text-emerald-700' },
  human: { label: 'With human', dot: 'bg-blue-500', badge: 'bg-blue-50 text-blue-700' },
  waiting: { label: 'Waiting for human', dot: 'bg-amber-500', badge: 'bg-amber-50 text-amber-700' },
  left: { label: 'Left chat', dot: 'bg-slate-300', badge: 'bg-slate-100 text-slate-500' },
};


function elapsed(iso: string, until?: string | null): string {
  const seconds = Math.max(0, Math.floor(((until ? new Date(until).getTime() : Date.now()) - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

// Reply timer (owner request 2026-10-03; colours/labels ReqAI TKT-0907, owner
// decision 2026-11-06): seconds since the member's first unanswered message —
// resets on their next message after a reply, a burst keeps the first one's
// time; opening the chat or typing never stops it (computed on the server, so
// it survives refreshes and transfers). Green < 30 s, yellow 30–44 s, red ≥ 45 s,
// each with a text label (not colour alone). Human-assigned chats only; with
// nothing unanswered: "Check" (no agent message since the handoff yet) or
// "Replied". Re-rendered by Traffic's existing 1 s clock.
const TONE = {
  green: { chip: 'bg-emerald-100 text-emerald-800 border-emerald-300', card: 'border-l-4 border-l-emerald-400 bg-emerald-50/40', label: 'Waiting' },
  yellow: { chip: 'bg-amber-100 text-amber-900 border-amber-400', card: 'border-l-4 border-l-amber-400 bg-amber-50/60', label: 'Reply soon' },
  red: { chip: 'bg-red-600 text-white border-red-700 animate-pulse', card: 'border-l-4 border-l-red-500 bg-red-50/70', label: 'Overdue' },
} as const;
export function replyCardClass(st: ReplyState): string {
  return st?.kind === 'timer' ? TONE[st.tone].card : '';
}
export function ReplyTimerChip({ st, since, large = false }: { st: ReplyState; since?: string | null; large?: boolean }) {
  if (!st) return null;
  const size = large ? 'text-sm px-3 py-1' : 'text-[11px] px-1.5 py-0.5';
  if (st.kind === 'check') return <span className={`rounded-md border border-slate-300 bg-slate-100 text-slate-700 font-bold ${size}`} title="Assigned — no agent reply yet: open to review">Check</span>;
  if (st.kind === 'replied') return <span className={`rounded-md border border-slate-200 bg-white text-slate-500 font-semibold ${size}`} title="No member message waiting for a reply">✓ Replied</span>;
  const { sec } = st;
  const t = sec < 60 ? `${sec}s` : sec < 3600 ? `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, '0')}s` : `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
  return <span className={`rounded-md border font-bold tabular-nums ${TONE[st.tone].chip} ${size}`} title={since ? `Member waiting for a reply since ${new Date(since).toLocaleTimeString()}` : undefined}>⏱ {t} · {TONE[st.tone].label}</span>;
}

export function Traffic({ canEdit, hideContent = false }: { canEdit: boolean; hideContent?: boolean }) {
  const [rows, setRows] = useState<TrafficRow[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [, tick] = useState(0);
  const [openConv, setOpenConv] = useState<number | null>(null);
  const [isAgent, setIsAgent] = useState(false);
  useEffect(() => { api.me().then((m) => setIsAgent(m.role === 'agent')).catch(() => {}); }, []);
  const [superviseErr, setSuperviseErr] = useState('');
  const supervise = async (id: number) => {
    setSuperviseErr('');
    const r = await api.superviseConversation(id);
    if (!r.ok) { setSuperviseErr(r.reason ?? 'Could not supervise this chat.'); return; }
    setOpenConv(id);
    api.traffic().then((t) => setRows(t.traffic ?? [])).catch(() => {});
  };
  // Stop supervising straight from the card (also works on a chat that has
  // already left / closed — owner report 2026-10-03).
  const stopSupervising = async (id: number) => {
    setSuperviseErr('');
    const r = await api.stopSupervising(id);
    if (!r.ok) { setSuperviseErr(r.reason ?? 'Could not stop supervising.'); return; }
    setRows((old) => old.map((x) => (x.conversationId === id ? { ...x, supervisedByMe: false } : x)));
    api.traffic(q).then((t) => setRows(t.traffic ?? [])).catch(() => {});
  };

  // Search (owner request 2026-10-02): username / keywords / chat number,
  // over the last 30 days; empty = the live 24 h view.
  const isArchive = filter === 'archive';
  const [query, setQuery] = useState('');
  const [q, setQ] = useState('');
  // Date range (JavaFX QA ADM-020): whole days, last 30 days.
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const badRange = !!from && !!to && from > to;
  const lookingBack = !!q || !!from || !!to;
  useEffect(() => { const t = window.setTimeout(() => setQ(query.trim()), 400); return () => window.clearTimeout(t); }, [query]);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    if (badRange) { setLoading(false); return; }
    const load = () => api.traffic(q, filter === 'archive', from || undefined, to || undefined).then((r) => {
      if (alive) { setRows(r.traffic ?? []); setError(''); setLoading(false); }
    }).catch(() => { if (alive) { setError('Could not load traffic'); setLoading(false); } });
    load();
    // Push first: a new chat / message / handover reloads at once (below). The
    // poll is only the safety net — every 30 s, visible tabs only (owner
    // 2026-10-30: polling load slowed the server).
    const stopPoll = pollWhileVisible(load, 30_000);
    const clock = window.setInterval(() => tick((n) => n + 1), 1_000);
    // The server pushed a change (a new chat, a handover, an assignment …) → reload at once.
    const onChanged = () => load();
    window.addEventListener(CHATS_CHANGED_EVENT, onChanged);
    return () => { alive = false; stopPoll(); window.clearInterval(clock); window.removeEventListener(CHATS_CHANGED_EVENT, onChanged); };
  }, [q, isArchive, from, to, badRange]);

  // The Archive tab is its own list (last 30 days); the other tabs filter the live one.
  const shown = useMemo(() => rows.filter((r) => matches(r, filter, lookingBack)), [rows, filter, lookingBack]);
  const count = (id: Filter) => id === 'archive' ? (isArchive ? String(rows.length) : '') : id === 'all' ? (isArchive ? '' : rows.filter((r) => matches(r, 'all', lookingBack)).length) : (isArchive ? '' : rows.filter((r) => matches(r, id, lookingBack)).length);
  const reloadNow = () => api.traffic(q, isArchive, from || undefined, to || undefined).then((r) => setRows(r.traffic ?? [])).catch(() => {});
  const [archiveErr, setArchiveErr] = useState('');
  const toggleArchive = async (id: number, archived: boolean) => {
    setArchiveErr('');
    const r = await api.archiveConversation(id, archived).catch(() => ({ ok: false, reason: 'Could not update the archive.' }));
    if (!r.ok) { setArchiveErr(r.reason ?? 'Could not update the archive.'); return; }
    setRows((old) => old.filter((x) => x.conversationId !== id));
    setOpenConv(null);
    void reloadNow();
  };
  // Inbox layout (owner request 2026-10-01, LiveChat-style): chat list on the
  // left, the selected conversation in the middle, customer + AI summary on
  // the right — agents answer without opening/closing a pop-up. The first
  // chat is opened automatically, the list keeps refreshing.
  const selected = rows.find((r) => r.conversationId === openConv) ?? null;
  // Desktop opens the first chat automatically; on a phone the list comes
  // first and a tap opens the chat full-screen (with "← Chats" back).
  useEffect(() => {
    if (openConv == null && shown.length && typeof window !== 'undefined' && window.matchMedia('(min-width: 768px)').matches) setOpenConv(shown[0]!.conversationId);
  }, [shown, openConv]);
  // Switching tabs follows the tab (owner 2026-10-23): a chat that isn't in
  // the new tab closes, so the effect above opens that tab's first chat (or
  // the empty state shows). A chat that is also in the new tab stays open —
  // an agent mid-reply isn't pulled away. Only on a tab change, not on every
  // list refresh, so a chat whose status changes doesn't jump away.
  useEffect(() => {
    if (openConv != null && !shown.some((r) => r.conversationId === openConv)) setOpenConv(null);
  }, [filter]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="bg-white border border-line rounded-xl shadow-card overflow-hidden flex flex-col h-[calc(100dvh-5.5rem)] md:h-[calc(100dvh-7rem)] lg:h-[calc(100dvh-8rem)] md:min-h-[520px]">
      {/* Filter tabs across the top (owner 2026-10-23: easier to reach than under the search box). */}
      <div className={`${openConv != null ? 'hidden md:flex' : 'flex'} items-center gap-3 px-4 py-2.5 border-b border-slate-200 bg-slate-50/60`}>
        <h2 className="text-base font-bold text-slate-900 shrink-0">Chats</h2>
        <div className="flex gap-1.5 flex-1 min-w-0 overflow-x-auto">
          {TABS.filter((tab) => !tab.agentOnly || isAgent).map((tab) => (
            <button key={tab.id} onClick={() => { if ((tab.id === 'archive') !== isArchive) { setRows([]); setOpenConv(null); } setFilter(tab.id); }} className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-semibold ${filter === tab.id ? 'bg-blue-600 text-white' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'}`}>
              {tab.label}{count(tab.id) !== '' ? ` (${count(tab.id)})` : ''}
            </button>
          ))}
        </div>
        <span className="shrink-0 inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-700"><span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" /> Live</span>
      </div>
      <div className="flex flex-1 min-h-0">
      {/* Left: chat list — scrolls on its own; full width on a phone */}
      <div className={`${openConv != null ? 'hidden md:flex' : 'flex'} w-full md:w-80 shrink-0 md:border-r border-slate-200 flex-col min-h-0 h-full`}>
        <div className="px-4 py-3 border-b border-slate-200 space-y-2">
          <div className="relative">
            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 text-sm">⌕</span>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search username, keywords, chat #"
              className="w-full rounded-lg border border-slate-300 bg-white pl-8 pr-7 py-1.5 text-sm text-slate-800 placeholder:text-slate-400" />
            {query && <button onClick={() => setQuery('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 text-sm" aria-label="Clear">✕</button>}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
            <span>Tanggal</span>
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-1.5 py-1 text-[11px] text-slate-700" aria-label="Dari tanggal" />
            <span>–</span>
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-1.5 py-1 text-[11px] text-slate-700" aria-label="Sampai tanggal" />
            {(from || to) && <button onClick={() => { setFrom(''); setTo(''); }} className="text-slate-400 hover:text-slate-700" aria-label="Hapus filter tanggal">✕</button>}
          </div>
          {badRange && <div className="text-[11px] text-rose-600">Tanggal “Dari” harus sebelum “Sampai”.</div>}
          {q && <div className="text-[11px] text-slate-500">Searching the last 30 days for “{q}”</div>}
          {(() => {
            // TKT-0907: "N waiting · N to check" over the human-assigned chats in view.
            const states = shown.map((r) => replyState(r, Date.now()));
            const waiting = states.filter((x) => x?.kind === 'timer').length;
            const check = states.filter((x) => x?.kind === 'check').length;
            const late = states.filter((x) => x?.kind === 'timer' && x.tone === 'red').length;
            return (waiting || check) ? <div className="flex items-center gap-2 text-[11px] font-semibold text-slate-600"><span>⏱ Reply timer</span><span className="ml-auto">{waiting} waiting · {check} to check{late ? <span className="ml-1 text-red-600">· {late} overdue</span> : null}</span></div> : null;
          })()}
        </div>
        {error && <div className="m-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
          {superviseErr && <div className="mx-3 my-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{superviseErr}</div>}
          {(() => {
            // Groups (owner request 2026-10-01): chats you supervise first (light
            // orange, as in LiveChat), then your own / all chats, then — for an
            // agent — teammates' human-handled chats you could supervise.
            const supervised = shown.filter((r) => r.supervisedByMe);
            const team = isAgent ? shown.filter((r) => !r.supervisedByMe && !r.alertsMe) : [];
            const main = shown.filter((r) => !r.supervisedByMe && !(isAgent && !r.alertsMe));
            const card = (row: TrafficRow) => {
              const st = STATUS[row.status];
              const active = row.conversationId === openConv;
              const canSupervise = !row.supervisedByMe && row.agentId != null && (row.status === 'human' || row.status === 'waiting') && !(isAgent && row.alertsMe);
              const bg = row.supervisedByMe ? (active ? 'bg-orange-100' : 'bg-orange-50 hover:bg-orange-100') : (active ? 'bg-slate-100' : 'hover:bg-slate-50');
              return (
                <div key={row.conversationId} role="button" tabIndex={0} title="Click to open"
                  onClick={() => setOpenConv(row.conversationId)}
                  onKeyDown={(e) => { if (e.key === 'Enter') setOpenConv(row.conversationId); }}
                  className={`w-full text-left px-4 py-3 border-b border-slate-100 flex gap-3 cursor-pointer ${bg} ${row.supervisedByMe ? 'border-l-4 border-l-orange-300' : replyCardClass(replyState(row, Date.now()))}`}>
                  <div className="h-9 w-9 shrink-0 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center text-sm font-bold">{(row.customer || '?').slice(0, 1).toUpperCase()}</div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-sm text-slate-800 truncate" title={row.customerRef ?? row.customer}>{row.customer}{row.agentName ? <span className="font-normal text-slate-500">, {row.agentName}</span> : null}</span>
                      {row.endedAt
                        ? <span className="text-[10px] text-slate-400 shrink-0" title={`Chat ended ${new Date(row.endedAt).toLocaleString()} · lasted ${elapsed(row.startedAt, row.endedAt)}`}>Ended · {elapsed(row.startedAt, row.endedAt)}</span>
                        : <span className="flex flex-col items-end gap-0.5 shrink-0"><span className="text-[10px] text-slate-400">{elapsed(row.lastAt)}</span><ReplyTimerChip st={replyState(row, Date.now())} since={row.waitingSince} /></span>}
                    </div>
                    {row.username && row.username !== row.customer && <div className="text-[11px] font-semibold text-indigo-700 truncate">@{row.username}</div>}
                    <div className="text-xs text-slate-500 truncate">{hideContent ? <span className="italic text-slate-400">Hidden</span> : (row.lastText || '—')}</div>
                    <div className="mt-1 flex items-center gap-1.5 flex-wrap">
                      {row.endedAt && <ChatEndChip ended={row.ended} />}
                      <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${st.badge}`}><span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} />{st.label}</span>
                      <BrandBadge name={row.brand} />
                      {row.status === 'human' && row.agentName && <span className="text-[10px] font-semibold text-blue-700">👤 {row.agentName}</span>}
                      {row.status === 'waiting' && <span className="text-[10px] text-amber-700">{row.agentName ? `→ ${row.agentName}` : 'not assigned'}</span>}
                      {row.supervisors.length > 0 && <span className="text-[10px] text-orange-700">👁 {row.supervisors.join(', ')}</span>}
                      <SourceTag row={row} />
                      {row.supervisedByMe && <button onClick={(e) => { e.stopPropagation(); void stopSupervising(row.conversationId); }} title="Stop supervising this chat" className="ml-auto rounded-md border border-orange-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-orange-700 hover:bg-orange-100">✕ Stop supervising</button>}
                      {canSupervise && <button onClick={(e) => { e.stopPropagation(); void supervise(row.conversationId); }} className="ml-auto rounded-md border border-orange-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-orange-700 hover:bg-orange-50">👁 Supervise</button>}
                    </div>
                  </div>
                </div>
              );
            };
            const group = (title: string, items: TrafficRow[]) => items.length ? (
              <div key={title}>
                <div className="sticky top-0 z-[1] bg-white/95 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400 border-b border-slate-100">{title} ({items.length})</div>
                {items.map(card)}
              </div>
            ) : null;
            return <>
              {group('Supervised', supervised)}
              {supervised.length || team.length ? group(isAgent ? 'My chats' : 'Chats', main) : main.map(card)}
              {group('Team chats', team)}
            </>;
          })()}
          {!loading && !shown.length && <div className="px-4 py-10 text-center text-sm text-slate-400">No customers in this traffic state.</div>}
          {loading && <div className="px-4 py-10 text-center text-sm text-slate-400">Loading traffic…</div>}
        </div>
        <div className="border-t border-slate-100 px-4 py-2 text-[10px] text-slate-400">Refreshes every 10 s · “Left chat” = closed or idle beyond the session window.</div>
      </div>
      {/* Center + right: the selected conversation (full screen on a phone) */}
      <div className={`${openConv != null ? 'flex' : 'hidden md:flex'} flex-1 min-w-0 flex-col min-h-0`}>
        {/* Below lg the details panel is hidden: back (phone) + archive button in a bar. */}
        {openConv != null && (
          <div className="lg:hidden shrink-0 flex items-center justify-between gap-2 px-4 py-2 border-b border-slate-200">
            <button onClick={() => setOpenConv(null)} className="md:invisible text-sm font-semibold text-blue-600">← Chats</button>
            <ArchiveButton archived={isArchive} onClick={() => void toggleArchive(openConv, !isArchive)} compact />
          </div>
        )}
        {archiveErr && <div className="mx-4 my-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{archiveErr}</div>}
        <div className="flex-1 min-h-0">
        {openConv != null ? (
          <ConversationModal key={openConv} id={openConv} canEdit={canEdit} hideContent={hideContent} inline onClose={() => setOpenConv(null)}
            headerExtra={selected ? <ReplyTimerChip st={replyState(selected, Date.now())} since={selected.waitingSince} large /> : null}
            panelExtra={<div className="pt-1">
              <ArchiveButton archived={isArchive} onClick={() => void toggleArchive(openConv, !isArchive)} />
              {isArchive && selected?.ended && <p className="mt-1.5 text-center"><ChatEndChip ended={selected.ended} /></p>}
            </div>}
            customer={selected ? { name: selected.customer, brand: selected.brand, channel: selected.channel, agentName: selected.agentName, agentId: selected.agentId, status: selected.status, startedAt: selected.startedAt } : undefined} />
        ) : (
          <div className="h-full flex items-center justify-center text-sm text-slate-400">{shown.length || loading ? 'Select a chat on the left to see the conversation.' : `No chats in “${TABS.find((t) => t.id === filter)?.label ?? 'this tab'}” right now.`}</div>
        )}
        </div>
      </div>
      </div>
    </div>
  );
}

type TrafficAlert = { key: string; row: TrafficRow };

// Two distinct alert sounds (owner request 2026-10-04: agents must tell a
// new chat from an incoming message by ear alone).
//  - 'newChat': loud alert (owner request 2026-10-03: the soft two-note sine
//    chime was easy to miss). Square-wave tones in the 1–1.3 kHz range — where
//    hearing is most sensitive — played as a RISING triple, twice. Used for a
//    new chat, a chat waiting for a human, a new assignment and a missed chat.
//  - 'message': a single soft-timbre FALLING "ding-dong" (triangle wave, two
//    notes, played once) — different direction, timbre and length, so it is
//    never mistaken for the new-chat alert. Used for a new customer message
//    in a chat that is already running.
// Both go through a compressor at high gain so they are loud without clipping.
// Since 2026-10-05 each event plays its own sound file (admin/lib/sounds.ts —
// Incoming Chat / New Visitor / Returning Visitor / New Visitor in Queue / New
// Message Notification, each switchable from the 🔔 in the top bar). The synth
// tones below stay as the fallback when a file can't play.
// One "Incoming Chat" per moment: a chat that is new AND assigned to you in the
// same second (the first message asks for a human) played it twice.
let lastIncomingAt = 0;
// The agent who HAS the chat — CS or Senior — hears (owner rule 2026-10-22):
// "Incoming Chat" when it is handed off to them (the 'assigned' push) and
// "New Message Notification" each time the member writes in it (the 'message'
// push). A Senior hears nothing else (queue, missed-chat repeat …).
// Set by AgentAssignedAlerts from /me.
let onlyOwnChats = false;
function playTrafficSound(audio: AudioContext | null, kind: AlertSound = 'incomingChat', opts: { own?: boolean } = {}) {
  if (onlyOwnChats && !opts.own) return;
  if (kind === 'incomingChat') {
    const now = Date.now();
    if (now - lastIncomingAt < 2500) return;
    lastIncomingAt = now;
  }
  void playAlertFile(audio, kind).then((played) => { if (!played) playSynthTone(audio, kind === 'message' ? 'message' : 'newChat'); });
}
function playSynthTone(audio: AudioContext | null, kind: 'newChat' | 'message') {
  if (!audio || audio.state !== 'running') return;
  const now = audio.currentTime;
  const comp = audio.createDynamicsCompressor();
  comp.threshold.value = -10;
  comp.ratio.value = 12;
  comp.connect(audio.destination);
  const tone = (frequency: number, start: number, length: number, type: OscillatorType) => {
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = type;
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.9, start + 0.01);
    if (type === 'square') gain.gain.setValueAtTime(0.9, start + length - 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
    oscillator.connect(gain).connect(comp);
    oscillator.start(start);
    oscillator.stop(start + length + 0.01);
  };
  if (kind === 'message') {
    tone(1568, now, 0.28, 'triangle');
    tone(1047, now + 0.2, 0.45, 'triangle');
    return;
  }
  const notes = [988, 1175, 1319];
  for (let rep = 0; rep < 2; rep++) {
    notes.forEach((frequency, i) => tone(frequency, now + rep * 0.6 + i * 0.13, 0.12, 'square'));
  }
}

// "New Visitor in Queue" (owner rule 2026-10-22): repeats every WAIT_CHIME_MS
// only while a member waits in "Waiting for human" with NO agent assigned —
// every CS is full (or not accepting), so the chat sits in the queue. It stops
// once an agent gets the chat. (Before: any waiting chat, assigned or not,
// until an agent replied.) An assigned agent hears "Incoming Chat" instead.
// "Incoming Chat" when the AI hands a chat to human CS (owner rule
// 2026-10-22): agents get it on their own assignment (AgentAssignedAlerts);
// owners / managers (announceHandoffs) once per new handoff in the list.
const WAIT_CHIME_MS = 3_000;
const WAIT_POLL_MS = 5_000;
//
// The same poll plays the 'message' sound when a customer writes again in a
// chat already "With human" that alerts this user (owner request 2026-10-04).
// The first poll only seeds a silent baseline, so a reload never replays.
// Agents (owner rule 2026-10-22, final): "Incoming Chat" ONLY for the agent —
// CS or Senior — the AI passes the chat to (the 'assigned' push in
// AgentAssignedAlerts); no sound for new chats on the chatbot or for other
// agents' hand-offs.
function useWaitingChime(audioRef: React.MutableRefObject<AudioContext | null>, opts: { announceHandoffs?: boolean; pushMessages?: boolean } = {}): void {
  const announce = !!opts.announceHandoffs;
  // Agents get "New Message" from the live 'message' push instead (instant,
  // also before their first reply) — the poll below would double it.
  const pushMessages = !!opts.pushMessages;
  useEffect(() => {
    let alive = true;
    let waiting = 0;
    let primed = false;
    const lastCustomerAt = new Map<number, string>();
    const seenWaiting = new Set<number>();
    const poll = () => api.traffic().then((r) => {
      if (!alive) return;
      const rows = (r.traffic ?? []).filter((row) => row.alertsMe !== false);
      waiting = rows.filter((row) => row.status === 'waiting' && row.agentId == null).length;
      // A chat newly handed to human CS → "Incoming Chat" once (supervisors).
      let handedOff = false;
      for (const row of rows) {
        if (row.status !== 'waiting') { seenWaiting.delete(row.conversationId); continue; } // a later re-handoff announces again
        if (primed && announce && !seenWaiting.has(row.conversationId)) handedOff = true;
        seenWaiting.add(row.conversationId);
      }
      if (handedOff) playTrafficSound(audioRef.current, 'incomingChat');
      let incoming = false;
      for (const row of rows) {
        if (row.status !== 'human' || !row.latestCustomerAt) continue;
        const prev = lastCustomerAt.get(row.conversationId);
        if (primed && prev !== undefined && prev !== row.latestCustomerAt) incoming = true;
        lastCustomerAt.set(row.conversationId, row.latestCustomerAt);
      }
      primed = true;
      if (incoming && !pushMessages) playTrafficSound(audioRef.current, 'message');
    }).catch(() => {});
    poll();
    const pollTimer = window.setInterval(poll, WAIT_POLL_MS);
    const chimeTimer = window.setInterval(() => { if (waiting > 0) playTrafficSound(audioRef.current, 'queue'); }, WAIT_CHIME_MS);
    const offChanged = onChatsChanged(poll); // live push → chime state now, not on the next poll
    return () => { alive = false; window.clearInterval(pollTimer); window.clearInterval(chimeTimer); offChanged(); };
  }, [audioRef, announce, pushMessages]);
}

// Mounted at page level, so all signed-in roles receive new-chat alerts no
// matter which menu is open. The first response seeds a silent baseline.
//
// Owner decision 2026-09-29: no in-page toast stack — it covered the open
// conversation. New activity now only plays the sound and raises the
// browser's own desktop notification (top-right of the screen).
export function TrafficAlerts({ user }: { user: string }) {
  const seenRef = useRef<Set<string>>(new Set());
  const primedRef = useRef(false);
  const audioRef = useRef<AudioContext | null>(null);
  useWaitingChime(audioRef, { announceHandoffs: true });

  useEffect(() => {
    // v2 keys activity by customer-message timestamp, because Telegram and
    // sandbox sessions reuse a conversation id instead of creating a new one.
    const storageKey = `aics_traffic_activity_seen_v2_PH_${user}`;
    try {
      seenRef.current = new Set(JSON.parse(localStorage.getItem(storageKey) ?? '[]'));
      primedRef.current = seenRef.current.size > 0;
    } catch { seenRef.current = new Set(); }

    // Browsers require one user gesture before sound/desktop notifications.
    const unlock = () => {
      try {
        audioRef.current ??= new AudioContext();
        void audioRef.current.resume();
        preloadSounds(audioRef.current);
      } catch { /* in-app notification still works */ }
      if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
    };
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });

    let alive = true;
    const poll = () => api.traffic().then((r) => {
      if (!alive) return;
      const fresh: TrafficAlert[] = [];
      // A conversation with no earlier seen key is a NEW chat; otherwise the
      // activity is a follow-up message and gets the distinct 'message' sound.
      const knownConvs = new Set([...seenRef.current].map((k) => k.split(':')[0]));
      let newChat = false;
      let newIsReturning = false;
      for (const row of r.traffic ?? []) {
        if (row.status !== 'chatbot') continue;
        if (!row.latestCustomerAt) continue;
        const key = `${row.conversationId}:${row.latestCustomerAt}`;
        if (seenRef.current.has(key)) continue;
        if (primedRef.current) {
          fresh.push({ key, row });
          if (!knownConvs.has(String(row.conversationId))) { newChat = true; if (row.returning) newIsReturning = true; }
        }
        seenRef.current.add(key);
      }
      try { localStorage.setItem(storageKey, JSON.stringify([...seenRef.current].slice(-500))); } catch { /* ignore */ }
      if (fresh.length) {
        playTrafficSound(audioRef.current, newChat ? (newIsReturning ? 'returningVisitor' : 'newVisitor') : 'message');
        if ('Notification' in window && Notification.permission === 'granted') {
          for (const item of fresh) new Notification(knownConvs.has(String(item.row.conversationId)) ? 'New message' : 'New chat', {
            body: `${item.row.brand ?? item.row.channel}: ${item.row.lastText ?? item.row.customer}`,
            tag: item.key,
          });
        }
      }
      primedRef.current = true;
    }).catch(() => {});
    poll();
    const timer = window.setInterval(poll, 10_000);
    // Owners/managers get the live 'traffic' push too (owner 2026-10-19: a new
    // chat showed ~5 s late) — the poll above stays as the fallback.
    const offChanged = onChatsChanged(poll);
    const closeStream = connectLiveEvents(api.agentEventsUrl(), () => {});
    return () => {
      alive = false;
      window.clearInterval(timer);
      offChanged();
      closeStream();
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
      void audioRef.current?.close();
    };
  }, [user]);

  return null;
}

type AgentAlert = { key: string; conversationId: number; chatId: string };

// Live "a chat was just assigned to you" toast for an agent's own dashboard —
// pushed instantly via SSE (see src/admin/agent-events.ts / the
// /agent-events route) instead of waiting on a poll. Mirrors TrafficAlerts'
// toast/sound pattern (that one is owner/manager-only, this is agent-only —
// see the role check in page.tsx). It also owns the tab's event stream
// (connectLiveEvents), whose pushes make the list views refetch at once.
export function AgentAssignedAlerts({ user }: { user: string }) {
  const [alerts, setAlerts] = useState<AgentAlert[]>([]);
  const audioRef = useRef<AudioContext | null>(null);
  useWaitingChime(audioRef, { pushMessages: true });
  useEffect(() => {
    api.me().then((m) => {
      onlyOwnChats = m.agent?.level === 'senior';
    }).catch(() => {});
  }, [user]);
  // Missed-chat switch-off (owner request 2026-10-01): the agent didn't reply
  // to an assigned chat within 1 min, it went to another agent, and they were
  // set to "not accepting". A banner + the sound every 3 s keep going until
  // they press "I'm back" (status → accepting, which clears it server-side).
  // Read from the server too, so it survives a reload.
  const [missed, setMissed] = useState<{ at: string; conv: number | null; afterSec?: number | null } | null>(null);
  const missedRef = useRef(missed);
  missedRef.current = missed;
  useEffect(() => {
    let alive = true;
    const check = () => api.agentMissed().then((r) => { if (alive) setMissed(r.missedAt ? { at: r.missedAt, conv: r.conversationId, afterSec: r.afterSec } : null); }).catch(() => {});
    void check();
    const poll = window.setInterval(check, 10_000);
    const chime = window.setInterval(() => { if (missedRef.current) playTrafficSound(audioRef.current, 'incomingChat'); }, 3_000);
    return () => { alive = false; window.clearInterval(poll); window.clearInterval(chime); };
  }, [user]);
  const imBack = async () => {
    const r = await api.updateAgentProfile({ status: 'accepting' });
    if (r.ok) setMissed(null);
  };

  useEffect(() => {
    const unlock = () => {
      try {
        audioRef.current ??= new AudioContext();
        void audioRef.current.resume();
        preloadSounds(audioRef.current);
      } catch { /* in-app toast still works */ }
      if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
    };
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });

    const closeStream = connectLiveEvents(api.agentEventsUrl(), (event) => {
      if (event.type === 'traffic') return; // handled in connectLiveEvents
      if (event.type === 'missed') {
        setMissed({ at: new Date().toISOString(), conv: event.conversationId });
        playTrafficSound(audioRef.current);
        if ('Notification' in window && Notification.permission === 'granted') {
          new Notification('You missed a chat', { body: `Conversation #${event.conversationId} went to another agent. You are now set to Not accepting.`, tag: `missed-${event.conversationId}` });
        }
        return;
      }
      if (event.type === 'message') {
        // A customer wrote in one of my chats: list + open chat refresh now,
        // and "New Message Notification" (owner 2026-10-22, CS and Senior).
        announceChanged([event.conversationId]);
        playTrafficSound(audioRef.current, 'message', { own: true });
        return;
      }
      // The chat list refreshes now, not on its next 10 s poll (FRT, owner 2026-10-18).
      announceChanged([]);
      const key = `${event.conversationId}:${Date.now()}`;
      setAlerts((current) => [...current, { key, conversationId: event.conversationId, chatId: event.chatId }]);
      // Handed over after another agent missed it: "Agent idle, chat handover" (owner 2026-10-21).
      playTrafficSound(audioRef.current, event.handoverFrom ? 'chatHandover' : 'incomingChat', { own: true });
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification(event.handoverFrom ? 'Chat handed over to you' : 'New chat assigned to you', { body: event.handoverFrom ? `Conversation #${event.conversationId} — ${event.handoverFrom} didn't reply in time.` : `Conversation #${event.conversationId}`, tag: key });
      }
    });

    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
      closeStream();
      void audioRef.current?.close();
    };
  }, [user]);

  useEffect(() => {
    if (!alerts.length) return;
    const timer = window.setTimeout(() => setAlerts((current) => current.slice(1)), 7000);
    return () => window.clearTimeout(timer);
  }, [alerts]);

  return <div className="fixed left-[17rem] top-5 z-[70] flex flex-col items-start gap-2 pointer-events-none">
    {missed && <div className="pointer-events-auto w-[360px] rounded-xl border border-red-300 bg-red-50 px-4 py-3 shadow-xl">
      <div className="flex items-center gap-2 text-xs font-bold text-red-700"><span className="h-2 w-2 rounded-full bg-red-500 animate-pulse" /> You missed a chat</div>
      <div className="mt-1 text-sm text-slate-800">{missed.conv ? `Conversation #${missed.conv}` : 'A chat'} wasn't answered {missed.afterSec ? `within ${missed.afterSec >= 60 && missed.afterSec % 60 === 0 ? `${missed.afterSec / 60} minute${missed.afterSec === 60 ? '' : 's'}` : `${missed.afterSec} seconds`}` : 'in time'} and went to another agent. You're now set to <b>Not accepting</b>.</div>
      <button onClick={imBack} className="mt-2 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-500">I'm back — accept chats</button>
    </div>}
    {alerts.map((alert) => <button key={alert.key} onClick={() => setAlerts((current) => current.filter((x) => x.key !== alert.key))}
      className="pointer-events-auto w-[330px] rounded-xl border border-indigo-200 bg-white px-4 py-3 text-left shadow-xl hover:-translate-y-0.5 transition">
      <div className="flex items-center gap-2 text-xs font-bold text-indigo-700"><span className="h-2 w-2 rounded-full bg-indigo-500 animate-pulse" /> New chat assigned to you</div>
      <div className="mt-1 truncate text-sm font-semibold text-slate-800">Conversation #{alert.conversationId}</div>
    </button>)}
  </div>;
}

// Where the chat comes from (owner request 2026-10-03): Telegram bot, or for a
// web chat the visitor's device — desktop / mobile / tablet, plus "in Telegram"
// etc. when the link was opened in an app's built-in browser. Full detail on hover.
function SourceTag({ row }: { row: TrafficRow }) {
  if (row.channel === 'telegram') return <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700">✈ Telegram</span>;
  if (row.channel === 'whatsapp') return <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">WhatsApp</span>;
  if (row.channel === 'line') return <span className="rounded bg-green-50 px-1.5 py-0.5 text-[10px] font-semibold text-green-700">LINE</span>;
  if (!row.isSandbox) return null;
  const icon = row.deviceType === 'desktop' ? '🖥' : row.deviceType ? '📱' : '';
  const inApp = row.device?.match(/· in (.+)$/)?.[1];
  const label = row.deviceType ? `${row.deviceType[0]!.toUpperCase()}${row.deviceType.slice(1)}${inApp ? ` · ${inApp}` : ''}` : 'web';
  return <span title={row.device ? `Web chat · ${row.device}` : 'Web chat'} className="text-[10px] text-slate-500">· {icon} {label}</span>;
}

// Traffic archive (owner request 2026-10-03): "Move to archive" under the AI
// handoff summary; in the Archive tab it restores the chat instead.
function ArchiveButton({ archived, onClick, compact = false }: { archived: boolean; onClick: () => void; compact?: boolean }) {
  return (
    <button onClick={onClick} title={archived ? 'Move this chat back to Traffic' : 'Move this chat to the archive'}
      className={`${compact ? 'px-3 py-1.5 text-xs' : 'w-full px-3 py-2 text-sm'} rounded-xl border font-semibold transition-colors ${archived ? 'border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'}`}>
      {archived ? '↩ Restore from archive' : '🗄 Move to archive'}
    </button>
  );
}

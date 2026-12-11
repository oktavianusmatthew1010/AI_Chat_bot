'use client';
// "Agents online" pill (owner request 2026-10-03): how many agents have the
// dashboard open right now, with a click-open list of who, their status and
// load. Shown in the top bar and on Traffic. An agent sees their own teams only.
import React, { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { agentStatusMeta } from '../lib/agent-status';

type Summary = Awaited<ReturnType<typeof api.agentsOnline>>;

const MAX_FACES = 5;
const FACE_COLORS = ['#2557d6', '#8b5cf6', '#1d45b0', '#7c3aed', '#2563eb', '#0ea5e9', '#a855f7', '#db2777'];
function faceColor(name: string): string {
  let h = 0; for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return FACE_COLORS[h % FACE_COLORS.length]!;
}
function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const t = parts.length > 1 ? parts[0]![0]! + parts[1]![0]! : (parts[0] ?? '?').slice(0, 2);
  return t.toUpperCase();
}

export function AgentsOnlinePill({ compact = false, variant }: { compact?: boolean; variant?: 'header' }) {
  const [data, setData] = useState<Summary | null>(null);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let stop = false;
    const load = () => { if (document.visibilityState === 'visible') api.agentsOnline().then((r) => { if (!stop && r.ok) setData(r); }).catch(() => {}); };
    load();
    const t = setInterval(load, 15_000);
    return () => { stop = true; clearInterval(t); };
  }, []);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDoc); document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);
  if (!data) return variant === 'header' ? <span className="grid h-8 w-8 place-items-center rounded-full bg-slate-100 text-xs text-slate-400">…</span> : null;
  const n = data.online;
  return (
    <div ref={box} className="relative">
      {variant === 'header' ? (
        // Avatar stack (owner mockup 2026-10-06): online agents as overlapping
        // circles with a status dot, then the total online.
        <button type="button" onClick={() => setOpen((o) => !o)} aria-label={`${n} agent${n === 1 ? '' : 's'} online — show who`}
          title={`${n} agent${n === 1 ? '' : 's'} online · ${data.accepting} accepting chats — click for details`}
          className="flex items-center rounded-full p-0.5 pr-1 transition hover:bg-slate-100">
          <span className="flex items-center">
            {data.agents.slice(0, MAX_FACES).map((a, i) => (
              <span key={a.id} className={`relative ${i ? '-ml-2' : ''} ${i >= 3 ? 'hidden sm:inline-block' : 'inline-block'}`} style={{ zIndex: MAX_FACES - i }}
                title={`${a.name} · ${agentStatusMeta(a.status).label} · ${a.openChats}/${a.cap} chats`}>
                {a.avatarUrl
                  ? <img src={a.avatarUrl} alt="" className="h-8 w-8 rounded-full object-cover ring-2 ring-white" />
                  : <span className="grid h-8 w-8 place-items-center rounded-full text-[11px] font-bold text-white ring-2 ring-white" style={{ background: faceColor(a.name) }}>{initials(a.name)}</span>}
                <span className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full ring-2 ring-white ${agentStatusMeta(a.status).dot}`} />
              </span>
            ))}
          </span>
          <span className={`${n ? '-ml-2' : ''} relative grid h-8 min-w-[2rem] place-items-center rounded-full px-1.5 text-xs font-bold tabular-nums ring-2 ring-white ${n ? 'bg-slate-200 text-slate-700' : 'bg-slate-100 text-slate-400'}`}
            title={`${n} online`}>{n}</span>
        </button>
      ) : (
        <button type="button" onClick={() => setOpen((o) => !o)} title={`${n} agent${n === 1 ? '' : 's'} online · ${data.accepting} accepting chats`}
          className={`inline-flex items-center gap-1.5 rounded-full font-semibold ${compact ? 'px-2 py-1 text-[11px]' : 'px-3 py-1.5 text-xs'} ${n ? 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100' : 'bg-slate-100 text-slate-500 hover:bg-slate-200'}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${n ? 'bg-emerald-500' : 'bg-slate-400'}`} />
          {compact ? 'Agents' : 'Agents online'}
          <span className={`rounded-full px-1.5 py-px text-[11px] font-bold tabular-nums ${n ? 'bg-emerald-600 text-white' : 'bg-slate-300 text-slate-700'}`}>{n}</span>
        </button>
      )}
      {open && (
        <div className="absolute right-0 top-full z-[90] mt-1.5 w-72 rounded-xl border border-slate-200 bg-white shadow-xl">
          <div className="border-b border-slate-100 px-3 py-2">
            <div className="text-xs font-semibold text-slate-800">{n} of {data.total} agent{data.total === 1 ? '' : 's'} online</div>
            <div className="mt-0.5 text-[11px] text-slate-500"><b className="text-emerald-700">{data.accepting}</b> accepting · <b className="text-red-600">{data.notAccepting}</b> not accepting · <b className="text-slate-700">{data.freeSlots}</b> free chat slot{data.freeSlots === 1 ? '' : 's'}</div>
          </div>
          <div className="max-h-72 overflow-y-auto py-1">
            {data.agents.map((a) => {
              const m = agentStatusMeta(a.status);
              return (
                <div key={a.id} className="flex items-center gap-2 px-3 py-1.5">
                  {a.avatarUrl ? <img src={a.avatarUrl} alt="" className="h-7 w-7 rounded-full object-cover" /> : <span className="grid h-7 w-7 place-items-center rounded-full bg-indigo-100 text-[11px] font-bold text-indigo-700">{a.name.slice(0, 1).toUpperCase()}</span>}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold text-slate-800">{a.name}</div>
                    <div className="truncate text-[10px] text-slate-400">{a.groups.join(', ') || 'no group'}</div>
                  </div>
                  <div className="text-right">
                    <span className={`rounded border px-1.5 py-px text-[9px] font-bold tracking-wide ${m.soft}`}>{m.short}</span>
                    <div className="mt-0.5 text-[10px] tabular-nums text-slate-500">{a.openChats}/{a.cap} chats</div>
                  </div>
                </div>
              );
            })}
            {!n && <div className="px-3 py-4 text-center text-xs text-slate-400">No agent has the dashboard open right now.</div>}
          </div>
          <div className="border-t border-slate-100 px-3 py-1.5 text-[10px] text-slate-400">Online = dashboard open now. Refreshes every 15 s.</div>
        </div>
      )}
    </div>
  );
}

'use client';
// Profile button + menu at the bottom of the left menu (owner request
// 2026-10-03, LiveChat-style): who is signed in, the agent's "Accept chats"
// switch, shortcuts, and Log out. Only options this console really has.
import React, { useEffect, useRef, useState } from 'react';
import { api, AGENT_REASON_LABELS, type AgentStatus, type AgentStatusReason, type Role } from '../lib/api';
import { agentStatusMeta } from '../lib/agent-status';

export function ProfileMenu({ username, role, slim, onOpenView, onLoggedOut }: {
  username: string; role: Role; slim: boolean;
  onOpenView: (view: 'profile' | 'settings') => void;
  onLoggedOut: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [agent, setAgent] = useState<{ name: string; status: AgentStatus; statusReason?: string | null; avatarUrl: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const isAgent = role === 'agent';
  const initials = (agent?.name || username || '?').slice(0, 2).toUpperCase();

  const loadAgent = () => { if (isAgent) api.agentProfile().then((r) => r.ok && setAgent(r.agent)).catch(() => {}); };
  useEffect(loadAgent, [isAgent]);
  useEffect(() => { if (open) { setErr(''); loadAgent(); } else { setPw(null); setPwMsg(null); } }, [open]);
  // Close on a click outside or Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown); document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  // Not accepting needs a reason (ReqAI TKT-0764); while not accepting the
  // reason can be changed directly, without becoming available in between.
  const [askReason, setAskReason] = useState(false);
  const setStatus = async (patch: { status?: 'accepting' | 'not_accepting' | 'off_duty'; statusReason?: AgentStatusReason }) => {
    setBusy(true); setErr('');
    const r = await api.updateAgentProfile(patch).catch(() => ({ ok: false } as { ok: boolean; reason?: string }));
    setBusy(false); setAskReason(false);
    if (!r.ok) { setErr((r as { reason?: string }).reason ?? 'Could not change your status.'); return; }
    loadAgent();
  };
  const setAccepting = async (on: boolean) => {
    if (on) return setStatus({ status: 'accepting' });
    setAskReason(true); // pick the reason first
  };
  const pickReason = (why: AgentStatusReason | 'off_duty') =>
    why === 'off_duty' ? setStatus({ status: 'off_duty' })
      : agent?.status === 'not_accepting' ? setStatus({ statusReason: why }) : setStatus({ status: 'not_accepting', statusReason: why });
  const [pw, setPw] = useState<{ current: string; next: string; again: string } | null>(null);
  const [pwMsg, setPwMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const savePassword = async () => {
    if (!pw) return;
    if (pw.next !== pw.again) { setPwMsg({ ok: false, text: 'Password baru dan ulangannya tidak sama.' }); return; }
    setBusy(true); setPwMsg(null);
    const r = await api.changeOwnPassword(pw.current, pw.next).catch(() => ({ ok: false } as { ok: boolean; reason?: string }));
    setBusy(false);
    if (!r.ok) { setPwMsg({ ok: false, text: r.reason ?? 'Password gagal diubah.' }); return; }
    setPw(null); setPwMsg({ ok: true, text: 'Password sudah diubah.' });
  };
  const logout = async () => { setBusy(true); await api.logout().catch(() => {}); onLoggedOut(); };

  const avatar = (size: string) => agent?.avatarUrl
    ? <img src={agent.avatarUrl} alt="" className={`${size} rounded-full object-cover shrink-0`} />
    : <span className={`${size} rounded-full bg-indigo-600 text-white flex items-center justify-center text-xs font-bold shrink-0`}>{initials}</span>;
  const st = agent ? agentStatusMeta(agent.status) : null;
  const item = 'w-full flex items-center justify-between gap-3 px-4 py-2.5 text-sm text-slate-700 hover:bg-slate-50 text-left';

  return (
    <div ref={ref} className="relative border-t border-line">
      <button onClick={() => setOpen((v) => !v)} title={`${username} · ${role}`} aria-haspopup="menu" aria-expanded={open}
        className={`w-full flex items-center gap-2.5 p-3 hover:bg-slate-100 transition-colors ${slim ? 'md:p-2 md:justify-center' : ''} ${open ? 'bg-slate-100' : ''}`}>
        <span className="relative">
          {avatar('w-8 h-8')}
          {st && <span className={`absolute -right-0.5 -bottom-0.5 h-3 w-3 rounded-full border-2 border-white ${st.dot}`} />}
        </span>
        <span className={`flex-1 min-w-0 text-left ${slim ? 'md:hidden' : ''}`}>
          <span className="block text-xs font-medium text-slate-800 truncate">{agent?.name || username}</span>
          <span className="block text-[11px] text-slate-400 capitalize">{role}</span>
        </span>
      </button>

      {open && (
        <div role="menu" className="absolute z-50 w-72 bottom-full left-2 mb-2 md:bottom-2 md:left-full md:ml-2 md:mb-0 rounded-xl border border-slate-200 bg-white shadow-2xl shadow-slate-900/15 py-2 text-left">
          <div className="flex items-center gap-3 px-4 pt-2 pb-3 border-b border-slate-100">
            {avatar('w-11 h-11')}
            <div className="min-w-0">
              <div className="text-sm font-semibold text-slate-900 truncate">{agent?.name || username}</div>
              <div className="text-xs text-slate-500 truncate">{username}</div>
              <div className="text-[11px] text-slate-400 capitalize">{role}</div>
            </div>
          </div>

          {isAgent && agent && (
            <div className="px-4 py-3 border-b border-slate-100">
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm text-slate-700">Accept chats</span>
                <button role="switch" aria-checked={agent.status === 'accepting'} disabled={busy} onClick={() => void setAccepting(agent.status !== 'accepting')}
                  className={`relative h-6 w-11 rounded-full transition-colors disabled:opacity-50 ${agent.status === 'accepting' ? 'bg-emerald-500' : 'bg-slate-300'}`}>
                  <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${agent.status === 'accepting' ? 'left-[22px]' : 'left-0.5'}`} />
                </button>
              </div>
              {st && <div className="mt-1 text-[11px] font-bold tracking-wide" style={{ color: st.hex }}>{st.label}{agent.status === 'not_accepting' && agent.statusReason ? ` · ${AGENT_REASON_LABELS[agent.statusReason] ?? agent.statusReason}` : ''}</div>}
              {(askReason || agent.status === 'not_accepting' || agent.status === 'off_duty') && (
                <div className="mt-2">
                  <div className="text-[11px] text-slate-500 mb-1">{askReason ? 'Why are you not accepting chats?' : 'Reason'}</div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(['personal_break', 'scheduled_break', 'meeting', 'off_duty'] as const).map((why) => {
                      const active = why === 'off_duty' ? agent.status === 'off_duty' : agent.status === 'not_accepting' && agent.statusReason === why;
                      return (
                        <button key={why} type="button" disabled={busy || active} onClick={() => void pickReason(why)}
                          className={`rounded-lg border px-2 py-1 text-[11px] text-left disabled:opacity-60 ${active ? 'border-indigo-500 bg-indigo-50 text-indigo-700 font-semibold' : 'border-slate-200 text-slate-700 hover:bg-slate-50'}`}>
                          {why === 'off_duty' ? 'Off Duty' : AGENT_REASON_LABELS[why]}
                        </button>
                      );
                    })}
                  </div>
                  {askReason && <button type="button" className="mt-1 text-[11px] text-slate-500 underline" onClick={() => setAskReason(false)}>Cancel</button>}
                </div>
              )}
              {err && <div className="mt-1 text-[11px] text-red-600">{err}</div>}
            </div>
          )}

          <div className="py-1 border-b border-slate-100">
            {isAgent
              ? <button role="menuitem" className={item} onClick={() => { setOpen(false); onOpenView('profile'); }}><span>My profile</span><span className="text-slate-400">👤</span></button>
              : <button role="menuitem" className={item} onClick={() => { setOpen(false); onOpenView('settings'); }}><span>Settings</span><span className="text-slate-400">⚙</span></button>}
            {/* Every user can change their own password (JAVA QA ADM-013). */}
            {!pw && <button role="menuitem" className={item} onClick={() => { setPwMsg(null); setPw({ current: '', next: '', again: '' }); }}><span>Ubah password</span><span className="text-slate-400">🔑</span></button>}
            {pw && (
              <form className="space-y-2 px-4 py-2.5" onSubmit={(e) => { e.preventDefault(); void savePassword(); }}>
                {([['current', 'Password lama', 'current-password'], ['next', 'Password baru (min. 8 karakter)', 'new-password'], ['again', 'Ulangi password baru', 'new-password']] as const).map(([k, label, ac]) => (
                  <label key={k} className="block text-[11px] text-slate-500">{label}
                    <input type="password" required minLength={k === 'current' ? undefined : 8} autoComplete={ac} value={pw[k]} disabled={busy}
                      onChange={(e) => setPw({ ...pw, [k]: e.target.value })} className="mt-0.5 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800" />
                  </label>
                ))}
                <div className="flex gap-2">
                  <button type="submit" disabled={busy} className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">Simpan</button>
                  <button type="button" disabled={busy} className="text-xs text-slate-500 hover:underline" onClick={() => { setPw(null); setPwMsg(null); }}>Batal</button>
                </div>
              </form>
            )}
            {pwMsg && <div role="status" className={`px-4 pb-1 text-[11px] ${pwMsg.ok ? 'text-emerald-600' : 'text-red-600'}`}>{pwMsg.text}</div>}
          </div>
          <div className="pt-1">
            <button role="menuitem" disabled={busy} onClick={() => void logout()} className={`${item} text-red-600 hover:bg-red-50 disabled:opacity-50`}>
              <span className="font-semibold">Log out</span><span>⎋</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

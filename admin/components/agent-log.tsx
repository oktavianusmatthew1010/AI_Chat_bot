'use client';
// Agent Log (owner request 2026-10-06): who is logged in, whether their
// dashboard is open and in front, active or idle, and ready for chats — plus
// the event history and the idle-alert setting. Server: src/admin/agent-activity.ts.
import React, { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { agentStatusMeta } from '../lib/agent-status';
import { showToast } from '../lib/toast';
import { playAlertFile, getSoundPrefs } from '../lib/sounds';
import { Card } from './charts';
import { downloadCsv } from './agent-reports';
import { reportToday, getReportTz, reportOffsetMs } from '../lib/report-tz';

// ── Agent dashboard: heartbeat (mounted for agents only) ─────────────────────
// Activity = the whole COMPUTER (owner request 2026-10-12: agents switch tabs
// between chat platforms, so input on this tab alone under-reports them).
// Chrome's Idle Detection API reports keyboard/mouse activity anywhere on the
// computer, even with this tab in the background; it needs a one-time
// permission (prompted below). Without it (denied / other browser) we fall
// back to input on the dashboard itself. The server only counts idle while
// the agent is ACCEPTING CHATS (src/admin/agent-activity.ts).
type IdleState = { userState: 'active' | 'idle' | null; screenState: 'locked' | 'unlocked' | null };
type IdleDetectorLike = IdleState & EventTarget & { start(o: { threshold: number; signal: AbortSignal }): Promise<void> };
type IdleDetectorCtor = { new(): IdleDetectorLike; requestPermission(): Promise<'granted' | 'denied'> };
const idleDetectorCtor = (): IdleDetectorCtor | null =>
  typeof window !== 'undefined' && 'IdleDetector' in window ? (window as unknown as { IdleDetector: IdleDetectorCtor }).IdleDetector : null;
// Chrome's minimum threshold. "active" = input somewhere in the last minute.
const SYSTEM_IDLE_THRESHOLD_MS = 60_000;

export function AgentHeartbeat() {
  const [perm, setPerm] = useState<'unsupported' | 'prompt' | 'granted' | 'denied'>(() => (idleDetectorCtor() ? 'prompt' : 'unsupported'));
  const [hideDenied, setHideDenied] = useState(() => { try { return sessionStorage.getItem('aics.idleDetect.hide') === '1'; } catch { return false; } });
  const systemRef = useRef<{ on: boolean; active: boolean }>({ on: false, active: false });
  const sendRef = useRef<() => void>(() => {});
  const permRef = useRef(perm);
  permRef.current = perm;

  // Check an earlier grant without prompting.
  useEffect(() => {
    if (!idleDetectorCtor() || !navigator.permissions?.query) return;
    navigator.permissions.query({ name: 'idle-detection' as PermissionName })
      .then((st) => { setPerm(st.state === 'granted' ? 'granted' : st.state === 'denied' ? 'denied' : 'prompt'); st.onchange = () => setPerm(st.state === 'granted' ? 'granted' : st.state === 'denied' ? 'denied' : 'prompt'); })
      .catch(() => {});
  }, []);

  useEffect(() => {
    let lastInput = Date.now();
    let lastSent = 0;
    const send = () => {
      const sys = systemRef.current;
      // System detector says someone is using the computer → active right now.
      if (sys.on && sys.active) lastInput = Math.max(lastInput, Date.now());
      lastSent = Date.now();
      void api.agentHeartbeat(document.visibilityState === 'visible', new Date(lastInput).toISOString(), sys.on ? 'system' : 'page', permRef.current).catch(() => {});
    };
    sendRef.current = send;
    // Any real input on the dashboard counts too; throttle pointer moves.
    const onInput = () => { const was = lastInput; lastInput = Date.now(); if (Date.now() - lastSent > 60_000 || lastInput - was > 60_000) send(); };
    const evs: Array<keyof WindowEventMap> = ['keydown', 'pointerdown', 'wheel', 'touchstart', 'focus'];
    let moveT = 0;
    const onMove = () => { const n = Date.now(); if (n - moveT > 5000) { moveT = n; onInput(); } };
    evs.forEach((e) => window.addEventListener(e, onInput, { passive: true }));
    window.addEventListener('pointermove', onMove, { passive: true });
    const onVis = () => send();
    document.addEventListener('visibilitychange', onVis);
    send();
    const t = window.setInterval(send, 30_000);
    return () => { evs.forEach((e) => window.removeEventListener(e, onInput)); window.removeEventListener('pointermove', onMove); document.removeEventListener('visibilitychange', onVis); window.clearInterval(t); };
  }, []);

  // Whole-computer activity once permission is granted.
  useEffect(() => {
    const Ctor = idleDetectorCtor();
    if (!Ctor || perm !== 'granted') return;
    const ac = new AbortController();
    const det = new Ctor();
    const apply = () => {
      const active = det.userState === 'active' && det.screenState !== 'locked';
      const was = systemRef.current.active;
      systemRef.current = { on: true, active };
      if (active !== was) sendRef.current();
    };
    det.addEventListener('change', apply);
    det.start({ threshold: SYSTEM_IDLE_THRESHOLD_MS, signal: ac.signal })
      .then(apply)
      .catch(() => { systemRef.current = { on: false, active: false }; });
    return () => { ac.abort(); systemRef.current = { on: false, active: false }; };
  }, [perm]);

  // The admin's board shows WHY an agent is on "dashboard only" — re-send on change.
  useEffect(() => { sendRef.current(); }, [perm]);

  const enable = async () => {
    const Ctor = idleDetectorCtor(); if (!Ctor) return;
    try { setPerm(await Ctor.requestPermission()); } catch { setPerm('denied'); }
  };
  if (perm === 'prompt') {
    return (
      <div className="fixed bottom-4 left-4 z-40 max-w-sm rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 shadow-lg">
        <div className="font-semibold">Allow activity detection</div>
        <div className="mt-1 text-xs">So working in other tabs or apps (e.g. other chat platforms) counts as active, not idle. Only “active / idle” is shared — never what you type or which app you use.</div>
        <button type="button" onClick={() => void enable()} className="mt-2 rounded-md bg-amber-600 px-3 py-1 text-xs font-semibold text-white">Allow</button>
      </div>
    );
  }
  if (perm === 'denied' && !hideDenied) {
    return (
      <div className="fixed bottom-4 left-4 z-40 max-w-sm rounded-xl border border-slate-300 bg-white p-3 text-xs text-slate-700 shadow-lg">
        Activity detection is blocked, so only activity on this dashboard counts. To allow it: click the icon left of the address bar → Site settings → <b>Idle detection</b> → Allow, then reload.
        <button type="button" onClick={() => { setHideDenied(true); try { sessionStorage.setItem('aics.idleDetect.hide', '1'); } catch { /* storage blocked */ } }} className="ml-2 font-semibold text-indigo-600">Dismiss</button>
      </div>
    );
  }
  return null;
}

// ── Admin (owner) only: idle alerts (popup + spoken "Agent idle" + desktop notification) ──
// Owner request 2026-10-07: the alert says "Agent idle" in a woman's voice
// (admin/public/sounds/agent-idle.wav) instead of the incoming-chat chime,
// and only the admin gets it. If the file can't play, the browser's own
// speech says it, preferring a female voice.
function speakAgentIdle(phrase = 'Agent idle'): void {
  try {
    const prefs = getSoundPrefs().off;
    if ((phrase === 'Agent idle' ? prefs.agentIdle : prefs.chatHandover) || !('speechSynthesis' in window)) return;
    const u = new SpeechSynthesisUtterance(phrase);
    const voices = window.speechSynthesis.getVoices().filter((v) => v.lang.startsWith('en'));
    u.voice = voices.find((v) => /female|woman|samantha|zira|susan|karen|victoria|google us english|aria|jenny/i.test(v.name)) ?? voices[0] ?? null;
    u.rate = 0.95;
    window.speechSynthesis.speak(u);
  } catch { /* no speech — the popup still shows */ }
}

export function AgentIdleAlerts() {
  const ctx = useRef<AudioContext | null>(null);
  useEffect(() => {
    const unlock = () => { try { ctx.current ??= new AudioContext(); void ctx.current.resume(); } catch { /* no sound */ } };
    window.addEventListener('pointerdown', unlock, { once: true });
    let since = 0; let alive = true;
    const poll = () => api.agentLogAlerts(since).then((r) => {
      if (!alive || !r.ok) return;
      for (const a of r.alerts) {
        const text = `⏰ ${a.agent} has been idle for ${a.idleMinutes} min${a.status === 'accepting' ? ' while accepting chats' : ''}.`;
        showToast(text, 'error');
        if ('Notification' in window && Notification.permission === 'granted') new Notification('Agent idle', { body: text, tag: `idle-${a.id}` });
      }
      if (r.alerts.length) void playAlertFile(ctx.current, 'agentIdle').then((played) => { if (!played) speakAgentIdle(); });
      since = Math.max(since, r.lastId);
    }).catch(() => {});
    // Missed-chat handovers (owner 2026-10-21): "Agent idle, chat handover".
    let sinceH = -1; // first poll: high-water mark only
    const pollH = () => api.handoverAlerts(sinceH).then((r) => {
      if (!alive || !r.ok) return;
      for (const a of r.alerts) {
        const text = `🔁 ${a.from} didn't reply in time — chat${a.conversationId ? ` #${a.conversationId}` : ''} ${a.to ? `handed over to ${a.to}` : 'returned to the queue'}.`;
        showToast(text, 'error');
        if ('Notification' in window && Notification.permission === 'granted') new Notification('Agent idle, chat handover', { body: text, tag: `handover-${a.id}` });
      }
      if (r.alerts.length) void playAlertFile(ctx.current, 'chatHandover').then((played) => { if (!played) speakAgentIdle('Agent idle, chat handover'); });
      sinceH = Math.max(sinceH, r.lastId, 0);
    }).catch(() => {});
    void poll(); void pollH();
    const t = window.setInterval(poll, 15_000);
    const tH = window.setInterval(pollH, 5_000);
    return () => { alive = false; window.clearInterval(t); window.clearInterval(tH); window.removeEventListener('pointerdown', unlock); };
  }, []);
  return null;
}

// Why an agent is on "Dashboard only", in words the admin can act on.
const DETECT_HINT: Record<string, string> = {
  prompt: 'not allowed yet — ask the agent to click “Allow” (bottom-left of their dashboard)',
  denied: 'blocked in the browser — Site settings → Idle detection → Allow, then reload',
  unsupported: 'browser can’t detect it — use Chrome or Edge',
  granted: 'allowed — starting',
};

// ── The Agent Log page ───────────────────────────────────────────────────────
const EVENT_LABEL: Record<string, { label: string; cls: string }> = {
  login: { label: 'Logged in', cls: 'bg-emerald-50 text-emerald-700' },
  logout: { label: 'Logged out', cls: 'bg-slate-100 text-slate-600' },
  online: { label: 'Dashboard opened', cls: 'bg-sky-50 text-sky-700' },
  offline: { label: 'Dashboard closed', cls: 'bg-slate-100 text-slate-600' },
  page_away: { label: 'Left the dashboard tab', cls: 'bg-amber-50 text-amber-700' },
  page_back: { label: 'Back on the dashboard tab', cls: 'bg-sky-50 text-sky-700' },
  idle_start: { label: 'Idle', cls: 'bg-red-50 text-red-700' },
  idle_end: { label: 'Active again', cls: 'bg-emerald-50 text-emerald-700' },
  status_accepting: { label: 'ACCEPTING CHATS', cls: 'bg-emerald-50 text-emerald-700' },
  status_not_accepting: { label: 'NOT ACCEPTING', cls: 'bg-red-50 text-red-700' },
  status_off_duty: { label: 'OFF DUTY', cls: 'bg-slate-100 text-slate-600' },
};
const manilaToday = () => reportToday();
const ago = (iso: string | null) => {
  if (!iso) return '—';
  const s = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86_400 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ago` : new Date(iso).toLocaleDateString();
};
const detailText = (ev: string, d: Record<string, any>) =>
  ev === 'idle_start' ? `no activity for ${d.idleMinutes} min (alert at ${d.threshold} min)${d.status ? ` · ${agentStatusMeta(d.status).short}` : ''}`
    : ev === 'idle_end' ? (d.reason === 'status' ? `status changed to ${agentStatusMeta(d.status as string).short} — idle not counted` : d.idleMinutesAfterAlert != null ? `after ${d.idleMinutesAfterAlert} more min` : '') : '';

export function AgentLog() {
  const [board, setBoard] = useState<Awaited<ReturnType<typeof api.agentLogBoard>> | null>(null);
  const [from, setFrom] = useState(manilaToday());
  const [to, setTo] = useState(manilaToday());
  const [agentId, setAgentId] = useState<number | null>(null);
  const [kind, setKind] = useState('');
  const [events, setEvents] = useState<Awaited<ReturnType<typeof api.agentLogEvents>>['events'] | null>(null);
  const [mins, setMins] = useState(5);
  const [, tick] = useState(0);
  const loadBoard = () => api.agentLogBoard().then((r) => { if (r.ok) { setBoard(r); setMins(r.thresholdMin); } }).catch(() => {});
  useEffect(() => { void loadBoard(); const t = setInterval(loadBoard, 15_000); const c = setInterval(() => tick((n) => n + 1), 10_000); return () => { clearInterval(t); clearInterval(c); }; }, []);
  useEffect(() => {
    setEvents(null);
    api.agentLogEvents({ from, to, agentId, event: kind || null }).then((r) => setEvents(r.ok ? r.events : [])).catch(() => setEvents([]));
  }, [from, to, agentId, kind]);
  const saveSettings = async (patch: { minutes?: number; enabled?: boolean }) => {
    try {
      if (patch.minutes !== undefined) await api.setConfig('agent_idle_alert_minutes', patch.minutes);
      if (patch.enabled !== undefined) await api.setConfig('agent_idle_alert_enabled', patch.enabled);
      showToast(patch.enabled === false ? 'Idle alerts turned off.' : 'Saved successfully — idle alert settings updated.');
      void loadBoard();
    } catch { showToast('Could not save the setting.', 'error'); }
  };
  const agents = board?.agents ?? [];
  const counts = {
    online: agents.filter((a) => a.online).length,
    ready: agents.filter((a) => a.online && a.status === 'accepting' && !a.idle).length,
    idle: agents.filter((a) => a.idle).length,
    away: agents.filter((a) => a.online && a.pageVisible === false).length,
    notReady: agents.filter((a) => a.loggedIn && (a.status !== 'accepting' || !a.online)).length,
  };
  const exportCsv = () => downloadCsv(`agent-log-${from}_${to}.csv`, [
    [`Time (${getReportTz()})`, 'Agent', 'Event', 'Detail'],
    ...(events ?? []).map((e) => [new Date(Date.parse(e.at) + reportOffsetMs()).toISOString().slice(0, 19).replace('T', ' '), e.agent, EVENT_LABEL[e.event]?.label ?? e.event, detailText(e.event, e.detail)]),
  ]);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {[['Dashboard open', counts.online, 'text-slate-900'], ['Ready for chats', counts.ready, 'text-emerald-600'], [`Idle ≥ ${board?.thresholdMin ?? 5} min`, counts.idle, counts.idle ? 'text-red-600' : 'text-slate-900'], ['Dashboard in background', counts.away, counts.away ? 'text-amber-600' : 'text-slate-900'], ['Logged in, not ready', counts.notReady, counts.notReady ? 'text-amber-600' : 'text-slate-900']]
          .map(([l, v, c]) => <div key={l as string} className="rounded-xl border border-slate-200 bg-white p-4"><div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{l}</div><div className={`mt-1 text-2xl font-bold ${c}`}>{v}</div></div>)}
      </div>

      <Card title="Agents now" right={
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
          <label className="flex items-center gap-1.5"><input type="checkbox" checked={board?.alertsEnabled ?? true} onChange={(e) => void saveSettings({ enabled: e.target.checked })} /> Alert me when an agent is idle for</label>
          <input type="number" min={1} max={240} value={mins} onChange={(e) => setMins(Math.max(1, Math.min(240, Number(e.target.value) || 1)))} className="w-16 rounded-md border border-slate-300 px-2 py-1" />
          <span>min</span>
          <button type="button" disabled={mins === board?.thresholdMin} onClick={() => void saveSettings({ minutes: mins })} className="rounded-md bg-indigo-600 px-2.5 py-1 font-semibold text-white disabled:opacity-40">Save</button>
        </div>
      }>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-sm">
            <thead><tr className="border-b border-slate-200 text-left text-xs text-slate-400">
              <th className="py-2 font-medium">Agent</th><th className="font-medium">Login</th><th className="font-medium">Dashboard</th><th className="font-medium">Activity</th><th className="font-medium">Chat status</th><th className="font-medium text-right">Chats</th><th className="font-medium text-right">Last change</th>
            </tr></thead>
            <tbody>
              {agents.map((a) => {
                const m = agentStatusMeta(a.status);
                const notReady = a.loggedIn && (a.status !== 'accepting' || !a.online);
                return (
                  <tr key={a.agentId} className={`border-b border-slate-100 ${a.idle ? 'bg-red-50/60' : notReady ? 'bg-amber-50/40' : ''}`}>
                    <td className="py-2.5"><div className="font-semibold text-slate-800">{a.name}</div><div className="text-[11px] text-slate-400">{a.login ?? 'no login linked'}</div></td>
                    <td>{a.loggedIn ? <span className="text-emerald-700 font-medium">● Logged in</span> : <span className="text-slate-400">Logged out</span>}</td>
                    <td>{!a.online ? <span className="text-slate-400">Closed</span> : a.pageVisible === false ? <span className="font-medium text-amber-700">Open · in background</span> : <span className="font-medium text-sky-700">Open · in front</span>}</td>
                    <td>
                      {!a.online ? <span className="text-slate-300">—</span> : a.idlePaused ? <span className="text-slate-400">Not counted · not accepting</span> : a.idle ? <span className="font-semibold text-red-600">Idle {a.idleMinutes} min</span> : <span className="text-emerald-700">Active{a.lastActiveAt ? ` · ${ago(a.lastActiveAt)}` : ''}</span>}
                      {a.online && <div className={`text-[10px] ${a.activitySource === 'system' ? 'text-slate-400' : 'text-amber-600'}`} title={a.activitySource === 'system' ? 'Keyboard/mouse anywhere on the computer counts' : 'Only activity on the AICS dashboard counts — working in other tabs or apps can look idle'}>
                        {a.activitySource === 'system' ? 'Computer activity' : `Dashboard only${DETECT_HINT[a.detectState ?? ''] ? ` · ${DETECT_HINT[a.detectState ?? '']}` : ''}`}
                      </div>}
                    </td>
                    <td><span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold tracking-wide ${m.soft}`}>{m.label}</span></td>
                    <td className="text-right tabular-nums text-slate-600">{a.openChats}/{a.cap}</td>
                    <td className="text-right text-xs text-slate-400">{ago(a.lastEventAt)}</td>
                  </tr>
                );
              })}
              {!agents.length && <tr><td colSpan={7} className="py-8 text-center text-slate-400">{board ? 'No agents yet.' : 'Loading…'}</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="mt-2 text-[11px] text-slate-400">Idle = no mouse or keyboard activity on the agent’s computer (“Computer activity”), or on the dashboard if the agent hasn’t allowed activity detection (“Dashboard only”) — counted only while ACCEPTING CHATS; NOT ACCEPTING (break) and OFF DUTY are never idle. Refreshes every 15 s; owners and managers get a popup when an agent goes idle.</div>
      </Card>

      <Card title="Event log" right={
        <div className="flex flex-wrap items-center gap-2">
          <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs" />
          <span className="text-xs text-slate-400">to</span>
          <input type="date" value={to} min={from} max={manilaToday()} onChange={(e) => e.target.value && setTo(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs" />
          <select value={agentId ?? ''} onChange={(e) => setAgentId(e.target.value ? Number(e.target.value) : null)} className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs">
            <option value="">All agents</option>{agents.map((a) => <option key={a.agentId} value={a.agentId}>{a.name}</option>)}
          </select>
          <select value={kind} onChange={(e) => setKind(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs">
            <option value="">All events</option>
            {['login', 'logout', 'idle_start', 'idle_end', 'page_away', 'page_back', 'online', 'offline', 'status'].map((k) => <option key={k} value={k}>{k === 'status' ? 'Chat status changes' : EVENT_LABEL[k]!.label}</option>)}
          </select>
          <button type="button" onClick={exportCsv} disabled={!events?.length} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 disabled:opacity-40">⤓ Export CSV</button>
        </div>
      }>
        {!events ? <div className="py-6 text-center text-sm text-slate-400">Loading…</div> : !events.length ? <div className="py-6 text-center text-sm text-slate-400">No events in this period.</div> : (
          <div className="max-h-[480px] overflow-y-auto">
            <table className="w-full text-sm">
              <tbody>
                {events.map((e) => {
                  const l = EVENT_LABEL[e.event] ?? { label: e.event, cls: 'bg-slate-100 text-slate-600' };
                  return (
                    <tr key={e.id} className="border-b border-slate-100">
                      <td className="w-40 py-2 text-xs tabular-nums text-slate-500">{new Date(e.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })}</td>
                      <td className="w-32 font-medium text-slate-800">{e.agent}</td>
                      <td><span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${l.cls}`}>{l.label}</span> <span className="text-xs text-slate-500">{detailText(e.event, e.detail)}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <TeamChanges />
    </div>
  );
}

// JavaFX QA ADM-015: who changed the team (login, level/role, max concurrent,
// member removed, login disabled, password reset) — src/admin/team-log.ts.
function TeamChanges() {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof api.teamChanges>>['changes'] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => { setRows(null); setErr(null); api.teamChanges().then((r) => r.ok ? setRows(r.changes) : setErr(r.reason ?? 'Gagal memuat.')).catch((e) => setErr(String(e?.message ?? e))); };
  useEffect(load, []);
  return (
    <Card title="Riwayat perubahan tim" right={<button type="button" onClick={load} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700">↻ Refresh</button>}>
      {err ? <div className="py-6 text-center text-sm text-red-600">{err}</div> : !rows ? <div className="py-6 text-center text-sm text-slate-400">Loading…</div> : !rows.length ? <div className="py-6 text-center text-sm text-slate-400">Belum ada perubahan tim tercatat.</div> : (
        <div className="max-h-[420px] overflow-y-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-slate-200 text-left text-xs text-slate-500"><th className="py-1.5">Waktu</th><th>Oleh</th><th>Perubahan</th><th>Anggota / login</th><th>Detail</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-slate-100">
                  <td className="w-40 py-2 text-xs tabular-nums text-slate-500">{new Date(r.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
                  <td className="w-28 text-slate-700">{r.actor}</td>
                  <td className="w-40"><span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-700">{r.action}</span></td>
                  <td className="w-36 font-medium text-slate-800">{r.target}</td>
                  <td className="text-xs text-slate-500">{r.detail ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

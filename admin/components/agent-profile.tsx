'use client';
import React, { useEffect, useState } from 'react';
import { AGENT_STATUS, AGENT_STATUS_ORDER } from '../lib/agent-status';
import { api, AGENT_REASON_LABELS, type AgentStatus, type AgentStatusReason, type TeamAgent } from '../lib/api';

export function AgentProfile() {
  const [agent, setAgent] = useState<TeamAgent | null>(null);
  const [name, setName] = useState('');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [pickReason, setPickReason] = useState(false);
  useEffect(() => { api.agentProfile().then((r) => { setAgent(r.agent); setName(r.agent.name); setAvatarUrl(r.agent.avatarUrl); }).catch(() => setErr('Agent profile is not linked.')); }, []);
  const save = async (patch: { name?: string; avatarUrl?: string | null; status?: AgentStatus; statusReason?: AgentStatusReason }) => {
    const r = await api.updateAgentProfile(patch);
    if (!r.ok || !r.agent) { setErr(r.reason ?? 'Could not update profile.'); return; }
    setAgent(r.agent); setName(r.agent.name); setAvatarUrl(r.agent.avatarUrl); setErr(''); setMsg('Profile updated.'); setTimeout(() => setMsg(''), 2500);
  };
  const chooseAvatar = (file?: File) => {
    if (!file) return;
    if (!file.type.startsWith('image/') || file.size > 1024 * 1024) { setErr('Choose a PNG, JPG, or WebP image under 1 MB.'); return; }
    const reader = new FileReader();
    reader.onload = () => setAvatarUrl(String(reader.result));
    reader.readAsDataURL(file);
  };
  if (!agent) return <div className="text-sm text-slate-500">{err || 'Loading profile…'}</div>;
  return <div className="max-w-xl rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-5">
    <div className="flex items-center gap-4">
      {avatarUrl ? <img src={avatarUrl} alt="Agent avatar" className="h-20 w-20 rounded-full object-cover border border-slate-200" /> : <div className="h-20 w-20 rounded-full bg-indigo-100 text-indigo-700 grid place-items-center text-2xl font-bold">{name.slice(0, 2).toUpperCase()}</div>}
      <div><div className="font-semibold text-slate-900">{agent.name}</div><div className="text-xs text-slate-500">Agent profile</div></div>
    </div>
    <div><label className="block text-xs text-slate-500 mb-1">Display name</label><input value={name} onChange={(e) => setName(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></div>
    <div><label className="block text-xs text-slate-500 mb-1">Avatar</label><input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => chooseAvatar(e.target.files?.[0])} className="text-sm text-slate-600" /></div>
    <div><label className="block text-xs text-slate-500 mb-2">Chat availability</label><div className="flex gap-2">
      {AGENT_STATUS_ORDER.map((value) => <button key={value} onClick={() => value === 'not_accepting' ? setPickReason(true) : void save({ status: value as AgentStatus })} className={`rounded-lg px-3 py-2 text-sm font-bold tracking-wide border ${agent.status === value ? AGENT_STATUS[value].solid : `${AGENT_STATUS[value].soft} hover:brightness-95`}`}>{AGENT_STATUS[value].label}</button>)}
    </div>
      {/* Not accepting needs a reason (ReqAI TKT-0764); while not accepting it can be changed directly. */}
      {(pickReason || agent.status === 'not_accepting') && <div className="mt-2 flex flex-wrap gap-1.5">
        <span className="w-full text-[11px] text-slate-500">{agent.status === 'not_accepting' ? `Reason: ${AGENT_REASON_LABELS[agent.statusReason ?? ''] ?? 'not set'} — change it:` : 'Why are you not accepting chats?'}</span>
        {(['personal_break', 'scheduled_break', 'meeting'] as const).map((why) => <button key={why} disabled={agent.status === 'not_accepting' && agent.statusReason === why}
          onClick={() => { setPickReason(false); void save(agent.status === 'not_accepting' ? { statusReason: why } : { status: 'not_accepting', statusReason: why }); }}
          className={`rounded-lg border px-2.5 py-1 text-xs disabled:opacity-60 ${agent.status === 'not_accepting' && agent.statusReason === why ? 'border-indigo-500 bg-indigo-50 text-indigo-700 font-semibold' : 'border-slate-200 text-slate-700 hover:bg-slate-50'}`}>{AGENT_REASON_LABELS[why]}</button>)}
      </div>}
    </div>
    <button onClick={() => void save({ name, avatarUrl })} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white">Save profile</button>
    {msg && <div className="text-sm text-emerald-700">{msg}</div>}{err && <div className="text-sm text-red-600">{err}</div>}
  </div>;
}

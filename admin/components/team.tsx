'use client';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { confirmDialog } from '../lib/dialog';
import { showToast } from '../lib/toast';
import { copyText } from '../lib/api';
import { api, AGENT_LEVELS, type AgentLevel, type TeamBrand, type TeamGroup, type TeamAgent, type TeamAgentInput, type BrandStatus, type AgentStatus, type TeamLine, type CompanyLine } from '../lib/api';
import { Card } from './charts';
import { TeamQuickMenu } from './quick-menu';
import { TeamWhatsApp } from './team-whatsapp';
import { AGENT_STATUS, AGENT_STATUS_ORDER, agentStatusMeta } from '../lib/agent-status';
// Public host of the chat pages + Telegram webhooks (same default as views.tsx).
const PUBLIC_CHAT_ORIGIN = (process.env.NEXT_PUBLIC_CHAT_ORIGIN || 'https://cs-chat.96ghq.com').replace(/\/+$/, '');

// Multi-select dropdown for an agent's groups (owner request 2026-10-03 —
// replaces the row of checkboxes, which doesn't scale past a few brands).
// Each tick saves at once (onChange), like the checkboxes did. The panel is
// position:fixed so the table's horizontal-scroll wrapper can't clip it.
// Status picker coloured by the current value (green / red / grey, capital
// labels — owner request 2026-10-03). Controlled, so the colour follows the pick.
function StatusSelect({ value, onChange }: { value: AgentStatus; onChange: (s: AgentStatus) => void }) {
  const [v, setV] = useState<AgentStatus>(value);
  useEffect(() => { setV(value); }, [value]);
  const m = agentStatusMeta(v);
  return (
    <select value={v} onChange={(e) => { const s = e.target.value as AgentStatus; setV(s); onChange(s); }}
      className={`w-40 rounded-md border px-2 py-1 text-xs font-bold tracking-wide ${m.solid}`}>
      {AGENT_STATUS_ORDER.map((k) => (
        <option key={k} value={k} style={{ backgroundColor: '#fff', color: AGENT_STATUS[k].hex, fontWeight: 700 }}>● {AGENT_STATUS[k].label}</option>
      ))}
    </select>
  );
}

function GroupMultiSelect({ groups, value, onChange }: { groups: TeamGroup[]; value: number[]; onChange: (ids: number[]) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [pos, setPos] = useState<{ left: number; top: number; width: number; up: boolean } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // Local copy so quick successive ticks build on each other instead of on the
  // not-yet-reloaded prop; re-synced whenever the saved value changes.
  const [sel, setSel] = useState<number[]>(value);
  const savedKey = value.slice().sort((x, y) => x - y).join(',');
  useEffect(() => { setSel(value); }, [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const selected = groups.filter((g) => sel.includes(g.id));
  const place = () => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const up = window.innerHeight - r.bottom < 280 && r.top > 280;
    const width = Math.max(r.width, 220);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8)); // never past the screen edge
    setPos({ left, top: up ? r.top - 4 : r.bottom + 4, width, up });
  };
  useEffect(() => {
    if (!open) return;
    place();
    const onDoc = (e: MouseEvent) => { if (!panel.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    const onMove = () => place();
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); window.removeEventListener('scroll', onMove, true); window.removeEventListener('resize', onMove); };
  }, [open]);
  const commit = (ids: number[]) => { setSel(ids); onChange(ids); };
  const toggle = (id: number) => commit(sel.includes(id) ? sel.filter((x) => x !== id) : [...sel, id]);
  const shown = groups.filter((g) => g.name.toLowerCase().includes(q.trim().toLowerCase()));
  if (!groups.length) return <span className="text-[11px] text-slate-400">No groups yet</span>;
  return (
    <>
      <button ref={btn} type="button" onClick={() => { setQ(''); setOpen((o) => !o); }} aria-haspopup="listbox" aria-expanded={open}
        className={`w-56 min-h-[30px] flex items-center gap-1 rounded-md border bg-white px-2 py-1 text-left text-xs ${open ? 'border-indigo-400 ring-2 ring-indigo-100' : 'border-slate-300 hover:border-slate-400'}`}>
        <span className="flex-1 min-w-0 flex flex-wrap gap-1">
          {selected.length ? selected.map((g) => (
            <span key={g.id} className="rounded bg-indigo-50 px-1.5 py-0.5 text-[11px] font-semibold text-indigo-700">{g.name}</span>
          )) : <span className="text-slate-400">Select groups…</span>}
        </span>
        <span className="shrink-0 text-slate-400">▾</span>
      </button>
      {/* On document.body: inside the table the cards' entrance animation (a CSS
          transform) made position:fixed relative to the card, so the list
          opened off to the side, cut off by the screen edge (owner 2026-10-20). */}
      {open && pos && createPortal(
        <div ref={panel} role="listbox" aria-multiselectable="true"
          className="fixed z-[80] rounded-lg border border-slate-200 bg-white shadow-xl"
          style={{ left: pos.left, width: pos.width, ...(pos.up ? { bottom: window.innerHeight - pos.top } : { top: pos.top }) }}>
          {groups.length > 6 && (
            <div className="p-2 border-b border-slate-100">
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search groups…" className="w-full rounded-md border border-slate-300 px-2 py-1 text-xs" />
            </div>
          )}
          <div className="max-h-60 overflow-y-auto py-1">
            {shown.map((g) => {
              const on = sel.includes(g.id);
              return (
                <label key={g.id} className={`flex items-center gap-2 px-3 py-1.5 text-xs cursor-pointer ${on ? 'bg-indigo-50 text-indigo-800 font-semibold' : 'text-slate-700 hover:bg-slate-50'}`}>
                  <input type="checkbox" className="h-3.5 w-3.5" checked={on} onChange={() => toggle(g.id)} />
                  {g.name}
                </label>
              );
            })}
            {!shown.length && <div className="px-3 py-2 text-xs text-slate-400">No group matches “{q}”.</div>}
          </div>
          <div className="flex items-center justify-between border-t border-slate-100 px-3 py-1.5 text-[11px]">
            <span className="text-slate-400">{selected.length} selected</span>
            <span className="flex gap-3">
              {selected.length > 0 && <button type="button" onClick={() => commit([])} className="text-slate-500 hover:text-red-600">Clear</button>}
              <button type="button" onClick={() => setOpen(false)} className="font-semibold text-indigo-600">Done</button>
            </span>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

function Field({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div>
      <label className="text-xs text-slate-500 block mb-1">{label}</label>
      <input value={value} onChange={(e) => onChange(e.target.value)} className="bg-white border border-slate-300 rounded-lg px-2 py-1.5 text-sm text-slate-900" />
    </div>
  );
}

function Toast({ msg, err }: { msg: string; err: string }) {
  return (
    <>
      {msg && <div className="text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 text-sm">{msg}</div>}
      {err && <div className="text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-sm">{err}</div>}
    </>
  );
}

// ─── CHATBOTS ── per-brand Active/Inactive/Disabled status ─────────────────
function TeamChatbots() {
  const [brands, setBrands] = useState<TeamBrand[]>([]);
  const [groups, setGroups] = useState<TeamGroup[]>([]);
  const [tokens, setTokens] = useState<Record<number, string>>({});
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const reload = () => {
    api.teamChatbots().then((r) => setBrands(r.brands ?? [])).catch(() => {});
    api.teamGroups().then((r) => setGroups(r.groups ?? [])).catch(() => {});
  };
  useEffect(() => { reload(); }, []);
  const toast = (t: string) => showToast(t); // on-screen popup (lib/toast)
  const fail = (t: string) => showToast(t, 'error');
  const change = async (b: TeamBrand, status: BrandStatus) => {
    const r = await api.updateTeamChatbot(b.id, { status });
    reload();
    r.ok ? toast(`${b.name} → ${status}.`) : fail(r.reason ?? 'Could not update status.');
  };
  const assign = async (b: TeamBrand, assignedGroupId: number | null) => {
    const r = await api.updateTeamChatbot(b.id, { assignedGroupId });
    reload();
    const group = groups.find((g) => g.id === assignedGroupId);
    r.ok ? toast(`${b.name} → ${group?.name ?? 'unassigned'}.`) : fail(r.reason ?? 'Could not assign team.');
  };
  // The bot's webhook must be the PUBLIC chat host (cs-chat…), where
  // /telegram/webhook/<id> lives — not this dashboard's host.
  const hookUrl = (b: TeamBrand) => `${PUBLIC_CHAT_ORIGIN}${b.telegramWebhookPath}`;
  const saveTelegram = async (b: TeamBrand) => {
    const token = (tokens[b.id] ?? '').trim();
    if (!token) { fail('Paste the BotFather token first.'); return; }
    if (b.telegramConfigured && !(await confirmDialog({ title: `Replace ${b.name}'s Telegram bot?`, message: `${b.telegram?.bot ?? 'The current bot'} stops answering for ${b.name}; the new bot takes over.`, okLabel: 'Replace' }))) return;
    let r = await api.updateTeamChatbot(b.id, { telegramBotToken: token, telegramWebhookUrl: hookUrl(b) });
    if (!r.ok && r.needsConfirm) {
      // A bot has ONE webhook: this one is connected to another system.
      if (!(await confirmDialog({
        title: `Take over ${r.bot ?? 'this bot'} for ${b.name}?`,
        message: `This bot is not connected to AICS yet — currently: ${r.webhookHost}. A Telegram bot can only be connected to ONE system: linking it here disconnects it from any other system using it (e.g. a broadcast tool). Only continue if that is intended.`,
        okLabel: 'Disconnect there & link', tone: 'danger',
      }))) return;
      r = await api.updateTeamChatbot(b.id, { telegramBotToken: token, telegramWebhookUrl: hookUrl(b), force: true });
    }
    if (r.ok) {
      setTokens((old) => ({ ...old, [b.id]: '' })); reload();
      toast(`${b.name}: ${r.telegram?.bot ?? 'Telegram bot'} linked${r.telegram?.replaced ? ` (replaced ${r.telegram.replaced})` : ''}.`);
    } else fail(r.reason ?? 'Could not link Telegram bot.');
  };
  const toggleTelegram = async (b: TeamBrand, enabled: boolean) => {
    if (!enabled && !(await confirmDialog({ title: `Turn ${b.name}'s Telegram bot off?`, message: `${b.telegram?.bot ?? 'The bot'} stops answering on Telegram. The token is kept — turn it on again any time. Messages sent while it is off are not answered later.`, okLabel: 'Turn off', tone: 'danger' }))) return;
    const r = await api.updateTeamChatbot(b.id, { telegramEnabled: enabled, telegramWebhookUrl: hookUrl(b) });
    reload();
    r.ok ? toast(`${b.name} Telegram ${enabled ? 'on' : 'off'}.`) : fail(r.reason ?? 'Could not switch the Telegram bot.');
  };
  const removeTelegram = async (b: TeamBrand) => {
    if (!(await confirmDialog({ title: `Unlink the Telegram bot from ${b.name}?`, message: 'Telegram messages to this bot will stop reaching the AI until a token is linked again.', okLabel: 'Unlink', tone: 'danger' }))) return;
    const r = await api.updateTeamChatbot(b.id, { telegramBotToken: null });
    reload(); r.ok ? toast(`${b.name} Telegram bot unlinked.`) : fail(r.reason ?? 'Could not unlink Telegram bot.');
  };
  return (
    <div className="space-y-4">
      <div className="text-sm text-slate-500">
        Inactive hands every chat for that brand straight to a human (AI stops auto-sending); Disabled means the AI
        doesn&apos;t engage at all. Add each BotFather token beside its company; saving checks it with Telegram and registers that bot&apos;s company-specific webhook
        (paste a new token to replace the bot). The green/grey badge turns a company&apos;s Telegram bot on or off without removing the token. Applies to Telegram and the AI Test Console today — real LiveChat chats
        aren&apos;t brand-tagged yet, so this has no effect on them until that&apos;s wired up. Assign a team to show who owns each company chatbot.
      </div>
      <Card title="Chatbots">
        <table className="w-full text-sm">
          <thead><tr className="text-slate-400 text-left text-xs border-b border-slate-200">
            <th className="py-2 font-medium">Company</th><th className="font-medium">Code</th><th className="font-medium">Telegram bot</th><th className="font-medium">Assigned team</th><th className="font-medium">Status</th>
          </tr></thead>
          <tbody>
            {brands.map((b) => (
              <tr key={b.id} className="border-b border-slate-100 last:border-0">
                <td className="py-2.5 text-slate-800 font-medium">{b.name}</td>
                <td className="text-slate-500">{b.code}</td>
                <td className="py-2 pr-3">
                  <div className="flex items-center gap-1.5">
                    <input type="password" autoComplete="off" value={tokens[b.id] ?? ''} onChange={(e) => setTokens((old) => ({ ...old, [b.id]: e.target.value }))} placeholder={b.telegramConfigured ? 'Linked — paste to replace' : 'BotFather token'} className="w-44 bg-white border border-slate-300 rounded-md px-2 py-1 text-xs text-slate-800" />
                    <button type="button" onClick={() => saveTelegram(b)} className="px-2 py-1 rounded-md bg-indigo-600 text-white text-xs">Save</button>
                    {b.telegramConfigured && <button type="button" onClick={() => removeTelegram(b)} className="px-2 py-1 rounded-md border border-red-200 text-red-600 text-xs">Unlink</button>}
                  </div>
                  {b.telegramConfigured ? (
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="font-semibold text-slate-700">{b.telegram?.bot ?? 'bot'}</span>
                      {/* Telegram on/off without unlinking (owner 2026-10-20). */}
                      <button type="button" onClick={() => toggleTelegram(b, !(b.telegramEnabled ?? true))}
                        title={(b.telegramEnabled ?? true) ? 'Click to turn this bot off (token kept)' : 'Click to turn this bot on again'}
                        className={`rounded-full px-2 py-px text-[10px] font-bold ${(b.telegramEnabled ?? true) ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-200' : 'bg-slate-200 text-slate-600 hover:bg-slate-300'}`}>
                        {(b.telegramEnabled ?? true) ? '● ACTIVE' : '○ INACTIVE'}
                      </button>
                      {(b.telegramEnabled ?? true) && b.telegram && !b.telegram.connected && (
                        <span className="text-red-600" title={b.telegram.lastError ?? ''}>⚠ not reaching AICS{b.telegram.webhookHost ? ` (sends to ${b.telegram.webhookHost})` : ''}</span>
                      )}
                      {(b.telegramEnabled ?? true) && b.telegram?.connected && b.telegram.lastError && <span className="text-amber-600" title={b.telegram.lastError}>⚠ last error: {b.telegram.lastError.slice(0, 40)}</span>}
                    </div>
                  ) : <div className="mt-1 text-[10px] text-slate-400">○ not linked</div>}
                </td>
                <td>
                  <select value={b.assignedGroupId ?? ''} onChange={(e) => assign(b, e.target.value ? Number(e.target.value) : null)} className="bg-white border border-slate-300 rounded-md px-2 py-1 text-slate-700 text-xs">
                    <option value="">— unassigned —</option>
                    {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select>
                </td>
                <td>
                  <select defaultValue={b.status} onChange={(e) => change(b, e.target.value as BrandStatus)} className="bg-white border border-slate-300 rounded-md px-2 py-1 text-slate-700 text-xs">
                    <option value="active">active</option>
                    <option value="inactive">inactive</option>
                    <option value="disabled">disabled</option>
                  </select>
                </td>
              </tr>
            ))}
            {!brands.length && <tr><td colSpan={5} className="py-4 text-slate-400 text-center">No companies configured.</td></tr>}
          </tbody>
        </table>
      </Card>
      <Toast msg={msg} err={err} />
    </div>
  );
}

// ─── GROUPS ── brand-based groupings of agents (local bookkeeping) ─────────
function TeamGroups() {
  const [groups, setGroups] = useState<TeamGroup[]>([]);
  const [brands, setBrands] = useState<TeamBrand[]>([]);
  const [name, setName] = useState('');
  const [brandIds, setBrandIds] = useState<number[]>([]);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const reload = () => {
    api.teamGroups().then((r) => setGroups(r.groups ?? [])).catch(() => {});
    api.teamChatbots().then((r) => setBrands(r.brands ?? [])).catch(() => {});
  };
  useEffect(() => { reload(); }, []);
  const toast = (t: string) => showToast(t); // on-screen popup (lib/toast)
  const fail = (t: string) => showToast(t, 'error');
  const brandName = (id: number) => brands.find((b) => b.id === id)?.name ?? `#${id}`;
  const toggleBrand = (id: number) => setBrandIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  const add = async () => {
    if (!name.trim()) { fail('Name is required.'); return; }
    const r = await api.createTeamGroup(name, brandIds);
    if (!r.ok) { fail(r.reason ?? 'Could not create group.'); return; }
    setName(''); setBrandIds([]); reload(); toast(`Group "${name}" created.`);
  };
  const del = async (g: TeamGroup) => {
    if (!(await confirmDialog({ title: `Delete group "${g.name}"?`, okLabel: 'Delete', tone: 'danger' }))) return;
    const r = await api.deleteTeamGroup(g.id);
    reload();
    r.ok ? toast(`"${g.name}" deleted.`) : fail(r.reason ?? 'Delete failed.');
  };

  return (
    <div className="space-y-4">
      <Card title="New group">
        <div className="flex flex-wrap gap-3 items-end">
          <Field label="Group name" value={name} onChange={setName} />
          <div>
            <label className="text-xs text-slate-500 block mb-1">Brands</label>
            <div className="flex flex-wrap gap-1.5 max-w-md">
              {brands.map((b) => (
                <button key={b.id} type="button" onClick={() => toggleBrand(b.id)}
                  className={`text-xs px-2 py-1 rounded-full border ${brandIds.includes(b.id) ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-600 border-slate-300'}`}>
                  {b.name}
                </button>
              ))}
            </div>
          </div>
          <button onClick={add} className="px-4 py-1.5 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-500">Add group</button>
        </div>
      </Card>
      <Card title="Groups">
        <table className="w-full text-sm">
          <thead><tr className="text-slate-400 text-left text-xs border-b border-slate-200">
            <th className="py-2 font-medium">Name</th><th className="font-medium">Brands</th><th></th>
          </tr></thead>
          <tbody>
            {groups.map((g) => (
              <tr key={g.id} className="border-b border-slate-100 last:border-0">
                <td className="py-2.5 text-slate-800 font-medium">{g.name}</td>
                <td className="text-slate-500">{g.brandIds.length ? g.brandIds.map(brandName).join(', ') : '—'}</td>
                <td className="text-right"><button onClick={() => del(g)} className="text-xs text-red-500 hover:text-red-600">Delete</button></td>
              </tr>
            ))}
            {!groups.length && <tr><td colSpan={3} className="py-4 text-slate-400 text-center">No groups yet.</td></tr>}
          </tbody>
        </table>
      </Card>
      <Toast msg={msg} err={err} />
    </div>
  );
}

// ─── AGENTS ── on-duty status, group assignment, chat concurrency ──────────
const LEVEL_RANK = (l?: string) => { const i = AGENT_LEVELS.findIndex((x) => x.key === (l ?? 'cs')); return i < 0 ? AGENT_LEVELS.length : i; };
const LEVEL_STYLE: Record<string, string> = {
  admin: 'border-violet-300 bg-violet-50 text-violet-800', manager: 'border-indigo-300 bg-indigo-50 text-indigo-800',
  spv: 'border-sky-300 bg-sky-50 text-sky-800', leader: 'border-teal-300 bg-teal-50 text-teal-800',
  senior: 'border-emerald-300 bg-emerald-50 text-emerald-800', cs: 'border-slate-300 bg-white text-slate-700',
};
type AgentSortKey = 'name' | 'login' | 'level' | 'status' | 'groups' | 'max';
const AGENT_SORT_KEYS: AgentSortKey[] = ['name', 'login', 'status', 'groups', 'max'];
const AGENT_SORT_PREF = 'aics.team.agentSort';
function TeamAgents() {
  const [agents, setAgents] = useState<TeamAgent[]>([]);
  const [groups, setGroups] = useState<TeamGroup[]>([]);
  const [logins, setLogins] = useState<Array<{ id: number; username: string; active: boolean; linkedAgentId: number | null; linkedAgentName: string | null }>>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  // Bulk "Max concurrent chats" (owner request 2026-10-15): tick agents (or
  // Select all), set one value, Apply → confirm → every selected agent at once.
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [bulkMax, setBulkMax] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  // Sortable columns (owner request 2026-10-19). Click a header to sort, again
  // to reverse; remembered per browser. null = the server's order.
  const [sort, setSortState] = useState<{ key: AgentSortKey; dir: 1 | -1 } | null>(null);
  useEffect(() => {
    try { const v = JSON.parse(window.localStorage.getItem(AGENT_SORT_PREF) ?? 'null'); if (v && AGENT_SORT_KEYS.includes(v.key) && (v.dir === 1 || v.dir === -1)) setSortState(v); } catch { /* storage blocked */ }
  }, []);
  const sortBy = (key: AgentSortKey) => setSortState((cur) => {
    const next = { key, dir: (cur?.key === key ? (cur.dir === 1 ? -1 : 1) : 1) as 1 | -1 };
    try { window.localStorage.setItem(AGENT_SORT_PREF, JSON.stringify(next)); } catch { /* storage blocked */ }
    return next;
  });
  const reload = () => Promise.all([
    api.teamAgents().then((r) => setAgents(r.agents ?? [])).catch(() => {}),
    api.teamGroups().then((r) => setGroups(r.groups ?? [])).catch(() => {}),
    api.agentLogins().then((r) => setLogins(r.logins ?? [])).catch(() => {}),
  ]);
  // JavaFX QA ADM-013: Refresh (status changes by agents themselves), and the linked login's reset / disable.
  const refresh = async () => { setRefreshing(true); await reload(); setRefreshing(false); showToast('Daftar tim dimuat ulang.'); };
  const loginRow = (a: TeamAgent) => logins.find((l) => l.id === a.adminUserId) ?? null;
  const loginAction = async (a: TeamAgent, action: 'reset-password' | 'disable' | 'enable') => {
    const l = loginRow(a);
    const ask = action === 'reset-password'
      ? { title: `Reset password ${l?.username ?? a.name}?`, message: 'Password lama tidak berlaku lagi. Password sementara ditampilkan SEKALI — berikan ke agen dan minta segera diganti.', okLabel: 'Reset password' }
      : action === 'disable'
        ? { title: `Nonaktifkan login ${l?.username ?? a.name}?`, message: 'Agen tidak bisa login lagi dan sesi yang sedang aktif berakhir. Bisa diaktifkan kembali kapan saja.', okLabel: 'Nonaktifkan', tone: 'danger' as const }
        : { title: `Aktifkan kembali login ${l?.username ?? a.name}?`, okLabel: 'Aktifkan' };
    if (!(await confirmDialog(ask))) return;
    const r = await api.teamAgentLogin(a.id, action).catch(() => ({ ok: false, reason: 'network error' } as { ok: boolean; reason?: string; tempPassword?: string; username?: string }));
    await reload();
    if (!r.ok) { fail(r.reason ?? 'Gagal.'); return; }
    if (r.tempPassword) {
      if (await confirmDialog({ title: `Password sementara untuk ${r.username}`, message: 'Catat sekarang — tidak akan ditampilkan lagi.', highlight: r.tempPassword, okLabel: 'Salin & tutup' })) void copyText(r.tempPassword);
      return;
    }
    toast(action === 'disable' ? `Login ${r.username} dinonaktifkan.` : `Login ${r.username} aktif kembali.`);
  };
  useEffect(() => { reload(); }, []);
  const toast = (t: string) => showToast(t); // on-screen popup (lib/toast)
  const fail = (t: string) => showToast(t, 'error');

  const add = async () => {
    if (!name.trim() || !username.trim() || password.length < 6) { fail('Name, username, and a password of at least 6 characters are required.'); return; }
    const r = await api.createTeamAgent({ name, username, password });
    if (!r.ok) { fail(r.reason ?? 'Could not add agent.'); return; }
    setName(''); setUsername(''); setPassword(''); reload(); toast(`Agent "${name}" login created.`);
  };
  const patch = async (a: TeamAgent, p: Partial<TeamAgentInput>) => {
    const r = await api.updateTeamAgent(a.id, p);
    reload();
    if (!r.ok) fail(r.reason ?? 'Update failed.');
    else if (p.adminUserId !== undefined) toast(p.adminUserId ? `${a.name} linked to login "${logins.find((l) => l.id === p.adminUserId)?.username ?? ''}".` : `${a.name} unlinked from its login.`);
  };
  // Drop ticks for agents that are no longer on the roster.
  useEffect(() => {
    setPicked((p) => { const ids = new Set(agents.map((a) => a.id)); const n = new Set([...p].filter((id) => ids.has(id))); return n.size === p.size ? p : n; });
  }, [agents]);
  const allPicked = agents.length > 0 && agents.every((a) => picked.has(a.id));
  const loginOf = (a: TeamAgent) => logins.find((l) => l.id === a.adminUserId)?.username ?? '';
  const groupsOf = (a: TeamAgent) => (a.groupIds ?? (a.groupId != null ? [a.groupId] : []))
    .map((id) => groups.find((g) => g.id === id)?.name ?? '').filter(Boolean).sort((x, y) => x.localeCompare(y)).join(', ');
  const shownAgents = useMemo(() => {
    if (!sort) return agents;
    const text = (x: string, y: string) => (!x && y ? 1 : x && !y ? -1 : x.localeCompare(y, undefined, { sensitivity: 'base', numeric: true }) * sort.dir); // blanks last either way
    const cmp = (a: TeamAgent, b: TeamAgent): number => {
      switch (sort.key) {
        case 'login': return text(loginOf(a), loginOf(b));
        case 'groups': return text(groupsOf(a), groupsOf(b));
        case 'status': return (AGENT_STATUS_ORDER.indexOf(a.status as never) - AGENT_STATUS_ORDER.indexOf(b.status as never)) * sort.dir;
        case 'max': return ((a.maxConcurrentChats ?? 3) - (b.maxConcurrentChats ?? 3)) * sort.dir;
        // Highest level first when ascending (Admin → CS).
        case 'level': return (LEVEL_RANK(a.level) - LEVEL_RANK(b.level)) * sort.dir;
        default: return text(a.name, b.name);
      }
    };
    return [...agents].sort((a, b) => cmp(a, b) || a.name.localeCompare(b.name));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agents, sort, logins, groups]);
  const SortTh = ({ k, label, className = '' }: { k: AgentSortKey; label: string; className?: string }) => (
    <th className={`font-medium ${className}`} aria-sort={sort?.key === k ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button type="button" onClick={() => sortBy(k)} title={`Sort by ${label}`}
        className={`inline-flex items-center gap-1 hover:text-slate-700 ${sort?.key === k ? 'text-slate-700' : ''}`}>
        {label}<span className="text-[10px]">{sort?.key === k ? (sort.dir === 1 ? '▲' : '▼') : '↕'}</span>
      </button>
    </th>
  );
  const togglePick = (id: number) => setPicked((p) => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const toggleAll = () => setPicked(allPicked ? new Set() : new Set(agents.map((a) => a.id)));
  const applyBulk = async () => {
    const n = Number(bulkMax);
    if (!picked.size) { fail('Select at least one agent first.'); return; }
    if (!bulkMax.trim() || !Number.isInteger(n) || n < 3) { fail('Max concurrent chats must be a whole number of at least 3.'); return; }
    const count = picked.size;
    const ok = await confirmDialog({
      title: 'Update Max concurrent chats',
      message: `You are about to update the Max concurrent chats for ${count} selected agent${count === 1 ? '' : 's'} to:`,
      highlight: String(n),
      detail: 'This will overwrite the current value for all selected agents. Do you want to continue?',
      okLabel: 'Apply',
    });
    if (!ok) return;
    setBulkBusy(true);
    const r = await api.bulkSetMaxConcurrent([...picked], n).catch(() => ({ ok: false as const, reason: undefined, updated: undefined }));
    setBulkBusy(false);
    reload();
    if (!r.ok) { fail(r.reason ?? 'Update failed.'); return; }
    const done = r.updated ?? count;
    toast(`Successfully updated — Max concurrent chats has been updated to ${n} for ${done} agent${done === 1 ? '' : 's'}.`);
    setPicked(new Set());
  };
  const del = async (a: TeamAgent) => {
    if (!(await confirmDialog({ title: `Remove ${a.name} from the roster?`, okLabel: 'Remove', tone: 'danger' }))) return;
    const r = await api.deleteTeamAgent(a.id);
    reload();
    r.ok ? toast(`${a.name} removed.`) : fail(r.reason ?? 'Delete failed.');
  };

  return (
    <div className="space-y-4">
      <Card title="Add agent">
        <div className="flex flex-wrap gap-2 items-end">
          <Field label="Name" value={name} onChange={setName} />
          <Field label="Login username" value={username} onChange={setUsername} />
          <Field label="Temporary password" value={password} onChange={setPassword} />
          <button onClick={add} className="px-4 py-1.5 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-500">Create agent login</button>
        </div>
      </Card>
      <Card title={`Agents (${agents.length})`} right={agents.length ? (
        <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => void refresh()} disabled={refreshing} title="Muat ulang daftar tim (status terbaru)"
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">{refreshing ? 'Memuat…' : '↻ Refresh'}</button>
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50/60 px-2.5 py-1.5 text-xs">
          <label className="flex items-center gap-1.5 text-slate-700 cursor-pointer">
            <input type="checkbox" className="h-3.5 w-3.5" checked={allPicked} onChange={toggleAll} />
            {allPicked ? `Select all (${agents.length} agents selected)` : picked.size ? `${picked.size} selected` : 'Select all'}
          </label>
          <span className="text-slate-500">Set Max concurrent chats to</span>
          <input type="number" min={3} step={1} value={bulkMax} onChange={(e) => setBulkMax(e.target.value)} placeholder="3"
            onKeyDown={(e) => { if (e.key === 'Enter') applyBulk(); }}
            className="w-16 bg-white border border-slate-300 rounded-md px-2 py-1 text-slate-800 text-xs" />
          <button type="button" onClick={applyBulk} disabled={!picked.size || bulkBusy}
            className="px-3 py-1 rounded-md bg-indigo-600 text-white font-medium hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed">
            {bulkBusy ? 'Applying…' : `Apply to selected (${picked.size})`}
          </button>
        </div>
        </div>
      ) : undefined}>
        <table className="w-full text-sm">
          <thead><tr className="text-slate-400 text-left text-xs border-b border-slate-200">
            <th className="py-2 w-8"><input type="checkbox" className="h-3.5 w-3.5" checked={allPicked} onChange={toggleAll} aria-label="Select all agents" /></th>
            <SortTh k="name" label="Name" className="py-2" /><SortTh k="login" label="Login user" /><SortTh k="level" label="Level" /><SortTh k="status" label="Status" /><SortTh k="groups" label="Groups" /><SortTh k="max" label="Max concurrent chats" /><th></th>
          </tr></thead>
          <tbody>
            {shownAgents.map((a) => (
              <tr key={a.id} className={`border-b border-slate-100 last:border-0 ${picked.has(a.id) ? 'bg-indigo-50/40' : ''}`}>
                <td className="py-2.5"><input type="checkbox" className="h-3.5 w-3.5" checked={picked.has(a.id)} onChange={() => togglePick(a.id)} aria-label={`Select ${a.name}`} /></td>
                <td className="py-2.5 text-slate-800 font-medium">
                  <label className="inline-flex cursor-pointer items-center gap-2" title="Foto operator — tampil di chat nasabah pada pesan agen ini (klik untuk ganti)">
                    {a.avatarUrl
                      ? <img src={a.avatarUrl} alt="" className="h-7 w-7 rounded-full object-cover border border-slate-200" />
                      : <span className="flex h-7 w-7 items-center justify-center rounded-full bg-slate-100 text-xs text-slate-400">📷</span>}
                    <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => {
                      const f = e.target.files?.[0]; e.target.value = '';
                      if (!f) return;
                      if (f.size > 1_000_000) { fail('Foto terlalu besar (maks 1 MB).'); return; }
                      const rd = new FileReader();
                      rd.onload = () => { if (typeof rd.result === 'string') void patch(a, { avatarUrl: rd.result }); };
                      rd.readAsDataURL(f);
                    }} />
                    <span>{a.name}</span>
                  </label>
                </td>
                <td>
                  {/* Links this agent profile to a dashboard login (role "agent"): the
                      login then sees this agent's chats and status. */}
                  <select key={`login-${a.id}-${a.adminUserId ?? 'none'}`} defaultValue={a.adminUserId ?? ''} onChange={(e) => patch(a, { adminUserId: e.target.value ? Number(e.target.value) : null })}
                    className={`bg-white border rounded-md px-2 py-1 text-xs ${a.adminUserId ? 'border-slate-300 text-slate-700' : 'border-amber-400 text-amber-700'}`}>
                    <option value="">— not linked —</option>
                    {logins.map((l) => (
                      <option key={l.id} value={l.id} disabled={!!l.linkedAgentId && l.linkedAgentId !== a.id}>
                        {l.username}{l.linkedAgentId && l.linkedAgentId !== a.id ? ` (linked to ${l.linkedAgentName})` : ''}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  {/* Level (owner 2026-10-20): tracks the tier, Admin → CS. A label
                      only — what the login may do is still its role. */}
                  <select key={`level-${a.id}-${a.level ?? 'cs'}`} defaultValue={a.level ?? 'cs'} onChange={(e) => patch(a, { level: e.target.value as AgentLevel })}
                    title="Level — for tracking the tier; permissions still come from the login's role"
                    className={`rounded-md border px-2 py-1 text-xs font-semibold ${LEVEL_STYLE[a.level ?? 'cs']}`}>
                    {AGENT_LEVELS.map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}
                  </select>
                </td>
                <td>
                  <StatusSelect value={a.status} onChange={(st) => patch(a, { status: st })} />
                </td>
                <td>
                  {/* An agent can be in several groups (owner request 2026-10-01) — picked from a dropdown (2026-10-03). */}
                  <GroupMultiSelect groups={groups} value={a.groupIds ?? (a.groupId != null ? [a.groupId] : [])} onChange={(ids) => patch(a, { groupIds: ids })} />
                  {/* RRFX QA TKO-012: an agent in no group never receives any chat (routing + visibility go by group). */}
                  {groups.length > 0 && !groupsOf(a) && (
                    <div className="mt-1 text-[10px] font-semibold text-amber-700" title="Chat dirutekan & ditampilkan per grup — agen tanpa grup tidak akan menerima chat apa pun">
                      ⚠ Belum ada grup — tidak menerima chat
                    </div>
                  )}
                </td>
                <td>
                  <input
                    key={`mcc-${a.id}-${a.maxConcurrentChats ?? ''}`}
                    type="number"
                    min={3}
                    defaultValue={a.maxConcurrentChats ?? ''}
                    onBlur={(e) => patch(a, { maxConcurrentChats: e.target.value ? Number(e.target.value) : null })}
                    placeholder="3"
                    title="Minimum 3. Empty = 3."
                    className="w-20 bg-white border border-slate-300 rounded-md px-2 py-1 text-slate-700 text-xs"
                  />
                </td>
                <td className="text-right whitespace-nowrap">
                  {loginRow(a) && <>
                    {!loginRow(a)!.active && <span className="mr-2 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">login nonaktif</span>}
                    <button onClick={() => void loginAction(a, 'reset-password')} className="mr-2 text-xs text-indigo-600 hover:text-indigo-500">Reset password</button>
                    {loginRow(a)!.active
                      ? <button onClick={() => void loginAction(a, 'disable')} className="mr-2 text-xs text-amber-600 hover:text-amber-700">Disable</button>
                      : <button onClick={() => void loginAction(a, 'enable')} className="mr-2 text-xs text-emerald-600 hover:text-emerald-700">Enable</button>}
                  </>}
                  <button onClick={() => del(a)} className="text-xs text-red-500 hover:text-red-600">Remove</button>
                </td>
              </tr>
            ))}
            {!agents.length && <tr><td colSpan={8} className="py-4 text-slate-400 text-center">No agents on the roster yet.</td></tr>}
          </tbody>
        </table>
      </Card>
      <Toast msg={msg} err={err} />
    </div>
  );
}

// ─── TEAM (top-level, sub-tabbed) ──────────────────────────────────────────
// ─── LINE ── one LINE Official Account PER COMPANY (owner 2026-11-11) ─────────
// Secret / token are write-only (the API only says whether they are set).
// LINE sends a company's events to our endpoint (/line/webhook/c/<id> on the
// public chat host) or to the owner's relay, which forwards them to it.
function LineCompanyRow({ c, onSaved }: { c: CompanyLine; onSaved: (l: TeamLine) => void }) {
  const [secret, setSecret] = useState('');
  const [token, setToken] = useState('');
  const [fwd, setFwd] = useState(c.forwardUrl ?? '');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setFwd(c.forwardUrl ?? ''); }, [c.forwardUrl]);
  const endpointUrl = `${PUBLIC_CHAT_ORIGIN}${c.endpointPath}`;
  const lineTarget = endpointUrl;
  const save = async (patch: Parameters<typeof api.saveTeamLine>[1], done: string) => {
    setBusy(true);
    const r = await api.saveTeamLine(c.id, { ...patch, endpointUrl }).catch(() => ({ ok: false, reason: 'Network error' } as { ok: boolean; reason?: string; line?: TeamLine }));
    setBusy(false);
    if (r.ok) { if (r.line) onSaved(r.line); showToast(done); } else showToast(r.reason ?? 'Could not save LINE settings.', 'error');
    return r.ok;
  };
  const ready = c.hasSecret && c.hasToken;
  const input = 'flex-1 min-w-0 bg-white border border-slate-300 rounded-md px-2 py-1 text-xs';
  const btn = 'px-2 py-1 rounded-md bg-indigo-600 text-white text-xs disabled:opacity-50';
  return (
    <Card title={c.name}>
      <div className="grid gap-2.5 text-sm max-w-2xl">
        <label className="grid gap-1">
          <span className="text-xs text-slate-500">Channel secret {c.hasSecret && <span className="text-emerald-700">· set</span>}</span>
          <div className="flex gap-1.5">
            <input type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={c.hasSecret ? 'Set — paste to replace' : '32-character secret'} className={input} />
            <button type="button" disabled={busy || !secret.trim()} onClick={async () => { if (await save({ secret: secret.trim() }, `${c.name}: channel secret saved.`)) setSecret(''); }} className={btn}>Save</button>
          </div>
        </label>
        <label className="grid gap-1">
          <span className="text-xs text-slate-500">Channel access token {c.hasToken && <span className="text-emerald-700">· set</span>}</span>
          <div className="flex gap-1.5">
            <input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder={c.hasToken ? 'Set — paste to replace' : 'Long-lived access token'} className={input} />
            <button type="button" disabled={busy || !token.trim()} onClick={async () => { if (await save({ token: token.trim() }, `${c.name}: access token checked and saved.`)) setToken(''); }} className={btn}>Save</button>
          </div>
        </label>
        <label className="grid gap-1">
          <span className="text-xs text-slate-500">Also send a copy to (optional) — your own system that needs every LINE message too (e.g. a data-sync worker). It gets the original request, signature included.</span>
          <div className="flex gap-1.5">
            <input value={fwd} onChange={(e) => setFwd(e.target.value)} placeholder="https://… (empty = no copy)" className={input} />
            <button type="button" disabled={busy || fwd.trim() === (c.forwardUrl ?? '')} onClick={() => save({ forwardUrl: fwd.trim() || null }, fwd.trim() ? `${c.name}: every LINE message is also sent to ${fwd.trim()}.` : `${c.name}: no copy sent.`)} className={btn}>Save</button>
          </div>
        </label>
        <div className="text-[11px] text-slate-500 space-y-0.5">
          <div>LINE sends to (AICS): <code className="text-slate-700">{endpointUrl}</code></div>
          {c.forwardUrl && <div>Copy of every message to: <code className="text-slate-700">{c.forwardUrl}</code></div>}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button type="button" disabled={busy || (!c.enabled && !ready)}
            onClick={async () => {
              if (c.enabled && !(await confirmDialog({ title: `Turn ${c.name}'s LINE off?`, message: 'The AI stops answering this LINE account. Settings are kept — turn it on again any time. Messages sent while it is off are not answered later.', okLabel: 'Turn off', tone: 'danger' }))) return;
              await save({ enabled: !c.enabled }, `${c.name} LINE ${c.enabled ? 'off' : 'on'}.`);
            }}
            title={!ready ? 'Save the secret and token first' : ''}
            className={`rounded-full px-2.5 py-0.5 font-bold disabled:opacity-50 ${c.enabled ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-200' : 'bg-slate-200 text-slate-600 hover:bg-slate-300'}`}>
            {c.enabled ? '● ON' : '○ OFF'}
          </button>
          {c.bot && <span className="text-slate-700 font-semibold">{c.bot.displayName}{c.bot.basicId ? ` (${c.bot.basicId})` : ''}</span>}
          {c.enabled && c.lineWebhook && c.lineWebhook.endpoint !== lineTarget && <span className="text-red-600">⚠ LINE sends elsewhere{c.lineWebhook.endpoint ? ` (${c.lineWebhook.endpoint})` : ''}</span>}
          {c.enabled && c.lineWebhook && c.lineWebhook.active === false && <span className="text-red-600">⚠ “Use webhook” is off in the LINE console</span>}
          {c.error && <span className="text-red-600" title={c.error}>⚠ LINE: {c.error.slice(0, 60)}</span>}
        </div>
        {c.oa && <LineOaSettings c={c} busy={busy} save={save} input={input} btn={btn} />}
      </div>
    </Card>
  );
}
// Free replies through chat.line.biz (owner 2026-11-13): the request the LINE
// OA Manager website sends, with its login cookie. Plain-text AI and agent
// replies go this way for chats an agent has linked; buttons, images and any
// failure use the official API (reply token, else push).
function LineOaSettings({ c, busy, save, input, btn }: { c: CompanyLine; busy: boolean; save: (p: Parameters<typeof api.saveTeamLine>[1], done: string) => Promise<boolean>; input: string; btn: string }) {
  const oa = c.oa!;
  const [bot, setBot] = useState(oa.botId ?? '');
  const [cookie, setCookie] = useState('');
  useEffect(() => { setBot(oa.botId ?? ''); }, [oa.botId]);
  const ready = !!oa.botId && oa.hasCookie;
  const failedLast = !!oa.failedAt && (!oa.okAt || oa.failedAt > oa.okAt);
  return (
    <div className="mt-2 border-t border-slate-200 pt-3 grid gap-2.5">
      <div className="text-xs text-slate-600"><b>Send via chat.line.biz (free)</b> — AI and agent text replies go through the LINE OA Manager login instead of push, so they don&apos;t count against the LINE message quota. Buttons and images still use the official API. Each member&apos;s chat is linked once from the chat&apos;s details panel.</div>
      <label className="grid gap-1">
        <span className="text-xs text-slate-500">chat.line.biz account id — the first U… in the chat.line.biz address (or paste any chat link)</span>
        <div className="flex gap-1.5">
          <input value={bot} onChange={(e) => setBot(e.target.value)} placeholder="U57028e9403db4020fe3b64869a9c5046" className={input} />
          <button type="button" disabled={busy || bot.trim() === (oa.botId ?? '')} onClick={() => save({ oaBotId: bot.trim() || null }, `${c.name}: chat.line.biz account saved.`)} className={btn}>Save</button>
        </div>
      </label>
      <label className="grid gap-1">
        <span className="text-xs text-slate-500">chat.line.biz login cookie {oa.hasCookie && <span className="text-emerald-700">· set</span>} — DevTools → Network → any chat.line.biz request → Request Headers → Cookie. Use a dedicated LINE login; logging it out stops sending.</span>
        <div className="flex gap-1.5">
          <input type="password" autoComplete="off" value={cookie} onChange={(e) => setCookie(e.target.value)} placeholder={oa.hasCookie ? 'Set — paste to replace' : 'ses=…; __Host-chat-ses=…; …'} className={input} />
          <button type="button" disabled={busy || !cookie.trim()} onClick={async () => { if (await save({ oaCookie: cookie.trim() }, `${c.name}: chat.line.biz login saved.`)) setCookie(''); }} className={btn}>Save</button>
        </div>
      </label>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button type="button" disabled={busy || (!oa.enabled && !ready)} title={!ready ? 'Save the account id and cookie first' : ''}
          onClick={() => save({ oaEnabled: !oa.enabled }, `${c.name}: chat.line.biz sending ${oa.enabled ? 'not active' : 'active'}.`)}
          className={`rounded-full px-2.5 py-0.5 font-bold disabled:opacity-50 ${oa.enabled ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-200' : 'bg-slate-200 text-slate-600 hover:bg-slate-300'}`}>
          {oa.enabled ? '● Active' : '○ Not active'}
        </button>
        <span className="text-slate-500">{oa.linkedChats} linked chat{oa.linkedChats === 1 ? '' : 's'}</span>
        {oa.okAt && <span className="text-emerald-700">last sent {new Date(oa.okAt).toLocaleString()}</span>}
        {failedLast && <span className="text-red-600" title={oa.error ?? ''}>⚠ last failed {new Date(oa.failedAt!).toLocaleString()}{oa.error ? ` — ${oa.error.slice(0, 60)}` : ''}</span>}
      </div>
    </div>
  );
}
function TeamLineChannel() {
  const [line, setLine] = useState<TeamLine | null>(null);
  useEffect(() => { api.teamLine().then((r) => setLine(r.line ?? null)).catch(() => {}); }, []);
  if (!line) return <div className="text-sm text-slate-500">Loading…</div>;
  return (
    <div className="space-y-4">
      <div className="text-sm text-slate-500">
        Each brand of {line.market} has its own LINE Official Account. Paste that account&apos;s <b>Channel secret</b> and a long-lived <b>Channel access token</b> from
        the LINE Developers console (Messaging API tab), then turn it on. Saving checks the token with LINE and registers where LINE sends the brand&apos;s messages.
        Agents reply to LINE chats from the console like any other chat.
      </div>
      {line.companies.length ? line.companies.map((c) => <LineCompanyRow key={c.id} c={c} onSaved={setLine} />)
        : <div className="text-sm text-slate-500">{line.market} has no brands yet — add them in Companies first.</div>}
    </div>
  );
}

export function Team() {
  const [tab, setTab] = useState<'agents' | 'chatbots' | 'menu' | 'line' | 'whatsapp' | 'groups'>('agents');
  const tabs: Array<{ id: typeof tab; label: string; hint: string }> = [
    { id: 'agents', label: 'Agents', hint: 'Status & concurrency' },
    { id: 'chatbots', label: 'Chatbots', hint: 'Per-brand status' },
    { id: 'menu', label: 'Suggested Services', hint: 'Topic menu per market / brand' },
    { id: 'line', label: 'LINE', hint: 'LINE account per brand' },
    { id: 'whatsapp', label: 'WhatsApp', hint: 'Nomor WhatsApp per perusahaan (bisa lebih dari satu)' },
    { id: 'groups', label: 'Groups', hint: 'Brand-based teams' },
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
                  active ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300'
                }`}
              >
                <span className="block text-sm font-semibold">{t.label}</span>
                <span className="block text-[11px]">{t.hint}</span>
              </button>
            );
          })}
        </div>
      </div>
      {tab === 'agents' && <TeamAgents />}
      {tab === 'chatbots' && <TeamChatbots />}
      {tab === 'menu' && <TeamQuickMenu />}
      {tab === 'line' && <TeamLineChannel />}
      {tab === 'whatsapp' && <TeamWhatsApp />}
      {tab === 'groups' && <TeamGroups />}
    </div>
  );
}

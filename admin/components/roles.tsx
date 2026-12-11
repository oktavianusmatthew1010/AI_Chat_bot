// Users › Users & Role akses (owner 2026-12-05: "rbac untuk bisa setup user
// untuk access menu apa dan bisa apa"). Roles give every menu None / View /
// Edit plus special actions; a user gets a role and, optionally, per-user
// exceptions. Enforced on the server too (src/admin/rbac.ts).
'use client';
import React, { useEffect, useMemo, useState } from 'react';
import { api, type AccessLevel, type ActionId, type AdminRole, type MenuId, type Role } from '../lib/api';
import { Card } from './charts';
import { confirmDialog, promptDialog } from '../lib/dialog';
import { showToast } from '../lib/toast';

type Meta = Awaited<ReturnType<typeof api.roles>>;
type Access = { menus: Record<MenuId, AccessLevel>; actions: Record<ActionId, boolean> };
const inp = 'bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 text-sm text-slate-900';
const btnPrimary = 'rounded-lg bg-brand-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-40';
const btnGhost = 'rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40';
const LEVELS: Array<{ v: AccessLevel; label: string }> = [{ v: 'none', label: 'Tidak ada' }, { v: 'view', label: 'Lihat' }, { v: 'edit', label: 'Ubah' }];
const BASE_LABEL: Record<Role, string> = { owner: 'Owner', manager: 'Staff', agent: 'Agent', viewer: 'Viewer' };
const BASE_HINT: Record<Role, string> = {
  owner: 'Akses penuh, tidak bisa dibatasi.',
  manager: 'Staff kantor: tidak menerima chat otomatis. Bisa dibatasi per market di tab Users.',
  agent: 'Menerima chat (status duty, antrian, level di menu Team). Melihat chat miliknya / timnya.',
  viewer: 'Untuk akses baca. Aksi chat tidak tersedia.',
};
const roleKey = (u: { role: Role; roleId?: number | null }) => (u.roleId ? `c:${u.roleId}` : `s:${u.role}`);

function LevelPicker({ value, onChange, disabled, allowDefault, defaultLabel }: { value: AccessLevel | 'default'; onChange: (v: AccessLevel | 'default') => void; disabled?: boolean; allowDefault?: boolean; defaultLabel?: string }) {
  const opts: Array<{ v: AccessLevel | 'default'; label: string }> = allowDefault ? [{ v: 'default', label: defaultLabel ?? 'Ikut role' }, ...LEVELS] : LEVELS;
  return (
    <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5 text-xs">
      {opts.map((o) => (
        <button key={o.v} type="button" disabled={disabled} onClick={() => onChange(o.v)}
          className={`rounded-md px-2.5 py-1 ${value === o.v ? (o.v === 'none' ? 'bg-slate-200 font-medium text-slate-800' : o.v === 'default' ? 'bg-slate-100 font-medium text-slate-700' : 'bg-brand-600 font-medium text-white') : 'text-slate-500 hover:text-slate-800'} disabled:cursor-not-allowed`}>{o.label}</button>
      ))}
    </div>
  );
}

function grouped(meta: Meta) {
  const out: Array<{ group: string; items: Meta['menus'] }> = [];
  for (const m of meta.menus) { let g = out.find((x) => x.group === m.group); if (!g) out.push(g = { group: m.group, items: [] }); g.items.push(m); }
  return out;
}

// ── role editor ─────────────────────────────────────────────────────────────
function RoleEditor({ meta, initial, onClose, onSaved }: { meta: Meta; initial: { id?: number; name: string; baseRole: Role } & Access; onClose: () => void; onSaved: () => void }) {
  const [d, setD] = useState(initial);
  const [busy, setBusy] = useState(false);
  const menus = meta.menus.filter((m) => m.id !== 'users');
  const setBase = (b: Role) => setD({ ...d, baseRole: b, actions: b === 'viewer' ? { ...d.actions, reply_chat: false } : d.actions });
  const visible = menus.filter((m) => d.menus[m.id] !== 'none');
  const save = async () => {
    setBusy(true);
    const r = await api.saveRole({ id: d.id, name: d.name, baseRole: d.baseRole, menus: d.menus, actions: d.actions }).catch(() => ({ ok: false, reason: 'Network error' }));
    setBusy(false);
    if (r.ok) { showToast(`Role "${d.name}" disimpan.`); onSaved(); } else showToast(r.reason ?? 'Gagal menyimpan.', 'error');
  };
  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 grid place-items-center p-4" onClick={onClose}>
      <div className="w-full max-w-4xl max-h-[92vh] overflow-auto rounded-xl bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-white px-5 py-3">
          <h3 className="text-base font-semibold text-slate-900">{d.id ? `Ubah role: ${initial.name}` : 'Role baru'}</h3>
          <button type="button" className="text-sm text-slate-500 hover:text-slate-800" onClick={onClose}>Tutup</button>
        </div>
        <div className="grid gap-5 p-5 lg:grid-cols-[1fr_220px]">
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-medium text-slate-600 space-y-1"><span>Nama role</span>
                <input className={`${inp} w-full`} value={d.name} maxLength={60} placeholder="mis. Admin Campaign" onChange={(e) => setD({ ...d, name: e.target.value })} /></label>
              <label className="block text-xs font-medium text-slate-600 space-y-1"><span>Jenis dasar</span>
                <select className={`${inp} w-full`} value={d.baseRole} onChange={(e) => setBase(e.target.value as Role)}>
                  {(['manager', 'agent', 'viewer'] as Role[]).map((b) => <option key={b} value={b}>{BASE_LABEL[b]}</option>)}
                </select>
                <span className="block font-normal text-[11px] text-slate-400">{BASE_HINT[d.baseRole]}</span></label>
            </div>
            <div className="rounded-lg border border-line">
              <div className="flex items-center justify-between border-b border-line bg-slate-50 px-3 py-2 text-xs text-slate-500">
                <span className="font-medium">Akses menu</span>
                <span className="flex gap-1.5">{LEVELS.map((l) => <button key={l.v} type="button" className="rounded border border-slate-300 bg-white px-2 py-0.5 hover:bg-slate-100" onClick={() => setD({ ...d, menus: { ...d.menus, ...Object.fromEntries(menus.map((m) => [m.id, l.v])) } })}>Semua {l.label.toLowerCase()}</button>)}</span>
              </div>
              {grouped({ ...meta, menus }).map((g) => (
                <div key={g.group} className="border-b border-line last:border-0 px-3 py-2">
                  <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{g.group}</div>
                  {g.items.map((m) => (
                    <div key={m.id} className="flex items-center justify-between gap-3 py-1">
                      <span className="text-sm text-slate-800">{m.label}</span>
                      <LevelPicker value={d.menus[m.id]} onChange={(v) => setD({ ...d, menus: { ...d.menus, [m.id]: v as AccessLevel } })} />
                    </div>
                  ))}
                </div>
              ))}
            </div>
            <div className="rounded-lg border border-line p-3">
              <div className="mb-2 text-xs font-medium text-slate-500">Aksi khusus</div>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {meta.actions.map((a) => (
                  <label key={a.id} className={`flex items-center gap-2 text-sm ${a.id === 'reply_chat' && d.baseRole === 'viewer' ? 'text-slate-400' : 'text-slate-700'}`}>
                    <input type="checkbox" disabled={a.id === 'reply_chat' && d.baseRole === 'viewer'} checked={!!d.actions[a.id]} onChange={(e) => setD({ ...d, actions: { ...d.actions, [a.id]: e.target.checked } })} /> {a.label}
                  </label>
                ))}
              </div>
            </div>
          </div>
          <div className="space-y-2">
            <div className="text-xs font-medium text-slate-500">Menu yang akan terlihat</div>
            <div className="rounded-lg border border-line bg-slate-50 p-2 text-sm">
              {visible.length ? visible.map((m) => (
                <div key={m.id} className="flex items-center justify-between px-2 py-1"><span className="text-slate-700">{m.label}</span><span className="text-[11px] text-slate-400">{d.menus[m.id] === 'edit' ? 'ubah' : 'lihat'}</span></div>
              )) : <div className="px-2 py-1 text-slate-400">Belum ada menu.</div>}
            </div>
            <div className="text-[11px] leading-snug text-slate-400">Menu khusus agent (My profile, AI CS Review, Ticket Number, response times) tetap mengikuti level agent di menu Team.</div>
          </div>
        </div>
        <div className="sticky bottom-0 flex justify-end gap-2 border-t border-line bg-white px-5 py-3">
          <button type="button" className={btnGhost} onClick={onClose}>Batal</button>
          <button type="button" className={btnPrimary} disabled={busy || d.name.trim().length < 2} onClick={() => void save()}>{busy ? 'Menyimpan…' : 'Simpan role'}</button>
        </div>
      </div>
    </div>
  );
}

function RolesPanel({ meta, reload }: { meta: Meta; reload: () => void }) {
  const [edit, setEdit] = useState<({ id?: number; name: string; baseRole: Role } & Access) | null>(null);
  const del = async (r: AdminRole) => {
    if (!(await confirmDialog({ title: `Hapus role "${r.name}"?`, message: 'Role yang masih dipakai user tidak bisa dihapus.', okLabel: 'Hapus', tone: 'danger' }))) return;
    const x = await api.deleteRole(r.id).catch(() => ({ ok: false, reason: 'Network error' }));
    if (x.ok) { showToast('Role dihapus.'); reload(); } else showToast(x.reason ?? 'Gagal.', 'error');
  };
  const fresh = () => setEdit({ name: '', baseRole: 'viewer', menus: Object.fromEntries(meta.menus.map((m) => [m.id, 'none'])) as Access['menus'], actions: { ...meta.system.viewer.actions } });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-2xl text-sm text-slate-500">Role menentukan menu apa yang terlihat dan apa yang bisa dilakukan. Role bawaan mengikuti akses yang sudah ada; buat role sendiri atau duplikat role bawaan lalu sesuaikan.</p>
        <button type="button" className={btnPrimary} onClick={fresh}>Role baru</button>
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {meta.roles.map((r) => {
          const menus = meta.menus.filter((m) => r.menus[m.id] !== 'none');
          return (
            <div key={r.id} className="flex flex-col gap-2 rounded-xl border border-line bg-white p-4 shadow-card">
              <div className="flex items-start justify-between gap-2">
                <div><div className="font-semibold text-slate-900">{r.name}</div>
                  <div className="text-xs text-slate-500">{r.system ? 'Bawaan' : `Jenis dasar: ${BASE_LABEL[r.baseRole]}`} · {r.users} user</div></div>
                {r.system && <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-500">bawaan</span>}
              </div>
              <div className="flex flex-1 flex-wrap content-start gap-1">
                {menus.map((m) => <span key={m.id} className={`rounded px-1.5 py-0.5 text-[11px] ${r.menus[m.id] === 'edit' ? 'bg-brand-50 text-brand-700' : 'bg-slate-100 text-slate-600'}`}>{m.label}{r.menus[m.id] === 'view' ? ' (lihat)' : ''}</span>)}
                {!menus.length && <span className="text-xs text-slate-400">Tidak ada menu.</span>}
              </div>
              <div className="flex gap-2 pt-1">
                {r.baseRole !== 'owner' && <button type="button" className={btnGhost} onClick={() => setEdit({ name: `${r.name} (salinan)`, baseRole: r.baseRole, menus: { ...r.menus }, actions: { ...r.actions } })}>Duplikat</button>}
                {!r.system && <button type="button" className={btnGhost} onClick={() => setEdit({ id: r.id, name: r.name, baseRole: r.baseRole, menus: { ...r.menus }, actions: { ...r.actions } })}>Ubah</button>}
                {!r.system && <button type="button" className={`${btnGhost} text-red-600`} disabled={r.users > 0} title={r.users ? 'Masih dipakai user' : ''} onClick={() => void del(r)}>Hapus</button>}
              </div>
            </div>
          );
        })}
      </div>
      {edit && <RoleEditor meta={meta} initial={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </div>
  );
}

// ── per-user exceptions ─────────────────────────────────────────────────────
type Overrides = { menus?: Partial<Record<MenuId, AccessLevel>>; actions?: Partial<Record<ActionId, boolean>> } | null;
function AccessDialog({ meta, user, roleAccess, roleName, onClose, onSaved }: { meta: Meta; user: UserRow; roleAccess: Access; roleName: string; onClose: () => void; onSaved: () => void }) {
  const [o, setO] = useState<{ menus: Partial<Record<MenuId, AccessLevel>>; actions: Partial<Record<ActionId, boolean>> }>({ menus: { ...(user.menuOverrides?.menus ?? {}) }, actions: { ...(user.menuOverrides?.actions ?? {}) } });
  const [busy, setBusy] = useState(false);
  const menus = meta.menus.filter((m) => m.id !== 'users');
  const label = (l: AccessLevel) => LEVELS.find((x) => x.v === l)!.label.toLowerCase();
  const save = async (clear = false) => {
    setBusy(true);
    const r: { ok?: boolean; reason?: string } = await api.updateUser(user.id, { menuOverrides: clear ? null : o }).then((x) => x as { ok?: boolean; reason?: string }).catch(() => ({ ok: false, reason: 'Network error' }));
    setBusy(false);
    if (r?.ok === false) showToast(r.reason ?? 'Gagal.', 'error'); else { showToast(clear ? `Akses ${user.username} kembali mengikuti role.` : `Akses khusus ${user.username} disimpan.`); onSaved(); }
  };
  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 grid place-items-center p-4" onClick={onClose}>
      <div className="w-full max-w-3xl max-h-[92vh] overflow-auto rounded-xl bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 z-10 border-b border-line bg-white px-5 py-3">
          <div className="flex items-center justify-between"><h3 className="text-base font-semibold text-slate-900">Akses khusus: {user.username}</h3>
            <button type="button" className="text-sm text-slate-500 hover:text-slate-800" onClick={onClose}>Tutup</button></div>
          <p className="text-xs text-slate-500">Role: <b>{roleName}</b>. Pilih "Ikut role" untuk memakai akses role; pilihan lain berlaku hanya untuk user ini.</p>
        </div>
        <div className="space-y-4 p-5">
          <div className="rounded-lg border border-line">
            {grouped({ ...meta, menus }).map((g) => (
              <div key={g.group} className="border-b border-line last:border-0 px-3 py-2">
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{g.group}</div>
                {g.items.map((m) => (
                  <div key={m.id} className="flex items-center justify-between gap-3 py-1">
                    <span className="text-sm text-slate-800">{m.label}{o.menus[m.id] && o.menus[m.id] !== roleAccess.menus[m.id] && <span className="ml-2 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">khusus</span>}</span>
                    <LevelPicker allowDefault defaultLabel={`Ikut role (${label(roleAccess.menus[m.id])})`} value={o.menus[m.id] ?? 'default'}
                      onChange={(v) => { const n = { ...o.menus }; if (v === 'default') delete n[m.id]; else n[m.id] = v; setO({ ...o, menus: n }); }} />
                  </div>
                ))}
              </div>
            ))}
          </div>
          <div className="rounded-lg border border-line p-3">
            <div className="mb-2 text-xs font-medium text-slate-500">Aksi khusus</div>
            {meta.actions.map((a) => {
              const v = o.actions[a.id];
              return (
                <div key={a.id} className="flex items-center justify-between gap-3 py-1">
                  <span className="text-sm text-slate-800">{a.label}</span>
                  <select className={inp} value={v == null ? 'default' : v ? 'yes' : 'no'} onChange={(e) => { const n = { ...o.actions }; if (e.target.value === 'default') delete n[a.id]; else n[a.id] = e.target.value === 'yes'; setO({ ...o, actions: n }); }}>
                    <option value="default">Ikut role ({roleAccess.actions[a.id] ? 'ya' : 'tidak'})</option><option value="yes">Ya</option><option value="no">Tidak</option>
                  </select>
                </div>
              );
            })}
          </div>
        </div>
        <div className="sticky bottom-0 flex justify-between gap-2 border-t border-line bg-white px-5 py-3">
          <button type="button" className={btnGhost} disabled={busy || !user.menuOverrides} onClick={() => void save(true)}>Hapus semua akses khusus</button>
          <div className="flex gap-2"><button type="button" className={btnGhost} onClick={onClose}>Batal</button>
            <button type="button" className={btnPrimary} disabled={busy} onClick={() => void save()}>{busy ? 'Menyimpan…' : 'Simpan'}</button></div>
        </div>
      </div>
    </div>
  );
}

// ── users ───────────────────────────────────────────────────────────────────
interface UserRow { id: number; username: string; role: Role; roleId: number | null; menuOverrides: Overrides; active: boolean; last_login_at: string | null; markets: string[] }
function UsersPanel({ meta, reloadRoles }: { meta: Meta; reloadRoles: () => void }) {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [me, setMe] = useState('');
  const [nu, setNu] = useState({ username: '', password: '', key: 's:viewer', markets: [] as string[] });
  const [allMarkets, setAllMarkets] = useState<Array<{ code: string; name: string }>>([]);
  const [access, setAccess] = useState<UserRow | null>(null);
  const reload = () => { api.users().then((u) => setUsers(u.users as UserRow[])).catch(() => {}); reloadRoles(); };
  useEffect(() => { reload(); api.me().then((m) => setMe(m.user ?? '')).catch(() => {}); api.markets().then((r) => setAllMarkets(r.markets.map((m) => ({ code: m.code, name: m.name })))).catch(() => {}); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const custom = meta.roles.filter((r) => !r.system);
  const baseOf = (key: string): Role => key.startsWith('s:') ? key.slice(2) as Role : (custom.find((r) => `c:${r.id}` === key)?.baseRole ?? 'viewer');
  const roleOf = (u: UserRow) => (u.roleId ? meta.roles.find((r) => r.id === u.roleId) : meta.roles.find((r) => r.system && r.baseRole === u.role));
  const flip = (list: string[], code: string) => (list.includes(code) ? list.filter((c) => c !== code) : [...list, code]);
  const fail = (t: string) => showToast(t, 'error');
  const res = async (p: Promise<unknown>, ok: string) => { const r = await p.then((x) => x as { ok?: boolean; reason?: string }).catch(() => ({ ok: false, reason: 'Network error' })); reload(); if (r?.ok === false) fail(r.reason ?? 'Gagal.'); else showToast(ok); };

  const RoleSelect = ({ value, onChange, small }: { value: string; onChange: (k: string) => void; small?: boolean }) => (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={small ? 'bg-white border border-slate-300 rounded-md px-2 py-1 text-slate-700 text-xs' : inp}>
      <optgroup label="Role bawaan">{(['owner', 'manager', 'agent', 'viewer'] as Role[]).map((r) => <option key={r} value={`s:${r}`}>{meta.roles.find((x) => x.system && x.baseRole === r)?.name ?? r}</option>)}</optgroup>
      {custom.length > 0 && <optgroup label="Role kustom">{custom.map((r) => <option key={r.id} value={`c:${r.id}`}>{r.name}</option>)}</optgroup>}
    </select>
  );
  const MarketPicks = ({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) => (
    <div className="flex flex-wrap items-center gap-1">
      {allMarkets.map((m) => (
        <button key={m.code} type="button" onClick={() => onChange(flip(value, m.code))} title={m.name}
          className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${value.includes(m.code) ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300 bg-white text-slate-600 hover:border-slate-400'}`}>{m.code}</button>
      ))}
      {!value.length && <span className="text-[11px] text-slate-400">semua market</span>}
    </div>
  );
  const patchFor = (key: string) => (key.startsWith('c:') ? { roleId: Number(key.slice(2)) } : { role: key.slice(2) });

  const add = async () => {
    if (!nu.username || !nu.password) { fail('Username dan password sementara wajib diisi.'); return; }
    const base = baseOf(nu.key);
    const r = await api.createUser(nu.username, nu.password, base, base === 'manager' ? nu.markets : [], nu.key.startsWith('c:') ? Number(nu.key.slice(2)) : null).catch(() => ({ ok: false, reason: 'Network error' }));
    if (!r.ok) { fail(r.reason ?? 'User tidak bisa dibuat.'); return; }
    setNu({ username: '', password: '', key: 's:viewer', markets: [] }); reload(); showToast(`User "${nu.username}" ditambahkan.`);
  };
  const resetPw = async (u: UserRow) => {
    const pw = await promptDialog({ title: `Password baru untuk "${u.username}"`, inputType: 'password', placeholder: 'Minimal 6 karakter', minLength: 6, okLabel: 'Simpan password' });
    if (pw == null) return;
    if (pw.length < 6) { fail('Password minimal 6 karakter.'); return; }
    await res(api.updateUser(u.id, { password: pw }), `Password ${u.username} diperbarui.`);
  };
  const del = async (u: UserRow) => {
    if (!(await confirmDialog({ title: `Hapus ${u.username}?`, message: 'User ini tidak bisa login lagi.', okLabel: 'Hapus', tone: 'danger' }))) return;
    await res(api.deleteUser(u.id), `${u.username} dihapus.`);
  };
  const roleAccessOf = (u: UserRow): Access => { const r = roleOf(u); return r ? { menus: r.menus, actions: r.actions } : meta.system[u.role]; };

  return (
    <div className="space-y-4">
      <Card title="Tambah user">
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-slate-500 space-y-1"><span className="block">Username</span><input className={inp} value={nu.username} onChange={(e) => setNu({ ...nu, username: e.target.value })} /></label>
          <label className="text-xs text-slate-500 space-y-1"><span className="block">Password sementara</span><input className={inp} value={nu.password} onChange={(e) => setNu({ ...nu, password: e.target.value })} /></label>
          <label className="text-xs text-slate-500 space-y-1"><span className="block">Role</span><RoleSelect value={nu.key} onChange={(k) => setNu({ ...nu, key: k })} /></label>
          {baseOf(nu.key) === 'manager' && allMarkets.length > 0 && <div><span className="mb-1 block text-xs text-slate-500">Market yang ditangani</span><MarketPicks value={nu.markets} onChange={(v) => setNu({ ...nu, markets: v })} /></div>}
          <button type="button" onClick={() => void add()} className={btnPrimary}>Tambah user</button>
        </div>
      </Card>
      <Card title="Users">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-slate-200 text-left text-xs text-slate-400"><th className="py-2 font-medium">User</th><th className="font-medium">Role</th><th className="font-medium">Akses</th><th className="font-medium">Market</th><th className="font-medium">Status</th><th className="font-medium">Login terakhir</th><th></th></tr></thead>
            <tbody>
              {users.map((u) => {
                const n = Object.keys(u.menuOverrides?.menus ?? {}).length + Object.keys(u.menuOverrides?.actions ?? {}).length;
                return (
                  <tr key={u.id} className="border-b border-slate-100 last:border-0">
                    <td className="py-2.5 font-medium text-slate-800">{u.username}{u.username === me && <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">anda</span>}</td>
                    <td><RoleSelect small value={roleKey(u)} onChange={(k) => void res(api.updateUser(u.id, patchFor(k)), `${u.username}: role diganti. Berlaku setelah user login ulang.`)} /></td>
                    <td>{u.role === 'owner' ? <span className="text-xs text-slate-400">penuh</span>
                      : <button type="button" className="text-xs font-medium text-brand-700 hover:underline" onClick={() => setAccess(u)}>{n ? `${n} akses khusus` : 'Akses khusus'}</button>}</td>
                    <td className="py-1.5">{u.role === 'manager' ? <MarketPicks value={u.markets ?? []} onChange={(v) => void res(api.updateUser(u.id, { markets: v }), `${u.username}: ${v.length ? v.join(', ') : 'semua market'}.`)} />
                      : <span className="text-[11px] text-slate-400">{u.role === 'agent' ? 'per tim' : 'semua market'}</span>}</td>
                    <td>{u.active ? <span className="font-medium text-emerald-600">aktif</span> : <span className="text-slate-400">nonaktif</span>}</td>
                    <td className="text-slate-500">{u.last_login_at ? new Date(u.last_login_at).toLocaleString('id-ID') : '—'}</td>
                    <td className="whitespace-nowrap text-right">
                      <button type="button" onClick={() => void resetPw(u)} className="mr-3 text-xs font-medium text-brand-700 hover:underline">Reset password</button>
                      <button type="button" onClick={() => void res(api.updateUser(u.id, { active: !u.active }), `${u.username} ${u.active ? 'dinonaktifkan' : 'diaktifkan'}.`)} className="mr-3 text-xs text-slate-500 hover:text-slate-700">{u.active ? 'Nonaktifkan' : 'Aktifkan'}</button>
                      {u.username !== me && <button type="button" onClick={() => void del(u)} className="text-xs text-red-600 hover:text-red-700">Hapus</button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
      {access && <AccessDialog meta={meta} user={access} roleAccess={roleAccessOf(access)} roleName={roleOf(access)?.name ?? access.role} onClose={() => setAccess(null)} onSaved={() => { setAccess(null); reload(); }} />}
    </div>
  );
}

export function UsersAndRoles() {
  const [tab, setTab] = useState<'users' | 'roles'>('users');
  const [meta, setMeta] = useState<Meta | null>(null);
  const load = () => api.roles().then(setMeta).catch(() => setMeta(null));
  useEffect(() => { void load(); }, []);
  const tabs = useMemo(() => [{ id: 'users' as const, label: 'Users' }, { id: 'roles' as const, label: 'Role & akses' }], []);
  return (
    <div className="space-y-4">
      <div className="flex gap-6 border-b border-line">
        {tabs.map((t) => <button key={t.id} type="button" onClick={() => setTab(t.id)} className={`-mb-px border-b-2 pb-2.5 pt-1 text-sm transition ${tab === t.id ? 'border-brand-600 font-medium text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>{t.label}</button>)}
      </div>
      {!meta ? <div className="text-sm text-slate-500">Memuat…</div> : tab === 'users' ? <UsersPanel meta={meta} reloadRoles={load} /> : <RolesPanel meta={meta} reload={load} />}
    </div>
  );
}

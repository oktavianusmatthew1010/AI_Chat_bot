// RBAC — which menus a dashboard user may open and what they may do there
// (owner 2026-12-05: "rbac untuk bisa setup user untuk access menu apa dan
// bisa apa"; decisions: custom roles + per-user exceptions, None / View / Edit
// per menu plus a few special actions).
//
// Layers:
//   • the user's BASE role (owner | manager | agent | viewer, admin_users.role)
//     keeps every behaviour that exists today — agent duty status, chat
//     assignment, own/team chat scoping, agent level → supervise / review,
//     manager market assignment;
//   • a ROLE (admin_roles; system rows = today's matrix, plus custom rows) gives
//     each menu none / view / edit and the special actions;
//   • per-user OVERRIDES (admin_users.menu_overrides) adjust single menus.
//
// GUARD (rule 4c) — server-side menu access (`checkRoute` in the admin API
// preHandler):
//   Protects: a user opening or changing a menu they were not given, including
//   by calling the API directly (before this, most reads only needed a login).
//   GET needs `view`, a change needs `edit` on the route's menu; chat actions
//   need `reply_chat`, claim reviews `review_claims`, order handling
//   `handle_orders`, broadcasts `broadcast`, CSV / Excel downloads `export`.
//   False trigger: a route that serves several menus but is mapped to fewer
//   (→ 403 for a user who has only the other menu) — add the menu to its rule.
//   Unmapped routes (chat detail, me, markets list, SSE, …) keep the guards
//   they had (fail-safe = old behaviour).
//   Bypass: the owner always has full access (system role, not editable); the
//   last active owner cannot be disabled, demoted or deleted (users.ts).
import { db } from '../db/pool.js';
import type { Role } from './users.js';

export const MENUS = [
  { id: 'overview', label: 'Overview', group: 'Chat & monitoring' },
  { id: 'traffic', label: 'Traffic', group: 'Chat & monitoring' },
  { id: 'archive', label: 'Archive', group: 'Chat & monitoring' },
  { id: 'lineChat', label: 'LINE Chat', group: 'Chat & monitoring' },
  { id: 'conversations', label: 'Conversations', group: 'Chat & monitoring' },
  { id: 'feedback', label: 'Customer Feedback', group: 'Chat & monitoring' },
  { id: 'supportTickets', label: 'Ticket Support', group: 'Chat & monitoring' },
  { id: 'reports', label: 'Reports', group: 'Laporan' },
  { id: 'health', label: 'Health', group: 'Laporan' },
  { id: 'agentLog', label: 'Agent Log', group: 'Laporan' },
  { id: 'knowledgeBase', label: 'Knowledge Base', group: 'Knowledge & setup' },
  { id: 'canned', label: 'Canned Responses', group: 'Knowledge & setup' },
  { id: 'team', label: 'Team', group: 'Knowledge & setup' },
  { id: 'settings', label: 'Settings', group: 'Knowledge & setup' },
  { id: 'markets', label: 'Market', group: 'Knowledge & setup' },
  { id: 'contacts', label: 'Contact List', group: 'Bisnis' },
  { id: 'leads', label: 'Leads', group: 'Bisnis' },
  { id: 'shop', label: 'Katalog & Order', group: 'Bisnis' },
  { id: 'campaigns', label: 'Campaign', group: 'Bisnis' },
  { id: 'users', label: 'Users & role', group: 'Admin' },
] as const;
export type MenuId = (typeof MENUS)[number]['id'];
export const MENU_IDS = MENUS.map((m) => m.id) as MenuId[];

export const ACTIONS = [
  { id: 'reply_chat', label: 'Balas / ambil alih / tutup chat' },
  { id: 'review_claims', label: 'Review klaim & penukaran poin campaign' },
  { id: 'handle_orders', label: 'Proses order (Katalog & Order)' },
  { id: 'broadcast', label: 'Kirim broadcast campaign' },
  { id: 'export', label: 'Download CSV / Excel' },
] as const;
export type ActionId = (typeof ACTIONS)[number]['id'];
export const ACTION_IDS = ACTIONS.map((a) => a.id) as ActionId[];

export type Level = 'none' | 'view' | 'edit';
export interface Access { menus: Record<MenuId, Level>; actions: Record<ActionId, boolean> }
const RANK: Record<Level, number> = { none: 0, view: 1, edit: 2 };

function access(fill: Level, menus: Partial<Record<MenuId, Level>>, actions: Partial<Record<ActionId, boolean>>, allActions = false): Access {
  const m = Object.fromEntries(MENU_IDS.map((id) => [id, menus[id] ?? fill])) as Record<MenuId, Level>;
  const a = Object.fromEntries(ACTION_IDS.map((id) => [id, actions[id] ?? allActions])) as Record<ActionId, boolean>;
  return { menus: m, actions: a };
}

/** Today's matrix (admin/app/page.tsx NAV filter + server guards before RBAC). */
export function systemAccess(role: Role): Access {
  switch (role) {
    case 'owner': return access('edit', {}, {}, true);
    case 'manager': return access('edit', { users: 'none' }, {}, true);
    case 'agent': return access('none', {
      traffic: 'edit', archive: 'edit', lineChat: 'edit', conversations: 'edit', feedback: 'view',
      canned: 'edit', leads: 'edit', shop: 'view', campaigns: 'view', supportTickets: 'edit',
    }, { reply_chat: true, review_claims: true, handle_orders: true });
    case 'viewer': return access('view', { users: 'none', knowledgeBase: 'none', team: 'none', markets: 'none', agentLog: 'none', canned: 'none', shop: 'none', campaigns: 'none' }, {});
  }
}
export const SYSTEM_ROLES: Array<{ key: Role; name: string }> = [
  { key: 'owner', name: 'Owner' }, { key: 'manager', name: 'Manager' }, { key: 'agent', name: 'Agent' }, { key: 'viewer', name: 'Viewer' },
];

/** Cleans stored / posted JSON into a full Access (unknown keys dropped). */
export function normalizeAccess(menus: unknown, actions: unknown, base: Access): Access {
  const m = { ...base.menus }; const a = { ...base.actions };
  if (menus && typeof menus === 'object') for (const [k, v] of Object.entries(menus as Record<string, unknown>)) if ((MENU_IDS as string[]).includes(k) && (v === 'none' || v === 'view' || v === 'edit')) m[k as MenuId] = v;
  if (actions && typeof actions === 'object') for (const [k, v] of Object.entries(actions as Record<string, unknown>)) if ((ACTION_IDS as string[]).includes(k) && typeof v === 'boolean') a[k as ActionId] = v;
  return { menus: m, actions: a };
}

/** Role access + per-user overrides ('default' / missing = keep the role's). Owner is always full. */
export function effectiveAccess(baseRole: Role, roleAccess: Access, overrides: unknown): Access {
  if (baseRole === 'owner') return systemAccess('owner');
  const o = (overrides && typeof overrides === 'object' ? overrides : {}) as { menus?: unknown; actions?: unknown };
  const out = normalizeAccess(o.menus, o.actions, roleAccess);
  // Only the owner manages users (users.ts canManageUsers is owner-only too).
  out.menus.users = 'none';
  return out;
}

export const allows = (a: Access, menu: MenuId, need: Level): boolean => RANK[a.menus[menu]] >= RANK[need];

// ── route → menu ────────────────────────────────────────────────────────────
export interface RouteRule { menus: MenuId[]; need: Level; action?: ActionId }
const READ = (menus: MenuId[], action?: ActionId): RouteRule => ({ menus, need: 'view', action });
const WRITE = (menus: MenuId[], action?: ActionId): RouteRule => ({ menus, need: 'edit', action });

/**
 * The rule for one admin API request, or null = not menu-specific (keeps its
 * own guard). `path` without the query string.
 */
export function routeRule(method: string, rawPath: string, query = ''): RouteRule | null {
  const path = rawPath.split('?')[0]!;
  const read = method === 'GET' || method === 'HEAD';
  const csv = /(^|&)format=csv/.test(query);
  if (/^\/admin\/api\/users(\/|$)/.test(path)) return read ? READ(['users']) : WRITE(['users']);
  const m = /^\/admin\/api\/markets\/[A-Za-z]{2,5}\/(.+)$/.exec(path);
  if (!m) return null;
  const rest = m[1]!;
  const seg = rest.split('/')[0]!;
  const sub = rest.split('/').slice(1);

  // Chat actions (detail reads stay on their own agent/viewer rules).
  if (seg === 'conversation') {
    if (read) return null;
    const what = sub[1] ?? '';
    if (['ai-review', 'translate', 'translate-reply', 'supervise', 'tickets'].includes(what)) return null;
    return { menus: [], need: 'none', action: 'reply_chat' };
  }
  switch (seg) {
    case 'reports':
      if (sub[0] === 'mtd-chats.xlsx') return { menus: ['reports'], need: 'view', action: 'export' };
      // Agents at Leader level read these through their own menus (ai-review.ts canReviewAi).
      if (sub[0] === 'ai-errors' || sub[0] === 'agents') return null;
      return READ(['reports', 'overview']);
    case 'conversation-volume': case 'metrics': return READ(['reports', 'overview']);
    case 'health': return READ(['health', 'overview']);
    case 'knowledge':
      if (read && sub.length === 0) return READ(['knowledgeBase', 'overview']);
      if (sub[0] === 'questions' && sub.length === 1) return READ(['knowledgeBase']); // POST only to carry the source name (ADM-042)
      return read ? READ(['knowledgeBase']) : WRITE(['knowledgeBase']);
    case 'gaps': case 'kb-health': case 'corrections': return read ? READ(['knowledgeBase']) : WRITE(['knowledgeBase']);
    case 'traffic': return READ(['traffic']);
    case 'business-hours': return read ? READ(['settings', 'markets']) : WRITE(['settings']);
    case 'support-tickets': return read ? READ(['supportTickets']) : WRITE(['supportTickets']);
    case 'archive': return READ(['archive']);
    case 'line-chats': return sub[0] === 'enabled' ? null : READ(['lineChat']);
    case 'feedback': return READ(['feedback']);
    case 'feedback-survey': case 'alert-test': return read ? READ(['settings']) : WRITE(['settings']);
    case 'config': return read ? null : WRITE(['settings', 'agentLog']);
    case 'contacts': return READ(['contacts']);
    case 'leads.csv': return { menus: ['leads'], need: 'view', action: 'export' };
    case 'leads': return read ? READ(['leads']) : WRITE(['leads']);
    case 'shop': return READ(['shop']);
    case 'orders': return { menus: ['shop'], need: 'view', action: 'handle_orders' };
    case 'quick-menu': return read ? READ(['team']) : WRITE(['team']);
    case 'team':
      if (sub[0] === 'online' || (sub[0] === 'agents' && sub[2] === 'card')) return null;
      if (read && sub[0] === 'whatsapp' && sub.length === 1) return READ(['team', 'campaigns']); // campaign form: company picker
      if (sub[0] === 'agents' && sub.length === 2 && method === 'PUT') return null; // AgentProfileCard falls back to agent/profile on 403
      return read ? READ(['team']) : WRITE(['team']);
    case 'agent-log':
      if (sub[0] === 'alerts' || sub[0] === 'handover-alerts') return null;
      return READ(['agentLog']);
    case 'starter-pack': return WRITE(['markets']);
    case 'companies': {
      if (sub[1] === 'shop' || sub[1] === 'products') return read ? READ(['shop']) : WRITE(['shop']);
      if (read && sub.length === 0) return READ(['markets', 'team', 'shop']);
      return read ? READ(['markets']) : WRITE(['markets']);
    }
    case 'canned-responses': return read ? null : { menus: ['canned', 'traffic', 'conversations', 'archive'], need: 'edit' };
  }
  if (seg.startsWith('campaigns')) {
    const tail = seg.slice('campaigns'.length);
    if (csv) return { menus: ['campaigns'], need: 'view', action: 'export' };
    if ((tail === '-claims' || tail === '-redemptions') && sub[1] === 'review') return { menus: ['campaigns'], need: 'view', action: 'review_claims' };
    if (tail === '-vouchers' && sub[0] === 'redeem') return { menus: ['campaigns'], need: 'view', action: 'review_claims' };
    if (tail.startsWith('-broadcast')) return read ? READ(['campaigns']) : { menus: ['campaigns'], need: 'edit', action: 'broadcast' };
    return read ? READ(['campaigns']) : WRITE(['campaigns']);
  }
  return null;
}

/** True when `a` satisfies `rule` (any listed menu at the needed level, plus the action). */
export function satisfies(a: Access, rule: RouteRule): boolean {
  const menuOk = rule.menus.length === 0 || rule.menus.some((m) => allows(a, m, rule.need));
  const actionOk = !rule.action || a.actions[rule.action];
  return menuOk && actionOk;
}

// ── storage ─────────────────────────────────────────────────────────────────
export interface RoleRow { id: number; name: string; baseRole: Role; system: boolean; menus: Record<MenuId, Level>; actions: Record<ActionId, boolean>; users: number }

export async function listRoles(): Promise<RoleRow[]> {
  const { rows } = await (await db()).query<{ id: number; name: string; base_role: Role; system: boolean; menus: unknown; actions: unknown; users: number }>(
    `SELECT r.id, r.name, r.base_role, r.system, r.menus, r.actions,
            (SELECT count(*)::int FROM admin_users u WHERE (u.role_id = r.id) OR (u.role_id IS NULL AND r.system AND u.role = r.base_role)) users
       FROM admin_roles r ORDER BY r.system DESC, r.id`);
  return rows.map((r) => {
    const acc = r.system ? systemAccess(r.base_role) : normalizeAccess(r.menus, r.actions, systemAccess(r.base_role));
    return { id: r.id, name: r.name, baseRole: r.base_role, system: r.system, ...acc, users: r.users };
  });
}

// Effective access per user, cached 30 s (same pattern as allowedMarkets).
interface Cached { at: number; active: boolean; role: Role; access: Access; roleName: string }
const cache = new Map<number, Cached>();
export function clearAccessCache(userId?: number): void { if (userId == null) cache.clear(); else cache.delete(userId); }

export async function accessForUser(userId: number): Promise<Cached | null> {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < 30_000) return hit;
  const { rows } = await (await db()).query<{ active: boolean; role: Role; menu_overrides: unknown; r_menus: unknown; r_actions: unknown; r_name: string | null; r_system: boolean | null }>(
    `SELECT u.active, u.role, u.menu_overrides, r.menus r_menus, r.actions r_actions, r.name r_name, r.system r_system
       FROM admin_users u LEFT JOIN admin_roles r ON r.id = u.role_id WHERE u.id = $1`, [userId]);
  const u = rows[0];
  if (!u) return null;
  const roleAccess = u.r_name && !u.r_system ? normalizeAccess(u.r_menus, u.r_actions, systemAccess(u.role)) : systemAccess(u.role);
  const eff = effectiveAccess(u.role, roleAccess, u.menu_overrides);
  // Agents at Leader level and above read Reports (owner 2026-10-27; ai-review.ts canReviewAi) — kept.
  if (u.role === 'agent' && eff.menus.reports === 'none') {
    const { agentForUser } = await import('./team.js');
    const { canReviewAi } = await import('./ai-review.js');
    if (canReviewAi('agent', await agentForUser(userId))) { eff.menus.reports = 'view'; eff.actions.export = true; }
  }
  // JavaFX QA ADM-015 (2026-12-08): Leader-level agents supervise their team,
  // so they read Agent Log (board, events, team change history) — view only.
  if (u.role === 'agent' && eff.menus.agentLog === 'none') {
    const { agentForUser } = await import('./team.js');
    const { canReviewAi } = await import('./ai-review.js');
    if (canReviewAi('agent', await agentForUser(userId))) eff.menus.agentLog = 'view';
  }
  const v: Cached = { at: Date.now(), active: u.active, role: u.role, access: eff, roleName: u.r_name && !u.r_system ? u.r_name : (SYSTEM_ROLES.find((s) => s.key === u.role)?.name ?? u.role) };
  cache.set(userId, v);
  return v;
}

export async function saveRole(input: { id?: number; name: string; baseRole: Role; menus: unknown; actions: unknown }, by: string | null): Promise<{ ok: true; id: number } | { ok: false; reason: string }> {
  const name = String(input.name ?? '').trim().slice(0, 60);
  if (name.length < 2) return { ok: false, reason: 'Nama role minimal 2 huruf.' };
  if (!['manager', 'agent', 'viewer'].includes(input.baseRole)) return { ok: false, reason: 'Jenis dasar harus Staff (manager), Agent atau Viewer.' };
  const acc = normalizeAccess(input.menus, input.actions, systemAccess(input.baseRole));
  acc.menus.users = 'none';
  const conn = await db();
  if (input.id) {
    const cur = (await conn.query<{ system: boolean }>('SELECT system FROM admin_roles WHERE id = $1', [input.id])).rows[0];
    if (!cur) return { ok: false, reason: 'Role tidak ditemukan.' };
    if (cur.system) return { ok: false, reason: 'Role bawaan tidak bisa diubah — duplikat dulu.' };
  }
  try {
    const r = input.id
      ? await conn.query<{ id: number }>('UPDATE admin_roles SET name=$2, base_role=$3, menus=$4, actions=$5, updated_by=$6, updated_at=NOW() WHERE id=$1 RETURNING id', [input.id, name, input.baseRole, acc.menus, acc.actions, by])
      : await conn.query<{ id: number }>('INSERT INTO admin_roles (name, base_role, menus, actions, system, updated_by) VALUES ($1,$2,$3,$4,false,$5) RETURNING id', [name, input.baseRole, acc.menus, acc.actions, by]);
    // A custom role's base type is the user's base role (agent behaviour etc.).
    await conn.query('UPDATE admin_users SET role = $2 WHERE role_id = $1 AND role <> $2', [r.rows[0]!.id, input.baseRole]);
    clearAccessCache();
    return { ok: true, id: r.rows[0]!.id };
  } catch (err) {
    if (/unique/i.test(String(err))) return { ok: false, reason: `Nama role "${name}" sudah dipakai.` };
    throw err;
  }
}

export async function deleteRole(id: number): Promise<{ ok: true } | { ok: false; reason: string }> {
  const conn = await db();
  const r = (await conn.query<{ system: boolean }>('SELECT system FROM admin_roles WHERE id = $1', [id])).rows[0];
  if (!r) return { ok: false, reason: 'Role tidak ditemukan.' };
  if (r.system) return { ok: false, reason: 'Role bawaan tidak bisa dihapus.' };
  const n = (await conn.query<{ n: number }>('SELECT count(*)::int n FROM admin_users WHERE role_id = $1', [id])).rows[0]!.n;
  if (n) return { ok: false, reason: `Masih dipakai ${n} user — pindahkan user ke role lain dulu.` };
  await conn.query('DELETE FROM admin_roles WHERE id = $1', [id]);
  clearAccessCache();
  return { ok: true };
}

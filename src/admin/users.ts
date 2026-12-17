// Admin user store + RBAC. DB-backed (admin_users). Seeds an owner from the
// env bootstrap creds on first boot so the existing login keeps working.
import bcrypt from 'bcryptjs';
import { db } from '../db/pool.js';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';

export type Role = 'owner' | 'manager' | 'viewer' | 'agent';

export interface AdminUser {
  id: number;
  username: string;
  role: Role;
  active: boolean;
  created_at: string;
  last_login_at: string | null;
  /** Markets a manager handles; empty = every market (owner 2026-11-09). */
  markets: string[];
  /** Custom role (admin_roles, RBAC 2026-12-05); null = the built-in role for `role`. */
  roleId?: number | null;
  /** Per-user exceptions on top of the role: { menus: {menu: level}, actions: {action: bool} }. */
  menuOverrides?: { menus?: Record<string, string>; actions?: Record<string, boolean> } | null;
}

const ROUNDS = 10;

export async function seedOwnerIfEmpty(): Promise<void> {
  const conn = await db();
  const { rows } = await conn.query<{ c: number }>('SELECT count(*)::int c FROM admin_users');
  if ((rows[0]?.c ?? 0) > 0) return;
  const e = env();
  if (!e.ADMIN_BOOTSTRAP_PASSWORD) {
    logger.warn('no admin users and no ADMIN_BOOTSTRAP_PASSWORD; dashboard login disabled');
    return;
  }
  const hash = await bcrypt.hash(e.ADMIN_BOOTSTRAP_PASSWORD, ROUNDS);
  await conn.query(
    `INSERT INTO admin_users (username, password_hash, role) VALUES ($1, $2, 'owner')
     ON CONFLICT (username) DO NOTHING`,
    [e.ADMIN_BOOTSTRAP_USER, hash],
  );
  logger.info({ user: e.ADMIN_BOOTSTRAP_USER }, 'seeded owner admin user');
}

export async function verifyLogin(username: string, password: string): Promise<AdminUser | null> {
  const conn = await db();
  const { rows } = await conn.query<{ id: number; username: string; password_hash: string; role: Role; active: boolean; created_at: string; last_login_at: string | null }>(
    'SELECT * FROM admin_users WHERE username = $1',
    [username],
  );
  const u = rows[0];
  if (!u || !u.active) return null;
  const ok = await bcrypt.compare(password, u.password_hash);
  if (!ok) return null;
  await conn.query('UPDATE admin_users SET last_login_at = NOW() WHERE id = $1', [u.id]);
  return { id: u.id, username: u.username, role: u.role, active: u.active, created_at: u.created_at, last_login_at: u.last_login_at, markets: (u as { markets?: string[] | null }).markets ?? [] };
}

export async function listUsers(): Promise<AdminUser[]> {
  const conn = await db();
  const { rows } = await conn.query<AdminUser>(
    `SELECT id, username, role, active, created_at, last_login_at, COALESCE(markets, '{}') AS markets, role_id AS "roleId", menu_overrides AS "menuOverrides" FROM admin_users ORDER BY id`,
  );
  return rows;
}

export async function createUser(username: string, password: string, role: Role, markets: string[] = []): Promise<AdminUser> {
  const conn = await db();
  const hash = await bcrypt.hash(password, ROUNDS);
  const m = role === 'manager' ? markets : [];
  const { rows } = await conn.query<{ id: number; created_at: string }>(
    `INSERT INTO admin_users (username, password_hash, role, markets) VALUES ($1, $2, $3, $4) RETURNING id, created_at`,
    [username, hash, role, m.length ? m : null],
  );
  marketCache.delete(rows[0]!.id);
  return { id: rows[0]!.id, username, role, active: true, created_at: rows[0]!.created_at, last_login_at: null, markets: m };
}

/** Base role of a custom role id (null for a system role / unknown). */
export async function customRoleBase(roleId: number): Promise<Role | null> {
  const r = (await (await db()).query<{ base_role: Role; system: boolean }>('SELECT base_role, system FROM admin_roles WHERE id = $1', [roleId])).rows[0];
  return r && !r.system ? r.base_role : null;
}

/** GUARD (rule 4c): the last active owner can't be disabled / demoted / deleted — no lockout. Bypass: add another owner first. */
export async function wouldRemoveLastOwner(id: number, patch: { role?: Role; active?: boolean; delete?: boolean }): Promise<boolean> {
  const conn = await db();
  const u = (await conn.query<{ role: Role; active: boolean }>('SELECT role, active FROM admin_users WHERE id = $1', [id])).rows[0];
  if (!u || u.role !== 'owner' || !u.active) return false;
  const losing = patch.delete || patch.active === false || (patch.role != null && patch.role !== 'owner');
  if (!losing) return false;
  const others = (await conn.query<{ n: number }>("SELECT count(*)::int n FROM admin_users WHERE role = 'owner' AND active AND id <> $1", [id])).rows[0]!.n;
  return others === 0;
}

export async function updateUser(id: number, patch: { role?: Role; active?: boolean; password?: string; markets?: string[]; roleId?: number | null; menuOverrides?: unknown }): Promise<void> {
  const conn = await db();
  marketCache.delete(id);
  const { clearAccessCache } = await import('./rbac.js');
  clearAccessCache(id);
  if (patch.roleId !== undefined) await conn.query('UPDATE admin_users SET role_id = $1 WHERE id = $2', [patch.roleId, id]);
  if (patch.menuOverrides !== undefined) await conn.query('UPDATE admin_users SET menu_overrides = $1 WHERE id = $2', [patch.menuOverrides ?? null, id]);
  if (patch.markets) await conn.query('UPDATE admin_users SET markets = $1 WHERE id = $2', [patch.markets.length ? patch.markets : null, id]);
  // Markets apply to managers only; another role drops them.
  if (patch.role && patch.role !== 'manager') await conn.query('UPDATE admin_users SET markets = NULL WHERE id = $1', [id]);
  if (patch.role) await conn.query('UPDATE admin_users SET role = $1 WHERE id = $2', [patch.role, id]);
  if (patch.active != null) await conn.query('UPDATE admin_users SET active = $1 WHERE id = $2', [patch.active, id]);
  if (patch.password) {
    const hash = await bcrypt.hash(patch.password, ROUNDS);
    await conn.query('UPDATE admin_users SET password_hash = $1 WHERE id = $2', [hash, id]);
  }
}

/** A signed-in user changes their own password; the current one is checked first (JAVA QA ADM-013). */
export async function changeOwnPassword(id: number, current: string, next: string): Promise<'ok' | 'wrong-current' | 'not-found'> {
  const u = (await (await db()).query<{ password_hash: string }>('SELECT password_hash FROM admin_users WHERE id = $1 AND active', [id])).rows[0];
  if (!u) return 'not-found';
  if (!(await bcrypt.compare(current, u.password_hash))) return 'wrong-current';
  await updateUser(id, { password: next });
  return 'ok';
}

export async function deleteUser(id: number): Promise<void> {
  const conn = await db();
  (await import('./rbac.js')).clearAccessCache(id);
  await conn.query('DELETE FROM admin_users WHERE id = $1', [id]);
}

// Markets a signed-in user may see (owner 2026-11-09): a manager with markets
// assigned sees only those; everyone else (and a manager with none) → null =
// every market. Cached 30 s; updateUser / createUser clear the entry.
const marketCache = new Map<number, { at: number; markets: string[] | null }>();
export async function allowedMarkets(userId: number | undefined, role: Role | undefined): Promise<string[] | null> {
  if (role !== 'manager' || !userId) return null;
  const hit = marketCache.get(userId);
  if (hit && Date.now() - hit.at < 30_000) return hit.markets;
  const { rows } = await (await db()).query<{ markets: string[] | null }>('SELECT markets FROM admin_users WHERE id = $1', [userId]);
  const m = rows[0]?.markets?.length ? rows[0].markets.map((x) => x.toUpperCase()) : null;
  marketCache.set(userId, { at: Date.now(), markets: m });
  return m;
}

// Permission matrix.
export function canEditConfig(role: Role): boolean {
  return role === 'owner' || role === 'manager';
}
// Canned responses (owner request 2026-10-14): agents add and edit them from
// the reply box's "#" picker too, not only owners/managers. Delete (no button
// in the console) stays canEditConfig.
export function canEditCannedResponses(role: Role): boolean {
  return canEditConfig(role) || role === 'agent';
}
export function canManageUsers(role: Role): boolean {
  return role === 'owner';
}

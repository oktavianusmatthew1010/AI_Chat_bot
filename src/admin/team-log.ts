// Team change history (JavaFX QA ADM-015, 2026-12-08) — migration 126.
// Written by the Team / Users routes after a change succeeds; read by Agent Log.
// Never holds a password or any secret: a password reset is logged as the fact only.
import { db } from '../db/pool.js';
import { logger } from '../lib/logger.js';

export type TeamChangeAction =
  | 'Tambah anggota' | 'Hapus anggota' | 'Ubah nama' | 'Ubah login' | 'Ubah level'
  | 'Ubah max concurrent' | 'Ubah role' | 'Nonaktifkan login' | 'Aktifkan login'
  | 'Reset password' | 'Hapus login' | 'Tambah grup' | 'Ubah grup'
  | 'Hubungkan marketplace' | 'Putuskan marketplace' | 'Ubah kredensial marketplace' | 'Ubah status chatbot';

export interface TeamChange { id: number; at: string; actor: string; action: string; target: string; detail: string | null }

/** Best-effort: a logging failure never fails the change itself. */
export async function logTeamChange(market: string | null, actor: string, action: TeamChangeAction, target: string, detail?: string | null): Promise<void> {
  try {
    await (await db()).query('INSERT INTO team_change_log (market, actor, action, target, detail) VALUES ($1, $2, $3, $4, $5)',
      [market ? market.toUpperCase() : null, actor || 'unknown', action, target, detail ?? null]);
  } catch (err) { logger.warn({ err: String(err), action, target }, 'team change log write failed'); }
}

export async function listTeamChanges(market: string, limit = 200): Promise<TeamChange[]> {
  const { rows } = await (await db()).query<{ id: string; at: string; actor: string; action: string; target: string; detail: string | null }>(
    `SELECT id, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') at, actor, action, target, detail
       FROM team_change_log WHERE market = $1 OR market IS NULL ORDER BY at DESC, id DESC LIMIT $2`,
    [market.toUpperCase(), Math.min(500, Math.max(1, limit))]);
  return rows.map((r) => ({ id: Number(r.id), at: r.at, actor: r.actor, action: r.action, target: r.target, detail: r.detail }));
}

/** One row per field that actually changed on a Team member edit. */
export async function logAgentDiff(
  market: string, actor: string,
  prev: { name: string; level: string; maxConcurrentChats: number | null; adminUserId: number | null },
  next: { name: string; level: string; maxConcurrentChats: number | null; adminUserId: number | null },
): Promise<void> {
  if (prev.name !== next.name) await logTeamChange(market, actor, 'Ubah nama', next.name, `${prev.name} → ${next.name}`);
  if (prev.level !== next.level) await logTeamChange(market, actor, 'Ubah level', next.name, `${prev.level} → ${next.level}`);
  if (prev.maxConcurrentChats !== next.maxConcurrentChats) await logTeamChange(market, actor, 'Ubah max concurrent', next.name, `${prev.maxConcurrentChats ?? '-'} → ${next.maxConcurrentChats ?? '-'}`);
  if (prev.adminUserId !== next.adminUserId) {
    const names = async (id: number | null) => id == null ? '-' : ((await (await db()).query<{ username: string }>('SELECT username FROM admin_users WHERE id = $1', [id])).rows[0]?.username ?? `#${id}`);
    await logTeamChange(market, actor, 'Ubah login', next.name, `${await names(prev.adminUserId)} → ${await names(next.adminUserId)}`);
  }
}

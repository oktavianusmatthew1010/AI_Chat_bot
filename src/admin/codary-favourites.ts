// Codary side panel (ReqAI TKT-0490): per-agent starred Codary responses.
// Keyed by the console login, so every agent has their own list.
import { db } from '../db/pool.js';
import type { Session } from './auth.js';

export const favouriteUserKey = (s: Pick<Session, 'userId' | 'user'>): string | null =>
  s.userId ? `u${s.userId}` : s.user ? `n:${s.user}` : null;

export async function listCodaryFavourites(userKey: string): Promise<number[]> {
  const { rows } = await (await db()).query<{ variant_id: number }>(
    'SELECT variant_id FROM codary_favourites WHERE user_key = $1 ORDER BY created_at DESC', [userKey]);
  return rows.map((r) => Number(r.variant_id));
}

export async function setCodaryFavourite(userKey: string, variantId: number, on: boolean): Promise<void> {
  const conn = await db();
  if (on) await conn.query('INSERT INTO codary_favourites (user_key, variant_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [userKey, variantId]);
  else await conn.query('DELETE FROM codary_favourites WHERE user_key = $1 AND variant_id = $2', [userKey, variantId]);
}

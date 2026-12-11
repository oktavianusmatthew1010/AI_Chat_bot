// One points account per customer (owner 2026-12-04: "bagaimana cara user
// menyimpan poinnya"). A chat identity (web chat session, Telegram, LINE,
// WhatsApp number) can be LINKED to another account; points, streak, claims
// and per-customer limits then live on that one account.
//
//   SIMPAN POIN (web chat / Telegram / LINE) → a one-time code + wa.me link;
//   the customer sends "SIMPAN <code>" from their own WhatsApp → linked to
//   wa:<number>. Sending from the phone proves they own the number.
//
//   SIMPAN POIN <username> → linked to member:<username>.
//   GUARD (rule 4c): the FIRST identity to claim a username owns it; another
//   chat typing the same username is refused, so nobody takes someone else's
//   points just by knowing their username. False trigger: the real owner on a
//   new device / browser. Bypass: an agent checks identity and uses
//   Campaign › Pelanggan › Gabungkan (method 'admin').
import { randomInt } from 'node:crypto';
import { db } from '../db/pool.js';
import { customerKeyOf } from './rules.js';
import { CODE_ALPHABET } from './vouchers.js';

const MAX_HOPS = 3;
/** The account this chat's points belong to (follows links, cycle-safe). */
export async function accountKey(marketId: number, chatKeyOrCustomerKey: string): Promise<string> {
  let k = customerKeyOf(chatKeyOrCustomerKey);
  const seen = new Set([k]);
  const conn = await db();
  for (let i = 0; i < MAX_HOPS; i++) {
    const to = (await conn.query<{ to_key: string }>('SELECT to_key FROM campaign_player_links WHERE market_id = $1 AND from_key = $2', [marketId, k])).rows[0]?.to_key;
    if (!to || seen.has(to)) break;
    seen.add(to); k = to;
  }
  return k;
}
export const memberKey = (username: string): string => `member:${username.trim().toLowerCase()}`;
export function validUsername(u: string): boolean { return /^[A-Za-z0-9._-]{3,32}$/.test(u.trim()); }

/** Every identity linked (directly or not) into this account, for the dashboard. */
export async function linkedFrom(marketId: number, account: string): Promise<Array<{ fromKey: string; method: string; createdAt: string }>> {
  return (await (await db()).query<any>(
    `WITH RECURSIVE l AS (
       SELECT from_key, method, created_at, 1 depth FROM campaign_player_links WHERE market_id = $1 AND to_key = $2
       UNION ALL SELECT p.from_key, p.method, p.created_at, l.depth + 1 FROM campaign_player_links p JOIN l ON p.to_key = l.from_key WHERE p.market_id = $1 AND l.depth < 3)
     SELECT from_key, method, created_at FROM l ORDER BY created_at`, [marketId, account])).rows
    .map((r) => ({ fromKey: r.from_key, method: r.method, createdAt: new Date(r.created_at).toISOString() }));
}

/**
 * Moves everything of `fromKey` into `toKey` in ONE statement (atomic): points
 * (balance + lifetime), the newer streak, best streak, claims, redemptions,
 * links that pointed at fromKey; then records fromKey → toKey.
 */
export async function mergeInto(marketId: number, fromKey: string, toKey: string, method: 'whatsapp' | 'username' | 'admin', by: string | null): Promise<{ ok: true; moved: number; total: number } | { ok: false; reason: string }> {
  if (!fromKey || !toKey || fromKey === toKey) return { ok: false, reason: 'same account' };
  if ((await accountKey(marketId, toKey)) === fromKey) return { ok: false, reason: 'cycle' };
  const r = (await (await db()).query<{ moved: number | null; total: number | null }>(
    `WITH src AS (DELETE FROM campaign_players WHERE market_id = $1 AND customer_key = $2 RETURNING *),
     up AS (
       INSERT INTO campaign_players (market_id, customer_key, last_chat_key, display_name, points, lifetime_points, streak, best_streak, last_checkin_date, opt_out_broadcast, rg_override)
       SELECT $1, $3, last_chat_key, display_name, points, lifetime_points, streak, best_streak, last_checkin_date, opt_out_broadcast, rg_override FROM src
       ON CONFLICT (market_id, customer_key) DO UPDATE SET
         points = campaign_players.points + EXCLUDED.points,
         lifetime_points = campaign_players.lifetime_points + EXCLUDED.lifetime_points,
         streak = CASE WHEN EXCLUDED.last_checkin_date > COALESCE(campaign_players.last_checkin_date, DATE '1970-01-01') THEN EXCLUDED.streak ELSE campaign_players.streak END,
         last_checkin_date = GREATEST(campaign_players.last_checkin_date, EXCLUDED.last_checkin_date),
         best_streak = GREATEST(campaign_players.best_streak, EXCLUDED.best_streak),
         display_name = COALESCE(campaign_players.display_name, EXCLUDED.display_name),
         opt_out_broadcast = campaign_players.opt_out_broadcast OR EXCLUDED.opt_out_broadcast,
         updated_at = NOW()
       RETURNING points),
     cl AS (UPDATE campaign_claims SET customer_key = $3 WHERE customer_key = $2 AND campaign_id IN (SELECT id FROM campaigns WHERE market_id = $1) RETURNING 1),
     rd AS (UPDATE point_redemptions SET customer_key = $3 WHERE market_id = $1 AND customer_key = $2 RETURNING 1),
     re AS (UPDATE campaign_player_links SET to_key = $3 WHERE market_id = $1 AND to_key = $2 RETURNING 1),
     ln AS (INSERT INTO campaign_player_links (market_id, from_key, to_key, method, created_by) VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (market_id, from_key) DO UPDATE SET to_key = $3, method = $4, created_by = $5, created_at = NOW() RETURNING 1)
     SELECT (SELECT points FROM src) moved, (SELECT points FROM up) total`,
    [marketId, fromKey, toKey, method, by])).rows[0];
  const total = r?.total ?? (await (await db()).query<{ points: number }>('SELECT points FROM campaign_players WHERE market_id = $1 AND customer_key = $2', [marketId, toKey])).rows[0]?.points ?? 0;
  return { ok: true, moved: r?.moved ?? 0, total };
}

// ── link codes (web chat / Telegram / LINE → WhatsApp) ──────────────────────
const LINK_TTL_MIN = 30;
export async function createLinkCode(marketId: number, fromKey: string, rand: (n: number) => number = randomInt): Promise<string> {
  const conn = await db();
  for (let i = 0; i < 6; i++) {
    let code = '';
    for (let j = 0; j < 6; j++) code += CODE_ALPHABET[rand(CODE_ALPHABET.length)];
    // parseSave() needs a digit so "SIMPAN BARANG" is never read as a code.
    if (!/\d/.test(code)) code = code.slice(0, 5) + '23456789'[rand(8)];
    const ok = (await conn.query(
      `INSERT INTO campaign_link_codes (code, market_id, from_key, expires_at) VALUES ($1, $2, $3, NOW() + ($4 || ' minutes')::interval) ON CONFLICT DO NOTHING`,
      [code, marketId, fromKey, String(LINK_TTL_MIN)])).rowCount > 0;
    if (ok) return code;
  }
  throw new Error('could not create a link code');
}
/** Single use: claims the code (same market, unexpired) and returns the identity that asked. */
export async function consumeLinkCode(marketId: number, code: string): Promise<{ fromKey: string } | { error: 'unknown' | 'expired' | 'used' }> {
  const conn = await db();
  const c = code.trim().toUpperCase();
  const r = (await conn.query<{ from_key: string }>(
    `UPDATE campaign_link_codes SET used_at = NOW() WHERE code = $1 AND market_id = $2 AND used_at IS NULL AND expires_at > NOW() RETURNING from_key`, [c, marketId])).rows[0];
  if (r) return { fromKey: r.from_key };
  const x = (await conn.query<{ used: boolean; expired: boolean }>('SELECT used_at IS NOT NULL used, expires_at <= NOW() expired FROM campaign_link_codes WHERE code = $1 AND market_id = $2', [c, marketId])).rows[0];
  return { error: !x ? 'unknown' : x.used ? 'used' : 'expired' };
}

/** The member username owner check (guard above). */
export async function usernameOwner(marketId: number, username: string): Promise<string | null> {
  return (await (await db()).query<{ from_key: string }>(
    'SELECT from_key FROM campaign_player_links WHERE market_id = $1 AND to_key = $2 ORDER BY created_at LIMIT 1', [marketId, memberKey(username)])).rows[0]?.from_key ?? null;
}

/** wa.me number for the "send this code from your WhatsApp" link: the company's number, else the market's first. */
export async function whatsappNumberFor(marketId: number, companyId: number | null): Promise<string | null> {
  const r = (await (await db()).query<{ me: string | null }>(
    `SELECT w.me FROM whatsapp_numbers w JOIN companies c ON c.id = w.company_id
      WHERE c.market_id = $1 AND w.me IS NOT NULL AND w.enabled ORDER BY (w.company_id = $2) DESC NULLS LAST, w.id LIMIT 1`, [marketId, companyId])).rows[0];
  const digits = (r?.me ?? '').split(' ')[0]!.replace(/\D/g, '');
  return digits.length >= 6 ? digits : null;
}

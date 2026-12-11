// Per-gamePrefix (per-brand-workspace) BO access-token pool.
//
// auth.ts maintains ONE global access token for whichever workspace happens
// to be active on the shared login (today: YesPH) — member lookups against
// any OTHER brand's workspace silently return "not found" (see
// docs/bo-capabilities.md, `selectWorkspace(gamePrefix)`). There's no
// captured workspace-switch endpoint, but there doesn't need to be one:
// `POST /oauth/access_token` with `{grant_type:'refresh_token', refresh_token,
// account:<account-uuid>}` mints an access token scoped to that ONE account's
// workspace, and `GET /self/profile` lists every account (id + gamePrefix)
// the login can see. Verified live 2026-08-23: an access token minted for
// account X reports `gamePrefix: X` on `GET /account/info` regardless of
// which workspace was previously active.
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { boAccessToken, boRefreshToken, pick, postOauth } from './auth.js';

export interface BoPhAccount {
  id: string; // BO account UUID (the `account` field for the refresh grant)
  gamePrefix: string;
  name: string;
}

interface TokenEntry {
  accountId: string;
  accessToken: string;
  expiresAtMs: number;
}

const byGamePrefix = new Map<string, TokenEntry>();

let accountsCache: { accounts: BoPhAccount[]; fetchedAtMs: number } | null = null;
const ACCOUNTS_TTL_MS = 10 * 60_000;

// GET /self/profile (identity-level — not scoped to whichever workspace is
// currently active) → the full list of brand-workspace accounts this login
// can see. Cached ~10min; accounts rarely change.
export async function getBoPhAccounts(forceRefresh = false): Promise<BoPhAccount[]> {
  const now = Date.now();
  if (!forceRefresh && accountsCache && accountsCache.fetchedAtMs + ACCOUNTS_TTL_MS > now) {
    return accountsCache.accounts;
  }
  const base = env().BO_PH_BASE_URL;
  const token = await boAccessToken();
  const res = await fetch(`${base}/self/profile`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`BO /self/profile ${res.status}`);
  const body = (await res.json()) as Record<string, unknown>;
  const raw = pick<Array<Record<string, unknown>>>(body, 'accounts') ?? [];
  const accounts: BoPhAccount[] = raw
    .filter((a) => String(a.status ?? '') === 'active' && a.gamePrefix && a.id)
    .map((a) => ({ id: String(a.id), gamePrefix: String(a.gamePrefix).toLowerCase(), name: String(a.name ?? '') }));
  accountsCache = { accounts, fetchedAtMs: now };
  return accounts;
}

// Matches the pipeline's `company` (a brand display name, e.g. "Winmaya") to
// its gamePrefix. Returns undefined when unknown — callers must treat that as
// "no brand-specific routing available" and fall back to the default adapter
// behavior, never guess.
export async function gamePrefixForCompany(company?: string | null): Promise<string | undefined> {
  const needle = (company ?? '').trim().toLowerCase();
  if (!needle) return undefined;
  const accounts = await getBoPhAccounts();
  return accounts.find((a) => a.name.toLowerCase() === needle)?.gamePrefix;
}

async function mint(gamePrefix: string): Promise<TokenEntry> {
  const accounts = await getBoPhAccounts();
  const account = accounts.find((a) => a.gamePrefix === gamePrefix);
  if (!account) throw new Error(`BO gamePrefix "${gamePrefix}" not found among active accounts`);
  const base = env().BO_PH_BASE_URL;
  const refreshToken = await boRefreshToken();
  const body = await postOauth(base, { grant_type: 'refresh_token', refresh_token: refreshToken, account: account.id });
  const accessToken = pick<string>(body, 'access_token');
  if (!accessToken) throw new Error(`BO refresh_token grant for "${gamePrefix}": no access_token`);
  const expiresAtSec = Number(pick<number | string>(body, 'expires_at') ?? 0);
  const expiresAtMs = expiresAtSec > 0 ? expiresAtSec * 1000 : Date.now() + 55 * 60_000;
  const entry: TokenEntry = { accountId: account.id, accessToken, expiresAtMs };
  byGamePrefix.set(gamePrefix, entry);
  return entry;
}

// Returns a valid access token scoped to `gamePrefix`'s workspace, minting or
// refreshing (~60s before expiry) as needed.
export async function boAccessTokenForGamePrefix(gamePrefix: string): Promise<string> {
  const key = gamePrefix.toLowerCase();
  const now = Date.now();
  const hit = byGamePrefix.get(key);
  if (hit && hit.expiresAtMs - 60_000 > now) return hit.accessToken;
  const entry = await mint(key);
  return entry.accessToken;
}

// Force a fresh mint (call once on a 401 from a data endpoint), mirroring
// auth.ts's boRelogin().
export async function boForceRefreshGamePrefix(gamePrefix: string): Promise<string> {
  const entry = await mint(gamePrefix.toLowerCase());
  return entry.accessToken;
}

let loopStarted = false;

// Proactively keeps every active gamePrefix's token warm, same in-process
// setInterval(...).unref() convention as the sweeps in server.ts — no
// separate worker/cron process. One bad brand's failure never blocks the
// others; nothing here ever logs a token value.
export function startBoTokenRefreshLoop(intervalMs = 60_000): void {
  if (loopStarted) return;
  loopStarted = true;
  const sweep = async () => {
    let accounts: BoPhAccount[];
    try {
      accounts = await getBoPhAccounts();
    } catch (err) {
      logger.warn({ err: String(err) }, 'BO token pool: /self/profile failed; skipping sweep');
      return;
    }
    let refreshed = 0;
    for (const a of accounts) {
      try {
        await boAccessTokenForGamePrefix(a.gamePrefix);
        refreshed++;
      } catch (err) {
        logger.warn({ err: String(err), gamePrefix: a.gamePrefix }, 'BO token pool: refresh failed for gamePrefix');
      }
    }
    logger.info({ refreshed, total: accounts.length }, 'BO token pool: sweep complete');
  };
  setInterval(() => void sweep(), intervalMs).unref();
  void sweep();
}

export function _resetBoTokenPoolForTest(): void {
  byGamePrefix.clear();
  accountsCache = null;
  loopStarted = false;
}

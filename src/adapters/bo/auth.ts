// PH BO ("Alto") auth: OAuth-style 2-step TOTP login → Bearer access token.
// Endpoint (single token endpoint, multiple grant types), reverse-engineered
// from the panel's own client bundle:
//   1) POST /oauth/access_token {grant_type:'password', entity_type:'person',
//        client_id:<username>, client_secret:<password>} -> {result?:{accessKey,hasTotp,...}}
//   2) POST /oauth/access_token {grant_type:'totp', entity_type:'person',
//        client_id:<accessKey|username>, client_secret:<password>, totp:<6-digit>}
//        -> {access_token, refresh_token, expires_at (unix seconds), token_type:'bearer'}
// TOTP derived from BO_PH_TOTP_SECRET (base32) via src/adapters/bo/totp.ts.
import { totp } from './totp.js';
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';

interface TokenState {
  accessToken: string;
  expiresAtMs: number;
  refreshToken: string;
  refreshExpiresAtMs: number;
}

let state: TokenState | null = null;

export function _resetBoAuthForTest(): void {
  state = null;
}

// One POST to the token endpoint. Never logs the response body (it carries tokens).
export async function postOauth(base: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch(`${base}/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`BO /oauth/access_token (${String(body.grant_type)}) ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

export function pick<T = unknown>(o: Record<string, unknown>, key: string): T | undefined {
  const top = o[key];
  if (top !== undefined) return top as T;
  const result = o.result as Record<string, unknown> | undefined;
  return result?.[key] as T | undefined;
}

async function login(): Promise<TokenState> {
  const e = env();
  if (!e.BO_PH_USERNAME || !e.BO_PH_PASSWORD || !e.BO_PH_TOTP_SECRET) {
    throw new Error('BO_PH credentials not configured');
  }
  const base = e.BO_PH_BASE_URL;
  const username = e.BO_PH_USERNAME;
  const password = e.BO_PH_PASSWORD;

  // Step 1 — password grant. Validates the password and returns the accessKey
  // (client id) used by the TOTP step + whether 2FA is required.
  const s1 = await postOauth(base, {
    grant_type: 'password',
    entity_type: 'person',
    client_id: username,
    client_secret: password,
  });
  const accessKey = pick<string>(s1, 'accessKey') ?? username;

  // Step 2 — totp grant → the final Bearer access token.
  const code = totp(e.BO_PH_TOTP_SECRET);
  const s2 = await postOauth(base, {
    grant_type: 'totp',
    entity_type: 'person',
    client_id: accessKey,
    client_secret: password,
    totp: code,
  });
  const accessToken = pick<string>(s2, 'access_token');
  if (!accessToken) throw new Error('BO totp grant: no access_token');
  const expiresAtSec = Number(pick<number | string>(s2, 'expires_at') ?? 0);
  const expiresAtMs = expiresAtSec > 0 ? expiresAtSec * 1000 : Date.now() + 55 * 60_000;
  const refreshToken = pick<string>(s2, 'refresh_token') ?? '';
  const refreshExpiresAtSec = Number(pick<number | string>(s2, 'refresh_expires_at') ?? 0);
  const refreshExpiresAtMs = refreshExpiresAtSec > 0 ? refreshExpiresAtSec * 1000 : Date.now() + 23 * 60 * 60_000;
  logger.info({ expiresAtSec: expiresAtSec || null }, 'BO login ok');
  return { accessToken, expiresAtMs, refreshToken, refreshExpiresAtMs };
}

// Returns a valid access token, refreshing ~60s before expiry.
export async function boAccessToken(): Promise<string> {
  const now = Date.now();
  if (state && state.expiresAtMs - 60_000 > now) return state.accessToken;
  state = await login();
  return state.accessToken;
}

// Force a re-login (call once on a 401 from a data endpoint).
export async function boRelogin(): Promise<string> {
  state = await login();
  return state.accessToken;
}

// Returns a refresh token good for minting per-gamePrefix access tokens (see
// token-pool.ts), re-logging in (~once/day) when it's within 5min of its own
// expiry. Shares the same module-level login as boAccessToken/boRelogin.
export async function boRefreshToken(): Promise<string> {
  const now = Date.now();
  if (state && state.refreshExpiresAtMs - 5 * 60_000 > now && state.refreshToken) return state.refreshToken;
  state = await login();
  return state.refreshToken;
}

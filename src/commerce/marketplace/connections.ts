// marketplace_connections: OAuth state, sealed tokens, auto-refresh.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../../config/env.js';
import { db } from '../../db/pool.js';
import { open, seal, secretBoxReady } from '../../lib/secret-box.js';
import { adapterFor } from './index.js';
import { MarketplaceError, PLATFORMS, type Conn, type Platform, type ShopIdentity, type TokenSet } from './types.js';

// ── OAuth state ──────────────────────────────────────────────────────────────
// GUARD (4c): the public callback only accepts a state this server signed in
// the last 15 min for that platform — protects against a forged callback
// attaching someone else's shop to a company. False trigger: a seller taking
// >15 min on the consent page → "link expired, click Hubungkan again".
const STATE_TTL_MS = 15 * 60_000;
const stateKey = () => `marketplace-oauth:${env().ADMIN_SESSION_SECRET ?? ''}`;
export function signState(p: { companyId: number; platform: Platform; user: string }, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ c: p.companyId, p: p.platform, u: p.user.slice(0, 60), e: now + STATE_TTL_MS })).toString('base64url');
  return `${body}.${createHmac('sha256', stateKey()).update(body).digest('base64url')}`;
}
export function verifyState(state: string | undefined, platform: Platform, now = Date.now()): { companyId: number; user: string } | null {
  const [body, sig] = (state ?? '').split('.');
  if (!body || !sig) return null;
  const want = createHmac('sha256', stateKey()).update(body).digest();
  const got = Buffer.from(sig, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const o = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { c?: unknown; p?: unknown; u?: unknown; e?: unknown };
    if (o.p !== platform || typeof o.e !== 'number' || o.e < now || !Number.isInteger(o.c)) return null;
    return { companyId: o.c as number, user: String(o.u ?? '') };
  } catch { return null; }
}

export function callbackUrl(platform: Platform): string {
  const base = (env().PUBLIC_BASE_URL ?? env().LINE_PUBLIC_BASE_URL ?? '').replace(/\/+$/, '');
  return `${base}/commerce/oauth/${platform}/callback`;
}

// ── rows ─────────────────────────────────────────────────────────────────────
export interface ConnectionView {
  id: number; platform: Platform; shopId: string; shopName: string | null; status: string; statusReason: string | null;
  accessExpiresAt: string | null; refreshExpiresAt: string | null; lastSyncAt: string | null; lastResult: unknown; connectedBy: string | null; createdAt: string;
}
type Row = { id: number; company_id: number; platform: Platform; shop_id: string; shop_cipher: string | null; shop_name: string | null;
  access_token_enc: string | null; refresh_token_enc: string | null; access_expires_at: Date | null; refresh_expires_at: Date | null;
  status: string; status_reason: string | null; last_sync_at: Date | null; last_result: unknown; connected_by: string | null; created_at: Date };
const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
const view = (r: Row): ConnectionView => ({ id: r.id, platform: r.platform, shopId: r.shop_id, shopName: r.shop_name, status: r.status, statusReason: r.status_reason,
  accessExpiresAt: iso(r.access_expires_at), refreshExpiresAt: iso(r.refresh_expires_at), lastSyncAt: iso(r.last_sync_at), lastResult: r.last_result,
  connectedBy: r.connected_by, createdAt: new Date(r.created_at).toISOString() });

/** What the admin may see — never a token. */
export async function listConnections(companyId: number): Promise<ConnectionView[]> {
  return (await (await db()).query<Row>('SELECT * FROM marketplace_connections WHERE company_id = $1 ORDER BY platform, id', [companyId])).rows.map(view);
}
export async function connectionRow(id: number): Promise<Row | null> {
  return (await (await db()).query<Row>('SELECT * FROM marketplace_connections WHERE id = $1', [id])).rows[0] ?? null;
}

/** Per platform for one market: its own app credentials (L-268), capabilities, redirect URL. */
export async function platformStatus(marketId: number) {
  const { publicCreds } = await import('./credentials.js');
  return Promise.all(PLATFORMS.map(async (p) => {
    const a = adapterFor(p);
    const creds = await publicCreds(marketId, p);
    return { platform: p, configured: creds.configured && secretBoxReady(), capabilities: a.capabilities, callbackUrl: callbackUrl(p),
      fields: a.credentialFields.map((f) => ({ key: f.key, label: f.label, secret: f.secret, placeholder: f.placeholder ?? '', options: f.options ?? null, hint: f.hint ?? '' })), creds };
  }));
}

/** The app credentials of the market a company belongs to. */
export async function appCredsForCompany(companyId: number, platform: Platform) {
  const m = (await (await db()).query<{ market_id: number }>('SELECT market_id FROM companies WHERE id=$1', [companyId])).rows[0];
  if (!m) return null;
  const { getAppCreds } = await import('./credentials.js');
  return getAppCreds(m.market_id, platform);
}

export async function saveConnection(companyId: number, platform: Platform, t: TokenSet & ShopIdentity, by: string): Promise<number> {
  const r = await (await db()).query<{ id: number }>(
    `INSERT INTO marketplace_connections (company_id, platform, shop_id, shop_cipher, shop_name, access_token_enc, refresh_token_enc, access_expires_at, refresh_expires_at, status, status_reason, connected_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'active',NULL,$10)
     ON CONFLICT (company_id, platform, shop_id) DO UPDATE SET shop_cipher=EXCLUDED.shop_cipher, shop_name=COALESCE(EXCLUDED.shop_name, marketplace_connections.shop_name),
       access_token_enc=EXCLUDED.access_token_enc, refresh_token_enc=EXCLUDED.refresh_token_enc, access_expires_at=EXCLUDED.access_expires_at,
       refresh_expires_at=EXCLUDED.refresh_expires_at, status='active', status_reason=NULL, connected_by=EXCLUDED.connected_by, updated_at=now()
     RETURNING id`,
    [companyId, platform, t.shopId, t.shopCipher, t.shopName, seal(t.accessToken), seal(t.refreshToken), t.accessExpiresAt, t.refreshExpiresAt, by]);
  return r.rows[0]!.id;
}

export async function disconnect(companyId: number, id: number): Promise<boolean> {
  // Tokens are wiped; synced products stay but are switched off (they can no longer be kept current).
  const conn = await db();
  const r = await conn.query(`UPDATE marketplace_connections SET access_token_enc=NULL, refresh_token_enc=NULL, status='revoked', status_reason='Diputus dari dashboard', updated_at=now()
                               WHERE id=$1 AND company_id=$2`, [id, companyId]);
  if (r.rowCount) await conn.query('UPDATE products SET active=FALSE, updated_at=now() WHERE connection_id=$1 AND active', [id]);
  return (r.rowCount ?? 0) > 0;
}

async function setStatus(id: number, status: 'active' | 'expired' | 'error', reason: string | null): Promise<void> {
  await (await db()).query('UPDATE marketplace_connections SET status=$2, status_reason=$3, updated_at=now() WHERE id=$1', [id, status, reason?.slice(0, 300) ?? null]);
}

/**
 * Decrypted connection, refreshing the access token when < 10 min remain.
 * Refresh token expired / rejected → status 'expired' (UI: "Hubungkan ulang").
 */
export async function usableConn(id: number): Promise<Conn> {
  const r = await connectionRow(id);
  if (!r || !r.access_token_enc || !r.refresh_token_enc || r.status === 'revoked') throw new MarketplaceError('Koneksi tidak aktif — hubungkan ulang toko.', 'auth');
  const a = adapterFor(r.platform);
  const app = await appCredsForCompany(r.company_id, r.platform);
  if (!a.configured(app)) { await setStatus(id, 'error', 'Kredensial app market ini belum lengkap'); throw new MarketplaceError('Kredensial app market ini belum diisi / tidak lengkap.', 'config'); }
  let access: string;
  try { access = open(r.access_token_enc); } catch { await setStatus(id, 'expired', 'Token tidak bisa dibuka (kunci enkripsi berubah)'); throw new MarketplaceError('Token tidak bisa dibuka — hubungkan ulang toko.', 'auth'); }
  if (!r.access_expires_at || new Date(r.access_expires_at).getTime() - Date.now() < 10 * 60_000) {
    if (r.refresh_expires_at && new Date(r.refresh_expires_at).getTime() < Date.now()) {
      await setStatus(id, 'expired', 'Izin toko kedaluwarsa'); throw new MarketplaceError('Izin toko kedaluwarsa — hubungkan ulang toko.', 'auth');
    }
    try {
      const t = await a.refresh(open(r.refresh_token_enc), r.shop_id, app!);
      await (await db()).query(`UPDATE marketplace_connections SET access_token_enc=$2, refresh_token_enc=$3, access_expires_at=$4, refresh_expires_at=COALESCE($5, refresh_expires_at),
                                  status='active', status_reason=NULL, updated_at=now() WHERE id=$1`,
        [id, seal(t.accessToken), seal(t.refreshToken), t.accessExpiresAt, t.refreshExpiresAt]);
      access = t.accessToken;
    } catch (err) {
      const e = err instanceof MarketplaceError ? err : new MarketplaceError(String(err), 'network');
      if (e.kind === 'auth') { await setStatus(id, 'expired', 'Refresh token ditolak'); throw new MarketplaceError('Izin toko kedaluwarsa — hubungkan ulang toko.', 'auth'); }
      throw e; // transient: keep status, try again next time
    }
  }
  return { id: r.id, app: app!, companyId: r.company_id, platform: r.platform, shopId: r.shop_id, shopCipher: r.shop_cipher, accessToken: access };
}

export async function markError(id: number, reason: string): Promise<void> { await setStatus(id, 'error', reason); }
export async function markOk(id: number): Promise<void> {
  await (await db()).query(`UPDATE marketplace_connections SET status='active', status_reason=NULL WHERE id=$1 AND status='error'`, [id]);
}

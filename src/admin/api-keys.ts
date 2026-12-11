// API keys for the public chat API (src/api/public-v1.ts), one company each.
// GUARD (rule 4c): only a SHA-256 of the key is stored and the plaintext is
// returned once, at creation; a revoked key stops working at once (no cache).
// Protects against a leaked DB dump or a log line giving API access.
// False trigger: an owner who lost the key — revoke it and create a new one.
import { createHash, randomBytes } from 'node:crypto';
import { db } from '../db/pool.js';

export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

export interface ApiKeyRow { id: number; name: string; prefix: string; createdBy: string | null; createdAt: string; lastUsedAt: string | null; revokedAt: string | null }

export async function listApiKeys(companyId: number): Promise<ApiKeyRow[]> {
  const r = await (await db()).query<{ id: number; name: string; key_prefix: string; created_by: string | null; created_at: Date; last_used_at: Date | null; revoked_at: Date | null }>(
    'SELECT id, name, key_prefix, created_by, created_at, last_used_at, revoked_at FROM api_keys WHERE company_id = $1 ORDER BY id DESC', [companyId]);
  const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
  return r.rows.map((x) => ({ id: x.id, name: x.name, prefix: x.key_prefix, createdBy: x.created_by, createdAt: iso(x.created_at)!, lastUsedAt: iso(x.last_used_at), revokedAt: iso(x.revoked_at) }));
}

export async function createApiKey(companyId: number, name: string, by: string | null): Promise<{ ok: true; key: string; row: ApiKeyRow } | { ok: false; reason: string }> {
  const n = name.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 60) || 'API key';
  const active = (await (await db()).query<{ c: number }>('SELECT count(*)::int c FROM api_keys WHERE company_id = $1 AND revoked_at IS NULL', [companyId])).rows[0]!.c;
  if (active >= 10) return { ok: false, reason: 'A company can have at most 10 active API keys — revoke one first.' };
  const key = `aics_live_${randomBytes(24).toString('base64url')}`;
  const prefix = key.slice(0, 14);
  await (await db()).query('INSERT INTO api_keys (company_id, name, key_prefix, key_hash, created_by) VALUES ($1,$2,$3,$4,$5)', [companyId, n, prefix, hashKey(key), by]);
  const row = (await listApiKeys(companyId))[0]!;
  return { ok: true, key, row };
}

export async function revokeApiKey(companyId: number, id: number): Promise<boolean> {
  const r = await (await db()).query('UPDATE api_keys SET revoked_at = NOW() WHERE id = $1 AND company_id = $2 AND revoked_at IS NULL', [id, companyId]);
  return (r.rowCount ?? 0) > 0;
}

/** The company (name + market code) an Authorization key belongs to, or null. */
export async function resolveApiKey(key: string): Promise<{ keyId: number; company: string; companyId: number } | null> {
  if (!/^aics_live_[A-Za-z0-9_-]{20,64}$/.test(key)) return null;
  const r = await (await db()).query<{ id: number; company_id: number; name: string }>(
    `SELECT k.id, k.company_id, c.name FROM api_keys k JOIN companies c ON c.id = k.company_id
      WHERE k.key_hash = $1 AND k.revoked_at IS NULL`, [hashKey(key)]);
  const row = r.rows[0];
  if (!row) return null;
  void (await db()).query('UPDATE api_keys SET last_used_at = NOW() WHERE id = $1', [row.id]).catch(() => {});
  return { keyId: row.id, company: row.name, companyId: row.company_id };
}

// Secrets at rest (marketplace shop tokens, 2026-12-09): AES-256-GCM with
// COMMERCE_ENC_KEY (32 bytes, base64, .env only). Format "v1:<iv>:<tag>:<ct>"
// (base64url parts). open() throws on a wrong key / tampered value — callers
// treat that as "token unusable → reconnect", never as plaintext.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

function key(raw = process.env.COMMERCE_ENC_KEY): Buffer {
  const k = raw ? Buffer.from(raw, 'base64') : Buffer.alloc(0);
  if (k.length !== 32) throw new Error('COMMERCE_ENC_KEY must be 32 bytes, base64-encoded');
  return k;
}
export function secretBoxReady(): boolean {
  try { key(); return true; } catch { return false; }
}
export function seal(plain: string, rawKey?: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(rawKey), iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join(':');
}
export function open(sealed: string, rawKey?: string): string {
  const [v, iv, tag, ct] = sealed.split(':');
  if (v !== 'v1' || !iv || !tag || ct === undefined) throw new Error('not a sealed value');
  const d = createDecipheriv('aes-256-gcm', key(rawKey), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
}

// Admin session auth: HMAC-signed cookie carrying user id, name, and role.
// Login is DB-backed (see users.ts). Token stays stateless (no server session).
import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../config/env.js';
import type { Role } from './users.js';

const COOKIE = 'aics_admin';

export interface Session {
  ok: boolean;
  userId?: number;
  user?: string;
  role?: Role;
}

function sign(payload: string): string {
  const mac = createHmac('sha256', env().ADMIN_SESSION_SECRET).update(payload).digest('base64url');
  return `${Buffer.from(payload).toString('base64url')}.${mac}`;
}

// payload: userId|username|role|issuedAtMs
export function issueToken(userId: number, user: string, role: Role): string {
  return sign(`${userId}|${user}|${role}|${Date.now()}`);
}

export function verifyToken(token: string | undefined): Session {
  if (!token) return { ok: false };
  const dot = token.lastIndexOf('.');
  if (dot < 0) return { ok: false };
  let payload: string;
  try {
    payload = Buffer.from(token.slice(0, dot), 'base64url').toString('utf8');
  } catch {
    return { ok: false };
  }
  const expected = sign(payload);
  const a = Buffer.from(expected);
  const b = Buffer.from(token);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false };
  const [userId, user, role, issuedAt] = payload.split('|');
  if (!userId || !user || !role || !issuedAt) return { ok: false };
  if (Date.now() - Number(issuedAt) > 24 * 3600_000) return { ok: false };
  return { ok: true, userId: Number(userId), user, role: role as Role };
}

export const COOKIE_NAME = COOKIE;

export function parseCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

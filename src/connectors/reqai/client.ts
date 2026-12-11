// ReqAI API client (docs/req-ai-integration.md; auto-fix design in
// docs/reqai-auto-fix.md). Secrets are never logged or put in a URL.
//
// Two ways in:
//   • external API, x-reqai-secret header (REQAI_SECRET) — documented:
//     POST /api/external/tickets, GET /api/external/requests.
//   • the ReqAI web app's own API, signed in as the auto-fix account
//     (REQAI_LOGIN_EMAIL / REQAI_LOGIN_PASSWORD, owner 2026-10-30): the same
//     calls the ReqAI website makes, read from its own code 2026-10-30 —
//       POST  /api/auth/login {email, password} → {token, user}
//       GET   /api/tickets?scope=assigned        → ticket list
//       GET   /api/tickets/:id                   → {ticket}
//       PATCH /api/tickets/:id {status[, resolutionNote]}  ("In progress", "Resolved")
//       POST  /api/uploads (multipart "file")    → the file's id
//       POST  /api/tickets/:id/comments {body, mentionIds, fileIds, replyToId}
// Without the login, the ticket calls are OFF (never guessed).
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';

export interface ReqAiTicket {
  id: string;
  code?: string | null;
  number?: number | null;
  requestId?: string | null;
  projectTitle?: string | null;
  assigneeId?: string | null;
  assigneeIds?: string[] | null;
  type?: string | null;
  priority?: string | null;
  title: string;
  description: string;
  status: string;
  createdAt?: string | null;
  updatedAt?: string | null;
}
export interface ReqAiImage { data: string; name: string; mime?: string }
export type ReqAiResult<T> = { ok: true; data: T } | { ok: false; status: number; error: string };
export type ReqAiCapability = 'live' | 'off';

const api = (path: string): string => `${env().REQAI_BASE_URL.replace(/\/$/, '')}/api${path}`;
// Never under test: .env's real login must not reach ReqAI from a test run.
const signedIn = (): boolean => { const e = env(); return e.NODE_ENV !== 'test' && !!(e.REQAI_LOGIN_EMAIL && e.REQAI_LOGIN_PASSWORD); };

export function reqAiCapabilities(): Record<'createTicket' | 'listPrograms' | 'listTickets' | 'setStatus' | 'addComment', ReqAiCapability> {
  const secret = !!env().REQAI_SECRET;
  const login = signedIn();
  return {
    createTicket: secret ? 'live' : 'off',
    listPrograms: secret ? 'live' : 'off',
    listTickets: login ? 'live' : 'off',
    setStatus: login ? 'live' : 'off',
    addComment: login ? 'live' : 'off',
  };
}

const off = (what: string): { ok: false; status: number; error: string } => ({ ok: false, status: 0, error: `${what}: not available (no ReqAI login configured)` });

// The token is reused across processes (each CLI run used to log in again
// and ReqAI answered 429 "Too many attempts" after ~20 logins, 2026-10-30):
// kept in a file only its owner can read, dropped when ReqAI rejects it.
const TOKEN_FILE = process.env.REQAI_TOKEN_CACHE || join(homedir(), '.cache', 'aics-reqai-token');
let token: string | null = null;
function cachedToken(): string | null {
  try { return readFileSync(TOKEN_FILE, 'utf8').trim() || null; } catch { return null; }
}
function saveToken(t: string | null): void {
  try {
    if (!t) { rmSync(TOKEN_FILE, { force: true }); return; }
    mkdirSync(dirname(TOKEN_FILE), { recursive: true, mode: 0o700 });
    writeFileSync(TOKEN_FILE, t, { mode: 0o600 });
  } catch { /* cache is best-effort */ }
}
async function login(): Promise<string | null> {
  const e = env();
  try {
    const res = await fetch(api('/auth/login'), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: e.REQAI_LOGIN_EMAIL, password: e.REQAI_LOGIN_PASSWORD }),
      signal: AbortSignal.timeout(20_000),
    });
    const j = await res.json().catch(() => ({})) as { token?: string; error?: string };
    if (!res.ok || !j.token) { logger.warn({ status: res.status, error: j.error }, 'ReqAI login failed'); return null; }
    return j.token;
  } catch (err) {
    logger.warn({ err: String(err).slice(0, 200) }, 'ReqAI login error');
    return null;
  }
}

/** A signed-in call; logs in (again) on the first call and after a 401. */
async function session<T>(method: string, path: string, body?: unknown, form?: FormData): Promise<ReqAiResult<T>> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!token) token = cachedToken();
    if (!token) { token = await login(); saveToken(token); }
    if (!token) return { ok: false, status: 401, error: 'ReqAI login failed' };
    try {
      const res = await fetch(api(path), {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
        body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
        signal: AbortSignal.timeout(60_000),
      });
      if (res.status === 401 && attempt === 0) { token = null; saveToken(null); continue; }
      const j = await res.json().catch(() => ({})) as Record<string, unknown>;
      if (!res.ok) return { ok: false, status: res.status, error: String(j.error ?? `HTTP ${res.status}`) };
      return { ok: true, data: j as T };
    } catch (err) {
      logger.warn({ method, path: path.split('?')[0], err: String(err).slice(0, 200) }, 'ReqAI call failed');
      return { ok: false, status: 0, error: String(err).slice(0, 200) };
    }
  }
  return { ok: false, status: 401, error: 'ReqAI login rejected' };
}

/** External API with the secret (documented endpoints only). */
async function external<T>(method: string, path: string, body?: unknown): Promise<ReqAiResult<T>> {
  try {
    const res = await fetch(api(path), {
      method,
      headers: { 'x-reqai-secret': env().REQAI_SECRET ?? '', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    const j = await res.json().catch(() => ({})) as Record<string, unknown>;
    if (!res.ok) return { ok: false, status: res.status, error: String(j.error ?? `HTTP ${res.status}`) };
    return { ok: true, data: j as T };
  } catch (err) {
    return { ok: false, status: 0, error: String(err).slice(0, 200) };
  }
}

/** Create a ticket — documented external endpoint POST /api/external/tickets
 *  (docs/req-ai-integration.md). `externalId` is ReqAI's dedup key: the same id
 *  again returns the existing ticket (duplicate: true), never a second one.
 *  'off' (status 0) without the secret or a reporter account. */
export interface ReqAiCreated { id: string; code: string | null; url: string | null; duplicate: boolean }
export async function createExternalTicket(t: { title: string; description: string; externalId: string; type?: 'bug' | 'improvement'; priority?: 'low' | 'medium' | 'high' | 'urgent' }): Promise<ReqAiResult<ReqAiCreated>> {
  const e = env();
  const reporterEmail = e.REQAI_REPORTER_EMAIL || e.REQAI_LOGIN_EMAIL;
  if (!e.REQAI_SECRET || !reporterEmail) return { ok: false, status: 0, error: 'createTicket: not available (no ReqAI secret / reporter configured)' };
  const r = await external<{ ticket?: { id?: string; code?: string; url?: string }; duplicate?: boolean }>('POST', '/external/tickets', {
    requestId: e.REQAI_REQUEST_ID, reporterEmail, title: t.title.slice(0, 200), description: t.description.slice(0, 5000),
    type: t.type ?? 'improvement', priority: t.priority ?? 'medium', externalId: t.externalId.slice(0, 200),
  });
  if (!r.ok) return r;
  const tk = r.data.ticket;
  if (!tk?.id) return { ok: false, status: 502, error: 'ReqAI returned no ticket id' };
  return { ok: true, data: { id: tk.id, code: tk.code ?? null, url: tk.url ?? null, duplicate: !!r.data.duplicate } };
}

/** The programs (requests) — documented external endpoint. */
export async function listPrograms(): Promise<ReqAiResult<Array<{ id: string; title: string; status: string }>>> {
  if (reqAiCapabilities().listPrograms === 'off') return { ok: false, status: 0, error: 'listPrograms: no REQAI_SECRET' };
  const r = await external<{ requests?: Array<{ id: string; title: string; status: string }> }>('GET', '/external/requests');
  return r.ok ? { ok: true, data: r.data.requests ?? [] } : r;
}

/** Tickets assigned to the signed-in account. */
export async function listTickets(): Promise<ReqAiResult<ReqAiTicket[]>> {
  if (reqAiCapabilities().listTickets === 'off') return off('listTickets');
  const r = await session<ReqAiTicket[] | { tickets?: ReqAiTicket[] }>('GET', '/tickets?scope=assigned');
  if (!r.ok) return r;
  return { ok: true, data: Array.isArray(r.data) ? r.data : r.data.tickets ?? [] };
}

export async function getTicket(id: string): Promise<ReqAiResult<ReqAiTicket>> {
  if (reqAiCapabilities().listTickets === 'off') return off('getTicket');
  const r = await session<{ ticket?: ReqAiTicket }>('GET', `/tickets/${encodeURIComponent(id)}`);
  if (!r.ok) return r;
  return r.data.ticket ? { ok: true, data: r.data.ticket } : { ok: false, status: 404, error: 'no ticket in the response' };
}

/** "In progress" when work starts; "Resolved" with the resolution note at the end. */
export async function setTicketStatus(id: string, status: 'In progress' | 'Resolved', resolutionNote?: string): Promise<ReqAiResult<unknown>> {
  if (reqAiCapabilities().setStatus === 'off') return off('setStatus');
  return session('PATCH', `/tickets/${encodeURIComponent(id)}`, resolutionNote !== undefined ? { status, resolutionNote } : { status });
}

/** Upload one image; returns its file id. */
async function uploadImage(img: ReqAiImage): Promise<ReqAiResult<string>> {
  const form = new FormData();
  const mime = img.mime ?? (/\.jpe?g$/i.test(img.name) ? 'image/jpeg' : /\.webp$/i.test(img.name) ? 'image/webp' : 'image/png');
  form.append('file', new Blob([Buffer.from(img.data, 'base64')], { type: mime }), img.name);
  const r = await session<{ id?: string; file?: { id?: string } }>('POST', '/uploads', undefined, form);
  if (!r.ok) return r;
  const fid = r.data.id ?? r.data.file?.id;
  return fid ? { ok: true, data: fid } : { ok: false, status: 0, error: 'upload returned no file id' };
}

/** Comment with screenshots (uploaded first, then attached by id). */
export async function addTicketComment(id: string, text: string, images: ReqAiImage[] = []): Promise<ReqAiResult<unknown>> {
  if (reqAiCapabilities().addComment === 'off') return off('addComment');
  const fileIds: string[] = [];
  for (const img of images.slice(0, 8)) {
    const u = await uploadImage(img);
    if (!u.ok) return { ok: false, status: u.status, error: `upload ${img.name}: ${u.error}` };
    fileIds.push(u.data);
  }
  return session('POST', `/tickets/${encodeURIComponent(id)}/comments`, { body: text, mentionIds: [], fileIds, replyToId: null });
}

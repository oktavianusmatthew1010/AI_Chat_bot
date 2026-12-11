// Ticketing system client — tickets.96ghq.com REST API (docs: /api-docs,
// read 2026-10-06). Bearer key from .env (TICKETING_API_KEY); never logged.
//   POST /api/v1/tickets            { fields: { <label or key>: value } } → 201 { ok, id, ref }
//   GET  /api/v1/tickets?q=…&c=…    list (used to reuse an existing ticket)
// A SELECT value it doesn't know refuses the WHOLE request (400, nothing
// created). 120 requests/min per key. Mock (no network) in tests / when
// TICKETING_MOCK=true or the key is missing — never a real ticket from a test.
import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { db } from '../../db/pool.js';

export type TicketFields = Record<string, string | number | null | undefined>;
export type TicketResult = { ok: true; ref: string; reused?: boolean } | { ok: false; status: number; error: string };

const TIMEOUT_MS = 10_000;
let mockSeq = 0;

export function ticketingConfigured(): boolean {
  const e = env();
  return !!(e.TICKETING_BASE_URL && e.TICKETING_API_KEY);
}
function useMock(): boolean {
  const e = env();
  return e.NODE_ENV === 'test' || e.TICKETING_MOCK || !ticketingConfigured();
}
/** Staging (TICKETING_MOCK=true): mock tickets are shown on the Ticket Number
 *  page and the chat panel, badged TEST (owner 2026-10-13). Everywhere else
 *  TKMOCK rows stay hidden. */
export const showMockTickets = (): boolean => { const e = env(); return e.NODE_ENV !== 'test' && !!e.TICKETING_MOCK; };
export const isMockTicketRef = (ref: string): boolean => ref.startsWith('TKMOCK');
/** Mock ticket number: TKMOCK0001… in tests; outside tests unique across
 *  restarts (TKMOCK + Manila MMDDHHmmss + 2-digit counter). */
function mockRef(): string {
  const n = ++mockSeq;
  if (env().NODE_ENV === 'test') return `TKMOCK${String(n).padStart(4, '0')}`;
  const t = new Date(Date.now() + 8 * 3_600_000).toISOString();
  return `TKMOCK${t.slice(5, 7)}${t.slice(8, 10)}${t.slice(11, 13)}${t.slice(14, 16)}${t.slice(17, 19)}${String(n % 100).padStart(2, '0')}`;
}
function apiBase(): string {
  // TICKETING_BASE_URL may be the site root or already end in /api/v1.
  const b = (env().TICKETING_BASE_URL ?? '').replace(/\/+$/, '');
  return /\/api\/v1$/.test(b) ? b : `${b}/api/v1`;
}
async function call(path: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(`${apiBase()}${path}`, {
      ...init, signal: ctl.signal,
      headers: Object.fromEntries(Object.entries({ Authorization: `Bearer ${env().TICKETING_API_KEY}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) as Record<string, string> }).filter(([, v]) => v !== undefined)),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  } finally { clearTimeout(t); }
}

/** A file for the ticket's Attachment field (PNG/JPG/WEBP/PDF, under 1 MB each). */
export interface TicketFile { bytes: Buffer; mime: string; name: string }
/** Test seam: the files the last mock createTicket received. */
export let _lastMockFiles: TicketFile[] = [];
/** Test seam: the fields the last mock createTicket received. */
export let _lastMockFields: Record<string, unknown> = {};
export function _resetMockCapture(): void { _lastMockFields = {}; _lastMockFiles = []; }
export async function createTicket(fields: TicketFields, files: TicketFile[] = []): Promise<TicketResult> {
  const clean = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  // Status: the ticketing system used to default it to IN_PROGRESS
  // (docs/ticketing-integration.md §3); since 2026-10-21 it refuses a ticket
  // without one ("Status is required" — 87 tickets in 5 days, every one a
  // teammate handoff; #80874). Sent explicitly, same value as the old default.
  if (!Object.keys(clean).some((k) => k.toLowerCase() === 'status')) clean.Status = 'IN_PROGRESS';
  if (useMock()) { _lastMockFiles = files; _lastMockFields = clean; return { ok: true, ref: mockRef() }; }
  try {
    // With files: multipart — the ticket object as a text part "ticket", one
    // part per file named after the attachment field (API docs "Attachments";
    // one request, all or nothing). No Content-Type header: fetch sets the
    // multipart boundary itself.
    let init: RequestInit;
    if (files.length) {
      const form = new FormData();
      form.append('ticket', JSON.stringify({ fields: clean }));
      for (const f of files) form.append('Attachment', new Blob([new Uint8Array(f.bytes)], { type: f.mime }), f.name);
      init = { method: 'POST', body: form, headers: { 'Content-Type': undefined as unknown as string } };
    } else {
      init = { method: 'POST', body: JSON.stringify({ fields: clean }) };
    }
    const { status, body } = await call('/tickets', init);
    if (status === 201 && body?.ok && body.ref) return { ok: true, ref: String(body.ref) };
    const error = String(body?.error ?? body?.problems ?? `HTTP ${status}`).slice(0, 300);
    logger.warn({ status, error }, 'ticketing: create refused');
    return { ok: false, status, error };
  } catch (err) {
    logger.warn({ err: String(err) }, 'ticketing: create failed');
    return { ok: false, status: 0, error: String(err).slice(0, 200) };
  }
}

/** An existing ticket of this query type that mentions `text` (e.g. the withdrawal's orderRef). */
export async function findTicket(text: string, queryType: string): Promise<string | null> {
  if (useMock() || !text) return null;
  try {
    const q = new URLSearchParams({ q: text, c: `f:query_type|is|${queryType}`, pageSize: '100' });
    const { status, body } = await call(`/tickets?${q}`);
    if (status !== 200 || !body?.ok) return null;
    const hit = (body.tickets ?? []).find((t: any) => String(t?.fields?.transaction_id ?? '') === text) ?? null;
    return hit?.ref ? String(hit.ref) : null;
  } catch { return null; }
}

// ── Read one ticket (Ticket Number page, 2026-10-07) ─────────────────────────
// GET /api/v1/tickets/<ref> → status, department, assignees, comments.
// Cached 60 s per ref so the admin page stays far under 120 req/min.
export interface TicketLive {
  ref: string; status: string | null; department: string | null; departmentName: string | null;
  assignees: string[]; updatedAt: string | null; commentCount: number;
  lastComment: { author: string; body: string; at: string } | null;
  /** Every live comment and reply, oldest first (bodies cut to 500 chars). */
  comments: Array<{ author: string; body: string; at: string }>;
  /** The "Deposit Completed" field (key deposit_completed, owner 2026-10-17) as
   *  the API returns it, or null when empty / not visible to the key. */
  depositCompleted: string | null;
}
const liveCache = new Map<string, { at: number; data: TicketLive | null }>();
export const ticketWebUrl = (ref: string): string => `${(env().TICKETING_BASE_URL ?? 'https://tickets.96ghq.com').replace(/\/api\/v1\/?$/, '').replace(/\/+$/, '')}/tickets?ref=${encodeURIComponent(ref)}`;
/** Test seam: set a mock ticket's status (null clears) — getTicketLive returns it. */
const mockStatuses = new Map<string, string>();
export function _mockTicketStatus(ref: string, status: string | null): void {
  if (status) mockStatuses.set(ref, status); else mockStatuses.delete(ref);
}
const mockComments = new Map<string, TicketLive['comments']>();
const mockDepositCompleted = new Map<string, string>();
/** Test seam: a mock ticket's Deposit Completed value (null clears). */
export function _mockTicketDepositCompleted(ref: string, value: string | null): void {
  if (value) mockDepositCompleted.set(ref, value); else mockDepositCompleted.delete(ref);
}
/** Test seam: the comments a mock ticket returns (null clears). */
export function _mockTicketComments(ref: string, comments: TicketLive['comments'] | null): void {
  if (comments) mockComments.set(ref, comments); else mockComments.delete(ref);
}
export async function getTicketLive(ref: string): Promise<TicketLive | null> {
  if (useMock()) {
    let s = mockStatuses.get(ref) ?? null;
    // Staging: a TEST ticket's status is the one set on the Ticket Number page (Open until then).
    if (!s && showMockTickets() && isMockTicketRef(ref)) {
      s = (await (await db()).query<{ s: string | null }>('SELECT test_status s FROM wd_tickets WHERE ticket_ref = $1 ORDER BY created_at DESC LIMIT 1', [ref]).catch(() => ({ rows: [] as Array<{ s: string | null }> }))).rows[0]?.s ?? 'OPEN';
    }
    const cm = mockComments.get(ref) ?? [];
    return s ? { ref, status: s, department: null, departmentName: null, assignees: [], updatedAt: null, commentCount: cm.length, lastComment: cm.at(-1) ?? null, comments: cm, depositCompleted: mockDepositCompleted.get(ref) ?? null } : null;
  }
  if (!/^TK\w+$/.test(ref)) return null;
  const hit = liveCache.get(ref);
  if (hit && Date.now() - hit.at < 60_000) return hit.data;
  let data: TicketLive | null = null;
  try {
    const { status, body } = await call(`/tickets/${encodeURIComponent(ref)}`);
    const t = status === 200 && body?.ok ? body.ticket : null;
    if (t) {
      const all: any[] = (t.comments ?? []).flatMap((c: any) => [c, ...(c.replies ?? [])]).filter((c: any) => !c.deleted && c.body);
      const last = all.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
      data = {
        ref, status: t.fields?.status ?? null, department: t.currentDepartment?.code ?? null, departmentName: t.currentDepartment?.name ?? null,
        assignees: (t.assignees ?? []).map((a: any) => a?.name).filter(Boolean), updatedAt: t.updatedAt ?? null, commentCount: Number(t.commentCount ?? all.length) || 0,
        lastComment: last ? { author: last.author?.name ?? '', body: String(last.body).slice(0, 300), at: last.createdAt } : null,
        comments: [...all].reverse().map((c: any) => ({ author: c.author?.name ?? '', body: String(c.body).slice(0, 500), at: c.createdAt })),
        depositCompleted: t.fields?.deposit_completed != null && t.fields.deposit_completed !== '' ? String(t.fields.deposit_completed) : null,
      };
    }
  } catch { data = null; }
  liveCache.set(ref, { at: Date.now(), data });
  return data;
}

// ── Missing WD: Payment's receipt on the ticket (2026-10-07) ─────────────────
// Payment answers a missing_wd ticket with a comment carrying the receipt as
// an image attachment ({ path, originalName, mimeType, sizeBytes }), seen on
// the real PH tickets. Downloaded from GET /api/attachments/<path> (site root,
// not /api/v1) with the same Bearer key. Not cached: the hold sweep reads it.
export interface TicketReceipt { path: string; mime: string; author: string; at: string; body: string }
export interface TicketReceiptRead { status: string | null; receipt: TicketReceipt | null }
const mockReceipts = new Map<string, { receipt: TicketReceipt; bytes: Buffer }>();
/** Test seam: Payment "attaches" a receipt to a mock ticket. */
export function _mockTicketReceipt(ref: string, bytes: Buffer | null, mime = 'image/webp'): void {
  if (!bytes) { mockReceipts.delete(ref); return; }
  mockReceipts.set(ref, { receipt: { path: `mock/${ref}.webp`, mime, author: 'Mock-PYM', at: new Date().toISOString(), body: 'here is the receipt' }, bytes });
}
export async function getTicketReceipt(ref: string): Promise<TicketReceiptRead | null> {
  if (useMock()) return { status: null, receipt: mockReceipts.get(ref)?.receipt ?? null };
  if (!/^TK\w+$/.test(ref)) return null;
  try {
    const { status, body } = await call(`/tickets/${encodeURIComponent(ref)}`);
    const t = status === 200 && body?.ok ? body.ticket : null;
    if (!t) return null;
    const all: any[] = (t.comments ?? []).flatMap((c: any) => [c, ...(c.replies ?? [])]).filter((c: any) => !c.deleted);
    all.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    for (const c of all) {
      const img = (c.attachments ?? []).find((a: any) => /^image\//i.test(String(a?.mimeType ?? '')) && a?.path);
      if (img) return { status: t.fields?.status ?? null, receipt: { path: String(img.path), mime: String(img.mimeType), author: c.author?.name ?? '', at: c.createdAt, body: String(c.body ?? '').slice(0, 300) } };
    }
    return { status: t.fields?.status ?? null, receipt: null };
  } catch { return null; }
}
export async function downloadTicketAttachment(path: string): Promise<{ bytes: Buffer; mime: string } | null> {
  if (useMock()) {
    const hit = [...mockReceipts.values()].find((r) => r.receipt.path === path);
    return hit ? { bytes: hit.bytes, mime: hit.receipt.mime } : null;
  }
  if (!/^[\w./-]+$/.test(path) || path.includes('..')) return null;
  const root = (env().TICKETING_BASE_URL ?? '').replace(/\/+$/, '').replace(/\/api\/v1$/, '');
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(`${root}/api/attachments/${path}`, { signal: ctl.signal, headers: { Authorization: `Bearer ${env().TICKETING_API_KEY}` } });
    if (r.status !== 200) return null;
    const bytes = Buffer.from(await r.arrayBuffer());
    if (!bytes.length || bytes.length > 10 * 1024 * 1024) return null;
    return { bytes, mime: (r.headers.get('content-type') ?? 'image/webp').split(';')[0]!.trim() };
  } catch { return null; } finally { clearTimeout(t); }
}

// ── Ticket detail + comments from the AICS admin (owner request 2026-10-07) ──
// "Show the detail and update without opening the ticketing app". The API
// has NO update endpoint (docs: "only list, read one, create, and comment" —
// status, fields, department and assignees are dashboard-only), so updating
// here = commenting / replying, with files. Comments post as the key's owner,
// so the admin route prefixes the AICS user's name.
export interface TicketComment { id: number; author: string; body: string | null; createdAt: string; deleted: boolean; attachments: Array<{ path: string; name: string; mime: string; size: number }>; replies: TicketComment[] }
export interface TicketFull {
  ref: string; createdAt: string | null; updatedAt: string | null; createdBy: string | null;
  department: string | null; departmentName: string | null; market: string | null; assignees: string[];
  fields: Array<{ key: string; label: string; type: string; value: unknown }>;
  comments: TicketComment[];
}
let fieldDefs: { at: number; defs: Array<{ key: string; label: string; type: string }> } | null = null;
async function ticketFieldDefs(): Promise<Array<{ key: string; label: string; type: string }>> {
  if (fieldDefs && Date.now() - fieldDefs.at < 10 * 60_000) return fieldDefs.defs;
  const { status, body } = await call('/tickets?pageSize=1');
  const defs = status === 200 && Array.isArray(body?.fields) ? body.fields.filter((f: any) => f.isActive !== false).map((f: any) => ({ key: String(f.key), label: String(f.label), type: String(f.type) })) : [];
  if (defs.length) fieldDefs = { at: Date.now(), defs };
  return defs;
}
const toComment = (c: any): TicketComment => ({
  id: Number(c.id), author: c.author?.name ?? '', body: c.body ?? null, createdAt: c.createdAt, deleted: !!c.deleted,
  attachments: (c.attachments ?? []).map((a: any) => ({ path: String(a.path), name: String(a.originalName ?? a.name ?? 'file'), mime: String(a.mimeType ?? a.mime ?? ''), size: Number(a.sizeBytes ?? a.size ?? 0) })),
  replies: (c.replies ?? []).map(toComment),
});
export async function getTicketFull(ref: string): Promise<TicketFull | null> {
  if (useMock() || !/^TK\w+$/.test(ref)) return null;
  try {
    const [{ status, body }, defs] = await Promise.all([call(`/tickets/${encodeURIComponent(ref)}`), ticketFieldDefs().catch(() => [])]);
    const t = status === 200 && body?.ok ? body.ticket : null;
    if (!t) return null;
    const vals: Record<string, unknown> = t.fields ?? {};
    const known = new Set(defs.map((d) => d.key));
    const fields = [
      ...defs.map((d) => ({ ...d, value: vals[d.key] ?? null })),
      ...Object.keys(vals).filter((k) => !known.has(k)).map((k) => ({ key: k, label: k, type: 'TEXT', value: vals[k] })),
    ].map((f) => f.type === 'ATTACHMENT' && Array.isArray(f.value)
      ? { ...f, value: (f.value as any[]).map((a) => ({ path: String(a.path), name: String(a.name ?? a.originalName ?? 'file'), mime: String(a.mime ?? a.mimeType ?? ''), size: Number(a.size ?? a.sizeBytes ?? 0) })) }
      : f);
    liveCache.delete(ref);
    return {
      ref, createdAt: t.createdAt ?? null, updatedAt: t.updatedAt ?? null, createdBy: t.raisedBy?.name ?? null,
      department: t.currentDepartment?.code ?? null, departmentName: t.currentDepartment?.name ?? null, market: t.market?.label ?? t.market?.code ?? null,
      assignees: (t.assignees ?? []).map((a: any) => a?.name).filter(Boolean),
      fields, comments: (t.comments ?? []).map(toComment),
    };
  } catch { return null; }
}
/** Every attachment path on the ticket (fields + comments) — the only paths the admin proxy serves. */
export function ticketAttachmentPaths(t: TicketFull): Set<string> {
  const out = new Set<string>();
  for (const f of t.fields) if (f.type === 'ATTACHMENT' && Array.isArray(f.value)) for (const a of f.value as Array<{ path: string }>) out.add(a.path);
  const walk = (cs: TicketComment[]) => { for (const c of cs) { c.attachments.forEach((a) => out.add(a.path)); walk(c.replies); } };
  walk(t.comments);
  return out;
}
export async function addTicketComment(ref: string, body: string, parentId: number | null, files: TicketFile[] = []): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (useMock()) return { ok: true };
  if (!/^TK\w+$/.test(ref)) return { ok: false, status: 400, error: 'bad ticket number' };
  const comment = { body, ...(parentId ? { parentId } : {}) };
  try {
    let init: RequestInit;
    if (files.length) {
      const form = new FormData();
      form.append('comment', JSON.stringify(comment));
      for (const f of files) form.append('file', new Blob([new Uint8Array(f.bytes)], { type: f.mime }), f.name);
      init = { method: 'POST', body: form, headers: { 'Content-Type': undefined as unknown as string } };
    } else init = { method: 'POST', body: JSON.stringify(comment) };
    const { status, body: res } = await call(`/tickets/${encodeURIComponent(ref)}/comments`, init);
    liveCache.delete(ref);
    if (status === 201 && res?.ok) return { ok: true };
    return { ok: false, status, error: String(res?.error ?? `HTTP ${status}`).slice(0, 300) };
  } catch (err) { return { ok: false, status: 0, error: String(err).slice(0, 200) }; }
}

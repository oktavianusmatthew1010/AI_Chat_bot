// Local support tickets (owner 2026-12-06): an agent raises a ticket from a
// chat to a Team group; the group's agents pick it up (assignee) and move it
// Open → In progress → Resolved → Closed. Stored only in this DB
// (migration 123) — no external ticketing API.
//
// Who sees / changes what (on top of the RBAC menu `supportTickets`):
//   • owner / manager / viewer: every ticket of the market (viewer read-only);
//   • agent: tickets they raised, tickets of a group they belong to
//     (team_agent_groups via team_agents.admin_user_id), tickets assigned to
//     them. Only group members / the assignee may change a ticket — the agent
//     who raised it but is not in the group can only read it.
//
// 2026-12-07 (migration 124): internal comments, due time per priority (SLA,
// config key `support_ticket_sla_hours`), the customer told the ticket number
// on create and told again when it is Resolved (notify_customer), tickets
// raised without a chat from the Ticket Support page.
import { db } from '../db/pool.js';
import { getConfig } from '../config/store.js';
import { logger } from '../lib/logger.js';
import type { Role } from './users.js';

export const STATUSES = ['open', 'in_progress', 'resolved', 'closed'] as const;
export const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type Status = (typeof STATUSES)[number];
export type Priority = (typeof PRIORITIES)[number];
/** Offered in the form; any other category the market used before is offered too. */
export const DEFAULT_CATEGORIES = ['Akun', 'Deposit / Pembayaran', 'Penarikan', 'Order / Pengiriman', 'Teknis / Bug', 'Komplain', 'Lainnya'];
export const MAX_FILES = 4;
/** Hours to resolve, per priority (owner 2026-12-07: 2 / 4 / 8 / 24). Settings › Ticket Support overrides. */
export const DEFAULT_SLA_HOURS: Record<Priority, number> = { urgent: 2, high: 4, normal: 8, low: 24 };
export const SLA_CONFIG_KEY = 'support_ticket_sla_hours';
export async function slaHours(market: string): Promise<Record<Priority, number>> {
  const o = await getConfig<Partial<Record<string, unknown>>>(market, SLA_CONFIG_KEY).catch(() => null);
  const out = { ...DEFAULT_SLA_HOURS };
  for (const p of PRIORITIES) { const n = Number(o?.[p]); if (Number.isFinite(n) && n > 0 && n <= 24 * 90) out[p] = n; }
  return out;
}
/** A posted SLA object, cleaned (unknown keys dropped), or an error. */
export function sanitizeSla(v: unknown): Record<Priority, number> | string {
  if (!v || typeof v !== 'object') return 'SLA tidak valid.';
  const out = { ...DEFAULT_SLA_HOURS };
  for (const p of PRIORITIES) {
    const n = Number((v as Record<string, unknown>)[p]);
    if (!Number.isFinite(n) || n <= 0 || n > 24 * 90) return `SLA ${p}: isi jam antara 0 dan ${24 * 90}.`;
    out[p] = Math.round(n * 100) / 100;
  }
  return out;
}

export interface Viewer { role: Role; userId: number | null; user: string }
export interface TicketFile { bytes: Buffer; mime: string; name: string }

export interface SupportTicketRow {
  id: number; ref: string; conversationId: number | null; title: string; category: string; priority: Priority;
  description: string; customer: string | null; groupId: number | null; groupName: string | null;
  assigneeId: number | null; assigneeName: string | null; status: Status; createdBy: string;
  createdAt: string; updatedAt: string; resolvedAt: string | null; fileCount: number;
  dueAt: string | null; overdue: boolean; notifyCustomer: boolean; commentCount: number;
}

const marketId = async (market: string): Promise<number | null> =>
  (await (await db()).query<{ id: number }>('SELECT id FROM markets WHERE code = $1', [market.toUpperCase()])).rows[0]?.id ?? null;

/** The team_agents row of a dashboard user in this market, and its groups. */
async function membership(mid: number, userId: number | null): Promise<{ agentIds: number[]; groupIds: number[] }> {
  if (!userId) return { agentIds: [], groupIds: [] };
  const { rows } = await (await db()).query<{ id: number; group_id: number | null }>(
    `SELECT a.id, g.group_id FROM team_agents a LEFT JOIN team_agent_groups g ON g.agent_id = a.id
      WHERE a.market_id = $1 AND a.admin_user_id = $2`, [mid, userId],
  );
  return { agentIds: [...new Set(rows.map((r) => r.id))], groupIds: [...new Set(rows.map((r) => r.group_id).filter((g): g is number => g != null))] };
}

const SELECT = `
  SELECT t.id, t.ref, t.conversation_id, t.title, t.category, t.priority, t.description, t.customer, t.group_id, g.name group_name,
         t.assignee_agent_id, a.name assignee_name, t.status, t.created_by, t.created_by_user_id, t.created_at, t.updated_at, t.resolved_at,
         t.due_at, t.notify_customer, t.notified_resolved_at,
         (t.status IN ('open','in_progress') AND t.due_at IS NOT NULL AND t.due_at < NOW()) overdue,
         (SELECT COUNT(*)::int FROM support_ticket_files f WHERE f.ticket_id = t.id AND f.comment_id IS NULL) file_count,
         (SELECT COUNT(*)::int FROM support_ticket_comments k WHERE k.ticket_id = t.id) comment_count
    FROM support_tickets t LEFT JOIN team_groups g ON g.id = t.group_id LEFT JOIN team_agents a ON a.id = t.assignee_agent_id`;
type Raw = {
  id: number; ref: string; conversation_id: number | null; title: string; category: string; priority: Priority; description: string; customer: string | null;
  group_id: number | null; group_name: string | null; assignee_agent_id: number | null; assignee_name: string | null; status: Status;
  created_by: string; created_by_user_id: number | null; created_at: Date; updated_at: Date; resolved_at: Date | null; file_count: number;
  due_at: Date | null; notify_customer: boolean; notified_resolved_at: Date | null; overdue: boolean; comment_count: number;
};
const iso = (d: Date | string | null) => (d == null ? null : new Date(d).toISOString());
const toRow = (r: Raw): SupportTicketRow => ({
  id: r.id, ref: r.ref, conversationId: r.conversation_id, title: r.title, category: r.category, priority: r.priority, description: r.description,
  customer: r.customer, groupId: r.group_id, groupName: r.group_name, assigneeId: r.assignee_agent_id, assigneeName: r.assignee_name,
  status: r.status, createdBy: r.created_by, createdAt: iso(r.created_at)!, updatedAt: iso(r.updated_at)!, resolvedAt: iso(r.resolved_at), fileCount: Number(r.file_count),
  dueAt: iso(r.due_at), overdue: !!r.overdue, notifyCustomer: !!r.notify_customer, commentCount: Number(r.comment_count),
});

type Scope = { all: true } | { all: false; userId: number | null; agentIds: number[]; groupIds: number[] };
async function scopeFor(mid: number, v: Viewer): Promise<Scope> {
  if (v.role !== 'agent') return { all: true };
  return { all: false, userId: v.userId, ...(await membership(mid, v.userId)) };
}
function canSee(t: Raw, s: Scope): boolean {
  if (s.all) return true;
  return (s.userId != null && t.created_by_user_id === s.userId)
    || (t.group_id != null && s.groupIds.includes(t.group_id))
    || (t.assignee_agent_id != null && s.agentIds.includes(t.assignee_agent_id));
}
function canChange(t: Raw, v: Viewer, s: Scope): boolean {
  if (v.role === 'viewer') return false;
  if (v.role === 'owner' || v.role === 'manager') return true;
  if (s.all) return false;
  return (t.group_id != null && s.groupIds.includes(t.group_id)) || (t.assignee_agent_id != null && s.agentIds.includes(t.assignee_agent_id));
}

// ── form data ────────────────────────────────────────────────────────────────
export interface SupportTicketMeta {
  groups: Array<{ id: number; name: string }>;
  agents: Array<{ id: number; name: string; groupIds: number[] }>;
  categories: string[]; priorities: readonly Priority[]; statuses: readonly Status[];
}
export async function supportTicketMeta(market: string): Promise<SupportTicketMeta | null> {
  const mid = await marketId(market); if (mid == null) return null;
  const conn = await db();
  const groups = (await conn.query<{ id: number; name: string }>('SELECT id, name FROM team_groups WHERE market_id = $1 ORDER BY name', [mid])).rows;
  const agents = (await conn.query<{ id: number; name: string; group_ids: number[] | null }>(
    `SELECT a.id, a.name, ARRAY_REMOVE(ARRAY_AGG(g.group_id ORDER BY g.group_id), NULL) group_ids
       FROM team_agents a LEFT JOIN team_agent_groups g ON g.agent_id = a.id WHERE a.market_id = $1 GROUP BY a.id, a.name ORDER BY a.name`, [mid],
  )).rows.map((a) => ({ id: a.id, name: a.name, groupIds: (a.group_ids ?? []).map(Number) }));
  const used = (await conn.query<{ category: string }>('SELECT DISTINCT category FROM support_tickets WHERE market_id = $1 ORDER BY category LIMIT 50', [mid])).rows.map((r) => r.category);
  const categories = [...DEFAULT_CATEGORIES, ...used.filter((c) => !DEFAULT_CATEGORIES.includes(c))];
  return { groups: groups.map((g) => ({ id: g.id, name: g.name })), agents, categories, priorities: PRIORITIES, statuses: STATUSES };
}

/** What the create form starts with for a chat (customer username). */
export async function supportTicketPrefill(market: string, convId: number): Promise<{ customer: string | null } | null> {
  const r = (await (await db()).query<{ customer: string | null }>(
    `SELECT COALESCE(c.member_username, c.stated_username) customer FROM conversations c JOIN markets m ON m.id = c.market_id WHERE c.id = $1 AND m.code = $2`,
    [convId, market.toUpperCase()],
  )).rows[0];
  return r ? { customer: r.customer } : null;
}

// ── create ───────────────────────────────────────────────────────────────────
export interface CreateInput {
  title: string; category: string; priority: string; description: string; customer?: string | null;
  groupId: number; assigneeId?: number | null; conversationId?: number | null;
  chatImages?: Array<{ messageId: number; index: number }>;
  /** Tell the customer the ticket number now and again when it is Resolved (chat tickets only). Default true. */
  notifyCustomer?: boolean;
}
export function validateCreate(i: CreateInput): string | null {
  const title = (i.title ?? '').trim(), cat = (i.category ?? '').trim(), desc = (i.description ?? '').trim();
  if (title.length < 3) return 'Isi judul tiket (min. 3 karakter).';
  if (title.length > 150) return 'Judul terlalu panjang (maks. 150 karakter).';
  if (!cat) return 'Pilih kategori.';
  if (cat.length > 60) return 'Kategori terlalu panjang (maks. 60 karakter).';
  if (!(PRIORITIES as readonly string[]).includes(i.priority)) return 'Pilih prioritas.';
  if (!desc) return 'Isi deskripsi untuk tim support.';
  if (desc.length > 4000) return 'Deskripsi terlalu panjang (maks. 4000 karakter).';
  if ((i.customer ?? '').length > 120) return 'Customer terlalu panjang.';
  if (!Number.isInteger(i.groupId) || i.groupId <= 0) return 'Pilih group tujuan.';
  return null;
}

export type CreateResult = { ok: true; ref: string; id: number; notified: boolean; notifyError?: string } | { ok: false; code: number; reason: string };

// ── customer notifications ───────────────────────────────────────────────────
// Indonesian and English are written here; any other reply language is
// translated from the English text (renderInLang). The ticket title and
// description are internal and never sent.
const CUSTOMER_TEXT = {
  created: {
    id: (ref: string) => `Kami sudah membuat tiket untuk kendala Anda dengan nomor ${ref}. Tim kami akan menindaklanjutinya dan mengabari Anda setelah selesai. 🙏`,
    en: (ref: string) => `We've created a ticket for your concern — your ticket number is ${ref}. Our team will follow up and let you know once it's resolved. 🙏`,
  },
  resolved: {
    id: (ref: string) => `Kabar baik! Tiket ${ref} sudah selesai ditangani oleh tim kami. Jika masih ada kendala, silakan balas chat ini. 🙏`,
    en: (ref: string) => `Good news! Ticket ${ref} has been resolved by our team. If anything is still not right, just reply to this chat. 🙏`,
  },
} as const;
export function customerTicketText(kind: keyof typeof CUSTOMER_TEXT, lang: string, ref: string): string {
  return lang === 'id' ? CUSTOMER_TEXT[kind].id(ref) : CUSTOMER_TEXT[kind].en(ref);
}

/** Send the customer a ticket message on the chat's own channel. Best effort: never throws. */
async function notifyCustomer(market: string, convId: number, kind: keyof typeof CUSTOMER_TEXT, ref: string, byUser: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const c = (await (await db()).query<{ lang: string | null }>(
      `SELECT COALESCE(c.reply_lang, m.default_lang, 'en') lang FROM conversations c JOIN markets m ON m.id = c.market_id WHERE c.id = $1`, [convId],
    )).rows[0];
    if (!c) return { ok: false, error: 'chat tidak ditemukan' };
    const lang = c.lang ?? 'en';
    let text = customerTicketText(kind, lang, ref);
    if (lang !== 'id' && lang !== 'en') {
      const { renderInLang } = await import('../pipeline/index.js');
      text = await renderInLang(convId, text, lang).catch(() => text);
    }
    if (kind === 'created') {
      // In the agent's name — the agent is in this chat right now.
      const { sendAgentReplyToConversation } = await import('./conversation-reply.js');
      const sent = await sendAgentReplyToConversation(market, convId, text, byUser).catch((err) => ({ ok: false, reason: String(err) }));
      if (sent.ok) return { ok: true };
      logger.warn({ convId, ref, reason: (sent as { reason?: string }).reason }, 'ticket number as agent reply failed; sending as bot');
    }
    const { pushBotReply } = await import('../pipeline/index.js');
    return (await pushBotReply(convId, text)) ? { ok: true } : { ok: false, error: 'chat tidak ditemukan' };
  } catch (err) {
    logger.warn({ convId, ref, kind, err: String(err) }, 'support ticket customer notification failed');
    return { ok: false, error: String(err).slice(0, 200) };
  }
}

export async function createSupportTicket(market: string, i: CreateInput, uploads: TicketFile[], v: Viewer): Promise<CreateResult> {
  const bad = validateCreate(i); if (bad) return { ok: false, code: 400, reason: bad };
  const mid = await marketId(market); if (mid == null) return { ok: false, code: 404, reason: 'Unknown market.' };
  const conn = await db();
  const group = (await conn.query<{ id: number }>('SELECT id FROM team_groups WHERE id = $1 AND market_id = $2', [i.groupId, mid])).rows[0];
  if (!group) return { ok: false, code: 400, reason: 'Group tidak ditemukan di market ini.' };
  if (i.assigneeId != null) {
    const ok = (await conn.query('SELECT 1 FROM team_agent_groups g JOIN team_agents a ON a.id = g.agent_id WHERE g.agent_id = $1 AND g.group_id = $2 AND a.market_id = $3', [i.assigneeId, i.groupId, mid])).rows.length > 0;
    if (!ok) return { ok: false, code: 400, reason: 'Agent yang dipilih bukan anggota group tersebut.' };
  }
  const convId = i.conversationId ?? null;
  if (convId != null) {
    const ok = (await conn.query('SELECT 1 FROM conversations WHERE id = $1 AND market_id = $2', [convId, mid])).rows.length > 0;
    if (!ok) return { ok: false, code: 404, reason: 'Chat tidak ditemukan.' };
  }

  // Files: the agent's uploads + customer images picked from the chat (read
  // server-side from the stored message — never a URL from the browser).
  const files: TicketFile[] = [];
  if (convId != null && i.chatImages?.length) {
    const { toTicketImage, fetchImageBytes } = await import('../lib/ticket-image.js');
    for (const pick of i.chatImages.slice(0, MAX_FILES)) {
      const meta = (await conn.query<{ meta: Array<{ url?: string; filename?: string }> }>(
        `SELECT attachment_meta meta FROM messages WHERE id = $1 AND conversation_id = $2 AND role = 'customer'`, [pick.messageId, convId],
      )).rows[0]?.meta;
      const a = Array.isArray(meta) ? meta[pick.index] : undefined;
      const raw = await fetchImageBytes(a?.url);
      const img = raw ? await toTicketImage(raw, String(a?.filename ?? `chat-${pick.messageId}.jpg`)) : null;
      if (!img) return { ok: false, code: 400, reason: `Gambar chat "${a?.filename ?? pick.messageId}" tidak bisa dibaca — upload manual saja.` };
      files.push(img);
    }
  }
  files.push(...uploads);
  if (files.length > MAX_FILES) return { ok: false, code: 400, reason: `Maksimal ${MAX_FILES} file per tiket.` };

  const sla = await slaHours(market);
  const notify = convId != null && i.notifyCustomer !== false;
  const row = (await conn.query<{ id: number }>(
    `INSERT INTO support_tickets (market_id, conversation_id, title, category, priority, description, customer, group_id, assignee_agent_id, status, created_by, created_by_user_id, notify_customer, due_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, NOW() + make_interval(secs => $14)) RETURNING id`,
    [mid, convId, i.title.trim(), i.category.trim(), i.priority, i.description.trim(), (i.customer ?? '').trim() || null, i.groupId,
      i.assigneeId ?? null, i.assigneeId != null ? 'in_progress' : 'open', v.user, v.userId, notify, Math.round(sla[i.priority as Priority] * 3600)],
  )).rows[0]!;
  const ref = `TK-${String(row.id).padStart(5, '0')}`;
  await conn.query('UPDATE support_tickets SET ref = $1 WHERE id = $2', [ref, row.id]);
  for (const f of files) {
    await conn.query('INSERT INTO support_ticket_files (ticket_id, name, mime, size, bytes) VALUES ($1,$2,$3,$4,$5)', [row.id, f.name.slice(0, 200), f.mime, f.bytes.length, f.bytes]);
  }
  await conn.query(`INSERT INTO support_ticket_events (ticket_id, actor, kind, to_value) VALUES ($1,$2,'created',$3)`, [row.id, v.user, ref]);
  logger.info({ ref, market, conversationId: convId, by: v.user, groupId: i.groupId, files: files.length }, 'local support ticket created');
  if (!notify || convId == null) return { ok: true, ref, id: row.id, notified: false };
  const n = await notifyCustomer(market, convId, 'created', ref, v.user);
  await conn.query(`INSERT INTO support_ticket_events (ticket_id, actor, kind, to_value) VALUES ($1,$2,'notify',$3)`,
    [row.id, v.user, n.ok ? 'nomor tiket dikirim ke customer' : `gagal kirim ke customer: ${n.error ?? ''}`.slice(0, 200)]);
  return n.ok ? { ok: true, ref, id: row.id, notified: true } : { ok: true, ref, id: row.id, notified: false, notifyError: n.error };
}

// ── read ─────────────────────────────────────────────────────────────────────
export interface ListFilter { status?: string; groupId?: number; mine?: boolean; q?: string; conversationId?: number; overdue?: boolean }
export async function listSupportTickets(market: string, v: Viewer, f: ListFilter = {}): Promise<SupportTicketRow[] | null> {
  const mid = await marketId(market); if (mid == null) return null;
  const where: string[] = ['t.market_id = $1']; const p: unknown[] = [mid];
  if (f.status && (STATUSES as readonly string[]).includes(f.status)) { p.push(f.status); where.push(`t.status = $${p.length}`); }
  else if (f.status === 'active') where.push(`t.status IN ('open','in_progress')`);
  if (f.groupId) { p.push(f.groupId); where.push(`t.group_id = $${p.length}`); }
  if (f.overdue) where.push(`t.status IN ('open','in_progress') AND t.due_at < NOW()`);
  if (f.conversationId) { p.push(f.conversationId); where.push(`t.conversation_id = $${p.length}`); }
  if (f.q) { p.push(`%${f.q.replace(/[%_\\]/g, '\\$&')}%`); where.push(`(t.ref ILIKE $${p.length} OR t.title ILIKE $${p.length} OR t.customer ILIKE $${p.length})`); }
  const rows = (await (await db()).query<Raw>(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY t.created_at DESC LIMIT 500`, p)).rows;
  const s = await scopeFor(mid, v);
  let out = rows.filter((r) => canSee(r, s));
  if (f.mine) {
    const m = s.all ? await membership(mid, v.userId) : s;
    out = out.filter((r) => (r.assignee_agent_id != null && m.agentIds.includes(r.assignee_agent_id)) || (v.userId != null && r.created_by_user_id === v.userId));
  }
  return out.map(toRow);
}

type FileMeta = { id: number; name: string; mime: string; size: number };
export interface SupportTicketComment { id: number; author: string; body: string; createdAt: string; files: FileMeta[] }
export interface SupportTicketDetail extends SupportTicketRow {
  canChange: boolean;
  canComment: boolean;
  files: FileMeta[];
  comments: SupportTicketComment[];
  events: Array<{ actor: string; kind: string; from: string | null; to: string | null; at: string }>;
}
async function loadRaw(market: string, ref: string): Promise<{ raw: Raw; mid: number } | null> {
  const mid = await marketId(market); if (mid == null) return null;
  const raw = (await (await db()).query<Raw>(`${SELECT} WHERE t.market_id = $1 AND t.ref = $2`, [mid, ref.toUpperCase()])).rows[0];
  return raw ? { raw, mid } : null;
}
export async function getSupportTicket(market: string, ref: string, v: Viewer): Promise<SupportTicketDetail | null | 'forbidden'> {
  const t = await loadRaw(market, ref); if (!t) return null;
  const s = await scopeFor(t.mid, v);
  if (!canSee(t.raw, s)) return 'forbidden';
  const conn = await db();
  const allFiles = (await conn.query<FileMeta & { comment_id: number | null }>(
    'SELECT id, name, mime, size, comment_id FROM support_ticket_files WHERE ticket_id = $1 ORDER BY id', [t.raw.id],
  )).rows;
  const meta = (f: FileMeta & { comment_id: number | null }): FileMeta => ({ id: f.id, name: f.name, mime: f.mime, size: Number(f.size) });
  const files = allFiles.filter((f) => f.comment_id == null).map(meta);
  const comments = (await conn.query<{ id: number; author: string; body: string; created_at: Date }>(
    'SELECT id, author, body, created_at FROM support_ticket_comments WHERE ticket_id = $1 ORDER BY id', [t.raw.id],
  )).rows.map((c) => ({ id: c.id, author: c.author, body: c.body, createdAt: iso(c.created_at)!, files: allFiles.filter((f) => f.comment_id === c.id).map(meta) }));
  const events = (await conn.query<{ actor: string; kind: string; from_value: string | null; to_value: string | null; at: Date }>(
    'SELECT actor, kind, from_value, to_value, at FROM support_ticket_events WHERE ticket_id = $1 ORDER BY id', [t.raw.id],
  )).rows.map((e) => ({ actor: e.actor, kind: e.kind, from: e.from_value, to: e.to_value, at: iso(e.at)! }));
  return { ...toRow(t.raw), canChange: canChange(t.raw, v, s), canComment: v.role !== 'viewer', files, comments, events };
}

// ── comments ─────────────────────────────────────────────────────────────────
// Internal only — never sent to the customer. Anyone who can see the ticket
// and is not a viewer may comment (incl. the agent who raised it).
export async function addSupportTicketComment(market: string, ref: string, body: string, uploads: TicketFile[], v: Viewer): Promise<{ ok: true; id: number } | { ok: false; code: number; reason: string }> {
  const text = (body ?? '').trim();
  if (!text && !uploads.length) return { ok: false, code: 400, reason: 'Tulis komentar atau lampirkan file.' };
  if (text.length > 4000) return { ok: false, code: 400, reason: 'Komentar terlalu panjang (maks. 4000 karakter).' };
  if (uploads.length > MAX_FILES) return { ok: false, code: 400, reason: `Maksimal ${MAX_FILES} file per komentar.` };
  const t = await loadRaw(market, ref); if (!t) return { ok: false, code: 404, reason: 'Tiket tidak ditemukan.' };
  if (!canSee(t.raw, await scopeFor(t.mid, v))) return { ok: false, code: 403, reason: 'forbidden' };
  if (v.role === 'viewer') return { ok: false, code: 403, reason: 'forbidden' };
  const conn = await db();
  const c = (await conn.query<{ id: number }>(
    'INSERT INTO support_ticket_comments (ticket_id, author, author_user_id, body) VALUES ($1,$2,$3,$4) RETURNING id', [t.raw.id, v.user, v.userId, text],
  )).rows[0]!;
  for (const f of uploads) {
    await conn.query('INSERT INTO support_ticket_files (ticket_id, comment_id, name, mime, size, bytes) VALUES ($1,$2,$3,$4,$5,$6)', [t.raw.id, c.id, f.name.slice(0, 200), f.mime, f.bytes.length, f.bytes]);
  }
  await conn.query(`INSERT INTO support_ticket_events (ticket_id, actor, kind, to_value) VALUES ($1,$2,'comment',$3)`, [t.raw.id, v.user, text.slice(0, 80) || `${uploads.length} file`]);
  await conn.query('UPDATE support_tickets SET updated_at = NOW() WHERE id = $1', [t.raw.id]);
  return { ok: true, id: c.id };
}

export async function getSupportTicketFile(market: string, ref: string, fileId: number, v: Viewer): Promise<{ bytes: Buffer; mime: string; name: string } | null | 'forbidden'> {
  const t = await loadRaw(market, ref); if (!t) return null;
  if (!canSee(t.raw, await scopeFor(t.mid, v))) return 'forbidden';
  const f = (await (await db()).query<{ bytes: Buffer; mime: string; name: string }>('SELECT bytes, mime, name FROM support_ticket_files WHERE id = $1 AND ticket_id = $2', [fileId, t.raw.id])).rows[0];
  return f ? { bytes: Buffer.from(f.bytes), mime: f.mime, name: f.name } : null;
}

// ── update (status / assignee / group / priority) ────────────────────────────
export interface UpdateInput { status?: string; assigneeId?: number | null; groupId?: number; priority?: string }
export type UpdateResult = { ok: true; notified?: boolean; notifyError?: string } | { ok: false; code: number; reason: string };
export async function updateSupportTicket(market: string, ref: string, u: UpdateInput, v: Viewer): Promise<UpdateResult> {
  const t = await loadRaw(market, ref); if (!t) return { ok: false, code: 404, reason: 'Tiket tidak ditemukan.' };
  const s = await scopeFor(t.mid, v);
  if (!canSee(t.raw, s)) return { ok: false, code: 403, reason: 'forbidden' };
  if (!canChange(t.raw, v, s)) return { ok: false, code: 403, reason: 'Hanya anggota group tujuan atau agent yang ditugaskan yang bisa mengubah tiket ini.' };
  const conn = await db();
  const cur = t.raw;
  const sets: string[] = []; const p: unknown[] = []; const events: Array<[string, string | null, string | null]> = [];
  const groupId = u.groupId !== undefined ? u.groupId : cur.group_id;

  if (u.groupId !== undefined && u.groupId !== cur.group_id) {
    const g = (await conn.query<{ name: string }>('SELECT name FROM team_groups WHERE id = $1 AND market_id = $2', [u.groupId, t.mid])).rows[0];
    if (!g) return { ok: false, code: 400, reason: 'Group tidak ditemukan.' };
    p.push(u.groupId); sets.push(`group_id = $${p.length}`); events.push(['group', cur.group_name, g.name]);
  }
  let assignee = u.assigneeId !== undefined ? u.assigneeId : cur.assignee_agent_id;
  // Moving to another group drops an assignee who is not in it.
  if (assignee != null && groupId != null) {
    const inGroup = (await conn.query('SELECT 1 FROM team_agent_groups WHERE agent_id = $1 AND group_id = $2', [assignee, groupId])).rows.length > 0;
    if (!inGroup) {
      if (u.assigneeId !== undefined) return { ok: false, code: 400, reason: 'Agent yang dipilih bukan anggota group tiket ini.' };
      assignee = null;
    }
  }
  if (assignee !== cur.assignee_agent_id) {
    const name = assignee == null ? null : (await conn.query<{ name: string }>('SELECT name FROM team_agents WHERE id = $1 AND market_id = $2', [assignee, t.mid])).rows[0]?.name;
    if (assignee != null && !name) return { ok: false, code: 400, reason: 'Agent tidak ditemukan.' };
    p.push(assignee); sets.push(`assignee_agent_id = $${p.length}`); events.push(['assignee', cur.assignee_name, name ?? null]);
  }
  let status = u.status ?? cur.status;
  if (!(STATUSES as readonly string[]).includes(status)) return { ok: false, code: 400, reason: 'Status tidak dikenal.' };
  // Assigning an open ticket starts it.
  if (u.status === undefined && cur.status === 'open' && assignee != null && assignee !== cur.assignee_agent_id) status = 'in_progress';
  if (status !== cur.status) {
    p.push(status); sets.push(`status = $${p.length}`); events.push(['status', cur.status, status]);
    sets.push(status === 'resolved' || status === 'closed' ? 'resolved_at = COALESCE(resolved_at, NOW())' : 'resolved_at = NULL');
  }
  if (u.priority !== undefined && u.priority !== cur.priority) {
    if (!(PRIORITIES as readonly string[]).includes(u.priority)) return { ok: false, code: 400, reason: 'Prioritas tidak dikenal.' };
    p.push(u.priority); sets.push(`priority = $${p.length}`); events.push(['priority', cur.priority, u.priority]);
    const sla = await slaHours(market);
    p.push(Math.round(sla[u.priority as Priority] * 3600)); sets.push(`due_at = created_at + make_interval(secs => $${p.length})`);
  }
  if (!sets.length) return { ok: true };
  p.push(cur.id);
  await conn.query(`UPDATE support_tickets SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${p.length}`, p);
  for (const [kind, from, to] of events) {
    await conn.query('INSERT INTO support_ticket_events (ticket_id, actor, kind, from_value, to_value) VALUES ($1,$2,$3,$4,$5)', [cur.id, v.user, kind, from, to]);
  }
  logger.info({ ref: cur.ref, by: v.user, changes: events.map((e) => e[0]) }, 'local support ticket updated');
  // Resolved → tell the customer once (owner 2026-12-07: automatic; off per
  // ticket with "notify customer" unticked at creation). Closed without
  // passing Resolved sends nothing.
  if (status === 'resolved' && cur.status !== 'resolved' && cur.notify_customer && cur.conversation_id != null && cur.notified_resolved_at == null) {
    const n = await notifyCustomer(market, cur.conversation_id, 'resolved', cur.ref, v.user);
    if (n.ok) await conn.query('UPDATE support_tickets SET notified_resolved_at = NOW() WHERE id = $1', [cur.id]);
    await conn.query(`INSERT INTO support_ticket_events (ticket_id, actor, kind, to_value) VALUES ($1,$2,'notify',$3)`,
      [cur.id, v.user, n.ok ? 'customer dikabari tiket selesai' : `gagal kabari customer: ${n.error ?? ''}`.slice(0, 200)]);
    return n.ok ? { ok: true, notified: true } : { ok: true, notified: false, notifyError: n.error };
  }
  return { ok: true };
}

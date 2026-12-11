// Leads (owner 2026-11-17): "when chatting with an agent, the agent can pick
// and create leads". An agent creates a lead from a chat (Create lead button
// in the chat header); name / phone / email are pre-filled from what the
// customer typed (suggestLead — deterministic regex, no LLM); the Leads page
// lists them with a status pipeline and a CSV export.
//
// GUARD (rule 4c): a lead needs at least a phone or an email, and each must
// look valid. Protects against: empty leads nobody can follow up, and typos
// ("08123") saved as contact details. False trigger: a foreign number with an
// unusual format — 7-15 digits after stripping spaces/dashes/+ is accepted.
// Bypass: put the contact in Notes and an email/phone placeholder isn't
// needed — the email alone is enough.
import { db } from '../db/pool.js';
import { waContact } from './reports.js';

export const LEAD_INTERESTS = ['demo_account', 'live_account', 'deposit', 'other'] as const;
export const LEAD_STATUSES = ['new', 'contacted', 'interested', 'won', 'lost'] as const;
export type LeadInterest = typeof LEAD_INTERESTS[number];
export type LeadStatus = typeof LEAD_STATUSES[number];

export interface LeadRow {
  id: number;
  conversationId: number | null;
  company: string | null;
  name: string | null;
  phone: string | null;
  email: string | null;
  interest: LeadInterest;
  notes: string | null;
  status: LeadStatus;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i;
export function cleanPhone(v: string): string | null {
  const t = v.trim();
  if (!t) return null;
  const digits = t.replace(/[\s().-]/g, '');
  return /^\+?\d{7,15}$/.test(digits) ? digits : null;
}

type Input = { name?: unknown; phone?: unknown; email?: unknown; interest?: unknown; notes?: unknown; status?: unknown };
function str(v: unknown, max: number): string | null | { error: string } {
  if (v == null) return null;
  if (typeof v !== 'string') return { error: 'invalid value' };
  const t = v.trim();
  return t.length > max ? { error: `too long (max ${max})` } : t || null;
}

/** Validated fields of a create (all) or update (only the given keys). */
export function validateLead(input: Input, partial: boolean): { ok: true; fields: Record<string, string | null> } | { ok: false; reason: string } {
  const f: Record<string, string | null> = {};
  const take = (k: keyof Input, max: number): string | null => {
    if (partial && !(k in input)) return null;
    const v = str(input[k], max);
    if (v && typeof v === 'object') throw new Error(`${String(k)}: ${v.error}`);
    f[k] = v as string | null;
    return v as string | null;
  };
  try {
    take('name', 120);
    const phone = take('phone', 40);
    const email = take('email', 254);
    take('notes', 2000);
    if (phone != null) { const p = cleanPhone(phone); if (!p) return { ok: false, reason: 'Phone number looks invalid (7–15 digits).' }; f.phone = p; }
    if (email != null && !EMAIL_RE.test(email)) return { ok: false, reason: 'Email looks invalid.' };
    if (!partial || 'interest' in input) {
      const i = input.interest == null ? 'other' : String(input.interest);
      if (!LEAD_INTERESTS.includes(i as LeadInterest)) return { ok: false, reason: 'Unknown interest.' };
      f.interest = i;
    }
    if (!partial || 'status' in input) {
      const st = input.status == null ? 'new' : String(input.status);
      if (!LEAD_STATUSES.includes(st as LeadStatus)) return { ok: false, reason: 'Unknown status.' };
      f.status = st;
    }
  } catch (err) {
    return { ok: false, reason: (err as Error).message };
  }
  if (!partial && !f.phone && !f.email) return { ok: false, reason: 'Add a phone number or an email.' };
  return { ok: true, fields: f };
}

// ── Pre-fill from the chat ────────────────────────────────────────────────
const PHONE_IN_TEXT = /(?:\+?62|\b0)8[\d\s-]{7,14}\d|\+\d[\d\s-]{7,15}\d/g;
const EMAIL_IN_TEXT = /[^\s@<>()"',;:]{1,64}@[^\s@<>()"',;:]{1,190}\.[a-z]{2,}/gi;
const NAME_IN_TEXT = /\b(?:nama\s+(?:saya|aku|gue|gw)(?:\s+adalah)?|saya|aku|my\s+name\s+is|i\s*am|i'm|this\s+is)\s+([A-Z][a-zA-Z'.]+(?:\s+[A-Z][a-zA-Z'.]+){0,3})/;

export function suggestFromTexts(texts: string[]): { name: string | null; phone: string | null; email: string | null } {
  let name: string | null = null, phone: string | null = null, email: string | null = null;
  for (const t of [...texts].reverse()) { // the latest mention wins
    if (!email) email = (t.match(EMAIL_IN_TEXT) ?? [])[0] ?? null;
    if (!phone) { const p = (t.match(PHONE_IN_TEXT) ?? [])[0]; phone = p ? cleanPhone(p) : null; }
    // The pre-chat form line "Nama: Budi" (📝 Data nasabah).
    if (!name) { const f = t.match(/^\s*nama\s*:\s*([^\n]{2,80})$/im); if (f) name = f[1]!.trim(); }
    if (!name) { const n = t.match(/\bnama\s+(?:saya|aku|gue|gw)(?:\s+adalah)?\s+([A-Za-z][a-zA-Z'.]+(?:\s+[A-Za-z][a-zA-Z'.]+){0,3})/i) ?? t.match(NAME_IN_TEXT); name = n?.[1]?.trim() ?? null; }
  }
  return { name, phone, email };
}

export async function suggestLead(convId: number): Promise<{ name: string | null; phone: string | null; email: string | null; company: string | null; notes: string | null } | null> {
  const conn = await db();
  const c = (await conn.query<{ company: string | null; customer_name: string | null; chat: string | null; visitor: { name?: string; email?: string; accountNo?: string | null; phone?: string } | null }>(
    `SELECT b.name AS company, c.visitor_info AS visitor, c.livechat_chat_id AS chat,
            (SELECT m.author_name FROM messages m WHERE m.conversation_id = c.id AND m.role = 'customer' AND m.author_name IS NOT NULL ORDER BY m.id DESC LIMIT 1) AS customer_name
       FROM conversations c LEFT JOIN brands b ON b.id = c.brand_id WHERE c.id = $1`, [convId])).rows[0];
  if (!c) return null;
  const msgs = (await conn.query<{ text: string | null }>(
    "SELECT text FROM messages WHERE conversation_id = $1 AND role = 'customer' AND text IS NOT NULL ORDER BY id DESC LIMIT 60", [convId])).rows.map((r) => r.text!).reverse();
  const s = suggestFromTexts(msgs);
  // The pre-chat form (name / email / account no.) is what the customer typed
  // into fields — it wins over anything guessed from chat text (owner
  // 2026-12-02: "ketika tekan tombol lead nama tidak tercatat").
  const v = c.visitor ?? {};
  return {
    ...s,
    name: v.name || s.name || c.customer_name || null,
    // ADMWA-016: a WhatsApp chat's own number is the phone unless the customer typed another.
    phone: s.phone || waContact(c.chat).phone || v.phone || null,
    email: v.email || s.email,
    company: c.company,
    notes: v.accountNo ? `No. akun: ${v.accountNo}` : null,
  };
}

// ── CRUD ──────────────────────────────────────────────────────────────────
const SELECT = `SELECT l.id, l.conversation_id, l.company, l.name, l.phone, l.email, l.interest, l.notes, l.status,
  l.created_by, l.updated_by, l.created_at, l.updated_at FROM leads l JOIN markets m ON m.id = l.market_id`;
type Raw = { id: number; conversation_id: number | null; company: string | null; name: string | null; phone: string | null; email: string | null; interest: string; notes: string | null; status: string; created_by: string | null; updated_by: string | null; created_at: string; updated_at: string };
const toRow = (r: Raw): LeadRow => ({ id: r.id, conversationId: r.conversation_id, company: r.company, name: r.name, phone: r.phone, email: r.email, interest: r.interest as LeadInterest, notes: r.notes, status: r.status as LeadStatus, createdBy: r.created_by, updatedBy: r.updated_by, createdAt: iso(r.created_at), updatedAt: iso(r.updated_at) });
// pg returns Date objects; JSON and the CSV both want ISO text.
function iso(v: unknown): string { return v instanceof Date ? v.toISOString() : String(v); }

export async function listLeads(market: string, opts: { status?: string; q?: string; conversationId?: number }): Promise<LeadRow[]> {
  const where = ['upper(m.code) = upper($1)'];
  const vals: unknown[] = [market];
  if (opts.status && LEAD_STATUSES.includes(opts.status as LeadStatus)) { vals.push(opts.status); where.push(`l.status = $${vals.length}`); }
  if (opts.conversationId) { vals.push(opts.conversationId); where.push(`l.conversation_id = $${vals.length}`); }
  if (opts.q?.trim()) {
    vals.push(`%${opts.q.trim().replace(/[%_\\]/g, (x) => `\\${x}`)}%`);
    where.push(`(l.name ILIKE $${vals.length} OR l.phone ILIKE $${vals.length} OR l.email ILIKE $${vals.length} OR l.notes ILIKE $${vals.length} OR l.company ILIKE $${vals.length})`);
  }
  const { rows } = await (await db()).query<Raw>(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY l.created_at DESC LIMIT 1000`, vals);
  return rows.map(toRow);
}

export async function createLead(market: string, input: Input & { conversationId?: unknown }, by: string): Promise<{ ok: true; lead: LeadRow } | { ok: false; reason: string }> {
  const v = validateLead(input, false);
  if (!v.ok) return v;
  const conn = await db();
  const convId = Number(input.conversationId) || null;
  // A chat's lead is filed under the chat's own market (a JavaFX chat → JAVA).
  const conv = convId ? (await conn.query<{ market_id: number; company: string | null }>('SELECT c.market_id, b.name AS company FROM conversations c LEFT JOIN brands b ON b.id = c.brand_id WHERE c.id = $1', [convId])).rows[0] : undefined;
  if (convId && !conv) return { ok: false, reason: 'Chat not found.' };
  const marketId = conv?.market_id ?? (await conn.query<{ id: number }>('SELECT id FROM markets WHERE upper(code) = upper($1)', [market])).rows[0]?.id;
  if (marketId == null) return { ok: false, reason: 'Market not found.' };
  const f = v.fields;
  const { rows } = await conn.query<{ id: number }>(
    `INSERT INTO leads (market_id, conversation_id, company, name, phone, email, interest, notes, status, created_by, updated_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10) RETURNING id`,
    [marketId, convId, conv?.company ?? null, f.name, f.phone, f.email, f.interest, f.notes, f.status, by]);
  const lead = (await conn.query<Raw>(`${SELECT} WHERE l.id = $1`, [rows[0]!.id])).rows[0]!;
  return { ok: true, lead: toRow(lead) };
}

export async function updateLead(market: string, id: number, input: Input, by: string): Promise<{ ok: true; lead: LeadRow } | { ok: false; reason: string; notFound?: boolean }> {
  const v = validateLead(input, true);
  if (!v.ok) return v;
  const conn = await db();
  const own = (await conn.query<{ id: number; phone: string | null; email: string | null }>(
    `SELECT l.id, l.phone, l.email FROM leads l JOIN markets m ON m.id = l.market_id WHERE l.id = $1 AND upper(m.code) = upper($2)`, [id, market])).rows[0];
  if (!own) return { ok: false, reason: 'Lead not found.', notFound: true };
  const f = v.fields;
  const phone = 'phone' in f ? f.phone : own.phone;
  const email = 'email' in f ? f.email : own.email;
  if (!phone && !email) return { ok: false, reason: 'A lead needs a phone number or an email.' };
  const keys = Object.keys(f);
  if (keys.length) {
    const sets = keys.map((k, i) => `${k} = $${i + 2}`);
    await conn.query(`UPDATE leads SET ${sets.join(', ')}, updated_by = $${keys.length + 2}, updated_at = NOW() WHERE id = $1`, [id, ...keys.map((k) => f[k]), by]);
  }
  return { ok: true, lead: toRow((await conn.query<Raw>(`${SELECT} WHERE l.id = $1`, [id])).rows[0]!) };
}

const csvCell = (v: unknown): string => {
  const s = v == null ? '' : String(v);
  // Formula-injection guard: a cell starting with = + - @ opens as a formula in Excel.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
export function leadsCsv(rows: LeadRow[]): string {
  const head = ['id', 'created_at', 'status', 'name', 'phone', 'email', 'interest', 'company', 'notes', 'conversation_id', 'created_by', 'updated_by', 'updated_at'];
  const body = rows.map((r) => [r.id, r.createdAt, r.status, r.name, r.phone, r.email, r.interest, r.company, r.notes, r.conversationId, r.createdBy, r.updatedBy, r.updatedAt].map(csvCell).join(','));
  return '﻿' + [head.join(','), ...body].join('\r\n') + '\r\n';
}

// Saved canned responses an operator can search and insert into a reply via
// the reply box's "#" icon (see admin/components/canned-responses.tsx).
// market-scoped like corrections.ts; company is optional (NULL = usable for
// any brand in the market).
// Private responses (migration 094, owner request 2026-10-27, like LiveChat):
// owner_user_id set = only that console user lists, edits and uses it; NULL =
// shared. Every read/write takes the viewer, and a private row of someone
// else is treated as not found.
// One response can hold several language variants (EN + TL, like LiveChat —
// owner request 2026-10-14); the picker shows them as a submenu. body mirrors
// the primary variant (see migration 076) so readers of body keep working.
import { db } from '../db/pool.js';
import { hasTagalogMarkers } from '../pipeline/stages/detect.js';

export type CannedLang = 'en' | 'tl';
export const CANNED_LANGS: readonly CannedLang[] = ['en', 'tl'];

export interface CannedVariant {
  lang: CannedLang;
  text: string;
}

// Fast Reply events (migration 079): where the response is offered above the
// reply box without typing #.
export type FastReplyEvent = 'handoff' | 'transfer';
export const FAST_REPLY_EVENTS: readonly FastReplyEvent[] = ['handoff', 'transfer'];

export interface CannedResponse {
  id: number;
  company: string | null;
  title: string;
  body: string;
  variants: CannedVariant[];
  fastReplyEvents: FastReplyEvent[];
  /** Only the viewer (its creator) can see it. */
  private: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

type Row = {
  id: number; company: string | null; title: string; body: string; variants: unknown; fast_reply_events: string[] | null; owner_user_id: number | null;
  created_by: string | null; created_at: string; updated_at: string;
};
const COLS = `id, company, title, body, variants, fast_reply_events, owner_user_id, created_by,
              to_char(created_at,'YYYY-MM-DD"T"HH24:MI:SSZ') created_at,
              to_char(updated_at,'YYYY-MM-DD"T"HH24:MI:SSZ') updated_at`;

/** Who is asking: private rows are theirs only. id null (no console user
 *  behind the session) sees shared rows only. */
export interface CannedViewer { id: number | null; user: string }
const SHARED_ONLY: CannedViewer = { id: null, user: '' };

/** SQL condition: shared, or private to the viewer (pushes the id). */
function visible(params: unknown[], viewer: CannedViewer, col = 'owner_user_id'): string {
  if (viewer.id == null) return `${col} IS NULL`;
  params.push(viewer.id);
  return `(${col} IS NULL OR ${col} = $${params.length})`;
}

async function marketId(market: string): Promise<number | null> {
  const conn = await db();
  const row = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0];
  return row?.id ?? null;
}

// Stored variants, or — for a pre-076 row (empty array) — its body as the only
// variant, labelled TL when it carries Tagalog markers, else EN.
export function variantsOf(body: string, stored: unknown): CannedVariant[] {
  const raw = typeof stored === 'string' ? safeParse(stored) : stored;
  const list = Array.isArray(raw)
    ? raw.filter((v): v is CannedVariant => !!v && CANNED_LANGS.includes(v.lang) && typeof v.text === 'string' && !!v.text.trim())
    : [];
  if (list.length) return sortVariants(list);
  return body.trim() ? [{ lang: hasTagalogMarkers(body) ? 'tl' : 'en', text: body }] : [];
}

function safeParse(s: string): unknown {
  try { return JSON.parse(s); } catch { return null; }
}

// EN first, then TL — the picker and editor show them in this order.
function sortVariants(v: CannedVariant[]): CannedVariant[] {
  return [...v].sort((a, b) => CANNED_LANGS.indexOf(a.lang) - CANNED_LANGS.indexOf(b.lang));
}

// Trim, drop blanks, reject unknown/duplicate langs. Throws on bad input (the
// route turns it into a 400).
export function normalizeVariants(input: unknown): CannedVariant[] {
  if (!Array.isArray(input)) throw new Error('variants must be a list');
  const out: CannedVariant[] = [];
  for (const v of input) {
    const lang = String((v as CannedVariant)?.lang ?? '').toLowerCase();
    const text = String((v as CannedVariant)?.text ?? '').trim();
    if (!text) continue;
    if (!CANNED_LANGS.includes(lang as CannedLang)) throw new Error(`unsupported language "${lang}"`);
    if (out.some((o) => o.lang === lang)) throw new Error(`two ${lang.toUpperCase()} texts`);
    out.push({ lang: lang as CannedLang, text });
  }
  if (!out.length) throw new Error('at least one text (English or Tagalog) is required');
  return sortVariants(out);
}

// The body column mirrors the English variant, else the first one.
function primaryText(v: CannedVariant[]): string {
  return (v.find((x) => x.lang === 'en') ?? v[0])!.text;
}

function toResponse(r: Row): CannedResponse {
  return {
    id: r.id, company: r.company, title: r.title, body: r.body, variants: variantsOf(r.body, r.variants),
    fastReplyEvents: (r.fast_reply_events ?? []).filter((e): e is FastReplyEvent => FAST_REPLY_EVENTS.includes(e as FastReplyEvent)),
    private: r.owner_user_id != null,
    createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

// limit: the "#" picker shows the first 100; the Canned Responses page asks
// for everything (capped at 1000).
export async function listCannedResponses(market: string, opts: { q?: string; company?: string; limit?: number; viewer?: CannedViewer } = {}): Promise<CannedResponse[]> {
  const mid = await marketId(market);
  if (mid == null) return [];
  const conn = await db();
  const params: unknown[] = [mid];
  let where = 'market_id = $1';
  where += ` AND ${visible(params, opts.viewer ?? SHARED_ONLY)}`;
  const q = (opts.q ?? '').trim();
  if (q) {
    // Title (it doubles as the shortcut), the primary body, or any variant's text.
    params.push(`%${q}%`);
    const p = `$${params.length}`;
    where += ` AND (title ILIKE ${p} OR body ILIKE ${p}
                    OR EXISTS (SELECT 1 FROM jsonb_array_elements(variants) v WHERE v->>'text' ILIKE ${p}))`;
  }
  if (opts.company) {
    params.push(opts.company);
    where += ` AND (company IS NULL OR company = $${params.length})`;
  }
  const { rows } = await conn.query<Row>(
    `SELECT ${COLS} FROM canned_responses WHERE ${where}
      ORDER BY title ASC LIMIT ${Math.min(Math.max(Math.trunc(opts.limit ?? 100), 1), 1000)}`,
    params,
  );
  return rows.map(toResponse);
}

export async function listCannedResponseCompanies(market: string, viewer: CannedViewer = SHARED_ONLY): Promise<string[]> {
  const mid = await marketId(market);
  if (mid == null) return [];
  const conn = await db();
  const params: unknown[] = [mid];
  const { rows } = await conn.query<{ company: string }>(
    `SELECT DISTINCT company FROM canned_responses WHERE market_id=$1 AND company IS NOT NULL AND ${visible(params, viewer)} ORDER BY company`,
    params,
  );
  return rows.map((r) => r.company);
}

// variants is the current shape; a bare body (older console build) is still
// accepted and becomes a single variant.
export interface CannedResponseInput {
  title: string;
  body?: string;
  variants?: { lang: string; text: string }[];
  company?: string | null;
  fastReplyEvents?: string[];
  /** true = only the creator sees it (LiveChat's "Private"). */
  private?: boolean;
}

/** Known events only, unique, in a fixed order. Throws on an unknown one (→ 400). */
export function normalizeFastReplyEvents(input: unknown): FastReplyEvent[] {
  if (input == null) return [];
  if (!Array.isArray(input)) throw new Error('fastReplyEvents must be a list');
  for (const e of input) if (!FAST_REPLY_EVENTS.includes(e as FastReplyEvent)) throw new Error(`unknown Fast Reply event "${String(e)}"`);
  return FAST_REPLY_EVENTS.filter((e) => input.includes(e));
}

async function getRow(mid: number, id: number, viewer: CannedViewer): Promise<Row | null> {
  const conn = await db();
  const params: unknown[] = [id, mid];
  return (await conn.query<Row>(`SELECT ${COLS} FROM canned_responses WHERE id=$1 AND market_id=$2 AND ${visible(params, viewer)}`, params)).rows[0] ?? null;
}

/** For the delete route: is this one of the viewer's own private responses? */
export async function isOwnPrivateCannedResponse(market: string, id: number, viewer: CannedViewer): Promise<boolean> {
  const mid = await marketId(market);
  if (mid == null || viewer.id == null) return false;
  return (await getRow(mid, id, viewer))?.owner_user_id === viewer.id;
}

export async function createCannedResponse(market: string, input: CannedResponseInput, viewer: CannedViewer): Promise<CannedResponse> {
  const mid = await marketId(market);
  if (mid == null) throw new Error(`market ${market} not found`);
  const title = (input.title ?? '').trim();
  if (!title) throw new Error('title is required');
  const variants = input.variants !== undefined
    ? normalizeVariants(input.variants)
    : variantsOf((input.body ?? '').trim(), []);
  if (!variants.length) throw new Error('body is required');
  if (input.private && viewer.id == null) throw new Error('a private response needs a signed-in console user');
  const conn = await db();
  const row = (await conn.query<Row>(
    `INSERT INTO canned_responses (market_id, company, title, body, variants, created_by, fast_reply_events, owner_user_id)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7::text[],$8)
     RETURNING ${COLS}`,
    [mid, input.company?.trim() || null, title, primaryText(variants), JSON.stringify(variants), viewer.user || 'unknown', normalizeFastReplyEvents(input.fastReplyEvents), input.private ? viewer.id : null],
  )).rows[0]!;
  return toResponse(row);
}

export async function updateCannedResponse(market: string, id: number, patch: Partial<CannedResponseInput>, viewer: CannedViewer): Promise<CannedResponse | null> {
  const mid = await marketId(market);
  if (mid == null) return null;
  const cur = await getRow(mid, id, viewer);
  if (!cur) return null;
  const conn = await db();
  const sets: string[] = [];
  const params: unknown[] = [];
  if (patch.title !== undefined) {
    const title = patch.title.trim();
    if (!title) throw new Error('title is required');
    params.push(title); sets.push(`title = $${params.length}`);
  }
  if (patch.variants !== undefined || patch.body !== undefined) {
    let variants: CannedVariant[];
    if (patch.variants !== undefined) {
      variants = normalizeVariants(patch.variants);
    } else {
      // Body-only edit (older console build): replace the primary variant's
      // text and keep the other language, rather than dropping it.
      const body = patch.body!.trim();
      if (!body) throw new Error('body is required');
      const old = variantsOf(cur.body, cur.variants);
      const primary = (old.find((v) => v.lang === 'en') ?? old[0])?.lang ?? 'en';
      variants = sortVariants([...old.filter((v) => v.lang !== primary), { lang: primary, text: body }]);
    }
    params.push(primaryText(variants)); sets.push(`body = $${params.length}`);
    params.push(JSON.stringify(variants)); sets.push(`variants = $${params.length}::jsonb`);
  }
  if (patch.company !== undefined) { params.push(patch.company?.trim() || null); sets.push(`company = $${params.length}`); }
  if (patch.fastReplyEvents !== undefined) { params.push(normalizeFastReplyEvents(patch.fastReplyEvents)); sets.push(`fast_reply_events = $${params.length}::text[]`); }
  if (patch.private !== undefined && patch.private !== (cur.owner_user_id != null)) {
    // Making a shared one private hides it from everyone else — only its
    // creator may. Private → shared: the owner (the only one who sees it).
    if (patch.private && (viewer.id == null || cur.created_by !== viewer.user)) throw new Error('only the person who created a shared response can make it private');
    params.push(patch.private ? viewer.id : null); sets.push(`owner_user_id = $${params.length}`);
  }
  if (!sets.length) return null;
  sets.push('updated_at = NOW()');
  params.push(id, mid);
  const row = (await conn.query<Row>(
    `UPDATE canned_responses SET ${sets.join(', ')}
      WHERE id = $${params.length - 1} AND market_id = $${params.length}
      RETURNING ${COLS}`,
    params,
  )).rows[0];
  return row ? toResponse(row) : null;
}

// Fold entry `fromId` into `intoId` (e.g. an old "Checking (EN)" and
// "Checking (TL)" pair → one bilingual entry): `intoId` gains the other's
// languages and keeps its own title/brand, then `fromId` is deleted. Refuses
// when both have the same language — the operator edits one first, so no text
// is silently dropped. One statement (UPDATE and DELETE as CTEs), so the
// merge is all-or-nothing without a transaction API on the pool; the DELETE
// only fires when the UPDATE hit a row, so a vanished target never costs the
// source its text.
export async function mergeCannedResponses(market: string, intoId: number, fromId: number, viewer: CannedViewer): Promise<CannedResponse | null> {
  const mid = await marketId(market);
  if (mid == null) return null;
  if (intoId === fromId) throw new Error('pick a different response to merge');
  const [into, from] = await Promise.all([getRow(mid, intoId, viewer), getRow(mid, fromId, viewer)]);
  if (!into || !from) return null;
  const a = variantsOf(into.body, into.variants);
  const b = variantsOf(from.body, from.variants);
  const clash = b.find((v) => a.some((x) => x.lang === v.lang));
  if (clash) {
    throw new Error(`both responses have ${clash.lang.toUpperCase()} text — edit one so each language appears once, then merge`);
  }
  const variants = sortVariants([...a, ...b]);
  const conn = await db();
  const row = (await conn.query<Row>(
    `WITH upd AS (UPDATE canned_responses SET body=$1, variants=$2::jsonb, updated_at=NOW()
                    WHERE id=$5 AND market_id=$3 RETURNING *),
          gone AS (DELETE FROM canned_responses WHERE id=$4 AND market_id=$3 AND EXISTS (SELECT 1 FROM upd))
     SELECT ${COLS} FROM upd`,
    [primaryText(variants), JSON.stringify(variants), mid, fromId, intoId],
  )).rows[0];
  return row ? toResponse(row) : null;
}

export async function deleteCannedResponse(market: string, id: number, viewer: CannedViewer): Promise<boolean> {
  const mid = await marketId(market);
  if (mid == null) return false;
  const conn = await db();
  const params: unknown[] = [id, mid];
  const { rowCount } = await conn.query(`DELETE FROM canned_responses WHERE id=$1 AND market_id=$2 AND ${visible(params, viewer)}`, params);
  return (rowCount ?? 0) > 0;
}

// ── Fast Reply: which canned responses to offer in a chat right now ─────────
// Owner request 2026-10-18 (LiveChat's "suggested responses"): cut first-
// response time by showing a ready canned response when an agent picks up a
// chat, without typing #. The event is the LATEST of:
//   handoff   the AI handed the chat to a human (handoff_audit)
//   transfer  the previous agent missed it and it moved on (agent_missed_log)
// and is offered only while the chat is open, with a human (AI paused), and no
// agent has replied since that event — the first agent reply ends it.
// Guard context: protects against nagging an agent mid-conversation. False
// trigger: an agent who answered from the LiveChat app (no 'agent' message
// here yet) still sees it until the reply syncs; × hides it in the console.
// Bypass: none needed — it only fills the reply box, never sends.
export interface FastReply { id: number; title: string; variants: CannedVariant[] }
export async function fastRepliesFor(market: string, convId: number, viewer: CannedViewer = SHARED_ONLY): Promise<{ event: FastReplyEvent | null; replies: FastReply[] }> {
  const mid = await marketId(market);
  if (mid == null) return { event: null, replies: [] };
  const conn = await db();
  const c = (await conn.query<{ state: string; ai_paused: boolean; brand: string | null; h: Date | null; m: Date | null; a: Date | null }>(
    `SELECT c.state, COALESCE(c.ai_paused, FALSE) ai_paused, conv_brand(c.brand_id, c.livechat_chat_id) brand,
            (SELECT max(created_at) FROM handoff_audit WHERE conversation_id = c.id) h,
            (SELECT max(at) FROM agent_missed_log WHERE conversation_id = c.id) m,
            (SELECT max(created_at) FROM messages WHERE conversation_id = c.id AND role = 'agent') a
       FROM conversations c WHERE c.id = $1 AND c.market_id = $2`, [convId, mid],
  )).rows[0];
  if (!c || c.state !== 'open' || !c.ai_paused) return { event: null, replies: [] };
  // Auto FRT Active and this chat already got the auto welcome (TKT-1013
  // follow-up, owner 2026-11-12) → no Fast Reply greeting chips. Not active,
  // or a chat with no auto welcome (risk handoff) → offered as before.
  const { getAutoFrtEnabled } = await import('../config/store.js');
  if (await getAutoFrtEnabled(market)) {
    const greeted = (await conn.query<{ g: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM messages WHERE conversation_id = $1 AND role = 'agent' AND sent_via LIKE '%:auto-frt') g", [convId])).rows[0]?.g;
    if (greeted) return { event: null, replies: [] };
  }
  const h = c.h ? +new Date(c.h) : 0;
  const m = c.m ? +new Date(c.m) : 0;
  const at = Math.max(h, m);
  if (!at || (c.a && +new Date(c.a) >= at)) return { event: null, replies: [] };
  const event: FastReplyEvent = m > h ? 'transfer' : 'handoff';
  const params: unknown[] = [mid, event, c.brand ?? ''];
  const { rows } = await conn.query<Row>(
    `SELECT ${COLS} FROM canned_responses
      WHERE market_id = $1 AND $2 = ANY(fast_reply_events) AND (company IS NULL OR lower(company) = lower($3)) AND ${visible(params, viewer)}
      ORDER BY title ASC LIMIT 5`, params,
  );
  return { event, replies: rows.map(toResponse).map((r) => ({ id: r.id, title: r.title, variants: r.variants })) };
}

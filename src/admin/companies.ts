// The master registry of valid company/brand names (market-scoped), backing
// the public chatbot widget's `company` field and the /chatbot-:company
// shareable-URL route (src/server.ts). DB-backed so a new company can be
// added from the admin page with no code deploy — replaces the previous
// hardcoded CHATBOT_COMPANIES array.
//
// Whether a company's AI content follows another company's is a separate
// concern, modeled by company_content_aliases (src/retrieval/company-alias.ts)
// — this module only owns "is this a valid company name," and reads/writes
// the alias as a convenience alongside it.
import { db } from '../db/pool.js';
import { getMarketByCode } from '../config/markets.js';

// Markets whose companies THIS market's chat server answers: the market itself
// plus every market borrowing its AI (markets.ai_market, migration 083). Used by
// every public-chat lookup below (valid name, welcome, avatar, AI name) so a
// MYR company works on the PHP chat server once MYR uses PHP's AI.
const SERVED_MARKETS_SQL = (p: string) => `market_id IN (SELECT id FROM markets WHERE code = ${p} OR ai_market = ${p})`;

/**
 * The market a chat for `company` is FILED under: the company's own market
 * when that market borrows `market`'s AI, else `market` itself. The chat still
 * runs through `market`'s pipeline — only conversations.market_id differs, so
 * it shows in the company's market's Traffic / Archive / Reports.
 */
export async function filingMarketId(market: string, company: string | null | undefined, fallbackId: number): Promise<number> {
  if (!company) return fallbackId;
  const r = await (await db()).query<{ market_id: number }>(
    `SELECT c.market_id FROM companies c JOIN markets mk ON mk.id = c.market_id
      WHERE lower(c.name) = lower($2) AND mk.ai_market = $1 LIMIT 1`,
    [market.toUpperCase(), company],
  );
  return r.rows[0]?.market_id ?? fallbackId;
}

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,49}$/;

export interface CompanyRow {
  name: string;
  sourceCompany: string | null;
  createdAt: string;
  /** Custom opening welcome message; null = the built-in greeting. */
  welcomeMessage: string | null;
  /** Short hash of the chat profile image (cache-buster); null = no image (🤖). */
  avatarVersion: string | null;
  /** Per-company AI name; null = the Settings name. */
  aiName?: string | null;
  /** Company name badge colour, #rrggbb (default black). */
  badgeColor?: string;
}

// The company list used to be a hardcoded CHATBOT_COMPANIES array in
// src/server.ts — seed it once per market so switching to a DB-backed
// registry doesn't change which companies the public widget/URL accept.
// Idempotent (no-ops once the market has ANY companies row), same shape as
// seedOwnerIfEmpty() (src/admin/users.ts). Called explicitly after
// reconcileMarketsToDb() — migrations themselves run before the `markets`
// table is populated, so this can't be seed data baked into a migration.
const DEFAULT_COMPANIES = ['Winmaya', 'YesPH', 'Luckon', 'BayPH', 'LuckPH', 'BigPH', 'ProPH', 'SpinHQ', 'RollPH', 'C9', 'Acemaya'];
export async function seedDefaultCompaniesIfEmpty(market: string): Promise<void> {
  const m = await getMarketByCode(market);
  if (!m) return;
  const conn = await db();
  const { rows } = await conn.query<{ n: string }>('SELECT count(*)::int n FROM companies WHERE market_id = $1', [m.id]);
  if (Number(rows[0]?.n ?? 0) > 0) return;
  for (const name of DEFAULT_COMPANIES) {
    await conn.query('INSERT INTO companies (market_id, name) VALUES ($1, $2) ON CONFLICT (market_id, name) DO NOTHING', [m.id, name]);
  }
}

export async function listCompanies(market: string): Promise<CompanyRow[]> {
  const m = await getMarketByCode(market);
  if (!m) return [];
  const conn = await db();
  const { rows } = await conn.query<{ name: string; source_company: string | null; created_at: string; welcome_message: string | null; avatar_v: string | null; ai_name: string | null; badge_color: string }>(
    `SELECT c.name, a.source_company, c.created_at, c.welcome_message, c.ai_name, c.badge_color,
            CASE WHEN c.chat_avatar <> '' THEN left(md5(c.chat_avatar), 10) END avatar_v
       FROM companies c
       LEFT JOIN company_content_aliases a ON a.company = c.name
      WHERE c.market_id = $1
      ORDER BY c.name`,
    [m.id],
  );
  return rows.map((r) => ({ name: r.name, sourceCompany: r.source_company, createdAt: r.created_at, welcomeMessage: r.welcome_message, avatarVersion: r.avatar_v, aiName: r.ai_name, badgeColor: r.badge_color }));
}

// Every company of a market is also a BRAND of that market (owner report
// 2026-11-13, staging: PK agent leaderpkr got "not your team's chat"). Chats
// are tagged with brands.id by company name, and team routing / claiming goes
// brand → team group. Brands were only synced from Codary, so a market's own
// companies (TEZPK, PKJEET, OROMX, VIVEMX, 789BK …) had no brand: their chats
// had no brand, could not be put in a team group in Team > Chatbots, and no
// agent could claim or be auto-assigned them. Idempotent.
export async function ensureCompanyBrands(marketId: number): Promise<void> {
  await (await db()).query(
    `INSERT INTO brands (market_id, code, name)
     SELECT c.market_id, 'company-' || regexp_replace(lower(c.name), '[^a-z0-9]+', '-', 'g'), c.name
       FROM companies c
      WHERE c.market_id = $1
        AND NOT EXISTS (SELECT 1 FROM brands b WHERE b.market_id = c.market_id AND lower(b.name) = lower(c.name))
     ON CONFLICT (market_id, code) DO NOTHING`, [marketId]);
}

export async function createCompany(
  market: string, name: string, sourceCompany?: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const trimmed = (name || '').trim();
  if (!NAME_RE.test(trimmed)) {
    return { ok: false, reason: 'Name must be 2-50 characters: letters, numbers, hyphen, or underscore only (it becomes part of the chat URL).' };
  }
  const m = await getMarketByCode(market);
  if (!m) return { ok: false, reason: 'unknown market' };
  const conn = await db();

  const src = (sourceCompany || '').trim() || null;
  if (src) {
    // A market using another market's AI may follow that market's companies.
    const { rows } = await conn.query<{ n: string }>(
      `SELECT count(*)::int n FROM companies WHERE name = $2
          AND market_id IN (SELECT $1::int UNION SELECT id FROM markets WHERE code = (SELECT ai_market FROM markets WHERE id = $1))`, [m.id, src],
    );
    if (Number(rows[0]?.n ?? 0) === 0) return { ok: false, reason: `"${src}" is not an existing company` };
  }

  // GUARD (Market menu, 2026-10-20): a company name is unique across ALL
  // markets — company_content_aliases and the /chatbot-:company URL key on the
  // name alone, so the same name in two markets would share (and delete) one
  // alias. False trigger: the same brand really runs in two markets — add it
  // with a market suffix (e.g. "SpinHQ-MY").
  const elsewhere = (await conn.query<{ code: string }>(
    'SELECT mk.code FROM companies c JOIN markets mk ON mk.id = c.market_id WHERE lower(c.name) = lower($1) AND c.market_id <> $2 LIMIT 1',
    [trimmed, m.id],
  )).rows[0];
  if (elsewhere) return { ok: false, reason: `"${trimmed}" already exists in market ${elsewhere.code} — use a different name (e.g. "${trimmed}-${market.toUpperCase()}").` };

  try {
    await conn.query('INSERT INTO companies (market_id, name) VALUES ($1, $2)', [m.id, trimmed]);
  } catch {
    return { ok: false, reason: `"${trimmed}" already exists` };
  }
  if (src) {
    await conn.query(
      `INSERT INTO company_content_aliases (company, source_company) VALUES ($1, $2)
       ON CONFLICT (company) DO UPDATE SET source_company = EXCLUDED.source_company`,
      [trimmed, src],
    );
  }
  await ensureCompanyBrands(m.id);
  invalidateCache(market);
  return { ok: true };
}

export async function deleteCompany(market: string, name: string): Promise<void> {
  const m = await getMarketByCode(market);
  if (!m) return;
  const conn = await db();
  await conn.query('DELETE FROM companies WHERE market_id = $1 AND name = $2', [m.id, name]);
  await conn.query('DELETE FROM company_content_aliases WHERE company = $1', [name]);
  invalidateCache(market);
}

// In-process cache of the valid-name set per market, keyed lowercase (for
// case-insensitive lookups) with the original casing preserved as the value
// (returned to callers, shown in URLs/pages). Cleared explicitly by
// createCompany/deleteCompany above rather than left to expire, so a company
// the admin just added is usable immediately.
const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { byLower: Map<string, string>; at: number }>();

// Clears every market: a market's set also holds the companies of markets
// borrowing its AI, so a MYR add must refresh PH's set too.
function invalidateCache(_market: string): void {
  cache.clear();
}
/** For src/admin/markets.ts: a market's AI switched on/off changes which names each server accepts. */
export function clearCompanyNameCache(): void {
  cache.clear();
}

async function loadNames(market: string): Promise<Map<string, string>> {
  const hit = cache.get(market);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.byLower;
  const m = await getMarketByCode(market);
  const byLower = new Map<string, string>();
  if (m) {
    const conn = await db();
    const { rows } = await conn.query<{ name: string }>(`SELECT name FROM companies WHERE ${SERVED_MARKETS_SQL('$1')}`, [market.toUpperCase()]);
    for (const r of rows) byLower.set(r.name.toLowerCase(), r.name);
  }
  cache.set(market, { byLower, at: Date.now() });
  return byLower;
}

// DB-backed replacement for the old hardcoded-array normalizeCompany() in
// src/server.ts — same case-insensitive-match, canonical-casing-return
// contract.
export async function normalizeCompanyDb(market: string, value?: string): Promise<string | undefined> {
  const raw = (value || '').trim();
  if (!raw) return undefined;
  const byLower = await loadNames(market);
  return byLower.get(raw.toLowerCase());
}

// ── Per-company chat branding (owner request 2026-10-03) ────────────────────
// The bot's opening welcome message and profile image, set on the Companies
// page. GUARD: the image must be a PNG/JPEG/WebP/GIF data URI of at most
// MAX_AVATAR_BYTES — it is served publicly on the chat page and inlined in no
// HTML, so an SVG (script-capable) is never accepted. False trigger: a large
// photo — resize/compress it (a 256×256 logo is ~30 KB) and upload again.
export const MAX_WELCOME_CHARS = 500;
export const MAX_AI_NAME_CHARS = 40;
const MAX_AVATAR_BYTES = 1_000_000;
const AVATAR_RE = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/;

export async function updateCompanyBranding(
  market: string, name: string,
  patch: { welcomeMessage?: string | null; chatAvatar?: string | null; aiName?: string | null; badgeColor?: string | null },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const m = await getMarketByCode(market);
  if (!m) return { ok: false, reason: 'unknown market' };
  const sets: string[] = [];
  const vals: unknown[] = [m.id, name];
  if (patch.welcomeMessage !== undefined) {
    const w = (patch.welcomeMessage ?? '').trim();
    if (w.length > MAX_WELCOME_CHARS) return { ok: false, reason: `Welcome message is too long (max ${MAX_WELCOME_CHARS} characters).` };
    vals.push(w || null); sets.push(`welcome_message = $${vals.length}`);
  }
  if (patch.aiName !== undefined) {
    const n = (patch.aiName ?? '').trim().replace(/\s+/g, ' ');
    if (n.length > MAX_AI_NAME_CHARS) return { ok: false, reason: `AI name is too long (max ${MAX_AI_NAME_CHARS} characters).` };
    if (n && !/^[\p{L}\p{N} .'’-]+$/u.test(n)) return { ok: false, reason: 'AI name can only use letters, numbers, spaces, dots, apostrophes and dashes.' };
    vals.push(n || null); sets.push(`ai_name = $${vals.length}`);
  }
  if (patch.badgeColor !== undefined) {
    const c = (patch.badgeColor || '#000000').trim().toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(c)) return { ok: false, reason: 'Badge colour must be a colour like #1d4ed8.' };
    vals.push(c); sets.push(`badge_color = $${vals.length}`);
  }
  if (patch.chatAvatar !== undefined) {
    const a = patch.chatAvatar || null;
    if (a && !AVATAR_RE.test(a)) return { ok: false, reason: 'Profile image must be a PNG, JPG, WebP or GIF.' };
    if (a && Math.floor((a.length - a.indexOf(',') - 1) * 3 / 4) > MAX_AVATAR_BYTES) return { ok: false, reason: 'Profile image is too large (max 1 MB).' };
    vals.push(a); sets.push(`chat_avatar = $${vals.length}`);
  }
  if (!sets.length) return { ok: true };
  const r = await (await db()).query(`UPDATE companies SET ${sets.join(', ')} WHERE market_id = $1 AND name = $2`, vals);
  return r.rowCount ? { ok: true } : { ok: false, reason: 'unknown company' };
}

/** Badge colour per company name (lower-cased) — every console view's brand badge. */
export async function brandColors(market: string): Promise<Record<string, string>> {
  const { rows } = await (await db()).query<{ name: string; badge_color: string }>(
    `SELECT c.name, c.badge_color FROM companies c JOIN markets m ON m.id = c.market_id WHERE m.code = $1`, [market.toUpperCase()]);
  return Object.fromEntries(rows.map((r) => [r.name.toLowerCase(), r.badge_color]));
}

/** The company's own AI agent name, or null → the global Settings name (getAiName). */
export async function getCompanyAiName(market: string, company?: string | null): Promise<string | null> {
  if (!company) return null;
  const m = await getMarketByCode(market);
  if (!m) return null;
  const r = await (await db()).query<{ n: string | null }>(
    `SELECT ai_name n FROM companies WHERE ${SERVED_MARKETS_SQL('$1')} AND lower(name) = lower($2)`, [market.toUpperCase(), company],
  );
  return r.rows[0]?.n?.trim() || null;
}

/** The company's custom welcome message, or null for the built-in greeting. */
export async function getCompanyWelcome(market: string, company?: string | null): Promise<string | null> {
  if (!company) return null;
  const m = await getMarketByCode(market);
  if (!m) return null;
  const r = await (await db()).query<{ w: string | null }>(
    `SELECT welcome_message w FROM companies WHERE ${SERVED_MARKETS_SQL('$1')} AND lower(name) = lower($2)`, [market.toUpperCase(), company],
  );
  return r.rows[0]?.w?.trim() || null;
}

/** The company's chat profile image (data URI) or null. */
export async function getCompanyAvatar(market: string, company: string): Promise<string | null> {
  const m = await getMarketByCode(market);
  if (!m) return null;
  const r = await (await db()).query<{ a: string | null }>(
    `SELECT chat_avatar a FROM companies WHERE ${SERVED_MARKETS_SQL('$1')} AND lower(name) = lower($2) AND chat_avatar <> ''`, [market.toUpperCase(), company],
  );
  return r.rows[0]?.a ?? null;
}

/** Fills {agent} / {company} in a custom welcome message. */
export function renderWelcome(template: string, company: string | undefined, agentName: string | undefined): string {
  return template
    .replace(/\{agent\}/gi, agentName || 'your support assistant')
    .replace(/\{company\}/gi, (company || '').trim() || 'our')
    .trim();
}

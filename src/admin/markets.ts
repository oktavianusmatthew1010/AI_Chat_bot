// Market menu (owner request 2026-10-20): list the markets, add a new one and
// rename it. Each market owns its companies (src/admin/companies.ts, already
// market-scoped) and its dashboard data (reports filter on markets.code).
//
// This server's pipeline runs ONE market (instanceMarket(), MARKET_CODE). A
// market added here has no AI of its own; by default it BORROWS this server's
// AI (markets.ai_market, migration 083): its companies' chat URLs work here,
// answered with this market's knowledge, rules and back office, and the chats
// are filed under the company's own market. Its own AI = own config + BO
// adapter + instance (CLAUDE.md "Adding a new market").
import { db } from '../db/pool.js';
import { instanceMarket } from '../config/env.js';
import { clearCompanyNameCache } from './companies.js';
import { getConfig, setConfig } from '../config/store.js';

// Company type (owner 2026-11-17): what business the market's companies are —
// stored as config business_description and swapped into every AI prompt in
// place of the casino wording (src/llm/business.ts). '' = online casino (the
// prompts as written). Max 200 chars (the prompt keeps the first 200).
const MAX_BUSINESS = 200;
function cleanBusiness(v: unknown): string | { error: string } {
  if (typeof v !== 'string') return { error: 'Company type must be text.' };
  const t = v.trim().replace(/\s+/g, ' ');
  return t.length > MAX_BUSINESS ? { error: `Company description is too long (max ${MAX_BUSINESS} characters).` } : t;
}

export interface MarketRow {
  code: string;
  name: string;
  defaultLang: string;
  companies: number;
  conversations: number;
  live: boolean;
  /** Market whose AI answers this market's chats (null = none): its companies get a chat URL on that market's server. */
  aiMarket: string | null;
  /** This server answers chats for this market's companies (live, or borrowing this server's AI). */
  servedHere: boolean;
  /** Company type for the AI ('' = online casino, the default prompts). */
  businessDescription: string;
  createdAt: string;
}

// GUARD: the code becomes part of every /admin/api/markets/:market URL and is
// matched upper-case everywhere — 2-5 capital letters only. False trigger: a
// code with a digit or dash ("PH-2") — pick letters only (e.g. "PHB").
const CODE_RE = /^[A-Z]{2,5}$/;
// GUARD: only languages the bot can answer in (src/pipeline/stages/market-lang.ts
// LocalCode). Protects against a free-typed code ("vi", "eng") silently falling
// back to Tagalog (owner 2026-11-17: Kaizen greeted "Hello po!"). False
// trigger: a language not in the list — it must be added to market-lang.ts first.
const SUPPORTED_LANGS = ['en', 'id', 'ms', 'th', 'es', 'bn', 'ur', 'tl'];
const LANG_RE = { test: (l: string) => SUPPORTED_LANGS.includes(l) };
const LANG_ERR = `Customer language must be one of: ${SUPPORTED_LANGS.join(', ')}.`;
const MAX_NAME = 40;

export async function listMarkets(): Promise<MarketRow[]> {
  const live = instanceMarket().toUpperCase();
  const { rows } = await (await db()).query<{ code: string; name: string; default_lang: string; ai_market: string | null; companies: number; conversations: number; created_at: string }>(
    `SELECT m.code, m.name, m.default_lang, m.ai_market, m.created_at,
            (SELECT count(*)::int FROM companies c WHERE c.market_id = m.id) companies,
            (SELECT count(*)::int FROM conversations v WHERE v.market_id = m.id) conversations
       FROM markets m ORDER BY m.id`,
  );
  const biz = await Promise.all(rows.map((r) => getConfig<unknown>(r.code, 'business_description').catch(() => null)));
  return rows.map((r, i) => ({ code: r.code, name: r.name, defaultLang: r.default_lang, companies: r.companies, conversations: r.conversations, live: r.code === live, aiMarket: r.code === live ? null : r.ai_market, servedHere: r.code === live || r.ai_market === live, businessDescription: typeof biz[i] === 'string' ? (biz[i] as string) : '', createdAt: r.created_at }));
}

function checkName(name: string): string | null {
  if (!name) return 'Market name is required.';
  if (name.length > MAX_NAME) return `Market name is too long (max ${MAX_NAME} characters).`;
  return null;
}

export async function createMarket(input: { code?: string; name?: string; defaultLang?: string; businessDescription?: string }, by = 'owner'): Promise<{ ok: true; market: MarketRow } | { ok: false; reason: string }> {
  const code = (input.code ?? '').trim().toUpperCase();
  const name = (input.name ?? '').trim().replace(/\s+/g, ' ');
  const lang = (input.defaultLang ?? 'id').trim().toLowerCase() || 'id';
  if (!CODE_RE.test(code)) return { ok: false, reason: 'Market code must be 2-5 letters (e.g. MY, PK).' };
  const bad = checkName(name);
  if (bad) return { ok: false, reason: bad };
  if (!LANG_RE.test(lang)) return { ok: false, reason: LANG_ERR };
  const biz = cleanBusiness(input.businessDescription ?? '');
  if (typeof biz !== 'string') return { ok: false, reason: biz.error };
  const conn = await db();
  const r = await conn.query(
    // Owner decision 2026-10-20: a new market starts on this server's AI (see migration 083).
    'INSERT INTO markets (code, name, default_lang, ai_market) VALUES ($1, $2, $3, $4) ON CONFLICT (code) DO NOTHING', [code, name, lang, instanceMarket().toUpperCase()],
  );
  if (!r.rowCount) return { ok: false, reason: `Market "${code}" already exists.` };
  if (biz) await setConfig(code, 'business_description', biz, by);
  const market = (await listMarkets()).find((m) => m.code === code)!;
  return { ok: true, market };
}

export async function updateMarket(code: string, patch: { name?: string; defaultLang?: string; aiMarket?: string | null; businessDescription?: string }, by = 'owner'): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (patch.businessDescription !== undefined) {
    const biz = cleanBusiness(patch.businessDescription);
    if (typeof biz !== 'string') return { ok: false, reason: biz.error };
    const exists = (await (await db()).query('SELECT 1 FROM markets WHERE code = $1', [code.toUpperCase()])).rowCount;
    if (!exists) return { ok: false, reason: `Market "${code}" not found.` };
    await setConfig(code, 'business_description', biz, by);
    const { name: _n, defaultLang: _d, aiMarket: _a } = patch;
    if (_n === undefined && _d === undefined && _a === undefined) return { ok: true };
  }
  const sets: string[] = [];
  const vals: unknown[] = [code.toUpperCase()];
  if (patch.name !== undefined) {
    const name = patch.name.trim().replace(/\s+/g, ' ');
    const bad = checkName(name);
    if (bad) return { ok: false, reason: bad };
    vals.push(name); sets.push(`name = $${vals.length}`);
  }
  if (patch.defaultLang !== undefined) {
    const lang = patch.defaultLang.trim().toLowerCase();
    if (!LANG_RE.test(lang)) return { ok: false, reason: LANG_ERR };
    vals.push(lang); sets.push(`default_lang = $${vals.length}`);
  }
  // GUARD (borrowed AI): a market can only use THIS server's market AI, or none.
  // Protects against a chain/loop (MY → PK → MY) and against pointing at a
  // market whose chat server isn't this one. False trigger: wanting a market on
  // another server's AI — set it on that server's console.
  if (patch.aiMarket !== undefined) {
    const live = instanceMarket().toUpperCase();
    const ai = patch.aiMarket ? patch.aiMarket.toUpperCase() : null;
    if (code.toUpperCase() === live) return { ok: false, reason: 'This market runs its own AI.' };
    if (ai !== null && ai !== live) return { ok: false, reason: `A market can only use the ${live} AI on this server.` };
    vals.push(ai); sets.push(`ai_market = $${vals.length}`);
  }
  if (!sets.length) return { ok: true };
  const r = await (await db()).query(`UPDATE markets SET ${sets.join(', ')} WHERE code = $1`, vals);
  if (patch.aiMarket !== undefined) clearCompanyNameCache();
  return r.rowCount ? { ok: true } : { ok: false, reason: 'unknown market' };
}

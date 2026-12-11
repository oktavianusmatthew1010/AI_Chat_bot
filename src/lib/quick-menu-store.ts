// Suggested Services menu per market / per brand (owner 2026-11-16).
// Which menu a chat gets:
//   1. the brand's own copy (quick_menus.company_id = the company), else
//   2. its market's menu (quick_menus.company_id IS NULL), else
//   3. the built-in tree (src/lib/quick-menu.ts) — ONLY for the home market
//      (markets.ai_market IS NULL). A market that borrows this server's AI gets
//      no menu until one is saved: the built-in tree offers GCash / PayMaya,
//      which BDT / PKR / MXN / THB members cannot use.
// Edited in Team > Suggested Services (src/admin/api.ts quick-menu routes).
import { db } from '../db/pool.js';
import { QUICK_MENU, validateMenu, type MenuNode } from './quick-menu.js';

export type MenuSource = 'brand' | 'market' | 'builtin' | 'none';
interface Resolved { tree: MenuNode[]; source: MenuSource }

const TTL_MS = 60_000;
const cache = new Map<string, { at: number; v: Resolved }>();
export function clearQuickMenuCache(): void { cache.clear(); }

interface MarketRow { id: number; code: string; home: boolean }
async function marketByCode(code: string): Promise<MarketRow | null> {
  const r = (await (await db()).query<MarketRow>(
    'SELECT id, code, ai_market IS NULL AS home FROM markets WHERE upper(code) = upper($1)', [code],
  )).rows[0];
  return r ?? null;
}
/** The company row (id + market) for a chat's company name. The widget sends
 *  this server's market for every company, so a name found under the given
 *  market wins, then one in a market borrowing its AI, then any. */
async function companyRow(company: string, market?: string | null): Promise<{ id: number; market: MarketRow } | null> {
  const r = (await (await db()).query<{ id: number; mid: number; code: string; home: boolean }>(
    `SELECT c.id, m.id mid, m.code, m.ai_market IS NULL AS home
       FROM companies c JOIN markets m ON m.id = c.market_id
      WHERE lower(c.name) = lower($1)
      ORDER BY (upper(m.code) = upper($2)) DESC, (upper(COALESCE(m.ai_market, '')) = upper($2)) DESC, c.id
      LIMIT 1`, [company, market ?? ''],
  )).rows[0];
  return r ? { id: r.id, market: { id: r.mid, code: r.code, home: r.home } } : null;
}

async function marketLang(marketId: number): Promise<string> {
  const r = (await (await db()).query<{ code: string; name: string; default_lang: string | null }>('SELECT code, name, default_lang FROM markets WHERE id = $1', [marketId])).rows[0];
  if (!r) return 'tl';
  const { localLangFor } = await import('../pipeline/stages/market-lang.js');
  return localLangFor(r.code, r.name, r.default_lang).code;
}

async function storedTree(marketId: number, companyId: number | null): Promise<MenuNode[] | null> {
  const r = (await (await db()).query<{ tree: unknown }>(
    companyId == null
      ? 'SELECT tree FROM quick_menus WHERE market_id = $1 AND company_id IS NULL'
      : 'SELECT tree FROM quick_menus WHERE company_id = $1',
    [companyId ?? marketId],
  )).rows[0];
  if (!r) return null;
  const v = validateMenu(r.tree);
  return v.ok ? v.tree : null; // a row edited by hand into something invalid is ignored
}

async function resolve(market: MarketRow, companyId: number | null): Promise<Resolved> {
  if (companyId != null) {
    const own = await storedTree(market.id, companyId);
    if (own) return { tree: own, source: 'brand' };
  }
  const mk = await storedTree(market.id, null);
  if (mk) return { tree: mk, source: 'market' };
  return market.home ? { tree: QUICK_MENU, source: 'builtin' } : { tree: [], source: 'none' };
}

/** The menu a chat for `company` shows (empty = show no menu). `market` is the
 *  market the chat came in on; without a company it is that market's menu. */
export async function menuForCompany(company: string | null | undefined, market?: string | null): Promise<MenuNode[]> {
  const key = `${(company ?? '').toLowerCase()}|${(market ?? '').toUpperCase()}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.v.tree;
  let v: Resolved = { tree: QUICK_MENU, source: 'builtin' };
  let mk: MarketRow | null = null;
  try {
    const c = company ? await companyRow(company, market) : null;
    if (c) { mk = c.market; v = await resolve(c.market, c.id); }
    else if (market) { mk = await marketByCode(market); if (mk) v = await resolve(mk, null); }
  } catch {
    // DB hiccup: the built-in tree (what every chat showed before this feature)
  }
  // An English market shows its menu in English (owner 2026-12-05): a menu
  // saved from the Indonesian starter pack is translated (cached, never throws).
  if (mk && v.tree.length && (await marketLang(mk.id)) === 'en') {
    const { menuInEnglish } = await import('./quick-menu-l10n.js');
    v = { ...v, tree: await menuInEnglish(v.tree) };
  }
  cache.set(key, { at: Date.now(), v });
  return v.tree;
}

/** Telegram chat key telegram:<brandId>:<chatId> (or telegram:<chatId> for
 *  the global bot) → that brand's menu. */
export async function menuForTelegramChat(chatKey: string, market?: string | null): Promise<MenuNode[]> {
  const parts = chatKey.split(':');
  if (parts.length < 3) return menuForCompany(null, market);
  const brandId = Number(parts[1]);
  if (!Number.isInteger(brandId)) return menuForCompany(null, market);
  try {
    const b = (await (await db()).query<{ name: string; code: string }>(
      'SELECT b.name, m.code FROM brands b JOIN markets m ON m.id = b.market_id WHERE b.id = $1', [brandId],
    )).rows[0];
    return b ? menuForCompany(b.name, b.code) : menuForCompany(null, market);
  } catch { return menuForCompany(null, market); }
}

// ── Admin (Team > Suggested Services) ──
export interface MenuConfig {
  tree: MenuNode[]; source: MenuSource; updatedBy: string | null; updatedAt: string | null;
  /** Companies of this market that use their own copy. */
  customised: string[];
}
async function adminTarget(market: string, company?: string | null): Promise<{ market: MarketRow; companyId: number | null } | { error: string }> {
  const m = await marketByCode(market);
  if (!m) return { error: 'market not found' };
  if (!company) return { market: m, companyId: null };
  const c = (await (await db()).query<{ id: number }>(
    'SELECT id FROM companies WHERE market_id = $1 AND lower(name) = lower($2)', [m.id, company],
  )).rows[0];
  return c ? { market: m, companyId: c.id } : { error: `${company} is not a brand of ${m.code}` };
}

export async function getMenuConfig(market: string, company?: string | null): Promise<MenuConfig | { error: string }> {
  const t = await adminTarget(market, company);
  if ('error' in t) return t;
  const conn = await db();
  const v = await resolve(t.market, t.companyId);
  const row = (await conn.query<{ updated_by: string | null; updated_at: Date }>(
    t.companyId == null
      ? 'SELECT updated_by, updated_at FROM quick_menus WHERE market_id = $1 AND company_id IS NULL'
      : 'SELECT updated_by, updated_at FROM quick_menus WHERE company_id = $1',
    [t.companyId ?? t.market.id],
  )).rows[0];
  const customised = (await conn.query<{ name: string }>(
    'SELECT c.name FROM quick_menus q JOIN companies c ON c.id = q.company_id WHERE q.market_id = $1 ORDER BY c.name', [t.market.id],
  )).rows.map((r) => r.name);
  const own = t.companyId == null ? v.source === 'market' : v.source === 'brand';
  return { tree: v.tree, source: v.source, updatedBy: own ? row?.updated_by ?? null : null, updatedAt: own && row ? new Date(row.updated_at).toISOString() : null, customised };
}

export async function saveMenu(market: string, company: string | null | undefined, tree: unknown, by: string | null): Promise<{ ok: true } | { ok: false; reason: string }> {
  const v = validateMenu(tree);
  if (!v.ok) return v;
  const t = await adminTarget(market, company);
  if ('error' in t) return { ok: false, reason: t.error };
  const conn = await db();
  if (t.companyId == null) {
    await conn.query(
      `INSERT INTO quick_menus (market_id, company_id, tree, updated_by) VALUES ($1, NULL, $2, $3)
       ON CONFLICT (market_id) WHERE company_id IS NULL DO UPDATE SET tree = EXCLUDED.tree, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [t.market.id, JSON.stringify(v.tree), by],
    );
  } else {
    await conn.query(
      `INSERT INTO quick_menus (market_id, company_id, tree, updated_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (company_id) WHERE company_id IS NOT NULL DO UPDATE SET tree = EXCLUDED.tree, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [t.market.id, t.companyId, JSON.stringify(v.tree), by],
    );
  }
  clearQuickMenuCache();
  return { ok: true };
}

/** Removes a brand's copy (it uses the market menu again), or the market menu
 *  (the market goes back to the built-in tree / no menu). */
export async function deleteMenu(market: string, company?: string | null): Promise<{ ok: true; removed: boolean } | { ok: false; reason: string }> {
  const t = await adminTarget(market, company);
  if ('error' in t) return { ok: false, reason: t.error };
  const r = t.companyId == null
    ? await (await db()).query('DELETE FROM quick_menus WHERE market_id = $1 AND company_id IS NULL', [t.market.id])
    : await (await db()).query('DELETE FROM quick_menus WHERE company_id = $1', [t.companyId]);
  clearQuickMenuCache();
  return { ok: true, removed: (r.rowCount ?? 0) > 0 };
}

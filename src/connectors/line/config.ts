// LINE Official Account config. Owner 2026-11-11: every COMPANY (brand) has its
// own OA — companies.line_* (migration 101), webhook /line/webhook/c/<id>.
// The market-level OA of migration 100 is kept read-only for chats already
// keyed by market (line:<market>:<user>). Cached briefly so a busy chat doesn't
// hit the DB on every send. Secret / token are never logged or returned by the API.
import { db } from '../../db/pool.js';
import { LineBotClient } from './client.js';
import { lineMarketIdOf, lineCompanyIdOf } from './normalize.js';

export interface LineConfig {
  marketId: number;
  marketCode: string;
  secret: string | null;
  token: string | null;
  company: string | null;
  enabled: boolean;
}
/** One company's OA. */
export interface CompanyLineConfig extends LineConfig {
  companyId: number;
  company: string;
  aiMarket: string | null;
  botUserId: string | null;
  /** The owner's URL that gets a copy of every verified event (null = none). */
  forwardUrl: string | null;
}

const cache = new Map<string, { at: number; cfg: LineConfig | CompanyLineConfig | null }>();
const TTL_MS = 30_000;
function cached<T extends LineConfig | CompanyLineConfig>(key: string): T | null | undefined {
  const hit = cache.get(key);
  return hit && Date.now() - hit.at < TTL_MS ? (hit.cfg as T | null) : undefined;
}

async function loadMarket(where: 'id' | 'code', key: string | number): Promise<LineConfig | null> {
  const ck = `m:${where}:${String(key).toUpperCase()}`;
  const hit = cached<LineConfig>(ck);
  if (hit !== undefined) return hit;
  const r = (await (await db()).query<{ id: number; code: string; line_channel_secret: string | null; line_channel_token: string | null; line_company: string | null; line_enabled: boolean }>(
    `SELECT id, code, line_channel_secret, line_channel_token, line_company, line_enabled FROM markets WHERE ${where === 'id' ? 'id = $1' : 'upper(code) = upper($1)'}`,
    [key],
  )).rows[0];
  const cfg = r ? { marketId: r.id, marketCode: r.code, secret: r.line_channel_secret, token: r.line_channel_token, company: r.line_company, enabled: !!r.line_enabled } : null;
  cache.set(ck, { at: Date.now(), cfg });
  return cfg;
}

export async function lineConfigByCompanyId(companyId: number): Promise<CompanyLineConfig | null> {
  const ck = `c:${companyId}`;
  const hit = cached<CompanyLineConfig>(ck);
  if (hit !== undefined) return hit;
  const r = (await (await db()).query<{ id: number; name: string; market_id: number; code: string; ai_market: string | null; line_channel_secret: string | null; line_channel_token: string | null; line_enabled: boolean; line_bot_user_id: string | null; line_forward_url: string | null }>(
    `SELECT c.id, c.name, c.market_id, m.code, m.ai_market, c.line_channel_secret, c.line_channel_token, c.line_enabled, c.line_bot_user_id, c.line_forward_url
       FROM companies c JOIN markets m ON m.id = c.market_id WHERE c.id = $1`, [companyId],
  )).rows[0];
  const cfg = r ? {
    companyId: r.id, company: r.name, marketId: r.market_id, marketCode: r.code, aiMarket: r.ai_market,
    secret: r.line_channel_secret, token: r.line_channel_token, enabled: !!r.line_enabled, botUserId: r.line_bot_user_id, forwardUrl: r.line_forward_url,
  } : null;
  cache.set(ck, { at: Date.now(), cfg });
  return cfg;
}

export const lineConfigByCode = (code: string) => loadMarket('code', code);
export const lineConfigById = (id: number) => loadMarket('id', id);
export function _clearLineConfigCache(): void { cache.clear(); }

/** The client for a LINE chat: its company's OA (line:<market>:<company>:<user>), else the old market OA. */
export async function lineClientForChat(chatKey: string): Promise<LineBotClient | null> {
  const companyId = lineCompanyIdOf(chatKey);
  if (companyId != null) {
    const c = await lineConfigByCompanyId(companyId);
    return c?.token ? new LineBotClient(c.marketId, c.token) : null;
  }
  const id = lineMarketIdOf(chatKey);
  if (id == null) return null;
  const cfg = await lineConfigById(id);
  return cfg?.token ? new LineBotClient(cfg.marketId, cfg.token) : null;
}

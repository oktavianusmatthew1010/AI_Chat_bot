// Team → LINE (owner 2026-11-11): ONE LINE Official Account PER COMPANY of the
// market — channel secret + access token (write-only: never returned, never
// logged), on/off. LINE always calls our endpoint /line/webhook/c/<company id>;
// an optional forward URL (JAI88: the owner's Cloudflare Worker that syncs
// data) gets a copy of every verified event — untouched body + X-Line-Signature.
// Saving a token checks it with LINE (/v2/bot/info); switching on / replacing
// the token registers our endpoint with LINE.
import { db } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { LineBotClient } from '../connectors/line/client.js';
import { lineConfigByCompanyId, _clearLineConfigCache } from '../connectors/line/config.js';
import { isOaId, parseOaChatLink } from '../connectors/line/oa-manager.js';
import { lineCompanyIdOf, lineUserId } from '../connectors/line/normalize.js';

export interface CompanyLine {
  id: number;
  name: string;
  hasSecret: boolean;
  hasToken: boolean;
  enabled: boolean;
  /** Our endpoint for this company (relative path; the console prefixes the public chat host). */
  endpointPath: string;
  /** The owner's URL that gets a copy of every verified event (null = none). */
  forwardUrl: string | null;
  bot: { displayName?: string; basicId?: string } | null;
  /** Replies through chat.line.biz (free; owner 2026-11-13). The cookie is write-only: only whether one is saved. */
  oa: { enabled: boolean; botId: string | null; hasCookie: boolean; okAt: string | null; failedAt: string | null; error: string | null; linkedChats: number };
  /** What LINE has on file right now. */
  lineWebhook: { endpoint?: string; active?: boolean } | null;
  error?: string;
}

const endpointPath = (id: number) => `/line/webhook/c/${id}`;
const clean = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/Bearer\s+\S+/g, 'Bearer ***').slice(0, 200);

export async function listCompanyLines(market: string): Promise<{ market: string; companies: CompanyLine[] } | null> {
  const m = (await (await db()).query<{ id: number; code: string }>('SELECT id, code FROM markets WHERE upper(code) = upper($1)', [market])).rows[0];
  if (!m) return null;
  const ids = (await (await db()).query<{ id: number }>('SELECT id FROM companies WHERE market_id = $1 ORDER BY name', [m.id])).rows.map((r) => r.id);
  const companies: CompanyLine[] = [];
  for (const id of ids) {
    const c = (await lineConfigByCompanyId(id))!;
    const o = (await (await db()).query<{ line_oa_enabled: boolean; line_oa_bot_id: string | null; has_cookie: boolean; ok_at: string | null; failed_at: string | null; line_oa_error: string | null; linked: string }>(
      `SELECT line_oa_enabled, line_oa_bot_id, line_oa_cookie IS NOT NULL has_cookie,
              to_char(line_oa_ok_at,'YYYY-MM-DD"T"HH24:MI:SSZ') ok_at, to_char(line_oa_failed_at,'YYYY-MM-DD"T"HH24:MI:SSZ') failed_at, line_oa_error,
              (SELECT count(*) FROM line_oa_chats WHERE company_id = companies.id) linked
         FROM companies WHERE id = $1`, [id])).rows[0]!;
    const oa = { enabled: o.line_oa_enabled, botId: o.line_oa_bot_id, hasCookie: o.has_cookie, okAt: o.ok_at, failedAt: o.failed_at, error: o.line_oa_error, linkedChats: Number(o.linked) };
    const row: CompanyLine = { id, name: c.company, hasSecret: !!c.secret, hasToken: !!c.token, enabled: c.enabled, endpointPath: endpointPath(id), forwardUrl: c.forwardUrl, bot: null, oa, lineWebhook: null };
    if (c.token) {
      const client = new LineBotClient(c.marketId, c.token);
      try {
        const info = await client.botInfo();
        row.bot = { displayName: info.displayName, basicId: info.basicId };
        row.lineWebhook = await client.webhookInfo().catch(() => null);
      } catch (err) { row.error = clean(err); }
    }
    companies.push(row);
  }
  return { market: m.code, companies };
}

export interface CompanyLineSave {
  secret?: string | null;
  token?: string | null;
  enabled?: boolean;
  /** The owner's URL that gets a copy of every event ('' / null = none). */
  forwardUrl?: string | null;
  /** Our public endpoint for this company (the console builds it from the public chat host). */
  endpointUrl?: string;
  /** chat.line.biz replies: on/off, the OA's chat.line.biz id, the login cookie (write-only; '' / null clears). */
  oaEnabled?: boolean;
  oaBotId?: string | null;
  oaCookie?: string | null;
}

export async function saveCompanyLine(market: string, companyId: number, b: CompanyLineSave): Promise<{ ok: true } | { ok: false; reason: string }> {
  const conn = await db();
  const c = await lineConfigByCompanyId(companyId);
  if (!c || c.marketCode.toUpperCase() !== market.toUpperCase()) return { ok: false, reason: 'unknown company for this market' };
  const sets: string[] = [];
  const vals: unknown[] = [companyId];
  const set = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };

  if (b.secret !== undefined) {
    const v = b.secret?.trim() || null;
    if (v && !/^[0-9a-f]{32}$/i.test(v)) return { ok: false, reason: 'Channel secret must be the 32-character hex value from the LINE console' };
    set('line_channel_secret', v);
  }
  const token = b.token === undefined ? c.token : (b.token?.trim() || null);
  if (b.token !== undefined) {
    if (token && !/^[A-Za-z0-9+/=._-]{40,}$/.test(token)) return { ok: false, reason: 'Invalid channel access token format' };
    let botUserId: string | null = null;
    if (token) {
      try { botUserId = (await new LineBotClient(c.marketId, token).botInfo()).userId ?? null; } catch { return { ok: false, reason: 'LINE rejected this channel access token' }; }
      // GUARD: one OA = one company. Two brands on one OA would answer each
      // other's members with the wrong brand. False trigger: moving an OA to
      // another company — clear it on the old company first (bypass).
      if (botUserId) {
        const other = (await conn.query<{ name: string }>('SELECT name FROM companies WHERE line_bot_user_id = $1 AND id <> $2', [botUserId, companyId])).rows[0];
        if (other) return { ok: false, reason: `This LINE account is already linked to ${other.name} — remove it there first` };
      }
    }
    set('line_channel_token', token);
    set('line_bot_user_id', botUserId);
  }
  if (b.forwardUrl !== undefined) {
    const f = b.forwardUrl?.trim() || null;
    if (f && !/^https:\/\/[^\s]+$/i.test(f)) return { ok: false, reason: 'The copy URL must be an https:// address' };
    if (f && f.includes(endpointPath(companyId))) return { ok: false, reason: 'The copy URL cannot be this brand\'s own AICS endpoint' };
    set('line_forward_url', f);
  }
  if (b.enabled !== undefined) set('line_enabled', !!b.enabled);
  const oaNow = (await conn.query<{ line_oa_bot_id: string | null; has_cookie: boolean }>('SELECT line_oa_bot_id, line_oa_cookie IS NOT NULL has_cookie FROM companies WHERE id = $1', [companyId])).rows[0]!;
  let oaBot = oaNow.line_oa_bot_id;
  let oaCookie = oaNow.has_cookie;
  if (b.oaBotId !== undefined) {
    const v = b.oaBotId?.trim() || null;
    const parsed = v ? (parseOaChatLink(v)?.botId ?? (isOaId(v) ? v : null)) : null;
    if (v && !parsed) return { ok: false, reason: 'chat.line.biz account id: paste the U… id (or any chat link) from the chat.line.biz address bar' };
    set('line_oa_bot_id', parsed); oaBot = parsed;
  }
  if (b.oaCookie !== undefined) {
    const v = b.oaCookie?.replace(/^\s*cookie:\s*/i, '').trim() || null;
    if (v && (v.length > 8000 || /[\r\n]/.test(v) || !/(?:^|;\s*)(?:__Host-chat-ses|ses)=/.test(v))) return { ok: false, reason: 'Paste the whole Cookie value from chat.line.biz (it contains ses=…)' };
    set('line_oa_cookie', v); oaCookie = !!v;
    if (v) { set('line_oa_error', null); set('line_oa_failed_at', null); }
  }
  if (b.oaEnabled !== undefined) {
    if (b.oaEnabled && (!oaBot || !oaCookie)) return { ok: false, reason: 'Set the chat.line.biz account id and login cookie before turning it on' };
    set('line_oa_enabled', !!b.oaEnabled);
  }
  const secretAfter = b.secret !== undefined ? (b.secret?.trim() || null) : c.secret;
  const enabledAfter = b.enabled ?? c.enabled;
  if (enabledAfter && (!secretAfter || !token)) return { ok: false, reason: 'Set the channel secret and access token before turning LINE on' };
  // Point the OA at our endpoint when switching on or replacing the token.
  if (token && enabledAfter && (b.token !== undefined || b.enabled === true)) {
    const ours = b.endpointUrl ?? '';
    if (!/^https:\/\//i.test(ours) || !ours.endsWith(endpointPath(companyId))) return { ok: false, reason: 'A public HTTPS endpoint for this company is required' };
    try { await new LineBotClient(c.marketId, token).setWebhook(ours); } catch (err) {
      logger.warn({ companyId, err: clean(err) }, 'line: setting the webhook failed');
      return { ok: false, reason: 'LINE did not accept the webhook URL' };
    }
  }
  if (sets.length) await conn.query(`UPDATE companies SET ${sets.join(', ')} WHERE id = $1`, vals);
  // LINE chats are tagged with conversations.brand_id (Traffic / Archive brand
  // badge), looked up by name in the company's market — make sure it exists.
  await conn.query(
    `INSERT INTO brands (market_id, code, name) SELECT $1, $2, $3
      WHERE NOT EXISTS (SELECT 1 FROM brands WHERE market_id = $1 AND lower(name) = lower($3))
     ON CONFLICT (market_id, code) DO NOTHING`,
    [c.marketId, `company-${c.company.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, c.company],
  );
  _clearLineConfigCache();
  return { ok: true };
}

// ---- a LINE chat ↔ its chat.line.biz chat (owner 2026-11-13) ----
// The webhook's user id and chat.line.biz's chat id differ and cannot be
// derived from each other, so an agent links them once per member by pasting
// the chat.line.biz chat link; every later reply to that member uses it.
// GUARD: the link's account id must be this company's chat.line.biz account —
// a link from another OA would send to a stranger. False trigger: the account
// id in Team > LINE is wrong — fix it there (bypass).
export interface OaChatLink { available: boolean; enabled: boolean; oaChatId: string | null; linkedBy: string | null; linkedAt: string | null; botId: string | null }

async function lineChatOf(market: string, convId: number): Promise<{ companyId: number; userId: string } | null> {
  const r = (await (await db()).query<{ livechat_chat_id: string }>(
    `SELECT c.livechat_chat_id FROM conversations c JOIN markets m ON m.id = c.market_id WHERE c.id = $1 AND upper(m.code) = upper($2) AND c.channel = 'line'`, [convId, market])).rows[0];
  const companyId = r ? lineCompanyIdOf(r.livechat_chat_id) : null;
  return r && companyId != null ? { companyId, userId: lineUserId(r.livechat_chat_id) } : null;
}

export async function getOaChatLink(market: string, convId: number): Promise<OaChatLink> {
  const ch = await lineChatOf(market, convId);
  if (!ch) return { available: false, enabled: false, oaChatId: null, linkedBy: null, linkedAt: null, botId: null };
  const r = (await (await db()).query<{ line_oa_enabled: boolean; line_oa_bot_id: string | null; oa_chat_id: string | null; linked_by: string | null; linked_at: string | null }>(
    `SELECT c.line_oa_enabled, c.line_oa_bot_id, o.oa_chat_id, o.linked_by, to_char(o.linked_at,'YYYY-MM-DD"T"HH24:MI:SSZ') linked_at
       FROM companies c LEFT JOIN line_oa_chats o ON o.company_id = c.id AND o.line_user_id = $2 WHERE c.id = $1`, [ch.companyId, ch.userId])).rows[0];
  return { available: !!r?.line_oa_bot_id, enabled: !!r?.line_oa_enabled, oaChatId: r?.oa_chat_id ?? null, linkedBy: r?.linked_by ?? null, linkedAt: r?.linked_at ?? null, botId: r?.line_oa_bot_id ?? null };
}

export async function setOaChatLink(market: string, convId: number, input: string | null, by: string): Promise<{ ok: true; link: OaChatLink } | { ok: false; reason: string }> {
  const ch = await lineChatOf(market, convId);
  if (!ch) return { ok: false, reason: 'Not a LINE chat of this market' };
  const conn = await db();
  if (!input?.trim()) {
    await conn.query('DELETE FROM line_oa_chats WHERE company_id = $1 AND line_user_id = $2', [ch.companyId, ch.userId]);
    return { ok: true, link: await getOaChatLink(market, convId) };
  }
  const bot = (await conn.query<{ line_oa_bot_id: string | null }>('SELECT line_oa_bot_id FROM companies WHERE id = $1', [ch.companyId])).rows[0]?.line_oa_bot_id ?? null;
  if (!bot) return { ok: false, reason: 'Set the chat.line.biz account id in Team > LINE first' };
  const p = parseOaChatLink(input);
  if (!p) return { ok: false, reason: 'Paste the chat link from chat.line.biz (https://chat.line.biz/U…/chat/U…)' };
  if (p.botId && p.botId !== bot) return { ok: false, reason: 'That chat belongs to a different LINE account than this brand' };
  await conn.query(
    `INSERT INTO line_oa_chats (company_id, line_user_id, oa_chat_id, linked_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (company_id, line_user_id) DO UPDATE SET oa_chat_id = EXCLUDED.oa_chat_id, linked_by = EXCLUDED.linked_by, linked_at = NOW()`,
    [ch.companyId, ch.userId, p.chatId, by]);
  return { ok: true, link: await getOaChatLink(market, convId) };
}

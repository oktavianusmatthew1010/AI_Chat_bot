// Admin-facing brand status for the Team > Chatbots page. Reuses the
// existing `brands` table (reconciled from config/markets.json at boot by
// src/config/markets.ts) rather than a parallel "chatbots" entity — a brand
// IS the chatbot instance in this multi-brand-one-pipeline architecture.
import { ensureCompanyBrands } from './companies.js';
import { db } from '../db/pool.js';
import { isCodaryConfigured, listBrands as listCodaryBrands } from '../connectors/codary/client.js';
import { randomBytes } from 'node:crypto';
import { telegramApiBase } from '../config/env.js';

export type BrandStatus = 'active' | 'inactive' | 'disabled';

export interface Brand {
  id: number;
  code: string;
  name: string;
  status: BrandStatus;
  assignedGroupId: number | null;
  telegramConfigured: boolean;
  telegramWebhookPath: string;
  /** Telegram on/off (migration 084) — off keeps the token, AICS's webhook removed. */
  telegramEnabled: boolean;
  /** Live from Telegram (cached 60 s): which bot, and whether it reaches AICS. */
  telegram: TelegramStatus | null;
}
export interface TelegramStatus { bot: string | null; connected: boolean; webhookHost: string | null; pending: number; lastError: string | null }

async function marketId(market: string): Promise<number | null> {
  const conn = await db();
  const row = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0];
  return row?.id ?? null;
}

export async function listBrands(market: string): Promise<Brand[]> {
  const mid = await marketId(market);
  if (mid == null) return [];
  const conn = await db();
  // Codary is the authoritative list of companies. Syncing here means a newly
  // added company appears in Team > Chatbots without a code deployment.
  if (isCodaryConfigured()) {
    try {
      const companies = await listCodaryBrands();
      for (const company of companies) {
        await conn.query(
          `INSERT INTO brands (market_id, code, name, codary_brand_id)
           VALUES ($1,$2,$3,$4)
           ON CONFLICT (market_id, codary_brand_id) WHERE codary_brand_id IS NOT NULL
           DO UPDATE SET name=EXCLUDED.name`,
          [mid, `codary-${company.id}`, company.name, company.id],
        );
      }
    } catch {
      // Keep the locally cached catalog available during a Codary outage.
    }
  }
  // The market's own companies are brands too (2026-11-13) — so they can be
  // given a team group here.
  await ensureCompanyBrands(mid).catch(() => {});
  const { rows } = await conn.query<{ id: number; code: string; name: string; status: BrandStatus; assigned_group_id: number | null; telegram_configured: boolean; telegram_enabled: boolean; token: string | null }>(
    `SELECT id, code, name, status, assigned_team_group_id assigned_group_id,
            (telegram_bot_token IS NOT NULL AND telegram_bot_token <> '') telegram_configured, telegram_enabled, telegram_bot_token token
       FROM brands b WHERE market_id=$1 AND code NOT LIKE '%-stub-%'
        -- Only this market's own brands (owner 2026-11-13): Codary's catalog is
        -- copied into every market, so PK listed YESPH, BDJOY … Shown: brands
        -- named like one of the market's companies, plus any brand already
        -- given a team group or a Telegram bot (never hide a live setting).
        AND (EXISTS (SELECT 1 FROM companies c WHERE c.market_id = b.market_id AND lower(c.name) = lower(b.name))
             OR b.assigned_team_group_id IS NOT NULL
             OR (b.telegram_bot_token IS NOT NULL AND b.telegram_bot_token <> ''))
      ORDER BY name ASC`,
    [mid],
  );
  const live = await Promise.all(rows.map((r) => (r.token ? telegramStatus(r.token, r.id).catch(() => null) : Promise.resolve(null))));
  return rows.map((r, i) => ({ id: r.id, code: r.code, name: r.name, status: r.status, assignedGroupId: r.assigned_group_id, telegramConfigured: r.telegram_configured, telegramWebhookPath: `/telegram/webhook/${r.id}`, telegramEnabled: r.telegram_enabled, telegram: live[i] ?? null }));
}

export async function updateBrandChatbot(market: string, brandId: number, patch: { status?: BrandStatus; assignedGroupId?: number | null; telegramBotToken?: string | null }): Promise<Brand | null> {
  const mid = await marketId(market);
  if (mid == null) return null;
  const conn = await db();
  const row = (await conn.query<{ id: number; code: string; name: string; status: BrandStatus; assigned_group_id: number | null; telegram_configured: boolean }>(
    `UPDATE brands
        SET status=COALESCE($1,status),
            assigned_team_group_id=CASE WHEN $2::boolean THEN $3 ELSE assigned_team_group_id END,
            telegram_bot_token=CASE WHEN $4::boolean THEN $5 ELSE telegram_bot_token END,
            telegram_webhook_secret=CASE WHEN $4::boolean THEN $6 ELSE telegram_webhook_secret END
      WHERE id=$7 AND market_id=$8
      RETURNING id, code, name, status, assigned_team_group_id assigned_group_id,
                (telegram_bot_token IS NOT NULL AND telegram_bot_token <> '') telegram_configured`,
    [patch.status ?? null, patch.assignedGroupId !== undefined, patch.assignedGroupId ?? null,
      patch.telegramBotToken !== undefined, patch.telegramBotToken?.trim() || null,
      patch.telegramBotToken ? randomBytes(32).toString('hex') : null, brandId, mid],
  )).rows[0];
  return row ? { id: row.id, code: row.code, name: row.name, status: row.status, assignedGroupId: row.assigned_group_id, telegramConfigured: row.telegram_configured, telegramWebhookPath: `/telegram/webhook/${row.id}`, telegramEnabled: true, telegram: null } : null;
}

export interface BrandTelegramConfig { id: number; name: string; token: string; secret: string; enabled: boolean }

export async function getBrandTelegramConfig(brandId: number): Promise<BrandTelegramConfig | null> {
  const conn = await db();
  const row = (await conn.query<{ id: number; name: string; telegram_bot_token: string | null; telegram_webhook_secret: string | null; telegram_enabled: boolean }>(
    `SELECT id, name, telegram_bot_token, telegram_webhook_secret, telegram_enabled FROM brands WHERE id=$1`, [brandId],
  )).rows[0];
  return row?.telegram_bot_token && row.telegram_webhook_secret
    ? { id: row.id, name: row.name, token: row.telegram_bot_token, secret: row.telegram_webhook_secret, enabled: row.telegram_enabled }
    : null;
}

export async function registerBrandTelegramWebhook(brandId: number, webhookUrl: string): Promise<void> {
  const cfg = await getBrandTelegramConfig(brandId);
  if (!cfg) throw new Error('Telegram bot is not configured');
  const res = await fetch(`${telegramApiBase()}/bot${cfg.token}/setWebhook`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: webhookUrl, secret_token: cfg.secret, allowed_updates: ['message', 'callback_query'] }),
  });
  const body = await res.json() as { ok?: boolean; description?: string };
  if (!res.ok || !body.ok) throw new Error(body.description || `Telegram returned HTTP ${res.status}`);
}

// ── Telegram bot management (owner 2026-10-20) ───────────────────────────────
// Team > Chatbots: see which bot a brand uses and whether it reaches AICS,
// replace the token safely, and switch Telegram on/off without unlinking.
// A Telegram bot has ONE webhook: linking a bot that already posts to another
// system (e.g. a broadcast tool) takes it away from that system, so that
// needs an explicit confirm (force). Tokens are never logged or returned.
/** The bot token inside whatever was pasted (BotFather's message, "bot<token>", an api.telegram.org URL), or null. */
export function extractTelegramToken(pasted: string): string | null {
  const m = String(pasted ?? '').match(/(?:^|[^0-9A-Za-z])(?:bot)?(\d{5,}:[A-Za-z0-9_-]{30,})(?![A-Za-z0-9_-])/);
  return m ? m[1]! : null;
}
async function tg(token: string, method: string, body?: unknown): Promise<{ ok: boolean; result?: any; description?: string }> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 10_000);
  try {
    const r = await fetch(`${telegramApiBase()}/bot${token}/${method}`, body === undefined
      ? { signal: ctl.signal }
      : { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return await r.json() as { ok: boolean; result?: any; description?: string };
  } catch (err) { return { ok: false, description: String(err instanceof Error ? err.message : err) }; } finally { clearTimeout(t); }
}
const statusCache = new Map<string, { at: number; s: TelegramStatus }>();
const ownPath = (brandId: number) => `/telegram/webhook/${brandId}`;
/** Which bot this token is, and whether its webhook is this brand's AICS endpoint. */
export async function telegramStatus(token: string, brandId: number, fresh = false): Promise<TelegramStatus> {
  const key = `${brandId}:${token.split(':')[0]}`;
  const hit = statusCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < 60_000) return hit.s;
  const [me, wh] = await Promise.all([tg(token, 'getMe'), tg(token, 'getWebhookInfo')]);
  const url: string = wh.result?.url ?? '';
  let host: string | null = null;
  try { host = url ? new URL(url).host : null; } catch { host = null; }
  const s: TelegramStatus = {
    bot: me.ok && me.result?.username ? `@${me.result.username}` : null,
    connected: !!url && url.endsWith(ownPath(brandId)),
    webhookHost: host,
    pending: Number(wh.result?.pending_update_count ?? 0),
    lastError: wh.result?.last_error_message ?? (me.ok ? null : me.description ?? 'invalid token'),
  };
  statusCache.set(key, { at: Date.now(), s });
  return s;
}

export type LinkResult =
  | { ok: true; bot: string | null; replaced: string | null }
  | { ok: false; reason: string }
  | { ok: false; needsConfirm: true; bot: string | null; webhookHost: string };
/** Link (or replace) a brand's bot. Telegram must accept it BEFORE it is saved;
 *  the bot this replaces gets its AICS webhook removed. */
export async function linkBrandTelegram(market: string, brandId: number, token: string, webhookUrl: string, force = false): Promise<LinkResult> {
  const mid = await marketId(market);
  if (mid == null) return { ok: false, reason: 'unknown market' };
  const conn = await db();
  const brand = (await conn.query<{ id: number; token: string | null }>('SELECT id, telegram_bot_token token FROM brands WHERE id=$1 AND market_id=$2', [brandId, mid])).rows[0];
  if (!brand) return { ok: false, reason: 'not found' };
  const t = token.trim();
  const other = (await conn.query<{ name: string }>(`SELECT name FROM brands WHERE id<>$1 AND split_part(telegram_bot_token, ':', 1) = $2`, [brandId, t.split(':')[0]])).rows[0];
  if (other) return { ok: false, reason: `That bot is already linked to ${other.name}. Unlink it there first.` };
  const me = await tg(t, 'getMe');
  if (!me.ok) return { ok: false, reason: /unauthori[sz]ed|not found/i.test(me.description ?? '')
    ? `Telegram menolak token ini (${me.description}). Token salah ketik atau sudah diganti/di-revoke di BotFather — ambil token terbaru lewat /mybots → API Token.`
    : `Tidak bisa menghubungi Telegram untuk mengecek token (${me.description ?? 'unknown error'}). Coba lagi sebentar.` };
  const bot = me.result?.username ? `@${me.result.username}` : null;
  const wh = await tg(t, 'getWebhookInfo');
  const cur: string = wh.result?.url ?? '';
  // Confirm before taking ANY bot that isn't already this brand's AICS bot —
  // also one with no webhook: another system may read it by polling, or had
  // it a moment ago (2026-10-20: @bayph_bot showed a broadcast-tool webhook,
  // then none, and was linked without a confirm). Only an explicit force links.
  if (!cur.endsWith(ownPath(brandId)) && !force) {
    let host = cur || '(no webhook — another system may be reading it by polling)';
    try { if (cur) host = new URL(cur).host; } catch { /* keep raw */ }
    return { ok: false, needsConfirm: true, bot, webhookHost: host };
  }
  const secret = randomBytes(32).toString('hex');
  const set = await tg(t, 'setWebhook', { url: webhookUrl, secret_token: secret, allowed_updates: ['message', 'callback_query'], drop_pending_updates: true });
  if (!set.ok) return { ok: false, reason: `Could not register the bot's webhook: ${set.description ?? 'unknown error'}` };
  let replaced: string | null = null;
  if (brand.token && brand.token !== t) {
    // Release the old bot only if it pointed at THIS brand's AICS endpoint.
    const oldWh = await tg(brand.token, 'getWebhookInfo');
    if (String(oldWh.result?.url ?? '').endsWith(ownPath(brandId))) await tg(brand.token, 'deleteWebhook', { drop_pending_updates: false });
    const oldMe = await tg(brand.token, 'getMe');
    replaced = oldMe.result?.username ? `@${oldMe.result.username}` : 'the previous bot';
  }
  await conn.query('UPDATE brands SET telegram_bot_token=$2, telegram_webhook_secret=$3, telegram_enabled=TRUE WHERE id=$1', [brandId, t, secret]);
  statusCache.clear();
  return { ok: true, bot, replaced };
}

/** Telegram on/off for a brand, token kept. Off removes AICS's webhook; on
 *  registers it again (messages sent meanwhile are dropped, not replayed). */
export async function setBrandTelegramEnabled(market: string, brandId: number, enabled: boolean, webhookUrl: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const mid = await marketId(market);
  if (mid == null) return { ok: false, reason: 'unknown market' };
  const cfg = await getBrandTelegramConfig(brandId);
  if (!cfg) return { ok: false, reason: 'No Telegram bot is linked to this company.' };
  if (enabled) {
    const set = await tg(cfg.token, 'setWebhook', { url: webhookUrl, secret_token: cfg.secret, allowed_updates: ['message', 'callback_query'], drop_pending_updates: true });
    if (!set.ok) return { ok: false, reason: `Could not register the bot's webhook: ${set.description ?? 'unknown error'}` };
  } else {
    const wh = await tg(cfg.token, 'getWebhookInfo');
    if (String(wh.result?.url ?? '').endsWith(ownPath(brandId))) {
      const del = await tg(cfg.token, 'deleteWebhook', { drop_pending_updates: true });
      if (!del.ok) return { ok: false, reason: `Could not switch the bot off: ${del.description ?? 'unknown error'}` };
    }
  }
  await (await db()).query('UPDATE brands SET telegram_enabled=$2 WHERE id=$1 AND market_id=$3', [brandId, enabled, mid]);
  statusCache.clear();
  return { ok: true };
}

/** Unlink: remove AICS's webhook from the bot (if it is ours), then forget the token. */
export async function unlinkBrandTelegram(market: string, brandId: number): Promise<{ ok: true } | { ok: false; reason: string }> {
  const mid = await marketId(market);
  if (mid == null) return { ok: false, reason: 'unknown market' };
  const cfg = await getBrandTelegramConfig(brandId);
  if (cfg) {
    const wh = await tg(cfg.token, 'getWebhookInfo');
    if (String(wh.result?.url ?? '').endsWith(ownPath(brandId))) await tg(cfg.token, 'deleteWebhook', { drop_pending_updates: false });
  }
  await (await db()).query('UPDATE brands SET telegram_bot_token=NULL, telegram_webhook_secret=NULL, telegram_enabled=TRUE WHERE id=$1 AND market_id=$2', [brandId, mid]);
  statusCache.clear();
  return { ok: true };
}

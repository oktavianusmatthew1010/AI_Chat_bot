// WhatsApp campaign broadcast (owner 2026-12-03 chose it despite the ban-risk
// warning). Sends a campaign message from one company WhatsApp number to the
// contacts who chatted with THAT number recently.
//
// GUARD (rule 4c) — WAHA is an unofficial WhatsApp Web client; bulk sending
// gets numbers banned. Protects the company's number by:
//   • audience = only contacts who messaged this number in the last N days
//     (default 30, max 90) — never a bought / imported list;
//   • skips anyone who typed STOP (campaign_players.opt_out_broadcast) and
//     anyone with a risk escalation in the last 30 days (responsible gaming);
//   • one message every 8–20 s (random), only 08:00–21:00 campaign time, at
//     most CAMPAIGN_BROADCAST_DAILY_MAX (default 200) per number per day;
//   • stops itself after 5 failed sends in a row and alerts;
//   • the dashboard must type the exact recipient count to start.
// False trigger: a large audience takes several days (it resumes each
// morning). Bypass: raise CAMPAIGN_BROADCAST_DAILY_MAX in .env.
//
// TELEGRAM (owner 2026-12-04): same flow from a brand's bot
// (brands.telegram_bot_token) to the chats with THAT bot. Same audience rules
// (chatted in the last N days, STOP, risk escalation, typed count), same
// 08:00–21:00 window. The Bot API is official — no ban risk — so the gap is
// 1–3 s and the cap CAMPAIGN_BROADCAST_TG_DAILY_MAX (default 1000/bot/day).
// A customer who blocked the bot / deleted the chat (403 / chat not found) is
// counted as "skipped", not as a failure, so it never trips the 5-failure stop.
import { randomInt } from 'node:crypto';
import { db } from '../db/pool.js';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { broadcastGapMs, customerKeyOf, inSendWindow, localDate, tgBroadcastGapMs } from './rules.js';

const DEFAULT_TZ = 'Asia/Jakarta';
const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

interface NumberRow { id: number; company_id: number; container: string | null; me: string | null; status: string | null; enabled: boolean; market_id: number; company: string; label: string | null }
async function numberInMarket(market: string, numberId: number): Promise<(NumberRow & { marketCode: string }) | null> {
  return (await (await db()).query<any>(
    `SELECT w.id, w.company_id, w.container, w.me, w.status, w.enabled, w.label, c.market_id, c.name company, m.code "marketCode"
       FROM whatsapp_numbers w JOIN companies c ON c.id = w.company_id JOIN markets m ON m.id = c.market_id
      WHERE w.id = $1 AND upper(m.code) = upper($2)`, [numberId, market])).rows[0] ?? null;
}
/** Regex over conversations.livechat_chat_id for the chats on this number. */
function chatPattern(n: NumberRow): string {
  const legacy = n.container === `aics-waha-c${n.company_id}`;
  return legacy ? `^wa:\\d+:${n.company_id}:[^n][^:]*$` : `^wa:\\d+:${n.company_id}:n${n.id}:`;
}

export type BroadcastChannel = 'whatsapp' | 'telegram';
export interface BroadcastTarget { channel?: BroadcastChannel; numberId?: number; brandId?: number }
/** Who sends: a company WhatsApp number or a brand's Telegram bot. */
interface Sender { channel: BroadcastChannel; id: number; marketId: number; pattern: string; ready: string | null; wa?: NumberRow }
async function senderFor(market: string, t: BroadcastTarget): Promise<Sender | null> {
  if (t.channel === 'telegram') {
    const b = (await (await db()).query<{ id: number; market_id: number; enabled: boolean }>(
      `SELECT b.id, b.market_id, b.telegram_enabled enabled FROM brands b JOIN markets m ON m.id = b.market_id
        WHERE b.id = $1 AND upper(m.code) = upper($2) AND b.telegram_bot_token IS NOT NULL AND b.telegram_bot_token <> ''`, [Number(t.brandId), market])).rows[0];
    if (!b) return null;
    return { channel: 'telegram', id: b.id, marketId: b.market_id, pattern: `^telegram:${b.id}:-?\\d+$`, ready: b.enabled ? null : 'Bot Telegram ini sedang OFF (Team › Chatbots).' };
  }
  const n = await numberInMarket(market, Number(t.numberId));
  if (!n) return null;
  return { channel: 'whatsapp', id: n.id, marketId: n.market_id, pattern: chatPattern(n), ready: n.status === 'WORKING' && n.enabled ? null : 'Nomor WhatsApp harus terhubung (status Terhubung) dan AI ON.', wa: n };
}
const notFound = (t: BroadcastTarget) => (t.channel === 'telegram' ? 'Bot Telegram tidak ditemukan di market ini.' : 'Nomor WhatsApp tidak ditemukan di market ini.');
const dailyMax = (ch: BroadcastChannel) => (ch === 'telegram' ? env().CAMPAIGN_BROADCAST_TG_DAILY_MAX : env().CAMPAIGN_BROADCAST_DAILY_MAX);

/** Telegram bots of this market that can broadcast (for the dashboard picker). */
export async function telegramSenders(market: string): Promise<Array<{ id: number; name: string; enabled: boolean }>> {
  return (await (await db()).query<{ id: number; name: string; enabled: boolean }>(
    `SELECT b.id, b.name, b.telegram_enabled enabled FROM brands b JOIN markets m ON m.id = b.market_id
      WHERE upper(m.code) = upper($1) AND b.telegram_bot_token IS NOT NULL AND b.telegram_bot_token <> '' ORDER BY b.name`, [market])).rows;
}

interface Audience { chatKey: string; conversationId: number; customerKey: string }
async function audience(sd: Sender, days: number): Promise<Audience[]> {
  const rows = (await (await db()).query<{ k: string; id: number }>(
    `SELECT c.livechat_chat_id k, c.id FROM conversations c
      WHERE c.livechat_chat_id ~ $1
        AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role = 'customer' AND m.created_at > NOW() - ($2 || ' days')::interval)
        AND NOT EXISTS (SELECT 1 FROM handoff_audit h WHERE h.conversation_id = c.id AND h.risk_category IS NOT NULL AND h.created_at > NOW() - interval '30 days')`,
    [sd.pattern, String(days)])).rows;
  const out: Audience[] = [];
  const seen = new Set<string>();
  const conn = await db();
  for (const r of rows) {
    const ck = customerKeyOf(r.k);
    // WhatsApp: person chats only (no groups). Telegram: private chats have a positive id.
    if (seen.has(ck) || (sd.channel === 'whatsapp' ? !/@(c\.us|s\.whatsapp\.net|lid)$/.test(r.k) : /:-\d+$/.test(r.k))) continue;
    seen.add(ck);
    const { accountKey } = await import('./identity.js');
    const p = (await conn.query<{ o: boolean; rg: boolean }>('SELECT opt_out_broadcast o, rg_override rg FROM campaign_players WHERE market_id = $1 AND customer_key = $2', [sd.marketId, await accountKey(sd.marketId, ck)])).rows[0];
    if (p?.o) continue;
    // A risk escalation on ANY of this person's WhatsApp chats (other numbers too) keeps them out.
    // (Telegram: the chat with this bot is the only identity — covered by the query above.)
    if (!p?.rg && sd.channel === 'whatsapp') {
      const risky = (await conn.query<{ n: number }>(
        `SELECT count(*)::int n FROM handoff_audit h JOIN conversations c ON c.id = h.conversation_id
          WHERE h.risk_category IS NOT NULL AND h.created_at > NOW() - interval '30 days' AND c.livechat_chat_id ~ $1`,
        [`^wa:\\d+:\\d+:(n\\d+:)?${reEsc(ck.slice(3))}$`])).rows[0]!.n;
      if (risky > 0) continue;
    }
    out.push({ chatKey: r.k, conversationId: r.id, customerKey: ck });
  }
  return out;
}

export async function previewBroadcast(market: string, t: BroadcastTarget, days: number): Promise<{ ok: true; count: number; perDay: number } | { ok: false; reason: string }> {
  const sd = await senderFor(market, t);
  if (!sd) return { ok: false, reason: notFound(t) };
  const d = Math.min(90, Math.max(1, Math.floor(days) || 30));
  return { ok: true, count: (await audience(sd, d)).length, perDay: dailyMax(sd.channel) };
}

export async function startBroadcast(market: string, input: BroadcastTarget & { campaignId?: number | null; days: number; message: string; confirmCount: number }, by: string | null): Promise<{ ok: true; id: number; total: number } | { ok: false; reason: string }> {
  const sd = await senderFor(market, input);
  if (!sd) return { ok: false, reason: notFound(input) };
  if (sd.ready) return { ok: false, reason: sd.ready };
  const message = String(input.message ?? '').trim().slice(0, 1500);
  if (message.length < 10) return { ok: false, reason: 'Pesan broadcast terlalu pendek.' };
  const conn = await db();
  const col = sd.channel === 'telegram' ? 'tg_brand_id' : 'wa_number_id';
  if ((await conn.query(`SELECT 1 FROM campaign_broadcasts WHERE ${col} = $1 AND status = 'running'`, [sd.id])).rowCount) return { ok: false, reason: `${sd.channel === 'telegram' ? 'Bot' : 'Nomor'} ini masih menjalankan broadcast lain. Hentikan dulu.` };
  if (input.campaignId != null && !(await conn.query('SELECT 1 FROM campaigns WHERE id = $1 AND market_id = $2', [input.campaignId, sd.marketId])).rowCount) return { ok: false, reason: 'Campaign tidak ditemukan.' };
  const days = Math.min(90, Math.max(1, Math.floor(input.days) || 30));
  const list = await audience(sd, days);
  if (!list.length) return { ok: false, reason: `Tidak ada penerima (kontak yang chat ke ${sd.channel === 'telegram' ? 'bot' : 'nomor'} ini dalam periode tersebut).` };
  if (Number(input.confirmCount) !== list.length) return { ok: false, reason: `Ketik jumlah penerima yang tepat (${list.length}) untuk konfirmasi.` };
  // Telegram shows plain text (the client strips markdown), so no _italic_ marks there.
  // Opt-out line in the market's language (owner 2026-12-05: campaign follows the market language).
  const { marketLanguage } = await import('../ingest/kb-language.js');
  const stop = (await marketLanguage(market)) === 'en' ? 'Type STOP to stop receiving promo messages.' : 'Ketik STOP untuk berhenti menerima info promo.';
  const fullMessage = sd.channel === 'telegram' ? `${message}\n\n${stop}` : `${message}\n\n_${stop}_`;
  const id = (await conn.query<{ id: number }>(
    `INSERT INTO campaign_broadcasts (market_id, campaign_id, channel, wa_number_id, tg_brand_id, message, audience_days, total, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [sd.marketId, input.campaignId ?? null, sd.channel, sd.channel === 'whatsapp' ? sd.id : null, sd.channel === 'telegram' ? sd.id : null, fullMessage, days, list.length, by])).rows[0]!.id;
  await conn.query(
    `INSERT INTO campaign_broadcast_recipients (broadcast_id, chat_key, conversation_id, customer_key)
     SELECT $1, k, c, ck FROM unnest($2::text[], $3::int[], $4::text[]) AS t(k, c, ck) ON CONFLICT DO NOTHING`,
    [id, list.map((x) => x.chatKey), list.map((x) => x.conversationId), list.map((x) => x.customerKey)]);
  logger.info({ market, broadcastId: id, channel: sd.channel, sender: sd.id, total: list.length, by }, 'campaign broadcast started');
  return { ok: true, id, total: list.length };
}

export async function listBroadcasts(market: string): Promise<any[]> {
  return (await (await db()).query(
    `SELECT b.id, b.campaign_id "campaignId", k.name campaign, b.channel, b.wa_number_id "numberId", b.tg_brand_id "brandId", COALESCE(co.name, br.name) company,
            CASE WHEN b.channel = 'telegram' THEN 'Bot Telegram' ELSE w.label END "numberLabel", w.me,
            b.message, b.audience_days "audienceDays", b.status, b.total, b.sent, b.failed, b.skipped, b.last_error "lastError", b.created_by "createdBy",
            b.created_at "createdAt", b.finished_at "finishedAt"
       FROM campaign_broadcasts b JOIN markets m ON m.id = b.market_id LEFT JOIN campaigns k ON k.id = b.campaign_id
       LEFT JOIN whatsapp_numbers w ON w.id = b.wa_number_id LEFT JOIN companies co ON co.id = w.company_id LEFT JOIN brands br ON br.id = b.tg_brand_id
      WHERE upper(m.code) = upper($1) ORDER BY b.id DESC LIMIT 50`, [market])).rows;
}
export async function setBroadcastStatus(market: string, id: number, status: 'stopped' | 'running' | 'paused'): Promise<boolean> {
  const r = await (await db()).query(
    `UPDATE campaign_broadcasts b SET status = $3, finished_at = CASE WHEN $3 = 'stopped' THEN NOW() ELSE NULL END
       FROM markets m WHERE b.id = $1 AND m.id = b.market_id AND upper(m.code) = upper($2) AND b.status IN ('running','paused')`, [id, market, status]);
  return r.rowCount > 0;
}

// ── runner ───────────────────────────────────────────────────────────────────
const nextAt = new Map<number, number>();
const failStreak = new Map<number, number>();
let timer: NodeJS.Timeout | null = null;
let busy = false;

export function startBroadcastRunner(): void {
  if (timer) return;
  timer = setInterval(() => { if (!busy) { busy = true; void tick().catch((err) => logger.warn({ err: String(err) }, 'broadcast tick failed')).finally(() => { busy = false; }); } }, 4000);
  timer.unref();
}

/** One step: at most one message per running broadcast whose gap has passed. Exported for QA. */
export async function tick(now = new Date()): Promise<void> {
  const conn = await db();
  const running = (await conn.query<{ id: number; channel: BroadcastChannel; wa_number_id: number | null; tg_brand_id: number | null; message: string; tz: string | null; market_id: number }>(
    `SELECT b.id, b.channel, b.wa_number_id, b.tg_brand_id, b.message, k.timezone tz, b.market_id FROM campaign_broadcasts b LEFT JOIN campaigns k ON k.id = b.campaign_id WHERE b.status = 'running'`)).rows;
  for (const b of running) {
    if ((nextAt.get(b.id) ?? 0) > now.getTime()) continue;
    const tz = b.tz || DEFAULT_TZ;
    if (!inSendWindow(now, tz)) continue;
    const tg = b.channel === 'telegram';
    const col = tg ? 'tg_brand_id' : 'wa_number_id';
    const today = localDate(now, tz);
    const sentToday = (await conn.query<{ n: number }>(
      `SELECT count(*)::int n FROM campaign_broadcast_recipients r JOIN campaign_broadcasts x ON x.id = r.broadcast_id
        WHERE x.${col} = $1 AND r.status = 'sent' AND (r.sent_at AT TIME ZONE $2)::date = $3::date`, [tg ? b.tg_brand_id : b.wa_number_id, tz, today])).rows[0]!.n;
    if (sentToday >= dailyMax(b.channel)) continue;
    const r = (await conn.query<{ chat_key: string; conversation_id: number | null; customer_key: string }>(
      "SELECT chat_key, conversation_id, customer_key FROM campaign_broadcast_recipients WHERE broadcast_id = $1 AND status = 'queued' ORDER BY chat_key LIMIT 1", [b.id])).rows[0];
    if (!r) { await conn.query("UPDATE campaign_broadcasts SET status = 'done', finished_at = NOW() WHERE id = $1", [b.id]); nextAt.delete(b.id); continue; }
    nextAt.set(b.id, now.getTime() + (tg ? tgBroadcastGapMs : broadcastGapMs)((n) => randomInt(n)));
    // Opted out since the broadcast was created → skipped.
    const { accountKey } = await import('./identity.js');
    const optOut = (await conn.query<{ o: boolean }>('SELECT opt_out_broadcast o FROM campaign_players WHERE market_id = $1 AND customer_key = $2', [b.market_id, await accountKey(b.market_id, r.customer_key)])).rows[0]?.o;
    if (optOut) { await mark(b.id, r.chat_key, 'skipped', null); continue; }
    try {
      if (tg) await sendTelegram(b.tg_brand_id!, r.chat_key, b.message);
      else {
        const { waNumberById, waClientFor } = await import('../connectors/whatsapp/config.js');
        const cfg = await waNumberById(b.wa_number_id!);
        if (!cfg?.url || !cfg.enabled) throw new Error('WhatsApp number disconnected / AI off');
        await waClientFor(cfg).sendText(r.chat_key, b.message);
      }
      await mark(b.id, r.chat_key, 'sent', null);
      failStreak.set(b.id, 0);
      if (r.conversation_id) {
        await conn.query(
          `INSERT INTO messages (conversation_id, livechat_event_id, role, text, sent_via, auto_sent) VALUES ($1, $2, 'bot', $3, $4, TRUE) ON CONFLICT (livechat_event_id) DO NOTHING`,
          [r.conversation_id, `__bc__:${b.id}:${r.chat_key}`, b.message, tg ? 'telegram-broadcast' : 'whatsapp-broadcast']).catch(() => {});
      }
    } catch (err) {
      const msg = String(err instanceof Error ? err.message : err).slice(0, 200);
      // The customer blocked the bot / left: their choice, not a sending failure.
      if (tg && isTelegramUnreachable(msg)) { await mark(b.id, r.chat_key, 'skipped', msg); continue; }
      await mark(b.id, r.chat_key, 'failed', msg);
      const f = (failStreak.get(b.id) ?? 0) + 1;
      failStreak.set(b.id, f);
      if (f >= 5) {
        await conn.query("UPDATE campaign_broadcasts SET status = 'failed', last_error = $2, finished_at = NOW() WHERE id = $1", [b.id, msg]);
        const mc = (await conn.query<{ code: string }>('SELECT code FROM markets WHERE id = $1', [b.market_id])).rows[0]?.code ?? 'PH';
        const { sendAlert } = await import('../lib/alerts.js');
        void sendAlert(mc, `⚠️ [${mc}] Broadcast #${b.id} dihentikan: 5 pengiriman ${tg ? 'Telegram' : 'WhatsApp'} gagal berturut-turut (${msg}).`, `campaign-bc:${b.id}`).catch(() => {});
      }
    }
  }
}
/** Telegram errors that mean "this person can't / won't receive bot messages". */
export function isTelegramUnreachable(msg: string): boolean {
  return /bot was blocked by the user|user is deactivated|chat not found|bot can't initiate conversation|Forbidden/i.test(msg);
}
async function sendTelegram(brandId: number, chatKey: string, text: string): Promise<void> {
  const { getBrandTelegramConfig } = await import('../admin/brands.js');
  const cfg = await getBrandTelegramConfig(brandId);
  if (!cfg || !cfg.enabled) throw new Error('Telegram bot removed / switched off');
  const { telegramClientForToken } = await import('../connectors/telegram/client.js');
  await telegramClientForToken(cfg.token).sendEvent({ chat_id: chatKey, event: { type: 'message', text, noMenu: true } });
}
async function mark(bid: number, chatKey: string, status: 'sent' | 'failed' | 'skipped', error: string | null): Promise<void> {
  const conn = await db();
  await conn.query('UPDATE campaign_broadcast_recipients SET status = $3, error = $4, sent_at = NOW() WHERE broadcast_id = $1 AND chat_key = $2', [bid, chatKey, status, error]);
  const col = status === 'sent' ? 'sent' : status === 'failed' ? 'failed' : 'skipped';
  await conn.query(`UPDATE campaign_broadcasts SET ${col} = ${col} + 1, last_error = COALESCE($2, last_error) WHERE id = $1`, [bid, error]);
}

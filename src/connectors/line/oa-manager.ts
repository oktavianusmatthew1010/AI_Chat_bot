// LINE replies through chat.line.biz (owner 2026-11-13, staging): the send
// request the LINE OA Manager website makes, captured by the owner and tested
// in Postman (HTTP 200 `{}`). It is free — Messaging API push counts against
// the OA's monthly quota — but it is NOT a published LINE API: only the one
// captured request is used, copied as captured (textV2 = plain text only).
//
// Guard context (rule 4c):
// - Auth = the browser login cookie (write-only in the DB, never logged). It
//   expires or dies on logout: 401/403 → marked failed, owner alerted (at most
//   hourly), the message falls back to the official API so the member still
//   gets it. False trigger: none known for 401/403; a LINE outage / network
//   error is a plain failure (fallback, no "expired" alert).
// - No retry once the request was sent (a retry after a timeout could deliver
//   the text twice); every message gets a new sendId.
// - Only chats an agent has linked (line_oa_chats) — chat.line.biz ids differ
//   from the webhook's user ids and are never guessed.
// Bypass: Team > LINE → "Send via chat.line.biz" Not active.
import { randomInt } from 'node:crypto';
import { db } from '../../db/pool.js';
import { logger } from '../../lib/logger.js';
import { sendAlert } from '../../lib/alerts.js';
import { instanceMarket } from '../../config/env.js';

export const OA_BASE_DEFAULT = 'https://chat.line.biz';
export const OA_CLIENT_VERSION = '20240513144702';
const OA_ID_RE = /^U[0-9a-f]{32}$/;
export const isOaId = (s: string | null | undefined): s is string => !!s && OA_ID_RE.test(s);

let oaBase = OA_BASE_DEFAULT;
/** Test seam: point the sender at a mock. */
export function _setOaBase(base: string): void { oaBase = base.replace(/\/+$/, ''); }

export interface OaTarget { companyId: number; companyName: string; marketId: number; botId: string; cookie: string; chatId: string }

/** `<chatId>_<ms>_<8 digits>` — the format the website sends; new per message. */
export function newSendId(chatId: string, now = Date.now()): string {
  return `${chatId}_${now}_${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;
}

/**
 * Parses what an agent pastes: a chat.line.biz chat link
 * (https://chat.line.biz/<botId>/chat/<chatId>) or a bare chat id.
 */
export function parseOaChatLink(input: string): { botId: string | null; chatId: string } | null {
  const s = input.trim();
  if (isOaId(s)) return { botId: null, chatId: s };
  const m = /^https:\/\/chat\.line\.biz\/(U[0-9a-f]{32})\/chat\/(U[0-9a-f]{32})(?:[/?#].*)?$/.exec(s);
  return m ? { botId: m[1]!, chatId: m[2]! } : null;
}

/** The chat.line.biz route for a webhook user of a company, or null (not active / not linked / no cookie). */
export async function oaTargetFor(companyId: number, lineUserId: string): Promise<OaTarget | null> {
  const r = (await (await db()).query<{ name: string; market_id: number; line_oa_bot_id: string | null; line_oa_cookie: string | null; oa_chat_id: string | null }>(
    `SELECT c.name, c.market_id, c.line_oa_bot_id, c.line_oa_cookie, o.oa_chat_id
       FROM companies c LEFT JOIN line_oa_chats o ON o.company_id = c.id AND o.line_user_id = $2
      WHERE c.id = $1 AND c.line_oa_enabled`, [companyId, lineUserId])).rows[0];
  if (!r || !isOaId(r.line_oa_bot_id) || !r.line_oa_cookie || !isOaId(r.oa_chat_id)) return null;
  return { companyId, companyName: r.name, marketId: r.market_id, botId: r.line_oa_bot_id, cookie: r.line_oa_cookie, chatId: r.oa_chat_id };
}

export type OaSendResult = { ok: true } | { ok: false; auth: boolean; reason: string };

async function metric(kind: string, marketId: number, value: Record<string, unknown>): Promise<void> {
  try { await (await db()).query('INSERT INTO metrics_events (kind, market_id, value) VALUES ($1, $2, $3::jsonb)', [kind, marketId, JSON.stringify(value)]); } catch { /* best-effort */ }
}

/** Sends one plain-text message through chat.line.biz. Never throws. */
export async function sendOaText(t: OaTarget, text: string, timeoutMs = 10_000): Promise<OaSendResult> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res: OaSendResult;
  try {
    const r = await fetch(`${oaBase}/api/v1/bots/${t.botId}/chats/${t.chatId}/messages/send`, {
      method: 'POST',
      headers: {
        Accept: 'application/json, text/plain, */*',
        'Content-Type': 'application/json',
        Origin: 'https://chat.line.biz',
        Referer: `https://chat.line.biz/${t.botId}/chat/${t.chatId}`,
        'x-oa-chat-client-version': OA_CLIENT_VERSION,
        Cookie: t.cookie,
      },
      body: JSON.stringify({ id: '', type: 'textV2', text, sendId: newSendId(t.chatId) }),
      signal: ctrl.signal,
      redirect: 'manual',
    });
    const body = await r.text().catch(() => '');
    if (r.status === 200) res = { ok: true };
    // An expired session answers 401/403, or redirects to the login page.
    else res = { ok: false, auth: r.status === 401 || r.status === 403 || (r.status >= 300 && r.status < 400), reason: `HTTP ${r.status} ${body.slice(0, 120)}` };
  } catch (err) {
    res = { ok: false, auth: false, reason: ctrl.signal.aborted ? 'timeout' : String(err).slice(0, 160) };
  } finally { clearTimeout(timer); }

  const conn = await db();
  if (res.ok) {
    await conn.query('UPDATE companies SET line_oa_ok_at = NOW() WHERE id = $1', [t.companyId]).catch(() => {});
    await metric('line.oa_send', t.marketId, { company: t.companyId });
  } else {
    await conn.query('UPDATE companies SET line_oa_failed_at = NOW(), line_oa_error = $2 WHERE id = $1', [t.companyId, (res.auth ? 'login expired: ' : '') + res.reason]).catch(() => {});
    await metric('line.oa_send_failed', t.marketId, { company: t.companyId, auth: res.auth, err: res.reason });
    logger.warn({ company: t.companyId, auth: res.auth, reason: res.reason }, 'line: chat.line.biz send failed; using the official API');
    if (res.auth) void sendAlert(instanceMarket(), `⚠️ [LINE ${t.companyName}] chat.line.biz login expired — replies now use push (counts against the LINE quota). Paste a new cookie in Team > LINE.`, `line-oa-auth-${t.companyId}`, 60 * 60_000).catch(() => {});
  }
  return res;
}

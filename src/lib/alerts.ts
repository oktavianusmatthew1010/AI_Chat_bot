// Health/monitoring alerts → Lark and/or Telegram group chats. Best-effort:
// a failed alert must never affect the pipeline. Rate-limited so we don't spam.
import { getAlertConfig, type AlertConfig } from '../config/store.js';
import { logger } from './logger.js';

const TG_BASE = process.env.TELEGRAM_API_BASE_TEST ?? 'https://api.telegram.org';
const lastSent = new Map<string, number>();
const DEFAULT_MIN_INTERVAL = 60_000; // ms between same-key alerts

export interface ChannelResult { name: 'lark' | 'telegram'; ok: boolean; error?: string }

async function postJson(url: string, body: unknown): Promise<void> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
    if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 120)}`);
  } finally {
    clearTimeout(t);
  }
}

// Post to every configured channel; returns per-channel result.
async function dispatch(cfg: AlertConfig, text: string): Promise<ChannelResult[]> {
  const out: ChannelResult[] = [];
  if (cfg.larkWebhook) {
    try { await postJson(cfg.larkWebhook, { msg_type: 'text', content: { text } }); out.push({ name: 'lark', ok: true }); }
    catch (e) { out.push({ name: 'lark', ok: false, error: String(e instanceof Error ? e.message : e) }); }
  }
  if (cfg.telegramToken && cfg.telegramChatId) {
    try { await postJson(`${TG_BASE}/bot${cfg.telegramToken}/sendMessage`, { chat_id: cfg.telegramChatId, text }); out.push({ name: 'telegram', ok: true }); }
    catch (e) { out.push({ name: 'telegram', ok: false, error: String(e instanceof Error ? e.message : e) }); }
  }
  return out;
}

// Gated (must be enabled) + rate-limited alert used by the live monitors.
export async function sendAlert(market: string, text: string, dedupeKey: string, minIntervalMs = DEFAULT_MIN_INTERVAL): Promise<void> {
  try {
    const cfg = await getAlertConfig(market);
    if (!cfg.enabled) return;
    if (!cfg.larkWebhook && !cfg.telegramToken) return;
    const now = Date.now();
    const key = `${market}:${dedupeKey}`;
    if (now - (lastSent.get(key) ?? 0) < minIntervalMs) return; // suppress duplicates
    lastSent.set(key, now);
    const results = await dispatch(cfg, text);
    const failed = results.filter((r) => !r.ok);
    if (failed.length) logger.warn({ failed: failed.map((f) => f.name) }, 'alert delivery partial failure');
  } catch (err) {
    logger.warn({ err: String(err) }, 'sendAlert failed (ignored)');
  }
}

const stamp = (): string => new Date().toISOString().replace('T', ' ').slice(0, 19) + 'Z';

export async function notifySlowReply(market: string, secs: number, question: string): Promise<void> {
  await sendAlert(market, `⚠️ [${market}] AI CS slow reply: ${secs.toFixed(1)}s\nQ: ${question.slice(0, 120)}\n${stamp()}`, 'slow', 30_000);
}
export async function notifyError(market: string, where: string, errMsg: string): Promise<void> {
  await sendAlert(market, `🛑 [${market}] AI CS error in ${where}:\n${errMsg.slice(0, 200)}\n${stamp()}`, `error:${where}`, 60_000);
}
export async function notifyDown(market: string, what: string): Promise<void> {
  await sendAlert(market, `🔴 [${market}] AI CS not responding: ${what}\n${stamp()}`, 'down', 120_000);
}

// ── Validation (RRFX QA TC-SET-007) ──
// Settings → Health alerts used to save anything ("abc" as a Lark URL) and the
// test button then showed a raw fetch error, or "sent" for a Telegram token
// with no chat ID. Format is checked on save and again before a test send.
// GUARD (4c): protects against a mistyped channel silently swallowing alerts.
// Falsely triggers on: a self-hosted Lark/Feishu domain or a proxy URL — bypass:
// any https URL whose path contains /hook/ or /webhook is accepted.
export const ALERT_KEYS = new Set(['alert_lark_webhook', 'alert_telegram_token', 'alert_telegram_chat_id']);
export function validateAlertValue(key: string, value: unknown): string | null {
  if (!ALERT_KEYS.has(key)) return null;
  if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return null; // clearing is fine
  if (typeof value !== 'string') return 'Nilai harus berupa teks.';
  const v = value.trim();
  if (key === 'alert_lark_webhook') {
    let u: URL;
    try { u = new URL(v); } catch { return `Lark webhook URL tidak valid: "${v.slice(0, 40)}". Contoh: https://open.larksuite.com/open-apis/bot/v2/hook/xxxx`; }
    if (u.protocol !== 'https:') return 'Lark webhook URL harus diawali https://';
    const larkHost = /(^|\.)(larksuite\.com|feishu\.cn|larkoffice\.com)$/i.test(u.hostname);
    if (!larkHost && !/\/(hook|webhook)\b/i.test(u.pathname)) return 'Lark webhook URL harus dari open.larksuite.com / open.feishu.cn (…/bot/v2/hook/…).';
    if (larkHost && !/\/hook\//i.test(u.pathname)) return 'Lark webhook URL tidak lengkap — harus berisi …/bot/v2/hook/<token>.';
    return null;
  }
  if (key === 'alert_telegram_token') {
    return /^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(v) ? null : 'Telegram bot token tidak valid. Formatnya 123456789:ABC… (dari @BotFather).';
  }
  return /^-?\d{3,}$|^@[A-Za-z0-9_]{5,}$/.test(v) ? null : 'Telegram chat ID tidak valid. Isi angka (mis. -1001234567890) atau @nama_channel.';
}

function friendlyError(name: 'lark' | 'telegram', raw: string): string {
  if (/parse URL|Invalid URL/i.test(raw)) return 'URL tidak valid';
  if (/abort/i.test(raw)) return 'tidak ada respons (timeout 6 dtk)';
  if (/fetch failed|ENOTFOUND|ECONNREFUSED/i.test(raw)) return 'server tidak bisa dihubungi';
  if (name === 'telegram' && /^401\b/.test(raw)) return 'bot token ditolak Telegram (401 Unauthorized)';
  if (name === 'telegram' && /^404\b/.test(raw)) return 'bot token tidak dikenal Telegram (404)';
  if (name === 'telegram' && /chat not found/i.test(raw)) return 'chat ID tidak ditemukan — pastikan bot sudah dimasukkan ke grup';
  if (name === 'lark' && /^200\b|code/i.test(raw)) return `ditolak Lark: ${raw.slice(0, 100)}`;
  return raw.slice(0, 140);
}

// Always-send (ignores enabled + rate limit) — used by the dashboard test button.
export async function sendTestAlert(market: string): Promise<{ configured: boolean; results: ChannelResult[] }> {
  const cfg = await getAlertConfig(market);
  if (!cfg.larkWebhook && !cfg.telegramToken && !cfg.telegramChatId) return { configured: false, results: [] };
  const results: ChannelResult[] = [];
  const send: AlertConfig = { ...cfg };
  // Stored values are re-validated (rows saved before validation existed).
  const larkErr = cfg.larkWebhook ? validateAlertValue('alert_lark_webhook', cfg.larkWebhook) : null;
  if (larkErr) { results.push({ name: 'lark', ok: false, error: larkErr }); send.larkWebhook = ''; }
  if (cfg.telegramToken || cfg.telegramChatId) {
    const tgErr = !cfg.telegramToken ? 'bot token belum diisi'
      : !cfg.telegramChatId ? 'chat ID belum diisi'
      : validateAlertValue('alert_telegram_token', cfg.telegramToken) ?? validateAlertValue('alert_telegram_chat_id', cfg.telegramChatId);
    if (tgErr) { results.push({ name: 'telegram', ok: false, error: tgErr }); send.telegramToken = ''; }
  }
  const sent = await dispatch(send, `✅ [${market}] Test alert from your AI-CS Console. Monitoring is wired up correctly. ${stamp()}`);
  for (const r of sent) results.push(r.ok ? r : { ...r, error: friendlyError(r.name, r.error ?? '') });
  return { configured: true, results };
}

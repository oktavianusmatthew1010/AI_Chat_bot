// Telegram authenticates webhooks via the X-Telegram-Bot-Api-Secret-Token
// header (set once at `setWebhook` time — see scripts/telegram-set-webhook.ts),
// not a body field like LiveChat's `secret_key`.
//
// Safety guard (per CLAUDE.md rule 4c):
//   PROTECTS: forged requests to /telegram/webhook from anyone who finds the URL.
//   FALSE POSITIVE: rotating TELEGRAM_WEBHOOK_SECRET without re-running
//     scripts/telegram-set-webhook.ts (Telegram would still send the OLD
//     header value). Bypass = re-run the script after rotating.
//   NEVER BYPASS via "test mode" — every path must verify; unset secret means
//   fail closed (reject everything), not fail open.

import { timingSafeEqual } from 'node:crypto';
import { env } from '../../config/env.js';

export function verifyTelegramSecret(headerValue: string | string[] | undefined, configuredSecret?: string): boolean {
  const expected = configuredSecret ?? env().TELEGRAM_WEBHOOK_SECRET;
  if (!expected) return false;
  if (typeof headerValue !== 'string' || headerValue.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(headerValue), Buffer.from(expected));
  } catch {
    return false;
  }
}

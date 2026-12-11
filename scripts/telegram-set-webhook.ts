// One-shot: register the Telegram webhook URL + secret token. Idempotent —
// calling setWebhook again just overwrites the previous registration.
//
// Usage: npm run telegram:set-webhook -- --url https://cs-chat.96ghq.com/telegram/webhook
// (url defaults to the value below if omitted)
import { env } from '../src/config/env.js';
import { logger } from '../src/lib/logger.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const token = env().TELEGRAM_BOT_TOKEN;
  const secret = env().TELEGRAM_WEBHOOK_SECRET;
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN not set');
  if (!secret) throw new Error('TELEGRAM_WEBHOOK_SECRET not set — generate one (e.g. `openssl rand -hex 32`) and add it to .env first');
  const url = arg('url') ?? 'https://cs-chat.96ghq.com/telegram/webhook';

  const r = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // 'callback_query' is required for the shortcut-menu inline-keyboard
    // buttons (src/connectors/telegram/menu.ts) — without it in this list,
    // Telegram never delivers a button tap to our webhook at all (the
    // customer's tap just hangs/errors client-side; no request, no log line,
    // nothing to catch server-side).
    body: JSON.stringify({ url, secret_token: secret, allowed_updates: ['message', 'callback_query'] }),
  });
  const body = (await r.json()) as { ok: boolean; description?: string };
  logger.info({ body }, 'telegram setWebhook result');
  if (!body.ok) process.exit(1);
}
main().catch((err) => {
  logger.error({ err: String(err) }, 'telegram setWebhook failed');
  process.exit(1);
});

// One-shot: register the bot agent + webhooks for a market. Idempotent.
// Skipped in Phase 1 testing — wired up so we can use it as soon as
// the owner provisions a real LiveChat trial.
import { env, liveChatBase } from '../src/config/env.js';
import { logger } from '../src/lib/logger.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function configCall<T>(action: string, body: unknown): Promise<T> {
  const pat = env().LIVECHAT_PAT;
  if (!pat) throw new Error('LIVECHAT_PAT not set; cannot register bot');
  const r = await fetch(`${liveChatBase()}/configuration/action/${action}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${pat}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const t = await r.text();
    throw new Error(`${action} → ${r.status} ${t.slice(0, 300)}`);
  }
  return (await r.json()) as T;
}

async function main(): Promise<void> {
  const market = (arg('market') ?? 'PH').toUpperCase();
  const publicWebhookBase = arg('public-url');
  if (!publicWebhookBase) {
    console.error('usage: livechat:register -- --market PH --public-url https://<tunnel-hostname>');
    process.exit(2);
  }
  const clientId = env().LIVECHAT_CLIENT_ID;
  if (!clientId) throw new Error('LIVECHAT_CLIENT_ID not set');

  // 1. Create bot agent (idempotent: ignore "already exists" type errors).
  try {
    const bot = await configCall<{ id?: string }>('create_bot', {
      name: `ai-cs-platform-${market.toLowerCase()}`,
      owner_client_id: clientId,
      job_title: 'AI Assistant',
      max_chats_count: 50,
    });
    logger.info({ bot, market }, 'bot created (or already existed)');
  } catch (err) {
    logger.warn({ err: String(err) }, 'bot create skipped (likely exists)');
  }

  // 2. Register webhooks.
  const secret = market === 'PH' ? env().LIVECHAT_WEBHOOK_SECRET_PH : 'phase1-stub-secret';
  const targetUrl = `${publicWebhookBase.replace(/\/$/, '')}/livechat/webhook/${market}`;
  for (const action of ['incoming_event', 'incoming_chat', 'chat_deactivated']) {
    try {
      const w = await configCall('register_webhook', {
        url: targetUrl,
        action,
        secret_key: secret,
        owner_client_id: clientId,
        type: 'license',
      });
      logger.info({ action, w }, 'webhook registered');
    } catch (err) {
      logger.warn({ action, err: String(err) }, 'webhook register skipped (likely exists)');
    }
  }

  logger.info({ market, targetUrl }, 'livechat registration done');
}

main().catch((err) => {
  logger.error({ err: String(err) }, 'register failed');
  process.exit(1);
});

import 'dotenv/config';
import { z } from 'zod';

// Correct boolean parser. z.coerce.boolean() uses JS Boolean(), which turns
// the STRING "false" into true — a dangerous footgun for safety flags. This
// treats only true/1/yes/on (case-insensitive) as true; everything else false.
const zBool = z.preprocess((v) => {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase());
  return false;
}, z.boolean());

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  // Per ADR-0004: each instance owns exactly one market. Required in
  // production; optional in dev (defaults to PH) and test.
  MARKET_CODE: z.string().regex(/^[A-Z]{2,4}$/).optional(),
  DATABASE_URL: z.string().optional(),
  LIVECHAT_PAT: z.string().optional(),
  // 'basic' for a v3 PAT (base64 accountId:token), 'bearer' for an OAuth token.
  LIVECHAT_AUTH: z.enum(['basic', 'bearer']).default('bearer'),
  LIVECHAT_CLIENT_ID: z.string().optional(),
  // Real LiveChat RTM endpoint (receive channel). Used when a real PAT is set.
  LIVECHAT_RTM_URL: z.string().default('wss://api.livechatinc.com/v3.6/agent/rtm/ws'),
  // The bot agent's id/email — used to skip our own messages (loop-guard).
  LIVECHAT_AGENT_ID: z.string().optional(),
  // RTM: treat an email-shaped author (a human agent typing in LiveChat's own
  // UI) as an agent message instead of a customer one. Bypass: set false.
  LIVECHAT_AGENT_AUTHOR_DETECT: zBool.default(true),
  // Safety gate: the bot only starts ACCEPTING real chats when this is true.
  // Login + receive plumbing work regardless; this controls live routing.
  LIVECHAT_ACCEPT_CHATS: zBool.default(false),
  LIVECHAT_API_BASE: z.string().default('https://api.livechatinc.com/v3.6'),
  LIVECHAT_API_BASE_TEST: z.string().default('http://localhost:4040/v3.6'),
  LIVECHAT_WEBHOOK_SECRET_PH: z.string().default('phase1-stub-secret'),
  LIVECHAT_WEBHOOK_SECRET_BD: z.string().optional(),
  LIVECHAT_WEBHOOK_SECRET_PK: z.string().optional(),
  LIVECHAT_WEBHOOK_SECRET_MX: z.string().optional(),

  // Telegram bot connector (second customer-facing channel, alongside LiveChat).
  // Unset => the connector never starts; no behavior change to existing traffic.
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  // Verifies X-Telegram-Bot-Api-Secret-Token on inbound webhooks (set via
  // scripts/telegram-set-webhook.ts). Never bypassed — unset => reject all.
  TELEGRAM_WEBHOOK_SECRET: z.string().optional(),
  TELEGRAM_API_BASE: z.string().default('https://api.telegram.org'),
  TELEGRAM_API_BASE_TEST: z.string().default('http://127.0.0.1:4041'),

  // LINE Messaging API connector (Thailand, owner 2026-11-11). Credentials live
  // on the market row (Team > LINE), not here. LINE_PUBLIC_BASE_URL is this
  // server's public https origin: the webhook URL registered with LINE and the
  // base of /line/media/<token> image URLs (LINE only takes images by URL).
  LINE_API_BASE: z.string().default('https://api.line.me'),
  LINE_API_DATA_BASE: z.string().default('https://api-data.line.me'),
  LINE_API_BASE_TEST: z.string().default('http://127.0.0.1:4047'), // 4045 is a fetch-blocked port
  LINE_PUBLIC_BASE_URL: z.string().optional(),
  // This server's public https origin for customer links (campaign mini-games); falls back to LINE_PUBLIC_BASE_URL.
  PUBLIC_BASE_URL: z.string().optional(),

  // Katalog & Order marketplace connectors: key that seals each market's own
  // app credentials and shop tokens in the DB (src/lib/secret-box.ts, L-268).
  COMMERCE_ENC_KEY: z.string().optional(),

  // WhatsApp via WAHA (self-hosted WhatsApp HTTP API, owner 2026-12-02). The
  // container listens on 127.0.0.1 only; WAHA_API_KEY = its WHATSAPP_API_KEY.
  // WAHA_WEBHOOK_BASE = where WAHA reaches this server (same host → loopback).
  WAHA_URL: z.string().default('http://127.0.0.1:3005'),
  WAHA_API_KEY: z.string().optional(),
  WAHA_WEBHOOK_BASE: z.string().default('http://127.0.0.1:3000'),
  WAHA_URL_TEST: z.string().default('http://127.0.0.1:4049'),
  // Max WhatsApp numbers (= WAHA containers, ~260 MB each) on this server.
  WAHA_MAX_NUMBERS: z.coerce.number().int().min(0).default(4),
  // Campaign WhatsApp broadcast: max messages per number per day (src/campaigns/broadcast.ts).
  CAMPAIGN_BROADCAST_DAILY_MAX: z.coerce.number().int().min(0).default(200),
  // Telegram campaign broadcast: messages per bot per day (official Bot API, so far higher than WhatsApp).
  CAMPAIGN_BROADCAST_TG_DAILY_MAX: z.coerce.number().int().min(0).default(1000),

  // Codary CMS (the source the owner's support scripts are authored in) — lets
  // the admin dashboard browse Codary's own content without opening its site.
  // Unset => the Codary tab shows a "not configured" message; no other
  // behavior changes (this never feeds the reply pipeline automatically).
  CODARY_EMAIL: z.string().optional(),
  CODARY_PASSWORD: z.string().optional(),
  // Ticketing (tickets.96ghq.com REST API) — WD-delay tickets (2026-10-06).
  TICKETING_BASE_URL: z.string().optional(),
  TICKETING_API_KEY: z.string().optional(),
  TICKETING_MOCK: zBool.default(false),
  CODARY_SUPABASE_URL: z.string().default('https://yfgldxvsickzxvsomxyr.supabase.co'),
  CODARY_SUPABASE_ANON_KEY: z.string().default('sb_publishable_qoAgXW3GbOalF6kTPMAbig_yLjo9cpX'),
  // Base URL variants.image_path values resolve against. Images are served
  // through a custom CDN domain, NOT Supabase's own storage URL scheme (an
  // earlier CODARY_STORAGE_BUCKET + Supabase public-storage-object URL guess
  // was wrong — every candidate bucket name 404'd; confirmed 2026-08-25 by
  // inspecting an actual rendered image's URL directly).
  CODARY_IMAGE_BASE_URL: z.string().default('https://img.c9cs-scripts.uk'),

  // Phase 2 — LLM
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL_REPLY: z.string().default('claude-sonnet-4-6'),
  ANTHROPIC_MODEL_FAST: z.string().default('claude-haiku-4-5'),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_EMBED_MODEL: z.string().default('text-embedding-3-small'),
  // Hybrid routing: a cheap FAST model for the front stages (detect/intent/
  // risk/emotion/identity) and a smarter REPLY model for the customer-facing
  // answer. OPENAI_CHAT_MODEL is the back-compat fallback for both.
  OPENAI_CHAT_MODEL: z.string().default('gpt-4o-mini'),
  OPENAI_CHAT_MODEL_FAST: z.string().optional(),
  OPENAI_CHAT_MODEL_REPLY: z.string().optional(),
  // Which LLM provider to use: 'auto' picks anthropic if its key is set, else
  // openai if its key is set, else the deterministic mock.
  LLM_PROVIDER: z.enum(['auto', 'anthropic', 'openai', 'mock']).default('auto'),
  // Per-market daily LLM budget in USD; pipeline degrades to handoff when exceeded.
  LLM_DAILY_BUDGET_USD_PH: z.coerce.number().positive().default(50),
  // Force the deterministic mock LLM (set automatically in tests).
  LLM_MOCK: zBool.default(false),
  // Empathy-first enforcement (pipeline/stages/empathy.ts): on a frustrated /
  // dissatisfied / disappointed turn, prepend a short acknowledgement to the
  // first reply when it doesn't already open with one. Kill switch: false.
  EMPATHY_OPENER: zBool.default(true),
  // Max pipeline jobs processed in parallel. The pipeline is I/O-bound (LLM
  // HTTP), so this can be well above CPU count. Raise as OpenAI rate-limit
  // headroom allows.
  QUEUE_CONCURRENCY: z.coerce.number().int().positive().default(16),
  // Burst merge (runPipeline): text messages from one conversation that arrive
  // within MESSAGE_MERGE_MS of each other are answered ONCE, as one turn
  // (capped MESSAGE_MERGE_CAP_MS after the first). 0 disables.
  MESSAGE_MERGE_MS: z.coerce.number().int().min(0).default(1500),
  MESSAGE_MERGE_CAP_MS: z.coerce.number().int().min(0).default(6000),
  // A message that already reads complete (ends in ? . !, or 3+ words not
  // ending on a dangling word like "to"/"and") waits only this long for more
  // (owner 2026-10-19: replies felt slow; every turn paid the full 1.5 s).
  // Fragments keep MESSAGE_MERGE_MS. 0 = no wait for complete messages.
  MESSAGE_MERGE_COMPLETE_MS: z.coerce.number().int().min(0).default(700),
  // Web widget: how long a hidden/closed chat page has to come back before
  // its chat is ended (/chatbot/leave). Mobile app-switching needs minutes.
  WIDGET_LEAVE_GRACE_MS: z.coerce.number().int().min(10_000).default(15 * 60_000),
  // Server monitoring page (/monitoring, owner request 2026-11-03): bcrypt
  // hash of the owner's own password, and the cookie-signing secret. Either
  // unset = the page is off (404) — staging has neither.
  MONITOR_PASSWORD_HASH: z.string().optional(),
  MONITOR_SESSION_SECRET: z.string().min(32).optional(),
  // An auto-assigned chat with no agent reply after this long moves to another
  // agent and the first one is switched to not accepting. 0 disables.
  MISSED_CHAT_MS: z.coerce.number().int().min(0).default(25_000), // 25 s (owner 2026-10-21; was 1 min from 2026-10-14, 25 s before)
  // The owner's ReqAI ingest (reqai.96ghq.com) — AI CS error reports from the
  // dashboard are posted here (owner 2026-10-23). Unset (staging) = not sent.
  DEPLOY_NOTIFY_URL: z.string().url().optional(),
  // ReqAI auto-fix (docs/reqai-auto-fix.md, owner 2026-10-30). The secret is
  // the x-reqai-secret header of ReqAI's external API (create ticket, programs).
  REQAI_SECRET: z.string().optional(),
  REQAI_BASE_URL: z.string().url().default('https://reqai.96ghq.com'),
  REQAI_ASSIGNEE_ID: z.string().default('u_1785741820779'),
  REQAI_PROJECT_TITLE: z.string().default('Chat Bot AI CS Platform'),
  // TKT-1023: tickets created from "Mark AI error" — the program (request) and
  // the reporter account (must exist in ReqAI; default = the auto-fix login).
  REQAI_REQUEST_ID: z.string().default('r_c9b8d6a027431207afc7'),
  REQAI_REPORTER_EMAIL: z.string().optional(),
  // The auto-fix account's ReqAI login (owner 2026-10-30): lists, updates and
  // comments on its tickets through the ReqAI web app's own API.
  REQAI_LOGIN_EMAIL: z.string().optional(),
  REQAI_LOGIN_PASSWORD: z.string().optional(),

  // Phase 3 — Back office (PH)
  BO_PH_BASE_URL: z.string().default('https://api.boc9ph.net'),
  BO_PH_USERNAME: z.string().optional(),
  BO_PH_PASSWORD: z.string().optional(),
  BO_PH_TOTP_SECRET: z.string().optional(),
  // Comma-separated member statuses considered "active" for the KYC check.
  BO_PH_ACTIVE_STATUSES: z.string().default('active,normal,verified'),
  // Force the deterministic mock BO adapter (set automatically in tests).
  BO_MOCK: zBool.default(false),
  // Staging only: the mock BO treats ANY username as a test member (pending
  // WD, processing deposits) so the ticket flows can be tried. See mock.ts.
  BO_MOCK_ANY_USERNAME: zBool.default(false),

  // Phase 4c — Admin dashboard
  ADMIN_BOOTSTRAP_USER: z.string().default('admin'),
  ADMIN_BOOTSTRAP_PASSWORD: z.string().optional(),
  ADMIN_SESSION_SECRET: z.string().default('dev-admin-session-secret-change-me'),
});

export type Env = z.infer<typeof schema>;

let cached: Env | null = null;
export function env(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    console.error('Invalid environment:', parsed.error.flatten().fieldErrors);
    process.exit(1);
  }
  cached = parsed.data;
  // Production must have an explicit MARKET_CODE per ADR-0004.
  if (cached.NODE_ENV === 'production' && !cached.MARKET_CODE) {
    console.error('FATAL: MARKET_CODE is required in production (ADR-0004).');
    process.exit(1);
  }
  return cached;
}

export function instanceMarket(): string {
  const e = env();
  if (e.MARKET_CODE) return e.MARKET_CODE;
  return e.NODE_ENV === 'test' ? 'PH' : 'PH';
}

export function liveChatBase(): string {
  const e = env();
  // Route to the mock LiveChat server unless we have a real PAT.
  // - Tests always use the mock.
  // - Dev with no real PAT (or the stub) uses the mock.
  // - Setting LIVECHAT_PAT to a real value flips us to prod.
  const hasRealPat = !!e.LIVECHAT_PAT && e.LIVECHAT_PAT !== 'phase1-stub-pat';
  if (e.NODE_ENV === 'test') return e.LIVECHAT_API_BASE_TEST;
  if (!hasRealPat) return e.LIVECHAT_API_BASE_TEST;
  return e.LIVECHAT_API_BASE;
}

export function lineApiBase(): { api: string; data: string } {
  const e = env();
  return e.NODE_ENV === 'test' ? { api: e.LINE_API_BASE_TEST, data: e.LINE_API_BASE_TEST } : { api: e.LINE_API_BASE, data: e.LINE_API_DATA_BASE };
}

export function wahaApiBase(): string {
  const e = env();
  return e.NODE_ENV === 'test' ? e.WAHA_URL_TEST : e.WAHA_URL.replace(/\/+$/, '');
}

export function telegramApiBase(): string {
  const e = env();
  return e.NODE_ENV === 'test' ? e.TELEGRAM_API_BASE_TEST : e.TELEGRAM_API_BASE;
}

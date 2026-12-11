-- LINE per brand (owner 2026-11-11, replaces the one-OA-per-market setup of
-- migration 100 the same day): every company has its OWN LINE Official
-- Account — channel secret, access token, on/off, webhook
-- /line/webhook/c/<company id>. Secret / token are write-only in the admin API.
-- line_bot_user_id = the OA's own bot user id (from LINE /v2/bot/info), so one
-- OA can never be linked to two companies.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS line_channel_secret TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS line_channel_token TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS line_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS line_bot_user_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS companies_line_bot_user_idx ON companies (line_bot_user_id) WHERE line_bot_user_id IS NOT NULL;

-- A market-level OA (migration 100) moves to the company it answered for;
-- the market copy is switched off (its token stays only for chats already
-- keyed by market, line:<market>:<user>).
UPDATE companies c
   SET line_channel_secret = m.line_channel_secret, line_channel_token = m.line_channel_token, line_enabled = m.line_enabled
  FROM markets m
 WHERE c.market_id = m.id AND m.line_company IS NOT NULL AND lower(c.name) = lower(m.line_company)
   AND m.line_channel_token IS NOT NULL AND c.line_channel_token IS NULL;
UPDATE markets SET line_enabled = FALSE WHERE line_enabled;

-- Optional relay (owner 2026-11-11, JAI88): the URL registered at LINE when
-- the brand's events go through the owner's own forwarder first (e.g. a
-- Cloudflare Worker that fans out to several systems and forwards the raw
-- body + X-Line-Signature to /line/webhook/c/<id>). NULL = LINE calls us directly.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS line_webhook_url TEXT;

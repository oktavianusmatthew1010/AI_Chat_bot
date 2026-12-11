-- LINE Official Account channel (owner 2026-11-11, Thailand, staging first).
-- ONE LINE OA per market (one OA serves every brand of that market) — so the
-- config lives on markets, not brands. line_company = the fixed brand (company
-- name) whose content the bot answers with. Secret / token are write-only in
-- the admin API (never in list responses, never logged), same as Telegram's.
ALTER TABLE markets ADD COLUMN IF NOT EXISTS line_channel_secret TEXT;
ALTER TABLE markets ADD COLUMN IF NOT EXISTS line_channel_token TEXT;
ALTER TABLE markets ADD COLUMN IF NOT EXISTS line_company TEXT;
ALTER TABLE markets ADD COLUMN IF NOT EXISTS line_enabled BOOLEAN NOT NULL DEFAULT FALSE;

-- LINE only sends images by public HTTPS URL (no upload API), so outbound
-- images are kept here and served by GET /line/media/:token (unguessable
-- 32-byte token, expires after 7 days).
CREATE TABLE IF NOT EXISTS line_media (
  token TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  bytes BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '7 days'
);
CREATE INDEX IF NOT EXISTS line_media_expires_idx ON line_media (expires_at);

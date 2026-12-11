-- One-time mini-game links (owner 2026-12-03: animated games for WhatsApp /
-- Telegram / LINE, which can't animate inside the chat). The customer types
-- SPIN, gets /play/<token>; the draw happens when they spin on that page and
-- the result is posted back into their chat. A token is single-use + expires.
CREATE TABLE IF NOT EXISTS campaign_play_tokens (
  token           TEXT PRIMARY KEY,
  campaign_id     INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  chat_key        TEXT NOT NULL,
  market_id       INTEGER NOT NULL,
  company_id      INTEGER,
  lang            TEXT NOT NULL DEFAULT 'id',
  expires_at      TIMESTAMPTZ NOT NULL,
  used_at         TIMESTAMPTZ,
  result          JSONB,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS campaign_play_tokens_conv_idx ON campaign_play_tokens (conversation_id, created_at DESC);

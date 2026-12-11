-- Phase 1 schema.
-- Designed for both real Postgres 16 and pglite — keep SQL standard.

CREATE TABLE IF NOT EXISTS markets (
  id                   SERIAL PRIMARY KEY,
  code                 TEXT NOT NULL UNIQUE,           -- 'PH', 'BD', ...
  name                 TEXT NOT NULL,
  default_lang         TEXT NOT NULL,
  livechat_license_id  TEXT,
  default_group_id     INTEGER,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS brands (
  id                   SERIAL PRIMARY KEY,
  market_id            INTEGER NOT NULL REFERENCES markets(id) ON DELETE CASCADE,
  code                 TEXT NOT NULL,
  name                 TEXT NOT NULL,
  public_url           TEXT,
  livechat_group_id    INTEGER,
  voice_pack_code      TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (market_id, code)
);

CREATE TABLE IF NOT EXISTS conversations (
  id                   SERIAL PRIMARY KEY,
  market_id            INTEGER NOT NULL REFERENCES markets(id),
  brand_id             INTEGER REFERENCES brands(id),
  livechat_chat_id     TEXT NOT NULL,
  livechat_thread_id   TEXT,
  customer_id          TEXT,
  state                TEXT NOT NULL DEFAULT 'open',
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at            TIMESTAMPTZ,
  UNIQUE (livechat_chat_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id                   SERIAL PRIMARY KEY,
  conversation_id      INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  livechat_event_id    TEXT NOT NULL UNIQUE,           -- idempotency anchor
  role                 TEXT NOT NULL CHECK (role IN ('customer','bot','agent','system')),
  text                 TEXT NOT NULL,
  lang_detected        TEXT,
  intent               TEXT,
  risk_flags           JSONB NOT NULL DEFAULT '{}'::jsonb,
  sent_via             TEXT,                            -- 'livechat', 'internal', etc.
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS messages_conv_created_idx
  ON messages(conversation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS handoff_audit (
  id                   SERIAL PRIMARY KEY,
  conversation_id      INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  reason               TEXT NOT NULL,
  risk_category        TEXT,
  to_group_id          INTEGER,
  to_agent_id          TEXT,
  payload              JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS handoff_audit_conv_idx
  ON handoff_audit(conversation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS metrics_events (
  id                   SERIAL PRIMARY KEY,
  kind                 TEXT NOT NULL,
  market_id            INTEGER REFERENCES markets(id),
  brand_id             INTEGER REFERENCES brands(id),
  value                JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS metrics_events_kind_created_idx
  ON metrics_events(kind, created_at DESC);

-- Tracks applied migrations.
CREATE TABLE IF NOT EXISTS schema_migrations (
  version              TEXT PRIMARY KEY,
  applied_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Campaign → Gamification, phase 1 (owner 2026-12-13, scripts/AICS_Gamification.md):
-- the "Paspor Stempel" campaign type, a per-market brand-asset library, published
-- versions (participants keep the version they joined), daily stamp codes,
-- passports + stamps, and the funnel events.

ALTER TABLE campaigns DROP CONSTRAINT IF EXISTS campaigns_type_check;
ALTER TABLE campaigns ADD CONSTRAINT campaigns_type_check CHECK (type = ANY (ARRAY['claim'::text, 'spin'::text, 'checkin'::text, 'quiz'::text, 'passport'::text]));
-- The version customers currently join (NULL = never published).
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS live_version INTEGER;

-- Brand assets: a market only ever sees / attaches its own (spec §3).
CREATE TABLE IF NOT EXISTS campaign_assets (
  id          SERIAL PRIMARY KEY,
  market_id   INTEGER NOT NULL REFERENCES markets(id) ON DELETE CASCADE,
  company_id  INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  kind        TEXT NOT NULL,
  name        TEXT NOT NULL DEFAULT '',
  tags        TEXT[] NOT NULL DEFAULT '{}',
  mime        TEXT NOT NULL,
  width       INTEGER,
  height      INTEGER,
  bytes       INTEGER NOT NULL,
  sha256      TEXT NOT NULL,
  original    BYTEA NOT NULL,
  mobile_webp BYTEA,
  created_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS campaign_assets_market_idx ON campaign_assets (market_id, archived_at, id DESC);

-- A published snapshot (config + the assets it used). Never edited.
CREATE TABLE IF NOT EXISTS campaign_versions (
  campaign_id  INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  version      INTEGER NOT NULL,
  config       JSONB NOT NULL,
  asset_ids    INTEGER[] NOT NULL DEFAULT '{}',
  note         TEXT NOT NULL DEFAULT '',
  published_by TEXT,
  published_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, version)
);

-- One code per campaign per local day, handed out by the cashier / admin.
CREATE TABLE IF NOT EXISTS campaign_stamp_codes (
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  local_date  DATE NOT NULL,
  code        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (campaign_id, local_date)
);

CREATE TABLE IF NOT EXISTS campaign_passports (
  id              SERIAL PRIMARY KEY,
  campaign_id     INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  version         INTEGER NOT NULL,
  market_id       INTEGER NOT NULL REFERENCES markets(id) ON DELETE CASCADE,
  customer_key    TEXT NOT NULL,
  chat_key        TEXT,
  conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
  joined_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  joined_date     DATE NOT NULL,
  expires_at      TIMESTAMPTZ NOT NULL,
  completed_at    TIMESTAMPTZ,
  claim_id        INTEGER REFERENCES campaign_claims(id) ON DELETE SET NULL,
  voucher_code    TEXT,
  UNIQUE (campaign_id, customer_key)
);
CREATE INDEX IF NOT EXISTS campaign_passports_campaign_idx ON campaign_passports (campaign_id, joined_at);

CREATE TABLE IF NOT EXISTS campaign_stamps (
  id          SERIAL PRIMARY KEY,
  passport_id INTEGER NOT NULL REFERENCES campaign_passports(id) ON DELETE CASCADE,
  local_date  DATE NOT NULL,
  source      TEXT NOT NULL CHECK (source IN ('code', 'admin')),
  granted_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (passport_id, local_date)
);

-- Wrong stamp-code attempts (guessing guard), per customer per local day.
CREATE TABLE IF NOT EXISTS campaign_stamp_attempts (
  campaign_id  INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  customer_key TEXT NOT NULL,
  local_date   DATE NOT NULL,
  wrong        INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (campaign_id, customer_key, local_date)
);

-- Multi-use page link (24 h) for the passport page.
CREATE TABLE IF NOT EXISTS campaign_page_tokens (
  token           TEXT PRIMARY KEY,
  campaign_id     INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  market_id       INTEGER NOT NULL,
  customer_key    TEXT NOT NULL,
  chat_key        TEXT NOT NULL,
  conversation_id INTEGER REFERENCES conversations(id) ON DELETE CASCADE,
  expires_at      TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS campaign_events (
  id           BIGSERIAL PRIMARY KEY,
  campaign_id  INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  version      INTEGER,
  customer_key TEXT,
  event        TEXT NOT NULL CHECK (event IN ('welcome_viewed','joined','stamp_earned','mission_completed','voucher_issued','voucher_redeemed')),
  detail       JSONB NOT NULL DEFAULT '{}',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS campaign_events_campaign_idx ON campaign_events (campaign_id, event, created_at);

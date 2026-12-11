-- Campaign menu + gamification (owner 2026-12-03). See src/campaigns/.
-- A campaign is claimed in chat by keyword or by a fixed command (SPIN /
-- CHECKIN / KUIS / POIN). Rewards are a voucher code from an uploaded pool
-- (automatic) or a manual claim an agent credits in BO / the shop — nothing
-- here moves money (CLAUDE.md).
CREATE TABLE IF NOT EXISTS campaigns (
  id                 SERIAL PRIMARY KEY,
  market_id          INTEGER NOT NULL REFERENCES markets(id) ON DELETE CASCADE,
  company_id         INTEGER REFERENCES companies(id) ON DELETE CASCADE,   -- NULL = every company of the market
  name               TEXT NOT NULL,
  type               TEXT NOT NULL CHECK (type IN ('claim','spin','checkin','quiz')),
  keyword            TEXT,
  description        TEXT NOT NULL DEFAULT '',
  terms              TEXT NOT NULL DEFAULT '',
  starts_at          TIMESTAMPTZ,
  ends_at            TIMESTAMPTZ,
  status             TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','paused','ended')),
  reward_mode        TEXT NOT NULL DEFAULT 'manual' CHECK (reward_mode IN ('voucher','manual','none')),
  reward_label       TEXT NOT NULL DEFAULT '',
  per_customer_limit INTEGER NOT NULL DEFAULT 1 CHECK (per_customer_limit >= 1),
  limit_period       TEXT NOT NULL DEFAULT 'once' CHECK (limit_period IN ('once','day','week')),
  total_quota        INTEGER,
  require_username   BOOLEAN NOT NULL DEFAULT FALSE,
  points             INTEGER NOT NULL DEFAULT 0,
  config             JSONB NOT NULL DEFAULT '{}'::jsonb,
  offer_in_chat      BOOLEAN NOT NULL DEFAULT TRUE,
  timezone           TEXT NOT NULL DEFAULT 'Asia/Jakarta',
  created_by         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS campaigns_keyword_idx ON campaigns (market_id, upper(keyword)) WHERE keyword IS NOT NULL AND status <> 'ended';
CREATE INDEX IF NOT EXISTS campaigns_market_idx ON campaigns (market_id, status);

CREATE TABLE IF NOT EXISTS campaign_claims (
  id              SERIAL PRIMARY KEY,
  campaign_id     INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
  customer_key    TEXT NOT NULL,
  chat_key        TEXT,
  channel         TEXT,
  username        TEXT,
  prize_label     TEXT,
  voucher_code    TEXT,
  points          INTEGER NOT NULL DEFAULT 0,
  status          TEXT NOT NULL CHECK (status IN ('issued','pending','approved','rejected','lost','done')),
  detail          JSONB NOT NULL DEFAULT '{}'::jsonb,
  reviewed_by     TEXT,
  review_note     TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS campaign_claims_cust_idx ON campaign_claims (campaign_id, customer_key, created_at DESC);
CREATE INDEX IF NOT EXISTS campaign_claims_status_idx ON campaign_claims (campaign_id, status);

CREATE TABLE IF NOT EXISTS campaign_vouchers (
  id          SERIAL PRIMARY KEY,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  prize_key   TEXT,
  code        TEXT NOT NULL,
  claim_id    INTEGER REFERENCES campaign_claims(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (campaign_id, code)
);
CREATE INDEX IF NOT EXISTS campaign_vouchers_free_idx ON campaign_vouchers (campaign_id, prize_key) WHERE claim_id IS NULL;

CREATE TABLE IF NOT EXISTS campaign_players (
  market_id         INTEGER NOT NULL REFERENCES markets(id) ON DELETE CASCADE,
  customer_key      TEXT NOT NULL,
  display_name      TEXT,
  last_chat_key     TEXT,
  points            INTEGER NOT NULL DEFAULT 0,
  streak            INTEGER NOT NULL DEFAULT 0,
  best_streak       INTEGER NOT NULL DEFAULT 0,
  last_checkin_date DATE,
  opt_out_broadcast BOOLEAN NOT NULL DEFAULT FALSE,
  rg_override       BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (market_id, customer_key)
);
CREATE INDEX IF NOT EXISTS campaign_players_points_idx ON campaign_players (market_id, points DESC);

CREATE TABLE IF NOT EXISTS campaign_broadcasts (
  id            SERIAL PRIMARY KEY,
  market_id     INTEGER NOT NULL REFERENCES markets(id) ON DELETE CASCADE,
  campaign_id   INTEGER REFERENCES campaigns(id) ON DELETE SET NULL,
  wa_number_id  INTEGER NOT NULL REFERENCES whatsapp_numbers(id) ON DELETE CASCADE,
  message       TEXT NOT NULL,
  audience_days INTEGER NOT NULL,
  status        TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','paused','done','stopped','failed')),
  total         INTEGER NOT NULL DEFAULT 0,
  sent          INTEGER NOT NULL DEFAULT 0,
  failed        INTEGER NOT NULL DEFAULT 0,
  skipped       INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT,
  created_by    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at   TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS campaign_broadcast_recipients (
  broadcast_id    INTEGER NOT NULL REFERENCES campaign_broadcasts(id) ON DELETE CASCADE,
  chat_key        TEXT NOT NULL,
  conversation_id INTEGER,
  customer_key    TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','failed','skipped')),
  error           TEXT,
  sent_at         TIMESTAMPTZ,
  PRIMARY KEY (broadcast_id, chat_key)
);
CREATE INDEX IF NOT EXISTS campaign_bc_recipients_queued_idx ON campaign_broadcast_recipients (broadcast_id) WHERE status = 'queued';

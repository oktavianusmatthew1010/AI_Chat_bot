-- Auto voucher codes + saving / exchanging points (owner 2026-12-04).

-- 1. Voucher codes can be generated automatically, with an expiry, and marked used.
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS voucher_auto BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS voucher_prefix TEXT;
ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS voucher_valid_days INTEGER NOT NULL DEFAULT 30;

CREATE TABLE IF NOT EXISTS point_rewards (
  id                 SERIAL PRIMARY KEY,
  market_id          INTEGER NOT NULL REFERENCES markets(id) ON DELETE CASCADE,
  company_id         INTEGER REFERENCES companies(id) ON DELETE CASCADE,
  name               TEXT NOT NULL,
  description        TEXT NOT NULL DEFAULT '',
  cost               INTEGER NOT NULL CHECK (cost > 0),
  reward_mode        TEXT NOT NULL DEFAULT 'voucher' CHECK (reward_mode IN ('voucher','manual')),
  stock              INTEGER,
  voucher_prefix     TEXT,
  voucher_valid_days INTEGER NOT NULL DEFAULT 30,
  active             BOOLEAN NOT NULL DEFAULT TRUE,
  sort               INTEGER NOT NULL DEFAULT 0,
  created_by         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS point_rewards_market_idx ON point_rewards (market_id, active);

CREATE TABLE IF NOT EXISTS point_redemptions (
  id              SERIAL PRIMARY KEY,
  reward_id       INTEGER NOT NULL REFERENCES point_rewards(id) ON DELETE CASCADE,
  market_id       INTEGER NOT NULL REFERENCES markets(id) ON DELETE CASCADE,
  customer_key    TEXT NOT NULL,
  chat_key        TEXT,
  conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
  cost            INTEGER NOT NULL,
  voucher_code    TEXT,
  status          TEXT NOT NULL CHECK (status IN ('issued','pending','approved','rejected')),
  reviewed_by     TEXT,
  review_note     TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS point_redemptions_market_idx ON point_redemptions (market_id, status, id DESC);

ALTER TABLE campaign_vouchers ALTER COLUMN campaign_id DROP NOT NULL;
ALTER TABLE campaign_vouchers ADD COLUMN IF NOT EXISTS reward_id INTEGER REFERENCES point_rewards(id) ON DELETE CASCADE;
ALTER TABLE campaign_vouchers ADD COLUMN IF NOT EXISTS redemption_id INTEGER REFERENCES point_redemptions(id) ON DELETE SET NULL;
ALTER TABLE campaign_vouchers ADD COLUMN IF NOT EXISTS market_id INTEGER REFERENCES markets(id) ON DELETE CASCADE;
ALTER TABLE campaign_vouchers ADD COLUMN IF NOT EXISTS auto BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE campaign_vouchers ADD COLUMN IF NOT EXISTS issued_at TIMESTAMPTZ;
ALTER TABLE campaign_vouchers ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE campaign_vouchers ADD COLUMN IF NOT EXISTS used_at TIMESTAMPTZ;
ALTER TABLE campaign_vouchers ADD COLUMN IF NOT EXISTS used_by TEXT;
ALTER TABLE campaign_vouchers ADD COLUMN IF NOT EXISTS used_note TEXT;
UPDATE campaign_vouchers v SET market_id = k.market_id FROM campaigns k WHERE k.id = v.campaign_id AND v.market_id IS NULL;
DO $$ BEGIN
  ALTER TABLE campaign_vouchers ADD CONSTRAINT campaign_vouchers_owner_check CHECK (campaign_id IS NOT NULL OR reward_id IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS campaign_vouchers_code_idx ON campaign_vouchers (market_id, upper(code));

-- 2. Points: level follows points EARNED, so spending never drops a level.
ALTER TABLE campaign_players ADD COLUMN IF NOT EXISTS lifetime_points INTEGER NOT NULL DEFAULT 0;
UPDATE campaign_players SET lifetime_points = points WHERE lifetime_points = 0 AND points > 0;

-- 3. One account per customer: a chat identity can be linked to another
--    (WhatsApp number, member username, or by an agent).
CREATE TABLE IF NOT EXISTS campaign_player_links (
  market_id  INTEGER NOT NULL REFERENCES markets(id) ON DELETE CASCADE,
  from_key   TEXT NOT NULL,
  to_key     TEXT NOT NULL,
  method     TEXT NOT NULL CHECK (method IN ('whatsapp','username','admin')),
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (market_id, from_key)
);
CREATE INDEX IF NOT EXISTS campaign_player_links_to_idx ON campaign_player_links (market_id, to_key);

CREATE TABLE IF NOT EXISTS campaign_link_codes (
  code       TEXT PRIMARY KEY,
  market_id  INTEGER NOT NULL REFERENCES markets(id) ON DELETE CASCADE,
  from_key   TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

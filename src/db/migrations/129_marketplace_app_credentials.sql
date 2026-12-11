-- Each online-shop market brings its OWN Shopee / TikTok Shop (Tokopedia) app
-- (owner 2026-12-09, tasks/lessons.md L-268) — entered in the dashboard,
-- sealed with COMMERCE_ENC_KEY (src/lib/secret-box.ts). Never returned to the UI.
CREATE TABLE IF NOT EXISTS marketplace_app_credentials (
  market_id   INTEGER NOT NULL REFERENCES markets(id) ON DELETE CASCADE,
  platform    TEXT NOT NULL CHECK (platform IN ('shopee', 'tiktok')),
  creds_enc   TEXT NOT NULL,          -- sealed JSON { field: value }
  public      JSONB NOT NULL DEFAULT '{}'::jsonb,  -- non-secret fields, for display
  updated_by  TEXT,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (market_id, platform)
);

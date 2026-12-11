-- Katalog & Order ↔ Shopee / TikTok Shop (Tokopedia) connectors, read-only
-- (owner 2026-12-09). One row per connected shop. Tokens are AES-256-GCM
-- sealed (src/lib/secret-box.ts) — never stored or returned in plaintext.
CREATE TABLE IF NOT EXISTS marketplace_connections (
  id                  SERIAL PRIMARY KEY,
  company_id          INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  platform            TEXT NOT NULL CHECK (platform IN ('shopee', 'tiktok')),
  shop_id             TEXT NOT NULL,           -- Shopee shop_id / TikTok shop id
  shop_cipher         TEXT,                    -- TikTok: required on every shop call
  shop_name           TEXT,
  access_token_enc    TEXT,
  refresh_token_enc   TEXT,
  access_expires_at   TIMESTAMPTZ,
  refresh_expires_at  TIMESTAMPTZ,
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'error', 'revoked')),
  status_reason       TEXT,
  last_sync_at        TIMESTAMPTZ,
  last_result         JSONB,
  connected_by        TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_id, platform, shop_id)
);
CREATE INDEX IF NOT EXISTS marketplace_connections_company ON marketplace_connections (company_id);

-- products.source gains 'shopee' / 'tiktok'; external_id is prefixed per
-- platform ("tiktok:<product>:<sku>") so it never collides with feed ids.
ALTER TABLE products ADD COLUMN IF NOT EXISTS marketplace_url TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS connection_id INTEGER REFERENCES marketplace_connections(id) ON DELETE SET NULL;

-- Plugin & API per company (owner 2026-11-23): "setiap chat bot bisa integrasi
-- dengan plugin dan bisa design plugin-nya sesuai color tone customer, lalu
-- bisa integrasi juga via API".
-- widget_theme: the embeddable widget's look (src/admin/widget-theme.ts).
ALTER TABLE companies ADD COLUMN IF NOT EXISTS widget_theme JSONB;

-- API keys for the public chat API (src/api/public-v1.ts). Only a SHA-256 of
-- the key is stored; the plaintext is shown once when it is created.
CREATE TABLE IF NOT EXISTS api_keys (
  id           SERIAL PRIMARY KEY,
  company_id   INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  key_prefix   TEXT NOT NULL,
  key_hash     TEXT NOT NULL UNIQUE,
  created_by   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ,
  revoked_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS api_keys_company_idx ON api_keys (company_id);

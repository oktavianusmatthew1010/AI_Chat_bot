-- Phase 4c: DB-backed config overrides (edit without redeploy).
-- A loader reads the override here first, falls back to the committed JSON file.
CREATE TABLE IF NOT EXISTS config_overrides (
  id          SERIAL PRIMARY KEY,
  market      TEXT NOT NULL,
  key         TEXT NOT NULL,
  value       JSONB NOT NULL,
  updated_by  TEXT,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (market, key)
);

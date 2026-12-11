-- Leads (owner 2026-11-17): an agent turns a chat into a sales lead —
-- name / phone / email / interest / notes — and the team works it through a
-- status pipeline on the Leads page (src/admin/leads.ts).
CREATE TABLE IF NOT EXISTS leads (
  id              SERIAL PRIMARY KEY,
  market_id       INTEGER NOT NULL REFERENCES markets(id) ON DELETE CASCADE,
  conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
  company         TEXT,
  name            TEXT,
  phone           TEXT,
  email           TEXT,
  -- demo_account | live_account | deposit | other
  interest        TEXT NOT NULL DEFAULT 'other',
  notes           TEXT,
  -- new | contacted | interested | won | lost
  status          TEXT NOT NULL DEFAULT 'new',
  created_by      TEXT,
  updated_by      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS leads_market_idx ON leads (market_id, created_at DESC);
CREATE INDEX IF NOT EXISTS leads_conversation_idx ON leads (conversation_id);

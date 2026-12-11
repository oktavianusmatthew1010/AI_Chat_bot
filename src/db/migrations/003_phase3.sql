-- Phase 3: identity / KYC state + audit.

ALTER TABLE conversations ADD COLUMN IF NOT EXISTS identity_status TEXT NOT NULL DEFAULT 'none';
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS verified_member_id TEXT;

CREATE TABLE IF NOT EXISTS kyc_audit (
  id               SERIAL PRIMARY KEY,
  conversation_id  INTEGER REFERENCES conversations(id) ON DELETE CASCADE,
  market_id        INTEGER REFERENCES markets(id),
  claimed          JSONB NOT NULL DEFAULT '{}'::jsonb,   -- which fields were provided (not raw secrets)
  items            JSONB NOT NULL DEFAULT '[]'::jsonb,    -- per-item pass/fail
  verified         BOOLEAN NOT NULL DEFAULT FALSE,
  member_id        TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS kyc_audit_conv_idx ON kyc_audit(conversation_id, created_at DESC);

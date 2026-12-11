-- Audit trail for every time the AI reads a member's balance (from getMember's
-- primary wallet) and discloses it in chat. One row per disclosure: which
-- conversation, which market, which member, and when. Mirrors
-- transaction_disclosure_audit (026_transaction_audit.sql) / otp_disclosure_audit
-- (014_otp_audit.sql) — the balance figure itself is NEVER stored here.
CREATE TABLE IF NOT EXISTS balance_disclosure_audit (
  id              BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id),
  market_id       BIGINT NOT NULL,
  member_id       TEXT NOT NULL,
  disclosed_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS balance_disclosure_member_idx ON balance_disclosure_audit(member_id, disclosed_at);
CREATE INDEX IF NOT EXISTS balance_disclosure_market_idx ON balance_disclosure_audit(market_id, disclosed_at);

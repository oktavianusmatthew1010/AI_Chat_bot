-- Audit trail for every time the AI reads a member's last transaction (deposit /
-- withdraw / adjustment) and discloses it in chat. One row per disclosure: which
-- conversation, which market, which member, and when. Mirrors otp_disclosure_audit
-- (014_otp_audit.sql) — the transaction details themselves are NEVER stored here.
CREATE TABLE IF NOT EXISTS transaction_disclosure_audit (
  id              BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id),
  market_id       BIGINT NOT NULL,
  member_id       TEXT NOT NULL,
  disclosed_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS transaction_disclosure_member_idx ON transaction_disclosure_audit(member_id, disclosed_at);
CREATE INDEX IF NOT EXISTS transaction_disclosure_market_idx ON transaction_disclosure_audit(market_id, disclosed_at);

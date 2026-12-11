-- Audit trail for every time the AI reads a member's OTP and discloses it in
-- chat (read-only BO self-service). One row per disclosure: which conversation,
-- which market, which member, and when. The OTP code itself is NEVER stored.
-- This is the accountability record for the SMS-2FA-bypass that OTP-read implies.
CREATE TABLE IF NOT EXISTS otp_disclosure_audit (
  id              BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id),
  market_id       BIGINT NOT NULL,
  member_id       TEXT NOT NULL,
  disclosed_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS otp_disclosure_member_idx ON otp_disclosure_audit(member_id, disclosed_at);
CREATE INDEX IF NOT EXISTS otp_disclosure_market_idx ON otp_disclosure_audit(market_id, disclosed_at);

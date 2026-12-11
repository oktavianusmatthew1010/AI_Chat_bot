-- Which account-specific intent (otp_not_received / transaction_inquiry /
-- balance_inquiry / other) triggered the current 'awaiting_id' state, so a
-- follow-up turn that answers the pending identity ask (often a bare
-- username/phone with no verbal context) can be routed back into the SAME
-- KYC handler even if a fresh, context-blind intent classification of that
-- reply alone no longer flags it as accountSpecific.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS pending_kyc_intent TEXT;

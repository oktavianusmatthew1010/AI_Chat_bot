-- Receipt-detail confirmation: when a customer's screenshot reads as a
-- payment/transaction receipt, the AI asks them to confirm what it read
-- (transaction no./amount/method) before doing anything else with the
-- message. Presence IS "awaiting confirmation" — no separate status column,
-- same convention as open_issues (025_open_issues.sql).
-- Shape: {transactionRef?, amount?, currency?, method?, askedCount: number}
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS pending_receipt JSONB;

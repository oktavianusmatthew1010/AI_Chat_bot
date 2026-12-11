-- Several deposit receipts in one chat (owner 2026-10-20, case #48590): the
-- receipts collected so far, until the member agrees to one ticket per
-- receipt (stage 'confirm') and gives the username (stage 'username').
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS pending_receipt_batch jsonb;

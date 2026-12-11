-- Deposit flow (owner 2026-10-07): the chat is waiting for a corrected
-- deposit receipt ('receipt') or the QR code screenshot ('qr'). Holds the
-- verified member and, for 'qr', the receipt already read (amount + the
-- image, re-encoded ≤ 1 MB, so it can be attached to the ticket with the QR).
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS pending_deposit jsonb;

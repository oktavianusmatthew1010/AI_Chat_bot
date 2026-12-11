-- Missing WD flow (owner 2026-10-07): the MISSING WD ticket lives in the same
-- table as the WD DELAY one (key 'mwd:<orderRef>'), plus the 5-minute hold and
-- the receipt Payment attaches to the ticket. pending_missing_wd = the chat is
-- waiting for the member to say the withdrawal amount.
ALTER TABLE wd_tickets
  ADD COLUMN IF NOT EXISTS query_type text NOT NULL DEFAULT 'wd_delay',
  ADD COLUMN IF NOT EXISTS amount numeric,
  ADD COLUMN IF NOT EXISTS lang text,
  ADD COLUMN IF NOT EXISTS hold_until timestamptz,
  -- waiting | sent | mismatch | timeout | human | closed
  ADD COLUMN IF NOT EXISTS mwd_state text,
  ADD COLUMN IF NOT EXISTS receipt_path text,
  ADD COLUMN IF NOT EXISTS receipt_amount numeric,
  ADD COLUMN IF NOT EXISTS resolved_at timestamptz,
  ADD COLUMN IF NOT EXISTS mwd_note text,
  ADD COLUMN IF NOT EXISTS company text;
CREATE INDEX IF NOT EXISTS wd_tickets_mwd_waiting ON wd_tickets (hold_until) WHERE mwd_state = 'waiting';
CREATE INDEX IF NOT EXISTS wd_tickets_conversation ON wd_tickets (conversation_id);
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS pending_missing_wd jsonb;

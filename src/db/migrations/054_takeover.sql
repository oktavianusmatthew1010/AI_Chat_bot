-- Take over (owner request 2026-10-01): a supervisor / teammate takes a chat
-- from the handling agent. The CUSTOMER keeps seeing the original agent's
-- name (customer_agent_name, pinned at the first takeover); the admin side
-- shows the real author of every reply and who took over.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS customer_agent_name TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS taken_over_by TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS taken_over_from TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS taken_over_at TIMESTAMPTZ;

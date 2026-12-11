-- Presence of a row here IS "awaiting a screenshot for a game-access
-- complaint" — same convention as pending_receipt (028): no separate status
-- enum, the column itself is the state. Cleared once a screenshot arrives
-- (routed to either the receipt flow or the username+handoff flow) or after
-- two unanswered re-asks (handed off rather than asked forever).
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS pending_game_issue JSONB;

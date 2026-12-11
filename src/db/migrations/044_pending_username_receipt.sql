-- Presence of a row here IS "customer already gave a username for a
-- deposit/bonus/promo account issue, still waiting on the screenshot half
-- of the ask" — same convention as pending_receipt (028), pending_game_issue
-- (041), and pending_image_clarify (043). Cleared once a screenshot arrives
-- (resolved directly to handoff) or after two unanswered re-asks (handed
-- off rather than asked forever).
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS pending_username_receipt JSONB;

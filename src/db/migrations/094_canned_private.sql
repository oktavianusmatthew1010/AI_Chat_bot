-- Private canned responses (owner request 2026-10-27, like LiveChat's
-- "Shared / Private"): owner_user_id set = only that console user sees and
-- uses it; NULL = shared with everyone in the market.
ALTER TABLE canned_responses ADD COLUMN IF NOT EXISTS owner_user_id integer;
CREATE INDEX IF NOT EXISTS canned_responses_owner_idx ON canned_responses (market_id, owner_user_id);

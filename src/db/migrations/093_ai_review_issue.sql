-- AI CS error review in the ReqAI report format (owner 2026-10-23): besides
-- the expected result (note), what went wrong in words and the requested
-- improvement — "Chat ID / Brand / Issue Identified / Requested Improvement /
-- Expected Result (English)".
ALTER TABLE ai_reviews ADD COLUMN IF NOT EXISTS issue text;
ALTER TABLE ai_reviews ADD COLUMN IF NOT EXISTS improvement text;

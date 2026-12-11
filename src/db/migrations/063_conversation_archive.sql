-- Traffic → Archive (owner request 2026-10-03). A chat is in the archive while
-- archived_at is at or after its last activity — a new message takes it out
-- again automatically. Set by the nightly-rule sweep (archived_by = 'auto':
-- chats that ended before today, Asia/Manila) or by hand from the chat's
-- Details panel (archived_by = the console username).
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS archived_by TEXT;
CREATE INDEX IF NOT EXISTS conversations_archived_idx ON conversations (market_id, archived_at) WHERE archived_at IS NOT NULL;

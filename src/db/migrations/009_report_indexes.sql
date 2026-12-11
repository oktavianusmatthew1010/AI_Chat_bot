-- Scale hardening for the analytics queries (10-20k chats/day). The report
-- aggregation filters conversations by (market_id, created_at) and scans
-- messages by created_at; these indexes keep those fast as the tables grow.
CREATE INDEX IF NOT EXISTS conversations_market_created_idx ON conversations(market_id, created_at DESC);
CREATE INDEX IF NOT EXISTS messages_created_idx ON messages(created_at DESC);
CREATE INDEX IF NOT EXISTS messages_role_created_idx ON messages(role, created_at DESC);

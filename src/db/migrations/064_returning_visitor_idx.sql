-- Returning-visitor flag on Traffic (owner request 2026-10-05: a separate
-- "Returning Visitor" sound). Indexes for the per-row "had an earlier chat?"
-- check in listTraffic.
CREATE INDEX IF NOT EXISTS conversations_customer_id_idx ON conversations (market_id, customer_id) WHERE customer_id IS NOT NULL AND customer_id <> '';
CREATE INDEX IF NOT EXISTS conversations_chat_key_idx ON conversations (livechat_chat_id);
CREATE INDEX IF NOT EXISTS conversations_stated_username_idx ON conversations (lower(stated_username)) WHERE stated_username IS NOT NULL;

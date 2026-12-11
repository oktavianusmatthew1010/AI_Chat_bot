-- Explicit channel marker (LiveChat was the only channel until the Telegram
-- connector). Self-documenting and queryable — avoids parsing a
-- livechat_chat_id prefix in multiple places to know which outbound client
-- to inject or whether a conversation is eligible for the idle-followup
-- sweep. Existing rows default to 'livechat' unconditionally.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'livechat';
CREATE INDEX IF NOT EXISTS conversations_channel_idx ON conversations(channel);

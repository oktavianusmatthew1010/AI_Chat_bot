-- CRM username (owner request 2026-10-02): CS records the member's username on
-- a chat, so all of that member's chats can be found again (Traffic search,
-- Contact List). Separate from stated_username (what the customer typed).
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS member_username TEXT;
CREATE INDEX IF NOT EXISTS conversations_member_username_idx ON conversations (lower(member_username)) WHERE member_username IS NOT NULL;

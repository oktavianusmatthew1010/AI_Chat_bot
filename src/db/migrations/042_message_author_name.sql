-- The logged-in admin/agent username for a role='agent' message, so the
-- customer-facing sandbox widget (and any future surface) can show WHO
-- actually replied instead of rendering every non-customer message under
-- the AI's own persona name — sendAgentReplyToConversation previously
-- received this (byUser) but discarded it entirely.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS author_name TEXT;

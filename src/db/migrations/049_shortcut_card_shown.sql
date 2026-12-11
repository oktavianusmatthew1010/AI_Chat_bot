-- Which "anything else? / live agent" card the customer is currently looking
-- at, and when it was sent. The per-turn card is deliberately NOT stored as a
-- bot message (it would become "the bot's last reply" for the pipeline's
-- memory), so a web-widget refresh used to lose it. /chatbot/history re-draws
-- it only while it is still the newest thing in the chat (shown_at later than
-- every message), so nothing has to clear it (owner request 2026-09-30).
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS shortcut_card TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS shortcut_card_at TIMESTAMPTZ;

-- The bot's avatar in a brand's own chat page (/chatbot-:company): an image
-- (data URI) shown in place of the generic 🤖 in the header, the toggle and
-- next to every bot message. NULL keeps the 🤖 (owner request 2026-10-01:
-- BayPH logo).
ALTER TABLE brands ADD COLUMN IF NOT EXISTS chat_avatar TEXT;

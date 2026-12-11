-- Where a web-chat visitor is chatting from (owner request 2026-10-03):
-- { device: desktop|mobile|tablet, os, browser, app } parsed from the widget
-- request's User-Agent (src/lib/user-agent.ts). NULL for LiveChat/Telegram-bot
-- chats — LiveChat doesn't pass us the visitor's UA, and a Telegram-bot chat
-- is identified by channel = 'telegram' already.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS client_info JSONB;

-- One Telegram bot per company. Tokens and webhook secrets are write-only in
-- the admin API; neither value is included in company list responses.
ALTER TABLE brands ADD COLUMN IF NOT EXISTS telegram_bot_token TEXT;
ALTER TABLE brands ADD COLUMN IF NOT EXISTS telegram_webhook_secret TEXT;


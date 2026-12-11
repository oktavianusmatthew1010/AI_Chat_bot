-- Team > Chatbots (owner 2026-10-20): turn a brand's Telegram bot on/off
-- without unlinking it. Off = AICS removes its webhook (the token is kept);
-- on = the webhook is registered again.
ALTER TABLE brands ADD COLUMN IF NOT EXISTS telegram_enabled boolean NOT NULL DEFAULT true;

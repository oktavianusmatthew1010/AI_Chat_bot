-- Per-company chat branding (owner request 2026-10-03), set on the admin
-- Companies page: the bot's opening welcome message and its profile image.
-- Moves the avatar from brands.chat_avatar (migration 051) to the companies
-- registry, which has every company (C9 has no brands row; Acemaya has two).
-- welcome_message NULL = the built-in greeting. {agent} / {company} placeholders.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS welcome_message TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS chat_avatar TEXT;
UPDATE companies c SET chat_avatar = b.chat_avatar
  FROM brands b
 WHERE c.chat_avatar IS NULL AND b.market_id = c.market_id AND lower(b.name) = lower(c.name)
   AND b.chat_avatar IS NOT NULL AND b.chat_avatar <> '';

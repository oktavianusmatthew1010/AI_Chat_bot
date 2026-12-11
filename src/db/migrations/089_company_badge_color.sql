-- Company name badge colour (owner request 2026-10-21): set on the Companies
-- page, used for the brand badge in the chat header, Traffic, Archive and
-- Tickets. Existing companies start black (the badge's previous look).
ALTER TABLE companies ADD COLUMN IF NOT EXISTS badge_color text NOT NULL DEFAULT '#000000';
ALTER TABLE companies DROP CONSTRAINT IF EXISTS companies_badge_color_check;
ALTER TABLE companies ADD CONSTRAINT companies_badge_color_check CHECK (badge_color ~ '^#[0-9a-fA-F]{6}$');

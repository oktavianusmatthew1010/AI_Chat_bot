-- Indonesian is the default customer language (owner 2026-11-17): a market
-- inserted without one is Indonesian, not English/Tagalog.
ALTER TABLE markets ALTER COLUMN default_lang SET DEFAULT 'id';

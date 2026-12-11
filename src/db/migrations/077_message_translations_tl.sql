-- Console translator, mode 'tl' (owner request 2026-10-14): an English chat's
-- toggle reads "Translate to Tagalog", and a message's hover button names the
-- direction it will go — "Translate to Tagalog" on an English message,
-- "Translate to English" on a Tagalog one.
--   mode 'tl'  English → Tagalog (a Tagalog message → NULL text)
ALTER TABLE message_translations DROP CONSTRAINT IF EXISTS message_translations_mode_check;
ALTER TABLE message_translations ADD CONSTRAINT message_translations_mode_check CHECK (mode IN ('en', 'tl', 'auto'));

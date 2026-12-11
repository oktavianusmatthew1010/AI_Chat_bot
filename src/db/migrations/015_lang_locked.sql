-- Sticky reply-language preference. Set when a customer explicitly asks to be
-- replied to in a specific language ("speak english" / "tagalog please"); kept
-- until they clearly switch sides. NULL = no explicit preference (follow detect).
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS lang_locked TEXT;

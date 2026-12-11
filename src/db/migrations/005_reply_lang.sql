-- Adaptive reply language state per conversation.
-- reply_lang: the language the bot currently replies in ('tl' = Taglish default, 'en').
-- english_streak: consecutive customer messages detected as English; 2+ flips to English.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS reply_lang TEXT NOT NULL DEFAULT 'tl';
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS english_streak INTEGER NOT NULL DEFAULT 0;

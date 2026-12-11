-- Console translator (owner request 2026-10-14): an agent translates chat
-- messages Tagalog ⇄ English in the transcript. One row per message + mode so
-- a message is only sent to the LLM once; the toggle and the hover button
-- reuse each other's results.
--   mode 'en'    "Translate to English" toggle (an English message → NULL text)
--   mode 'auto'  per-message button: Tagalog/Taglish → English, English → Tagalog
CREATE TABLE IF NOT EXISTS message_translations (
  message_id   INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  mode         TEXT NOT NULL CHECK (mode IN ('en', 'auto')),
  source_lang  TEXT NOT NULL,
  target_lang  TEXT,
  text         TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (message_id, mode)
);

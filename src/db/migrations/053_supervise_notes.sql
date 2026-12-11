-- Supervise (owner request 2026-10-01): a supervisor (owner/manager, or an
-- agent on the same team) watches a chat another agent is handling and talks
-- to that agent through INTERNAL NOTES the customer never sees.
-- Notes live in their own table, never in `messages`, so no customer-facing
-- path (web widget history/poll, LiveChat/Telegram send) and no AI path
-- (memory, summaries, retrieval, reports) can ever read one.
CREATE TABLE IF NOT EXISTS conversation_supervisors (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  admin_user_id   INTEGER NOT NULL,
  username        TEXT NOT NULL,
  started_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (conversation_id, admin_user_id)
);
CREATE TABLE IF NOT EXISTS conversation_notes (
  id              SERIAL PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  author_user_id  INTEGER,
  author_name     TEXT NOT NULL,
  text            TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS conversation_notes_conv_idx ON conversation_notes (conversation_id, created_at);

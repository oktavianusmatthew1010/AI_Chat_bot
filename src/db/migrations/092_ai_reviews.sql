-- AI CS error review (owner request 2026-10-23): Leader-and-above agents and
-- owner/manager logins mark a chat's AI handling as an error or not, with a
-- category and a note. An error is also reported to ReqAI (reqai_* columns).
-- One review per chat — a later mark replaces it.
CREATE TABLE IF NOT EXISTS ai_reviews (
  conversation_id integer PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  market_id integer NOT NULL REFERENCES markets(id),
  verdict text NOT NULL CHECK (verdict IN ('error', 'not_error')),
  category text,
  note text,
  marked_by_user_id integer,
  marked_by text NOT NULL,
  reqai_status text CHECK (reqai_status IN ('sent', 'failed', 'off')),
  reqai_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_reviews_market_updated ON ai_reviews (market_id, updated_at);

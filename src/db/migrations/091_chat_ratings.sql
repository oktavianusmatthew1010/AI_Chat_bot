-- Like / Dislike on the web chat (owner request 2026-10-23): the member rates
-- the chat with 👍 / 👎 while it is active (On chatbot / With human) and may
-- add a comment. One rating per chat — a later tap replaces it. chat_status,
-- agent_id and agent_name record who had the chat when it was rated.
CREATE TABLE IF NOT EXISTS chat_ratings (
  conversation_id integer PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  market_id integer NOT NULL REFERENCES markets(id),
  rating text NOT NULL CHECK (rating IN ('like', 'dislike')),
  comment text,
  chat_status text NOT NULL CHECK (chat_status IN ('chatbot', 'human')),
  agent_id integer,
  agent_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_ratings_market_updated ON chat_ratings (market_id, updated_at);

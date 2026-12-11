-- Rich post-chat feedback survey (own widget only — see src/pipeline/simulate.ts
-- surveyCard / src/server.ts POST /chatbot/survey). One structured response per
-- conversation, distinct from the older free-text CSAT (conversations.csat_*,
-- migration 012_csat.sql) which stays as the LiveChat/Telegram fallback.
CREATE TABLE IF NOT EXISTS feedback_responses (
  id BIGSERIAL PRIMARY KEY,
  market_id INTEGER NOT NULL REFERENCES markets(id),
  conversation_id BIGINT NOT NULL REFERENCES conversations(id),
  company TEXT,
  overall_rating TEXT NOT NULL,   -- 'excellent' | 'good' | 'average'
  resolved BOOLEAN,
  feature_enjoyed TEXT,
  positive_reason TEXT,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (conversation_id)
);
CREATE INDEX IF NOT EXISTS feedback_responses_market_idx ON feedback_responses(market_id, submitted_at);

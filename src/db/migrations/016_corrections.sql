-- Human-in-the-loop corrections: a trainer reviews AI auto-replies and either
-- marks them fine (dismiss) or turns a bad one into new Knowledge / an AI Memory
-- rule. One row per action; the bot_event_id lets us hide already-handled replies
-- from the candidates inbox.
CREATE TABLE IF NOT EXISTS corrections (
  id             SERIAL PRIMARY KEY,
  market_id      INT NOT NULL,
  conversation_id BIGINT,
  bot_event_id   TEXT,                        -- the AI reply that was reviewed
  customer_text  TEXT,
  ai_reply       TEXT,
  kind           TEXT NOT NULL,               -- 'knowledge' | 'memory' | 'dismiss'
  correction     TEXT,                        -- the new answer / rule (null for dismiss)
  created_by     TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS corrections_market_created_idx ON corrections(market_id, created_at DESC);
CREATE INDEX IF NOT EXISTS corrections_bot_event_idx ON corrections(bot_event_id);

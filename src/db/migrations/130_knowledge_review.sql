CREATE TABLE IF NOT EXISTS knowledge_review_items (
  id UUID PRIMARY KEY,
  market_id INTEGER NOT NULL REFERENCES markets(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 1,
  document JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS knowledge_review_items_market ON knowledge_review_items(market_id, updated_at DESC);

-- Operator-authored canned responses, searched via the reply box's "#" icon
-- (both the Conversations modal and the docked ChatHead). market-scoped like
-- everything else; company is optional (NULL = usable for any brand in the
-- market) since most canned text ("checking now", "thanks for your
-- patience") isn't brand-specific.
CREATE TABLE IF NOT EXISTS canned_responses (
  id SERIAL PRIMARY KEY,
  market_id INT NOT NULL REFERENCES markets(id),
  company TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS canned_responses_market_company_idx ON canned_responses(market_id, company);

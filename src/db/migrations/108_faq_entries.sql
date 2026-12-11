-- FAQ fast path (owner 2026-11-17: reply under 3 s). One row per APPROVED
-- question/answer pair of an uploaded FAQ sheet (src/retrieval/faq.ts). A
-- customer message that is (nearly) one of these questions gets the approved
-- answer at once, after the risk gate, without the full LLM pipeline.
-- Rows are replaced per (market, source_file) on every upload of that file.
CREATE TABLE IF NOT EXISTS faq_entries (
  id            SERIAL PRIMARY KEY,
  market_id     INTEGER NOT NULL REFERENCES markets(id) ON DELETE CASCADE,
  source_file   TEXT NOT NULL,
  category      TEXT,
  question      TEXT NOT NULL,
  question_norm TEXT NOT NULL,
  answer        TEXT NOT NULL,
  -- The language the answers are written in (market-lang.ts LocalCode); the
  -- fast path only fires when the chat's reply language is this one.
  lang          TEXT,
  -- Question embedding as JSON text (works on Postgres and pglite alike; a
  -- market has tens to a few hundred rows, compared in memory).
  embedding     TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS faq_entries_market_idx ON faq_entries (market_id, question_norm);
CREATE INDEX IF NOT EXISTS faq_entries_source_idx ON faq_entries (market_id, source_file);

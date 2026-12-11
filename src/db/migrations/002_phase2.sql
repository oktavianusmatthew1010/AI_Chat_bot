-- Phase 2: AI pipeline tables.
-- pgvector extension: real Postgres has it; pglite loads it via the JS bundle
-- (handled in src/db/pool.ts). The vector column degrades to a JSON text
-- column on pglite if the extension is unavailable — see note below.

-- LLM cost ledger — the budget guard reads today's SUM(cost_usd) from here.
CREATE TABLE IF NOT EXISTS llm_calls (
  id               SERIAL PRIMARY KEY,
  conversation_id  INTEGER REFERENCES conversations(id) ON DELETE CASCADE,
  stage            TEXT NOT NULL,
  model            TEXT NOT NULL,
  input_tokens     INTEGER NOT NULL DEFAULT 0,
  output_tokens    INTEGER NOT NULL DEFAULT 0,
  cost_usd         DOUBLE PRECISION NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS llm_calls_created_idx ON llm_calls(created_at DESC);

-- SOP chunks for retrieval. embedding stored as JSON text for portability
-- across pglite/real-PG; cosine similarity computed in SQL or in JS.
-- (Phase 2 corpus is tiny, so a brute-force cosine in JS is fine; when the
-- corpus grows we switch this column to vector(1536) + HNSW on real PG.)
CREATE TABLE IF NOT EXISTS sop_chunks (
  id               SERIAL PRIMARY KEY,
  market_id        INTEGER NOT NULL REFERENCES markets(id) ON DELETE CASCADE,
  intent           TEXT,
  lang             TEXT NOT NULL DEFAULT 'en',
  heading          TEXT,
  chunk_text       TEXT NOT NULL,
  embedding        TEXT NOT NULL,           -- JSON array of floats
  source_file      TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS sop_chunks_market_idx ON sop_chunks(market_id, intent);

-- Extend messages with pipeline outputs.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS confidence DOUBLE PRECISION;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS auto_sent BOOLEAN NOT NULL DEFAULT FALSE;

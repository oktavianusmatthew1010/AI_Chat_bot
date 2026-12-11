-- Card-model knowledge: a scenario's screenshot(s) stored alongside its text
-- chunks, linked by (market, source_file, heading). The pipeline sends the
-- enabled image(s) together with the reply text for that scenario.
--   data_b64    : raw image bytes, base64 (portable across pg / pglite)
--   hosted_url  : public URL after upload to the chat platform (filled lazily)
--   send_enabled: safety gate — only enabled media is ever sent to a customer
CREATE TABLE IF NOT EXISTS knowledge_media (
  id            SERIAL PRIMARY KEY,
  market_id     INTEGER NOT NULL REFERENCES markets(id) ON DELETE CASCADE,
  source_file   TEXT NOT NULL,
  heading       TEXT,
  ord           INTEGER NOT NULL DEFAULT 1,
  mime          TEXT NOT NULL,
  data_b64      TEXT NOT NULL,
  hosted_url    TEXT,
  send_enabled  BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS knowledge_media_lookup_idx
  ON knowledge_media(market_id, source_file, heading);

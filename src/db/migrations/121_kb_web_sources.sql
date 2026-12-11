-- Knowledge base from a website (owner 2026-12-05, src/ingest/web-crawl.ts).
CREATE TABLE IF NOT EXISTS kb_web_sources (
  id SERIAL PRIMARY KEY,
  market_id INTEGER NOT NULL REFERENCES markets(id) ON DELETE CASCADE,
  start_url TEXT NOT NULL,
  max_pages INTEGER NOT NULL DEFAULT 50 CHECK (max_pages BETWEEN 1 AND 300),
  category TEXT NOT NULL DEFAULT 'handbook',
  auto_refresh TEXT NOT NULL DEFAULT 'off' CHECK (auto_refresh IN ('off', 'weekly')),
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'running', 'done', 'failed')),
  last_crawled_at TIMESTAMPTZ,
  last_error TEXT,
  stats JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (market_id, start_url)
);
CREATE TABLE IF NOT EXISTS kb_web_pages (
  source_id INTEGER NOT NULL REFERENCES kb_web_sources(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  title TEXT,
  content_hash TEXT,
  chunks INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('ok', 'empty', 'blocked', 'error')),
  note TEXT,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (source_id, url)
);

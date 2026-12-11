-- A company can be permanently linked to another company's AI-answer
-- content (sop_chunks / knowledge_media) instead of needing separately
-- trained content — e.g. a newly onboarded brand that intentionally
-- mirrors an existing one. Content-only: does NOT affect which company a
-- conversation is logged/reported under, LiveChat group routing, or any
-- other per-brand identity — only which company's content the RAG/media
-- lookups resolve to. See src/retrieval/company-alias.ts.
CREATE TABLE IF NOT EXISTS company_content_aliases (
  company         TEXT PRIMARY KEY,
  source_company  TEXT NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

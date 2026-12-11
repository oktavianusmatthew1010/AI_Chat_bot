-- Optional real pgvector storage for PostgreSQL deployments.
-- PGlite/dev fallback keeps using sop_chunks.embedding JSON text; this migration
-- quietly skips vector setup when the extension/type is unavailable.
DO $$
BEGIN
  BEGIN
    CREATE EXTENSION IF NOT EXISTS vector;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'pgvector extension unavailable; keeping JSON-text embeddings only';
  END;

  IF to_regtype('vector') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE sop_chunks ADD COLUMN IF NOT EXISTS embedding_vector vector(1536)';
    EXECUTE 'CREATE INDEX IF NOT EXISTS sop_chunks_embedding_hnsw_idx ON sop_chunks USING hnsw (embedding_vector vector_cosine_ops)';
  END IF;
END $$;

-- Knowledge upload: tag each chunk with its content category so the dashboard
-- can list/manage uploaded sources by type (sop | handbook | bo_flow |
-- transcript | template). Retrieval treats all categories as grounding context.
ALTER TABLE sop_chunks ADD COLUMN IF NOT EXISTS category TEXT;
CREATE INDEX IF NOT EXISTS sop_chunks_source_idx ON sop_chunks(market_id, source_file);

-- Knowledge chunks taken out of retrieval without deleting them (e.g. Codary
-- content filed under the INACTIVE PROMOTION category, id 141). Same columns
-- as sop_chunks plus why/when, so `scripts/codary-exclude-inactive.ts
-- --restore` can put a row back exactly as it was.
CREATE TABLE IF NOT EXISTS sop_chunks_excluded (LIKE sop_chunks INCLUDING DEFAULTS);
ALTER TABLE sop_chunks_excluded ADD COLUMN IF NOT EXISTS excluded_reason TEXT;
ALTER TABLE sop_chunks_excluded ADD COLUMN IF NOT EXISTS excluded_at TIMESTAMPTZ NOT NULL DEFAULT now();

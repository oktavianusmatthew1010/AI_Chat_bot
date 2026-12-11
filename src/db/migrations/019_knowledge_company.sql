-- Company / brand metadata for multi-company knowledge workbooks, e.g.
-- Winmaya, YesPH, Luckon. This lets one Excel source be inspected and filtered
-- by the company each chunk belongs to.
ALTER TABLE sop_chunks ADD COLUMN IF NOT EXISTS company TEXT;
CREATE INDEX IF NOT EXISTS sop_chunks_company_idx ON sop_chunks(market_id, company);

UPDATE sop_chunks
   SET company = CASE
     WHEN (COALESCE(heading, '') || E'\n' || chunk_text) ~* '(^|[^[:alnum:]])win[[:space:]]*maya([^[:alnum:]]|$)|(^|[^[:alnum:]])winmaya([^[:alnum:]]|$)' THEN 'Winmaya'
     WHEN (COALESCE(heading, '') || E'\n' || chunk_text) ~* '(^|[^[:alnum:]])yes[[:space:]]*ph([^[:alnum:]]|$)|(^|[^[:alnum:]])yesph([^[:alnum:]]|$)' THEN 'YesPH'
     WHEN (COALESCE(heading, '') || E'\n' || chunk_text) ~* '(^|[^[:alnum:]])luck[[:space:]]*on([^[:alnum:]]|$)|(^|[^[:alnum:]])luckon([^[:alnum:]]|$)' THEN 'Luckon'
     WHEN (COALESCE(heading, '') || E'\n' || chunk_text) ~* '(^|[^[:alnum:]])bay[[:space:]]*ph([^[:alnum:]]|$)|(^|[^[:alnum:]])bayph([^[:alnum:]]|$)' THEN 'BayPH'
     WHEN (COALESCE(heading, '') || E'\n' || chunk_text) ~* '(^|[^[:alnum:]])c9([^[:alnum:]]|$)' THEN 'C9'
     ELSE company
   END
 WHERE company IS NULL;

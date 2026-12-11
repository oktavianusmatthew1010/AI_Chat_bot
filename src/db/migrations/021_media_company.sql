-- Company/brand scoping for knowledge_media, mirroring 019_knowledge_company.sql
-- for sop_chunks. Without this, a single uploaded image (e.g. a "how to access
-- Slothack" screenshot showing one brand's actual UI) is served to EVERY
-- company's customers regardless of which one they're chatting with, because
-- getMediaForChunk only ever matched on (market_id, source_file, heading).
ALTER TABLE knowledge_media ADD COLUMN IF NOT EXISTS company TEXT;
CREATE INDEX IF NOT EXISTS knowledge_media_company_idx ON knowledge_media(market_id, company);

UPDATE knowledge_media
   SET company = CASE
     WHEN (COALESCE(heading, '') || E'\n' || COALESCE(description, '')) ~* '(^|[^[:alnum:]])win[[:space:]]*maya([^[:alnum:]]|$)|(^|[^[:alnum:]])winmaya([^[:alnum:]]|$)' THEN 'Winmaya'
     WHEN (COALESCE(heading, '') || E'\n' || COALESCE(description, '')) ~* '(^|[^[:alnum:]])yes[[:space:]]*ph([^[:alnum:]]|$)|(^|[^[:alnum:]])yesph([^[:alnum:]]|$)' THEN 'YesPH'
     WHEN (COALESCE(heading, '') || E'\n' || COALESCE(description, '')) ~* '(^|[^[:alnum:]])luck[[:space:]]*on([^[:alnum:]]|$)|(^|[^[:alnum:]])luckon([^[:alnum:]]|$)' THEN 'Luckon'
     WHEN (COALESCE(heading, '') || E'\n' || COALESCE(description, '')) ~* '(^|[^[:alnum:]])bay[[:space:]]*ph([^[:alnum:]]|$)|(^|[^[:alnum:]])bayph([^[:alnum:]]|$)' THEN 'BayPH'
     WHEN (COALESCE(heading, '') || E'\n' || COALESCE(description, '')) ~* '(^|[^[:alnum:]])c9([^[:alnum:]]|$)' THEN 'C9'
     ELSE company
   END
 WHERE company IS NULL;

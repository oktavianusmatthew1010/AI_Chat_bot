-- 019_knowledge_company.sql's backfill required a non-alphanumeric character
-- (or string boundary) immediately AFTER the brand name to count as a match.
-- That silently missed every chunk whose brand mention is fused into a URL —
-- "https://www.winmayav3.net/terms-and-conditions" has "v" (alphanumeric)
-- immediately after "winmaya", so it never matched. Confirmed live
-- 2026-08-22: 13 chunks stayed company=NULL (shown to every brand/company)
-- despite hardcoding a Winmaya-only link — e.g. a YesPH customer asking "what
-- is the website" could be told to visit winmayav3.net. This re-runs the same
-- backfill with the trailing boundary dropped, matching the corrected
-- detectCompany() in src/ingest/knowledge.ts.
UPDATE sop_chunks
   SET company = CASE
     WHEN (COALESCE(heading, '') || E'\n' || chunk_text) ~* '(^|[^[:alnum:]])win[[:space:]]*maya([^[:alnum:]]|$)|(^|[^[:alnum:]])winmaya' THEN 'Winmaya'
     WHEN (COALESCE(heading, '') || E'\n' || chunk_text) ~* '(^|[^[:alnum:]])yes[[:space:]]*ph([^[:alnum:]]|$)|(^|[^[:alnum:]])yesph' THEN 'YesPH'
     WHEN (COALESCE(heading, '') || E'\n' || chunk_text) ~* '(^|[^[:alnum:]])luck[[:space:]]*on([^[:alnum:]]|$)|(^|[^[:alnum:]])luckon' THEN 'Luckon'
     WHEN (COALESCE(heading, '') || E'\n' || chunk_text) ~* '(^|[^[:alnum:]])bay[[:space:]]*ph([^[:alnum:]]|$)|(^|[^[:alnum:]])bayph' THEN 'BayPH'
     WHEN (COALESCE(heading, '') || E'\n' || chunk_text) ~* '(^|[^[:alnum:]])c9([^[:alnum:]]|$)' THEN 'C9'
     ELSE company
   END
 WHERE company IS NULL;

-- Mirror the same fix for knowledge_media (021's backfill had the identical
-- gap, checked against heading/description rather than chunk_text).
UPDATE knowledge_media
   SET company = CASE
     WHEN (COALESCE(heading, '') || E'\n' || COALESCE(description, '')) ~* '(^|[^[:alnum:]])win[[:space:]]*maya([^[:alnum:]]|$)|(^|[^[:alnum:]])winmaya' THEN 'Winmaya'
     WHEN (COALESCE(heading, '') || E'\n' || COALESCE(description, '')) ~* '(^|[^[:alnum:]])yes[[:space:]]*ph([^[:alnum:]]|$)|(^|[^[:alnum:]])yesph' THEN 'YesPH'
     WHEN (COALESCE(heading, '') || E'\n' || COALESCE(description, '')) ~* '(^|[^[:alnum:]])luck[[:space:]]*on([^[:alnum:]]|$)|(^|[^[:alnum:]])luckon' THEN 'Luckon'
     WHEN (COALESCE(heading, '') || E'\n' || COALESCE(description, '')) ~* '(^|[^[:alnum:]])bay[[:space:]]*ph([^[:alnum:]]|$)|(^|[^[:alnum:]])bayph' THEN 'BayPH'
     WHEN (COALESCE(heading, '') || E'\n' || COALESCE(description, '')) ~* '(^|[^[:alnum:]])c9([^[:alnum:]]|$)' THEN 'C9'
     ELSE company
   END
 WHERE company IS NULL;

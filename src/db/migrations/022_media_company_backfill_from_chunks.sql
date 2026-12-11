-- 021 backfilled knowledge_media.company by regexing the heading/description
-- for a brand name. That misses cases where the heading itself never mentions
-- a brand (e.g. "HOW TO REGISTER — HOW TO REGISTER — ENG") but the matching
-- sop_chunks row already has an explicit company — set via card.company at
-- upload time, not regex-detected — because it's the same scenario's text.
-- Trust that existing, more-authoritative signal for any media row 021 missed.
UPDATE knowledge_media km
   SET company = sc.company
  FROM sop_chunks sc
 WHERE km.company IS NULL
   AND sc.company IS NOT NULL
   AND sc.market_id = km.market_id
   AND sc.source_file = km.source_file
   AND sc.heading = km.heading;

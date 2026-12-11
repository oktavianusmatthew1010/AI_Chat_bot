-- Language variants for canned responses (owner request 2026-10-14): one
-- title holds BOTH the English and the Tagalog wording, like LiveChat's "#"
-- picker, instead of separate EN / TL entries CS must search for twice.
--   variants  JSON array of {"lang": "en"|"tl", "text": "..."}; one per lang.
-- body stays (NOT NULL) as the primary text — the English variant when there
-- is one, else the first — so anything that only reads body keeps working.
-- No backfill: a row with an empty array is a pre-variant response, and
-- src/admin/canned-responses.ts serves its body as its single variant (lang
-- guessed with the pipeline's Tagalog-marker check) until someone edits it.
ALTER TABLE canned_responses ADD COLUMN IF NOT EXISTS variants JSONB NOT NULL DEFAULT '[]'::jsonb;

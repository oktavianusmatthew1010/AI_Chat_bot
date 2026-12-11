-- "Sync with Codary" (owner request 2026-10-05): when a codary:* chunk's text
-- was last refreshed from Codary. The sync compares it (else created_at) with
-- Codary's content_updated_at to tell "Codary was edited" from "we edited our copy".
ALTER TABLE sop_chunks ADD COLUMN IF NOT EXISTS codary_synced_at TIMESTAMPTZ;

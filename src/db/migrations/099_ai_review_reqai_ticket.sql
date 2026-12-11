-- ReqAI TKT-1023 (owner 2026-11-12): a leader's "Mark AI error" creates a
-- ReqAI ticket automatically (setting ai_error_reqai_ticket). One ticket per
-- chat — its id / code / link are kept so a re-save never creates a second.
ALTER TABLE ai_reviews ADD COLUMN IF NOT EXISTS reqai_ticket_id TEXT;
ALTER TABLE ai_reviews ADD COLUMN IF NOT EXISTS reqai_ticket_code TEXT;
ALTER TABLE ai_reviews ADD COLUMN IF NOT EXISTS reqai_ticket_url TEXT;
-- 'created' | 'failed' | 'off' (setting Not active / no ReqAI secret)
ALTER TABLE ai_reviews ADD COLUMN IF NOT EXISTS reqai_ticket_status TEXT;
ALTER TABLE ai_reviews ADD COLUMN IF NOT EXISTS reqai_ticket_error TEXT;

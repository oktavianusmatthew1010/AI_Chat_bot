-- When identity_status was last set. Without this, an 'awaiting_id' +
-- pending_kyc_intent ask has no expiry — a stale ask from days ago can
-- silently hijack a confidently-classified, unrelated later question and
-- answer it as if it were still about the old topic (confirmed live
-- 2026-09-12, conversation 6236: a 3-day-old 'bonus_not_credited' ask
-- swallowed a fresh, correctly-classified 'faq_how_to' question). Lets the
-- pipeline expire the replay using the same session-gap concept it already
-- uses elsewhere for "how long before we treat this as a new session."
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS identity_status_at TIMESTAMPTZ;

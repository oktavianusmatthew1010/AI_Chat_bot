-- LINE copy-forward (owner 2026-11-11, JAI88): LINE calls AICS directly and
-- AICS sends a copy of every VERIFIED event — the untouched body and the
-- original X-Line-Signature — to the owner's own URL (a Cloudflare Worker that
-- syncs data elsewhere), so both receive every message. Replaces the relay of
-- migration 101 (LINE → owner's worker → AICS), which left AI CS without the
-- chats when the worker didn't forward them.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS line_forward_url TEXT;
UPDATE companies SET line_forward_url = line_webhook_url, line_webhook_url = NULL WHERE line_webhook_url IS NOT NULL;

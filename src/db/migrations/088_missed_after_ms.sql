-- The reply window that applied to each miss (MISSED_CHAT_MS at the time), so
-- "…hasn't replied in 25 seconds" stays true for old chats after the window
-- changes (owner 2026-10-21: 1 min → 25 s). Older rows were all 1 min (since 2026-10-14).
ALTER TABLE agent_missed_log ADD COLUMN IF NOT EXISTS after_ms INT;
UPDATE agent_missed_log SET after_ms = 60000 WHERE after_ms IS NULL AND at >= '2026-10-14 12:34+00';
UPDATE agent_missed_log SET after_ms = 25000 WHERE after_ms IS NULL;

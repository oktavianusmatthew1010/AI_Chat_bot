-- When the AI was last paused for a human (owner request 2026-10-16: auto
-- "Resume Bot" once no agent has answered for human_idle_resume_minutes).
-- Stamped by trigger on EVERY write that sets ai_paused = TRUE — a handoff, a
-- console or LiveChat-UI agent reply, a take-over, a reopen for follow-up —
-- so each of those restarts the idle clock without touching every writer.
-- BEFORE UPDATE OF ai_paused fires whenever the column is in the SET list,
-- even when it was already TRUE (a second agent reply re-stamps it).
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS ai_paused_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION conversations_stamp_ai_paused() RETURNS trigger AS $$
BEGIN
  IF NEW.ai_paused THEN
    NEW.ai_paused_at := NOW();
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS conversations_stamp_ai_paused_trg ON conversations;
CREATE TRIGGER conversations_stamp_ai_paused_trg BEFORE UPDATE OF ai_paused ON conversations
  FOR EACH ROW EXECUTE FUNCTION conversations_stamp_ai_paused();

-- Chats paused before this migration start their clock now, so the first
-- sweep after deploy doesn't resume a chat an agent is in the middle of.
UPDATE conversations SET ai_paused_at = NOW() WHERE ai_paused AND ai_paused_at IS NULL;

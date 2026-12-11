-- Why a chat ended (owner request 2026-10-14): shown under the last message in
-- the console transcript, like LiveChat's "Archived - customer left the chat
-- • 07:46 pm". Written by each close path; the first close wins (every path
-- only closes an open chat). A reopen clears both, so the next close records
-- its own reason and time.
--   customer_left    LiveChat chat_deactivated by the customer
--   agent_closed     LiveChat chat_deactivated by an agent (close_by = their id)
--   auto_closed      LiveChat chat_deactivated with no user (timeout / system)
--   console_closed   the console's Close button (close_by = console login)
--   customer_button  the customer's "close chat" shortcut
--   idle_closed      our follow-up went unanswered (idle sweep)
--   chat_inactive    a reply failed: the chat was already dead on LiveChat
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS close_reason TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS close_by TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS close_reason_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION conversations_clear_close_reason() RETURNS trigger AS $$
BEGIN
  IF NEW.state = 'open' AND OLD.state = 'closed' THEN
    NEW.close_reason := NULL;
    NEW.close_by := NULL;
    NEW.close_reason_at := NULL;
  ELSIF NEW.state = 'closed' AND OLD.state IS DISTINCT FROM 'closed' AND NEW.close_reason IS NOT NULL THEN
    NEW.close_reason_at := NOW();
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS conversations_clear_close_reason_trg ON conversations;
CREATE TRIGGER conversations_clear_close_reason_trg BEFORE UPDATE OF state ON conversations
  FOR EACH ROW EXECUTE FUNCTION conversations_clear_close_reason();

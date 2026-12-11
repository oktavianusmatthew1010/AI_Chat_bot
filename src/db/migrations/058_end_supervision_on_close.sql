-- Supervision ends when the chat closes (owner report 2026-10-03: a closed
-- chat stayed under "Supervised" with no way to stop it). Internal notes are
-- kept (conversation_notes); only the "who is watching" rows go.
CREATE OR REPLACE FUNCTION conversations_end_supervision() RETURNS trigger AS $$
BEGIN
  IF NEW.state = 'closed' AND OLD.state IS DISTINCT FROM 'closed' THEN
    DELETE FROM conversation_supervisors WHERE conversation_id = NEW.id;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS conversations_end_supervision_trg ON conversations;
CREATE TRIGGER conversations_end_supervision_trg AFTER UPDATE OF state ON conversations
  FOR EACH ROW EXECUTE FUNCTION conversations_end_supervision();
DELETE FROM conversation_supervisors s USING conversations c WHERE c.id = s.conversation_id AND c.state = 'closed';

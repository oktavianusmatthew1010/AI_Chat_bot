-- Live console push (owner 2026-10-19: a new chat / a handover showed on the
-- dashboard ~5 s late — the Traffic board polled every 10 s, the handoff dock
-- every 15 s). Every change that moves a chat on the board NOTIFYs
-- 'aics_traffic' with the conversation id; src/admin/traffic-notify.ts
-- LISTENs and pushes it down every open console's event stream, which then
-- refetches at once. NOTIFY is delivered on commit, so the refetch sees the row.
CREATE OR REPLACE FUNCTION aics_traffic_notify_conv_id() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM pg_notify('aics_traffic', OLD.conversation_id::text);
  ELSE
    PERFORM pg_notify('aics_traffic', NEW.conversation_id::text);
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION aics_traffic_notify_id() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('aics_traffic', NEW.id::text);
  RETURN NULL;
END $$;

-- A message (customer, bot or agent) changes the card's last line / timers.
DROP TRIGGER IF EXISTS messages_traffic_notify ON messages;
CREATE TRIGGER messages_traffic_notify AFTER INSERT ON messages
  FOR EACH ROW EXECUTE FUNCTION aics_traffic_notify_conv_id();

-- A handoff: "On chatbot" → "Waiting for human".
DROP TRIGGER IF EXISTS handoff_audit_traffic_notify ON handoff_audit;
CREATE TRIGGER handoff_audit_traffic_notify AFTER INSERT ON handoff_audit
  FOR EACH ROW EXECUTE FUNCTION aics_traffic_notify_conv_id();

DROP TRIGGER IF EXISTS conversation_supervisors_traffic_notify ON conversation_supervisors;
CREATE TRIGGER conversation_supervisors_traffic_notify AFTER INSERT OR DELETE ON conversation_supervisors
  FOR EACH ROW EXECUTE FUNCTION aics_traffic_notify_conv_id();

-- A new chat, and only the conversation columns the board shows — the many
-- bookkeeping UPDATEs (sweeps, memory, language) stay silent.
DROP TRIGGER IF EXISTS conversations_traffic_notify_ins ON conversations;
CREATE TRIGGER conversations_traffic_notify_ins AFTER INSERT ON conversations
  FOR EACH ROW EXECUTE FUNCTION aics_traffic_notify_id();
DROP TRIGGER IF EXISTS conversations_traffic_notify_upd ON conversations;
CREATE TRIGGER conversations_traffic_notify_upd AFTER UPDATE ON conversations
  FOR EACH ROW WHEN (
    OLD.ai_paused IS DISTINCT FROM NEW.ai_paused
    OR OLD.state IS DISTINCT FROM NEW.state
    OR OLD.assigned_agent_id IS DISTINCT FROM NEW.assigned_agent_id
    OR OLD.closed_at IS DISTINCT FROM NEW.closed_at
    OR OLD.archived_at IS DISTINCT FROM NEW.archived_at
    OR OLD.member_username IS DISTINCT FROM NEW.member_username
    OR OLD.stated_username IS DISTINCT FROM NEW.stated_username
  ) EXECUTE FUNCTION aics_traffic_notify_id();

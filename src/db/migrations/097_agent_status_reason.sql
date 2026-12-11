-- ReqAI TKT-0764 (owner approved 2026-11-04): a reason for "Not Accepting
-- Chats" — personal_break / scheduled_break / meeting chosen by the agent,
-- missed_chat when the missed-chat rule switches them off. NULL while
-- accepting or off duty. Changing the reason while staying not accepting is
-- logged too, so the report can split the time per reason.
ALTER TABLE team_agents ADD COLUMN IF NOT EXISTS status_reason TEXT;
ALTER TABLE agent_status_log ADD COLUMN IF NOT EXISTS reason TEXT;

CREATE OR REPLACE FUNCTION team_agents_log_status() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status OR NEW.status_reason IS DISTINCT FROM OLD.status_reason THEN
    INSERT INTO agent_status_log (agent_id, status, reason) VALUES (NEW.id, NEW.status, NEW.status_reason);
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS team_agents_log_status_trg ON team_agents;
CREATE TRIGGER team_agents_log_status_trg AFTER INSERT OR UPDATE OF status, status_reason ON team_agents
  FOR EACH ROW EXECUTE FUNCTION team_agents_log_status();

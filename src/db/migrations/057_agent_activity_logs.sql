-- Reporting history (owner request 2026-10-02): agent activity timeline,
-- hourly agent concurrency, chat duration. Captured by triggers so every
-- write path (login/logout, status button, missed-chat auto-off, auto-assign,
-- takeover, handover, release, close) is logged without touching app code.

-- 1. closed_at was never written. Stamp it whenever a chat closes.
CREATE OR REPLACE FUNCTION conversations_stamp_closed() RETURNS trigger AS $$
BEGIN
  IF NEW.state = 'closed' AND OLD.state IS DISTINCT FROM 'closed' AND NEW.closed_at IS NULL THEN
    NEW.closed_at := NOW();
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS conversations_stamp_closed_trg ON conversations;
CREATE TRIGGER conversations_stamp_closed_trg BEFORE UPDATE OF state ON conversations
  FOR EACH ROW EXECUTE FUNCTION conversations_stamp_closed();

-- 2. Agent status changes (accepting / not_accepting / off_duty = logged out).
CREATE TABLE IF NOT EXISTS agent_status_log (
  id BIGSERIAL PRIMARY KEY,
  agent_id INT NOT NULL REFERENCES team_agents(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS agent_status_log_agent_at_idx ON agent_status_log (agent_id, at);
CREATE OR REPLACE FUNCTION team_agents_log_status() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO agent_status_log (agent_id, status) VALUES (NEW.id, NEW.status);
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS team_agents_log_status_trg ON team_agents;
CREATE TRIGGER team_agents_log_status_trg AFTER INSERT OR UPDATE OF status ON team_agents
  FOR EACH ROW EXECUTE FUNCTION team_agents_log_status();
-- Seed: each agent's current status, so the timeline has a starting point.
INSERT INTO agent_status_log (agent_id, status)
  SELECT a.id, a.status FROM team_agents a
   WHERE NOT EXISTS (SELECT 1 FROM agent_status_log l WHERE l.agent_id = a.id);

-- 3. Which agent held which chat, when (an open interval has end_at NULL).
CREATE TABLE IF NOT EXISTS agent_chat_log (
  id BIGSERIAL PRIMARY KEY,
  agent_id INT NOT NULL REFERENCES team_agents(id) ON DELETE CASCADE,
  conversation_id INT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  start_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  end_at TIMESTAMPTZ,
  backfilled BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS agent_chat_log_agent_idx ON agent_chat_log (agent_id, start_at);
CREATE INDEX IF NOT EXISTS agent_chat_log_open_idx ON agent_chat_log (conversation_id) WHERE end_at IS NULL;
CREATE OR REPLACE FUNCTION conversations_log_agent() RETURNS trigger AS $$
DECLARE was_held BOOLEAN; now_held BOOLEAN;
BEGIN
  was_held := TG_OP = 'UPDATE' AND OLD.assigned_agent_id IS NOT NULL AND OLD.state = 'open';
  now_held := NEW.assigned_agent_id IS NOT NULL AND NEW.state = 'open';
  IF was_held AND (NOT now_held OR NEW.assigned_agent_id IS DISTINCT FROM OLD.assigned_agent_id) THEN
    UPDATE agent_chat_log SET end_at = NOW() WHERE conversation_id = NEW.id AND end_at IS NULL;
  END IF;
  IF now_held AND (NOT was_held OR NEW.assigned_agent_id IS DISTINCT FROM OLD.assigned_agent_id) THEN
    INSERT INTO agent_chat_log (agent_id, conversation_id) VALUES (NEW.assigned_agent_id, NEW.id);
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS conversations_log_agent_trg ON conversations;
CREATE TRIGGER conversations_log_agent_trg AFTER INSERT OR UPDATE OF assigned_agent_id, state ON conversations
  FOR EACH ROW EXECUTE FUNCTION conversations_log_agent();

-- Backfill (approximate, flagged backfilled): chats an agent replied in
-- before this log existed. Agent = assigned agent, else the agent whose name
-- matches the reply's author. Interval = assignment (or first agent reply)
-- → last message of the chat (or still open).
INSERT INTO agent_chat_log (agent_id, conversation_id, start_at, end_at, backfilled)
SELECT x.agent_id, x.id, x.start_at,
       CASE WHEN x.state = 'open' THEN NULL ELSE GREATEST(x.last_at, x.start_at) END, TRUE
  FROM (
    SELECT c.id, c.state,
           COALESCE(c.assigned_agent_id,
             (SELECT a.id FROM messages m JOIN team_agents a ON a.market_id = c.market_id AND lower(a.name) = lower(m.author_name)
               WHERE m.conversation_id = c.id AND m.role = 'agent' ORDER BY m.created_at LIMIT 1)) AS agent_id,
           COALESCE(c.assigned_at, (SELECT min(m.created_at) FROM messages m WHERE m.conversation_id = c.id AND m.role = 'agent')) AS start_at,
           (SELECT max(m.created_at) FROM messages m WHERE m.conversation_id = c.id) AS last_at
      FROM conversations c
     WHERE EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role = 'agent')
        OR (c.assigned_agent_id IS NOT NULL AND c.state = 'open')
  ) x
 WHERE x.agent_id IS NOT NULL AND x.start_at IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM agent_chat_log l WHERE l.conversation_id = x.id);

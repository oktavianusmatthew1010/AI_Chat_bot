-- Every missed chat (assigned, not answered within MISSED_CHAT_MS, taken back),
-- for Reports → Agents (owner request 2026-10-03). Written by
-- takeMissedAssignments (src/admin/team.ts) in the same statement that frees
-- the chat. Before this only the agent's LATEST miss was kept (team_agents.missed_at).
CREATE TABLE IF NOT EXISTS agent_missed_log (
  id BIGSERIAL PRIMARY KEY,
  agent_id INT NOT NULL REFERENCES team_agents(id) ON DELETE CASCADE,
  conversation_id INT REFERENCES conversations(id) ON DELETE SET NULL,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS agent_missed_log_agent_at_idx ON agent_missed_log (agent_id, at);
-- Seed the latest misses we do know about.
INSERT INTO agent_missed_log (agent_id, conversation_id, at)
  SELECT a.id, a.missed_conversation_id, a.missed_at FROM team_agents a
   WHERE a.missed_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM agent_missed_log l WHERE l.agent_id = a.id);

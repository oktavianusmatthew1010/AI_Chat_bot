-- Missed-chat handover (owner request 2026-10-21): who the chat went to after
-- the agent missed it, for the "Chat assigned to Joy because Alice hasn't
-- replied in 1 minute" status line and the FRT restart. NULL = back to the queue.
ALTER TABLE agent_missed_log ADD COLUMN IF NOT EXISTS reassigned_to INT REFERENCES team_agents(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS agent_missed_log_conv_idx ON agent_missed_log (conversation_id);

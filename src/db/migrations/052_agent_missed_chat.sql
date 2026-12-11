-- Missed-chat auto switch-off (owner request 2026-10-01): an auto-assigned
-- chat that its agent doesn't reply to within 25 s moves to another agent, and
-- the first agent is switched to not_accepting until they come back.
-- assigned_at: when the AI assigned the chat (NULL for a manual claim).
-- missed_at / missed_conversation_id: the agent's last miss, cleared when
-- they switch accepting back on; drives their dashboard banner + sound.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ;
ALTER TABLE team_agents ADD COLUMN IF NOT EXISTS missed_at TIMESTAMPTZ;
ALTER TABLE team_agents ADD COLUMN IF NOT EXISTS missed_conversation_id INTEGER;

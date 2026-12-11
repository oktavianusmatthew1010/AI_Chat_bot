-- Agent Log (owner request 2026-10-06): login / logout, dashboard open /
-- in a background tab / closed, idle (no input for N min), back.
-- Status changes (accepting / not accepting / off duty) stay in agent_status_log.
CREATE TABLE IF NOT EXISTS agent_activity_log (
  id BIGSERIAL PRIMARY KEY,
  agent_id INT NOT NULL REFERENCES team_agents(id) ON DELETE CASCADE,
  event TEXT NOT NULL CHECK (event IN ('login','logout','online','offline','page_away','page_back','idle_start','idle_end')),
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS agent_activity_log_at_idx ON agent_activity_log (at DESC);
CREATE INDEX IF NOT EXISTS agent_activity_log_agent_idx ON agent_activity_log (agent_id, at DESC);
-- Live state, fed by the agent dashboard's heartbeat.
ALTER TABLE team_agents ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;    -- last heartbeat
ALTER TABLE team_agents ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ;  -- last mouse/keyboard/touch
ALTER TABLE team_agents ADD COLUMN IF NOT EXISTS page_visible BOOLEAN;        -- dashboard tab in front
ALTER TABLE team_agents ADD COLUMN IF NOT EXISTS idle_since TIMESTAMPTZ;      -- set while idle

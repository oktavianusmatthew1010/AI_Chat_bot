-- An agent can belong to SEVERAL team groups (owner request 2026-10-01).
-- team_agent_groups is the membership; team_agents.group_id is kept as the
-- agent's first group for anything that still reads a single value.
CREATE TABLE IF NOT EXISTS team_agent_groups (
  agent_id INTEGER NOT NULL REFERENCES team_agents(id) ON DELETE CASCADE,
  group_id INTEGER NOT NULL REFERENCES team_groups(id) ON DELETE CASCADE,
  PRIMARY KEY (agent_id, group_id)
);
INSERT INTO team_agent_groups (agent_id, group_id)
  SELECT id, group_id FROM team_agents WHERE group_id IS NOT NULL
  ON CONFLICT DO NOTHING;

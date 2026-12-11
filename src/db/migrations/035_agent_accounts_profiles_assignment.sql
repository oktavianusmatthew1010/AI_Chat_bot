-- First-class agent logins, editable profiles, and conversation ownership.
ALTER TABLE admin_users DROP CONSTRAINT IF EXISTS admin_users_role_check;
ALTER TABLE admin_users ADD CONSTRAINT admin_users_role_check
  CHECK (role IN ('owner','manager','viewer','agent'));

ALTER TABLE team_agents ADD COLUMN IF NOT EXISTS avatar_url TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS team_agents_admin_user_unique_idx
  ON team_agents(admin_user_id) WHERE admin_user_id IS NOT NULL;

ALTER TABLE conversations ADD COLUMN IF NOT EXISTS assigned_agent_id INT
  REFERENCES team_agents(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS conversations_assigned_agent_idx
  ON conversations(assigned_agent_id, state);


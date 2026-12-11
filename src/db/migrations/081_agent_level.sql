-- Agent "Level" (owner 2026-10-20): a label to track permission tiers on the
-- Team page — Admin, Manager, SPV, Leader, Senior, CS. Display/tracking only:
-- what a login may do is still its role (owner / manager / agent / viewer).
ALTER TABLE team_agents ADD COLUMN IF NOT EXISTS level text NOT NULL DEFAULT 'cs';
ALTER TABLE team_agents DROP CONSTRAINT IF EXISTS team_agents_level_check;
ALTER TABLE team_agents ADD CONSTRAINT team_agents_level_check
  CHECK (level IN ('admin', 'manager', 'spv', 'leader', 'senior', 'cs'));

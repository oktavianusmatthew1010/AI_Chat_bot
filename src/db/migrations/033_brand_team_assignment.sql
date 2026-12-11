-- Link every company chatbot to the local operator team responsible for it.
-- codary_brand_id keeps the full Codary company catalog synchronized without
-- relying on mutable display names.
ALTER TABLE brands ADD COLUMN IF NOT EXISTS codary_brand_id INT;
ALTER TABLE brands ADD COLUMN IF NOT EXISTS assigned_team_group_id INT REFERENCES team_groups(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS brands_market_codary_brand_idx
  ON brands(market_id, codary_brand_id) WHERE codary_brand_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS brands_assigned_team_group_idx ON brands(assigned_team_group_id);

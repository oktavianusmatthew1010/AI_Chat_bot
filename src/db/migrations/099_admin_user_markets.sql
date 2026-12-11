-- Markets a manager handles (owner 2026-11-09): NULL / empty = every market
-- (owners, viewers, and managers set up before this column), so nothing
-- changes for existing users until the owner assigns markets.
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS markets TEXT[];

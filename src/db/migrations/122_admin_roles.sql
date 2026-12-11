-- RBAC (owner 2026-12-05): roles with per-menu access (none / view / edit) +
-- special actions; per-user overrides. System rows mirror the 4 built-in
-- roles (their access is computed in src/admin/rbac.ts systemAccess, the
-- JSON here is informational only).
CREATE TABLE IF NOT EXISTS admin_roles (
  id          SERIAL PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  base_role   TEXT NOT NULL CHECK (base_role IN ('owner', 'manager', 'agent', 'viewer')),
  menus       JSONB NOT NULL DEFAULT '{}'::jsonb,
  actions     JSONB NOT NULL DEFAULT '{}'::jsonb,
  system      BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO admin_roles (name, base_role, system) VALUES
  ('Owner', 'owner', TRUE), ('Manager', 'manager', TRUE), ('Agent', 'agent', TRUE), ('Viewer', 'viewer', TRUE)
ON CONFLICT (name) DO NOTHING;

ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS role_id INT REFERENCES admin_roles(id) ON DELETE SET NULL;
ALTER TABLE admin_users ADD COLUMN IF NOT EXISTS menu_overrides JSONB;

-- Local admin-side roster for the Team page's Agents/Groups sub-pages.
-- Bookkeeping only — NOT synced with real LiveChat agent/group state (no
-- LiveChat endpoint for listing real agent routing status, editing group
-- membership, or setting a human agent's max concurrent chats has been
-- captured yet; see docs/livechat-api.md). This lets the CS team track
-- on-duty status, brand-based groupings, and per-agent concurrency from the
-- dashboard today, independent of that future integration.
CREATE TABLE IF NOT EXISTS team_groups (
  id SERIAL PRIMARY KEY,
  market_id INT NOT NULL REFERENCES markets(id),
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS team_groups_market_idx ON team_groups(market_id);

CREATE TABLE IF NOT EXISTS team_group_brands (
  group_id INT NOT NULL REFERENCES team_groups(id) ON DELETE CASCADE,
  brand_id INT NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, brand_id)
);

CREATE TABLE IF NOT EXISTS team_agents (
  id SERIAL PRIMARY KEY,
  market_id INT NOT NULL REFERENCES markets(id),
  name TEXT NOT NULL,
  admin_user_id INT REFERENCES admin_users(id),
  group_id INT REFERENCES team_groups(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'off_duty' CHECK (status IN ('accepting', 'not_accepting', 'off_duty')),
  max_concurrent_chats INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS team_agents_market_idx ON team_agents(market_id);

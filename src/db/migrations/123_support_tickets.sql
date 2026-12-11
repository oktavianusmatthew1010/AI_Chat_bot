-- Local support tickets (owner 2026-12-06: "create ticket secara local, tidak
-- integrasi API"). An agent raises a ticket from a chat to a Team group
-- (team_groups); anyone in that group can pick it up, be assigned and move its
-- status. Lives entirely in this DB — no external ticketing API. The older
-- wd_tickets / ticketing-API flow is untouched and only used when
-- TICKETING_BASE_URL + TICKETING_API_KEY are set.
CREATE TABLE IF NOT EXISTS support_tickets (
  id SERIAL PRIMARY KEY,
  ref TEXT UNIQUE,                                   -- TK-00001, set right after insert
  market_id INT NOT NULL REFERENCES markets(id),
  conversation_id INT REFERENCES conversations(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  description TEXT NOT NULL,
  customer TEXT,                                     -- username / contact of the customer
  group_id INT REFERENCES team_groups(id) ON DELETE SET NULL,
  assignee_agent_id INT REFERENCES team_agents(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
  created_by TEXT NOT NULL,
  created_by_user_id INT REFERENCES admin_users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS support_tickets_market_idx ON support_tickets(market_id, created_at DESC);
CREATE INDEX IF NOT EXISTS support_tickets_conv_idx ON support_tickets(conversation_id);
CREATE INDEX IF NOT EXISTS support_tickets_group_idx ON support_tickets(group_id, status);

CREATE TABLE IF NOT EXISTS support_ticket_files (
  id SERIAL PRIMARY KEY,
  ticket_id INT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INT NOT NULL,
  bytes BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS support_ticket_files_ticket_idx ON support_ticket_files(ticket_id);

-- History: created / status / assignee / group / priority changes.
CREATE TABLE IF NOT EXISTS support_ticket_events (
  id SERIAL PRIMARY KEY,
  ticket_id INT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('created', 'status', 'assignee', 'group', 'priority')),
  from_value TEXT,
  to_value TEXT,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS support_ticket_events_ticket_idx ON support_ticket_events(ticket_id, id);

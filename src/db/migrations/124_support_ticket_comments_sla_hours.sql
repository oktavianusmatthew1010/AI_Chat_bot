-- Owner 2026-12-07 ("kerjakan nomor 1, 2 dan 3"):
--  1. Support tickets: internal comments (+ files), customer notification on
--     create / on Resolved, due time per priority (SLA), tickets without a chat.
--  2. Business hours per company (NULL = follow the market's schedule, which
--     lives in config_overrides key 'business_hours').
ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS notify_customer BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS due_at TIMESTAMPTZ;
ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS notified_resolved_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS support_tickets_due_idx ON support_tickets(market_id, due_at) WHERE status IN ('open', 'in_progress');

CREATE TABLE IF NOT EXISTS support_ticket_comments (
  id SERIAL PRIMARY KEY,
  ticket_id INT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  author TEXT NOT NULL,
  author_user_id INT REFERENCES admin_users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS support_ticket_comments_ticket_idx ON support_ticket_comments(ticket_id, id);
-- A file belongs to the ticket itself (comment_id NULL) or to one comment.
ALTER TABLE support_ticket_files ADD COLUMN IF NOT EXISTS comment_id INT REFERENCES support_ticket_comments(id) ON DELETE CASCADE;

ALTER TABLE support_ticket_events DROP CONSTRAINT IF EXISTS support_ticket_events_kind_check;
ALTER TABLE support_ticket_events ADD CONSTRAINT support_ticket_events_kind_check
  CHECK (kind IN ('created', 'status', 'assignee', 'group', 'priority', 'comment', 'notify'));

ALTER TABLE companies ADD COLUMN IF NOT EXISTS business_hours JSONB;

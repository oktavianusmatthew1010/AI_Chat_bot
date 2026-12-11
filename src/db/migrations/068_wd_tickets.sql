-- WD-delay tickets raised by the AI (owner request 2026-10-06): one ticket per
-- withdrawal (orderRef), so a member who asks again — or asks in a new chat —
-- gets the SAME ticket number, never a duplicate ticket to Payment.
CREATE TABLE IF NOT EXISTS wd_tickets (
  order_ref TEXT PRIMARY KEY,
  ticket_ref TEXT NOT NULL,
  conversation_id INT REFERENCES conversations(id) ON DELETE SET NULL,
  member_username TEXT,
  reused BOOLEAN NOT NULL DEFAULT FALSE,   -- an existing ticket (e.g. raised by Payment) was found
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

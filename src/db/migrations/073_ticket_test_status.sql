-- Staging test tickets (TKMOCK…, TICKETING_MOCK=true — owner 2026-10-13): the
-- status a tester sets on the Ticket Number page, so the ticket-closed
-- follow-up and the "status of ticket TK…" answer can be tried without the
-- real ticketing app. NULL = Open. Never set in production (mock tickets
-- don't exist there).
ALTER TABLE wd_tickets ADD COLUMN IF NOT EXISTS test_status text;

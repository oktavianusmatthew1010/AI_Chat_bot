-- "Create ticket" button in a chat (owner request 2026-10-12): an agent raises
-- a ticket from AICS. raised_by = the AICS user; NULL = raised by the AI.
-- Stored in wd_tickets like the AI's own, so it shows on the Ticket Number
-- page and the member is told when it closes (071).
ALTER TABLE wd_tickets ADD COLUMN IF NOT EXISTS raised_by text;

-- Ticket closed → tell the member (owner request 2026-10-12). sweepTicketClosures
-- (pipeline/index.ts) polls each AI ticket's status; when it turns solved/closed
-- the member gets a "your ticket is resolved and closed" message — now if the
-- chat is open or it's Telegram, else the next time they come back.
--   close_notify: NULL (still watching) | pending_return (closed, member not
--   reachable yet) | sent | alerted (VOID/UNSOLVED → ops alert, member not told)
--   | skipped (Missing WD receipt already sent) | expired | baseline
ALTER TABLE wd_tickets
  ADD COLUMN IF NOT EXISTS close_status text,
  ADD COLUMN IF NOT EXISTS close_seen_at timestamptz,
  ADD COLUMN IF NOT EXISTS close_checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS close_notify text,
  ADD COLUMN IF NOT EXISTS close_notified_at timestamptz;
-- Tickets older than 2 days at deploy are not watched: their chats are long
-- over and a "resolved" message about a week-old ticket would only confuse.
UPDATE wd_tickets SET close_notify = 'baseline' WHERE close_notify IS NULL AND created_at < NOW() - INTERVAL '2 days';
CREATE INDEX IF NOT EXISTS wd_tickets_close_watch ON wd_tickets (close_checked_at NULLS FIRST) WHERE close_notify IS NULL;
CREATE INDEX IF NOT EXISTS wd_tickets_close_pending ON wd_tickets (close_seen_at) WHERE close_notify = 'pending_return';

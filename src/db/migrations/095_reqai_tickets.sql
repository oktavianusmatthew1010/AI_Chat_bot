-- ReqAI auto-fix queue (docs/reqai-auto-fix.md, owner 2026-10-30): one row per
-- ReqAI ticket in scope (Open, "Chat Bot AI CS Platform", our assignee). The
-- sync fills it; the Claude Code worker moves it through working → resolved /
-- needs_human / rolled_back and records the commit, version and comment.
CREATE TABLE IF NOT EXISTS reqai_tickets (
  id            text PRIMARY KEY,           -- ReqAI ticket id (tk_…)
  code          text,                       -- TKT-0427
  title         text NOT NULL,
  description   text NOT NULL,              -- plain text (HTML stripped)
  chat_id       integer,                    -- "Chat ID: #87666"
  brand         text,
  ticket_type   text,
  priority      text,
  reqai_status  text NOT NULL,              -- status in ReqAI when last seen
  state         text NOT NULL DEFAULT 'queued'
                CHECK (state IN ('queued', 'working', 'resolved', 'needs_human', 'rolled_back', 'skipped')),
  attempts      integer NOT NULL DEFAULT 0,
  version       text,
  commit_sha    text,
  note          text,                       -- why needs_human / skipped, or the summary
  reqai_created_at timestamptz,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  started_at    timestamptz,
  finished_at   timestamptz
);
CREATE INDEX IF NOT EXISTS reqai_tickets_state_idx ON reqai_tickets (state, first_seen_at);

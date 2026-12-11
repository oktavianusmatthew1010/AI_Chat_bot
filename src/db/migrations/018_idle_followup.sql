-- One polite customer nudge after the bot has answered and the customer goes
-- quiet. Stored on the conversation so the scheduler cannot repeat it forever.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS idle_followup_sent_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS conversations_idle_followup_idx
  ON conversations(idle_followup_sent_at);

-- The pipeline had no check for "this conversation is already with a human":
-- assigned_agent_id is only set once an agent actually claims the chat, so a
-- conversation sitting in the unclaimed handoff queue (or already claimed)
-- could still get an auto-sent AI reply on the next inbound message if that
-- message happened to look like a simple, groundable FAQ to decide.ts. This
-- column is the explicit signal: set TRUE the moment a conversation is handed
-- off (transferToHumans), independent of whether/when an agent claims it, and
-- cleared only by an explicit "Resume bot" action from the Conversations menu.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS ai_paused BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS conversations_ai_paused_idx ON conversations(ai_paused) WHERE ai_paused;

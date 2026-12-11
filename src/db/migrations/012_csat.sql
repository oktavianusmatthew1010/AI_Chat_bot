-- Active CSAT: when a chat is wrapping up, the AI offers a 1–5 star rating with
-- an optional comment. Stored on the conversation.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS csat_requested BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS csat_score INTEGER;       -- 1..5
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS csat_comment TEXT;        -- optional remark
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS csat_rated_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS conversations_csat_idx ON conversations(market_id, csat_rated_at);

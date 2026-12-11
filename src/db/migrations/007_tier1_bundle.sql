-- Tier-1 competitive bundle: sentiment + CX score + screenshot attachments
-- on messages; handoff summary + member tier/priority on handoff_audit.

ALTER TABLE messages ADD COLUMN IF NOT EXISTS emotional BOOLEAN;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS abusive BOOLEAN;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS emotion_severity DOUBLE PRECISION;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS sentiment_label TEXT;     -- positive|neutral|negative
ALTER TABLE messages ADD COLUMN IF NOT EXISTS sentiment_score DOUBLE PRECISION; -- -1..1
ALTER TABLE messages ADD COLUMN IF NOT EXISTS cx_score DOUBLE PRECISION; -- 1..5, AI-judged quality of a bot reply
ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachment_meta JSONB;     -- [{type,url,filename}]

ALTER TABLE handoff_audit ADD COLUMN IF NOT EXISTS summary TEXT;       -- AI summary for the human
ALTER TABLE handoff_audit ADD COLUMN IF NOT EXISTS member_tier TEXT;   -- tier at handoff time (vip|high|...)
ALTER TABLE handoff_audit ADD COLUMN IF NOT EXISTS priority TEXT;      -- vip|standard

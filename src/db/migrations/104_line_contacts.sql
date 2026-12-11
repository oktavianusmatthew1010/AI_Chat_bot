-- LINE Chat menu (owner 2026-11-13, staging): every LINE user who writes to,
-- taps, or adds a brand's Official Account as a friend — one row per LINE chat
-- (chat key line:<market>:<company>:<user>), with their LINE profile name and
-- picture (Messaging API GET profile, free), first / last seen and whether
-- they still follow the OA. Filled by the webhook; existing LINE chats are
-- backfilled from conversations.
CREATE TABLE IF NOT EXISTS line_contacts (
  chat_key      TEXT PRIMARY KEY,
  market_id     INTEGER NOT NULL REFERENCES markets(id) ON DELETE CASCADE,
  company_id    INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  line_user_id  TEXT NOT NULL,
  display_name  TEXT,
  picture_url   TEXT,
  following     BOOLEAN NOT NULL DEFAULT TRUE,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_event    TEXT,
  profile_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS line_contacts_market_seen ON line_contacts (market_id, last_seen_at DESC);
INSERT INTO line_contacts (chat_key, market_id, company_id, line_user_id, first_seen_at, last_seen_at, last_event)
SELECT k.chat_key, k.market_id, k.company_id, k.line_user_id, k.first_at, k.last_at, 'message'
  FROM (
    SELECT c.livechat_chat_id AS chat_key, c.market_id,
           CASE WHEN c.livechat_chat_id ~ '^line:[0-9]+:[0-9]+:[^:]+$' THEN split_part(c.livechat_chat_id, ':', 3)::int END AS company_id,
           regexp_replace(c.livechat_chat_id, '^.*:', '') AS line_user_id,
           min(c.created_at) AS first_at, max(c.created_at) AS last_at
      FROM conversations c
     WHERE c.channel = 'line' AND c.livechat_chat_id LIKE 'line:%'
     GROUP BY c.livechat_chat_id, c.market_id
  ) k
 WHERE k.company_id IS NULL OR EXISTS (SELECT 1 FROM companies co WHERE co.id = k.company_id)
ON CONFLICT (chat_key) DO NOTHING;

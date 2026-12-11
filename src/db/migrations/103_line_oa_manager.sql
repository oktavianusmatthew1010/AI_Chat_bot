-- LINE replies through chat.line.biz (owner 2026-11-13, staging, JAI88): the
-- request the LINE OA Manager website itself sends, authenticated with a
-- logged-in browser cookie. Free — unlike Messaging API push, which counts
-- against the OA's monthly quota. Per company (one OA per company).
--   line_oa_enabled  Active / Not active (default Not active)
--   line_oa_bot_id   the OA's chat.line.biz id (differs from line_bot_user_id)
--   line_oa_cookie   write-only: never returned by the API, never logged
-- line_oa_chats maps a member's Messaging API user id (webhook) to their
-- chat.line.biz chat id (the two id spaces differ); linked by an agent.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS line_oa_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS line_oa_bot_id TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS line_oa_cookie TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS line_oa_ok_at TIMESTAMPTZ;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS line_oa_failed_at TIMESTAMPTZ;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS line_oa_error TEXT;
CREATE TABLE IF NOT EXISTS line_oa_chats (
  company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  line_user_id TEXT NOT NULL,
  oa_chat_id  TEXT NOT NULL,
  linked_by   TEXT,
  linked_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (company_id, line_user_id)
);

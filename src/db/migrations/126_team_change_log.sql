-- Team change history (JavaFX QA ADM-015, 2026-12-08): login change, level /
-- role change, max concurrent chats, member removed, login disabled, password
-- reset — none of these were recorded. One row per change, with who did it.
-- market NULL = a login-level change (Users page), shown in every market.
CREATE TABLE IF NOT EXISTS team_change_log (
  id          BIGSERIAL PRIMARY KEY,
  market      TEXT,
  at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actor       TEXT NOT NULL,
  action      TEXT NOT NULL,
  target      TEXT NOT NULL,
  detail      TEXT
);
CREATE INDEX IF NOT EXISTS team_change_log_market_at ON team_change_log (market, at DESC);

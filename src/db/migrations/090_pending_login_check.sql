-- "Sign in failed, please contact customer service" (owner flow 2026-10-21):
-- the AI asked for the username to check the account in the BO.
-- { askedCount, missCount, lastTried? } — see the 0a-1d gate in src/pipeline/index.ts.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS pending_login_check jsonb;

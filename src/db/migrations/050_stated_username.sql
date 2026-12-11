-- The username the customer stated this session (bare "my username is X"),
-- plus a second, DIFFERENT one awaiting the customer's pick. A different
-- username never overwrites the first silently — the bot asks "which one is
-- your account?" and stores the answer (owner report 2026-09-30: bea_21 then
-- bea_17 → "noted bea_17"). Timestamps scope both to the current session.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS stated_username TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS stated_username_at TIMESTAMPTZ;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS username_conflict TEXT;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS username_conflict_at TIMESTAMPTZ;

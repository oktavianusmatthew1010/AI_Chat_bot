-- The "Talk to a human" shortcut (maybeOfferHumanShortcut, pipeline/index.ts)
-- must show exactly once per conversation, the first time it crosses
-- HUMAN_SHORTCUT_AFTER_REPLIES auto-sent AI replies. An in-memory Set was
-- enough to dedup within one process lifetime, but doesn't survive a PM2
-- restart — the very next auto-sent reply after a restart re-triggers it
-- (the persisted reply count is already past threshold), so a customer could
-- see it reappear at an arbitrary later point instead of reliably "after 2-3
-- questions" (confirmed live 2026-09-23 on a long-running sandbox test that
-- had survived several deploys). This column makes the dedup durable.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS human_shortcut_offered_at TIMESTAMPTZ;

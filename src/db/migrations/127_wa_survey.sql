-- WhatsApp post-chat feedback (JavaFX QA ADMWA-015, 2026-12-08): the web
-- widget shows a rating card when a chat ends; WhatsApp has no card, so the
-- same questions are asked as numbered text. This holds where the customer is
-- in that short exchange: {"step":"rating"|"resolved","at":ISO,"rating"?}.
-- NULL = no survey in progress. Answers land in feedback_responses like the web card.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS wa_survey JSONB;

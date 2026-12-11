-- Rating form per market (owner 2026-12-05): the option labels a customer saw,
-- so reports keep showing them after the form is edited (src/feedback/survey.ts).
ALTER TABLE feedback_responses ADD COLUMN IF NOT EXISTS feature_label TEXT;
ALTER TABLE feedback_responses ADD COLUMN IF NOT EXISTS positive_label TEXT;

-- Pre-chat form (UAT QA-CLI-028/036, 2026-12-02): name / email / account no.
-- the customer enters before a widget chat starts, shown to agents.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS visitor_info JSONB;

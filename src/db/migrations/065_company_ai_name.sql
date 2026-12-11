-- Per-company AI agent name (owner request 2026-10-05): e.g. BayPH "Jess",
-- another brand a different name. NULL = the global Settings name (ai_name).
-- Shown only while Settings → persona is female/male (same rule as ai_name).
ALTER TABLE companies ADD COLUMN IF NOT EXISTS ai_name TEXT;

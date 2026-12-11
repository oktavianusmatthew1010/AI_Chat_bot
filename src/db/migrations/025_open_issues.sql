-- Multi-issue orchestration (gated behind config key
-- multi_issue_enabled, default OFF): when a customer's message contains more
-- than one distinct problem/question, the pipeline answers one per turn and
-- remembers the rest here so nothing is silently dropped. Presence in the
-- array IS "pending" — no separate status column.
-- Element shape: {id: string, text: string, accountSpecific: boolean, createdAt: number}
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS open_issues JSONB NOT NULL DEFAULT '[]'::jsonb;

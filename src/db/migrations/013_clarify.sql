-- Answer-ladder state: when the AI can't answer from its knowledge, it asks the
-- customer for more detail ONCE before it either answers from general knowledge
-- or hands off. clarify_count tracks how many times we've asked on the current
-- unanswered streak, so we never loop "can you give more detail?" forever.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS clarify_count INTEGER NOT NULL DEFAULT 0;

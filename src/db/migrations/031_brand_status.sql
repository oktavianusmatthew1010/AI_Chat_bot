-- Per-brand chatbot status for the Team > Chatbots admin page. 'inactive'
-- pauses AI auto-send for that brand (every chat hands off to a human);
-- 'disabled' means the bot doesn't engage with that brand's chats at all.
-- Only takes effect where the pipeline already knows which brand a
-- conversation belongs to (Telegram, sandbox/AI Test Console) — real
-- LiveChat traffic isn't brand-tagged yet (see src/pipeline/index.ts), so
-- this has no effect there until that plumbing exists.
ALTER TABLE brands ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'
  CHECK (status IN ('active', 'inactive', 'disabled'));

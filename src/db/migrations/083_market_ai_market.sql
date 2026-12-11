-- Market menu (owner decision 2026-10-20): a market that has no AI of its own
-- yet (no knowledge base / BO adapter / safety config) can BORROW another
-- market's AI — its companies get a working /chatbot-<name> URL on that
-- market's chat server, the chat runs through that market's pipeline (its
-- knowledge, rules AND back office), and the conversation is filed under the
-- company's own market (its Traffic / Archive / Reports).
-- NULL = no AI here (company URLs 404). Turned off per market on the Market page.
ALTER TABLE markets ADD COLUMN IF NOT EXISTS ai_market TEXT;
-- Owner chose "AI same as PHP" for the markets added so far (MY, PK on staging).
UPDATE markets SET ai_market = 'PH' WHERE code <> 'PH' AND ai_market IS NULL;

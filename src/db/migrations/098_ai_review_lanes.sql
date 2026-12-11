-- ReqAI TKT-0623 phase 1 (owner approved 2026-11-04, docs: the TKT-0623
-- feasibility doc). Each closed AI chat gets a standard description + its
-- embedding; it is compared with chats leaders already judged (ai_reviews)
-- and put in a review lane. Phase 1 is SHADOW: lanes are stored and compared
-- with the leaders' verdicts, never shown or applied.
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS ai_review_vectors (
  conversation_id integer PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  market_id integer NOT NULL REFERENCES markets(id),
  route_sig text NOT NULL,          -- sorted customer intents + handoff reasons
  guard text,                       -- why the chat may never be "likely fine" (NULL = none)
  summary text NOT NULL,            -- the text that was embedded
  embedding vector(1536) NOT NULL,
  embed_model text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_review_vectors_market ON ai_review_vectors (market_id);

CREATE TABLE IF NOT EXISTS ai_review_lanes (
  conversation_id integer PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  market_id integer NOT NULL REFERENCES markets(id),
  lane text NOT NULL CHECK (lane IN ('likely_fine', 'known_error', 'new', 'normal', 'guarded')),
  category text,                    -- known_error: the nearest error's category
  top_sim real,                     -- similarity of the nearest judged chat
  neighbours jsonb NOT NULL DEFAULT '[]',  -- [{id, sim, verdict, category, sameRoute}]
  judged_count integer NOT NULL,    -- size of the judged set at compute time
  params jsonb NOT NULL,            -- thresholds used
  computed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_review_lanes_market_lane ON ai_review_lanes (market_id, lane);

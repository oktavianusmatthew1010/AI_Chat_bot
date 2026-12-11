-- Fast Reply (owner request 2026-10-18; LiveChat calls it "suggested
-- responses"): a canned response shown above the reply box at a set point in
-- the chat, so the agent clicks Use instead of typing #.
--   fast_reply_events  where it is offered: 'handoff' (the AI handed the chat
--                      to a human) and/or 'transfer' (the previous agent missed
--                      the chat and it moved on). Empty = not a fast reply.
ALTER TABLE canned_responses ADD COLUMN IF NOT EXISTS fast_reply_events TEXT[] NOT NULL DEFAULT '{}';

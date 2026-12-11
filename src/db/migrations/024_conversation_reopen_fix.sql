-- LiveChat can reuse/re-thread the same livechat_chat_id for what the
-- customer experiences as a brand-new session (e.g. reopening the widget
-- days later on the same identity). The old UNIQUE(livechat_chat_id)
-- forced every new session onto the SAME conversation row via
-- ON CONFLICT, silently flipping a closed conversation back to 'open' and
-- merging its old, already-resolved messages together with the new
-- session in the admin UI. Only one conversation per chat_id should ever
-- be reused while it's still open; a closed one is history, not a slot to
-- recycle — a new session gets its own row.

ALTER TABLE conversations DROP CONSTRAINT conversations_livechat_chat_id_key;

CREATE UNIQUE INDEX conversations_livechat_chat_id_open_idx
  ON conversations (livechat_chat_id)
  WHERE state = 'open';

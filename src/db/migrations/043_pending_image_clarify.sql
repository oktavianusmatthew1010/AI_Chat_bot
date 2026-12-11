-- Presence of a row here IS "sent an image we couldn't make sense of, with
-- no accompanying text" — same convention as pending_receipt (028) and
-- pending_game_issue (041): no separate status enum, the column itself is
-- the state. Cleared once the customer sends real text (with or without a
-- further image) or a confirmed receipt, or after two unclear images in a
-- row (handed off rather than re-asking forever).
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS pending_image_clarify JSONB;

-- Customer display name (owner request 2026-10-03): "BAYPH Customer" instead
-- of "Sandbox customer" / a raw chat id, so CS sees the member's brand at a
-- glance — and the member's username once known (recorded by CS, or stated by
-- the member). A BO login → username link needs a BO endpoint we don't have
-- (docs/bo-capabilities.md); until then this is the best known name.

-- Brand of a conversation: the linked brand, else the brand inside the chat
-- key (web widget "__sandbox__:PH:<Brand>:<session>", Telegram
-- "telegram:<brandId>:<chatId>").
CREATE OR REPLACE FUNCTION conv_brand(p_brand_id INT, p_chat TEXT) RETURNS TEXT STABLE LANGUAGE sql AS $$
  SELECT COALESCE(
    (SELECT name FROM brands WHERE id = p_brand_id),
    CASE WHEN p_chat LIKE '\_\_sandbox\_\_:%' AND split_part(p_chat, ':', 3) NOT IN ('', 'all') THEN split_part(p_chat, ':', 3) END,
    CASE WHEN p_chat ~ '^telegram:[0-9]{1,9}:-?[0-9]+$' THEN (SELECT name FROM brands WHERE id = split_part(p_chat, ':', 2)::int) END
  )
$$;

CREATE OR REPLACE FUNCTION conv_customer_name(p_member_username TEXT, p_stated_username TEXT, p_brand TEXT) RETURNS TEXT IMMUTABLE LANGUAGE sql AS $$
  SELECT COALESCE(NULLIF(btrim(p_member_username), ''), NULLIF(btrim(p_stated_username), ''),
                  upper(NULLIF(btrim(p_brand), '')) || ' Customer', 'Customer')
$$;

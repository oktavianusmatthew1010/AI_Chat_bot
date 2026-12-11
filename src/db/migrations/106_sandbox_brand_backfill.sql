-- Test / simulator chats of another market's company created between
-- migration 105 and the brand-lookup fix (staging 2026-11-13, #6263 PROPK)
-- still have no brand: give them their company's brand in their own market.
UPDATE conversations cv SET brand_id = (
         SELECT b.id FROM brands b
          WHERE b.market_id = cv.market_id AND lower(b.name) = lower(split_part(cv.livechat_chat_id, ':', 3))
          ORDER BY b.id LIMIT 1)
 WHERE cv.brand_id IS NULL AND cv.livechat_chat_id LIKE '\_\_sandbox\_\_:%:%:%';

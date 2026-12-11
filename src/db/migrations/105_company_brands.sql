-- Every company of a market is also a brand of that market (owner report
-- 2026-11-13, staging: PK agent leaderpkr → "not your team's chat"). Brands
-- were only synced from Codary, so a market's own companies (TEZPK, PKJEET,
-- OROMX, VIVEMX, 789BK …) had no brand: their chats carried no brand_id, could
-- not be routed to a team group, and no agent could claim them.
-- 1) a brand row for every company that has none (same code as
--    ensureCompanyBrands in src/admin/companies.ts);
-- 2) existing chats without a brand get their company's brand, read from the
--    chat key (__sandbox__:<instance>:<Company>:<id> or line:<m>:<company id>:<user>).
INSERT INTO brands (market_id, code, name)
SELECT c.market_id, 'company-' || regexp_replace(lower(c.name), '[^a-z0-9]+', '-', 'g'), c.name
  FROM companies c
 WHERE NOT EXISTS (SELECT 1 FROM brands b WHERE b.market_id = c.market_id AND lower(b.name) = lower(c.name))
ON CONFLICT (market_id, code) DO NOTHING;

UPDATE conversations cv SET brand_id = (
         SELECT b.id FROM brands b
          WHERE b.market_id = cv.market_id AND lower(b.name) = lower(split_part(cv.livechat_chat_id, ':', 3))
          ORDER BY b.id LIMIT 1)
 WHERE cv.brand_id IS NULL AND cv.livechat_chat_id LIKE '\_\_sandbox\_\_:%:%:%';

UPDATE conversations cv SET brand_id = (
         SELECT b.id FROM companies co JOIN brands b ON b.market_id = co.market_id AND lower(b.name) = lower(co.name)
          WHERE co.id = split_part(cv.livechat_chat_id, ':', 3)::int ORDER BY b.id LIMIT 1)
 WHERE cv.brand_id IS NULL AND cv.livechat_chat_id ~ '^line:[0-9]+:[0-9]+:[^:]+$';

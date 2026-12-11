-- Market menu (owner request 2026-10-20): the existing market is called "PHP"
-- in the console. Display name only — the code stays 'PH' (the pipeline,
-- config files and MARKET_CODE all key on it). Only renames the untouched
-- default, so a name the owner later sets on the Market page is never undone.
UPDATE markets SET name = 'PHP' WHERE code = 'PH' AND name = 'Philippines';

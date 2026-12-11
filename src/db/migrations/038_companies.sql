-- The master registry of valid company/brand names, market-scoped. Replaces
-- the hardcoded CHATBOT_COMPANIES array in src/server.ts so a new company
-- (and its /chatbot-{name} shareable URL) can be added from the admin page
-- without a code deploy. See src/admin/companies.ts.
--
-- Whether a company's AI content follows ANOTHER company's is a separate
-- concern, already modeled by company_content_aliases (migration 037) — not
-- duplicated here.
-- Seeding the previously-hardcoded CHATBOT_COMPANIES list is NOT done here —
-- migrations run before reconcileMarketsToDb() populates the `markets` table
-- (see src/server.ts boot sequence), so a `WHERE m.code = 'PH'` seed INSERT
-- at migration time would silently match zero rows. See
-- seedDefaultCompaniesIfEmpty() in src/admin/companies.ts instead, called
-- after reconcileMarketsToDb() once a market actually exists.
CREATE TABLE IF NOT EXISTS companies (
  id SERIAL PRIMARY KEY,
  market_id INTEGER NOT NULL REFERENCES markets(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (market_id, name)
);

-- Suggested Services menu per market, with optional per-brand copies (owner
-- 2026-11-16: "create custom per each market, and I can also edit per each
-- brand/company"). One row per market (company_id NULL) and one per brand that
-- has its own copy. A chat uses: its brand's copy → its market's menu → the
-- built-in tree in src/lib/quick-menu.ts (home market only). Edited in
-- Team > Suggested Services; read by src/lib/quick-menu-store.ts.
CREATE TABLE IF NOT EXISTS quick_menus (
  id          SERIAL PRIMARY KEY,
  market_id   INTEGER NOT NULL REFERENCES markets(id) ON DELETE CASCADE,
  company_id  INTEGER REFERENCES companies(id) ON DELETE CASCADE,
  tree        JSONB NOT NULL,
  updated_by  TEXT,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS quick_menus_market_only ON quick_menus (market_id) WHERE company_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS quick_menus_company ON quick_menus (company_id) WHERE company_id IS NOT NULL;

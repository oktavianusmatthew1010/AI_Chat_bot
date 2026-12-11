-- Catalog + order in chat (owner 2026-11-27: "chat bot bisa mengirimkan
-- catalog product, dan melakukan order … picture product, price, dan bisa
-- order product dan payment di chat"). Payment = manual transfer + proof
-- (owner choice), confirmed by staff on the Katalog & Order page.
ALTER TABLE companies ADD COLUMN IF NOT EXISTS commerce JSONB;

CREATE TABLE IF NOT EXISTS products (
  id           SERIAL PRIMARY KEY,
  company_id   INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  sku          TEXT,
  external_id  TEXT,
  name         TEXT NOT NULL,
  description  TEXT,
  category     TEXT,
  price        NUMERIC(14,2) NOT NULL CHECK (price >= 0),
  image        TEXT,             -- data:image/… (upload) or https URL (import / sync)
  stock        INTEGER,          -- NULL = not tracked
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  sort         INTEGER NOT NULL DEFAULT 0,
  source       TEXT NOT NULL DEFAULT 'manual',  -- manual | csv | sync
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS products_company_idx ON products (company_id, active, sort, id);
CREATE UNIQUE INDEX IF NOT EXISTS products_company_external ON products (company_id, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS orders (
  id               SERIAL PRIMARY KEY,
  code             TEXT NOT NULL UNIQUE,
  company_id       INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  conversation_id  INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
  chat_key         TEXT,
  customer_name    TEXT NOT NULL,
  phone            TEXT NOT NULL,
  address          TEXT,
  note             TEXT,
  items            JSONB NOT NULL,   -- [{productId, name, price, qty}]
  total            NUMERIC(14,2) NOT NULL,
  currency         TEXT NOT NULL DEFAULT 'IDR',
  -- pending_payment | payment_review | paid | shipped | completed | cancelled
  status           TEXT NOT NULL DEFAULT 'pending_payment',
  payment_method   TEXT NOT NULL DEFAULT 'manual_transfer',
  payment_proof    TEXT,
  payment_proof_at TIMESTAMPTZ,
  staff_note       TEXT,
  updated_by       TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS orders_company_idx ON orders (company_id, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_chat_idx ON orders (chat_key);

-- WhatsApp numbers (owner 2026-12-02: "1 company bisa add multiple wa no").
-- A company can link SEVERAL WhatsApp numbers; each is one WAHA session in its
-- own container (WAHA Core = one session per container). Replaces the single
-- companies.wa_* columns of migration 114 (kept, no longer read).
-- webhook_secret = the HMAC key WAHA signs each webhook with (never returned by the API).
CREATE TABLE IF NOT EXISTS whatsapp_numbers (
  id             SERIAL PRIMARY KEY,
  company_id     INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  label          TEXT,
  session        TEXT NOT NULL DEFAULT 'default',
  url            TEXT,
  container      TEXT,
  webhook_secret TEXT NOT NULL,
  enabled        BOOLEAN NOT NULL DEFAULT TRUE,
  me             TEXT,
  status         TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS whatsapp_numbers_company_idx ON whatsapp_numbers (company_id);
-- Carry over the numbers linked with the per-company layout (container aics-waha-c<id>).
INSERT INTO whatsapp_numbers (company_id, session, url, container, webhook_secret, enabled, me, status)
SELECT c.id, c.wa_session, c.wa_url,
       CASE WHEN c.wa_url LIKE '%:' || (3100 + c.id)::text THEN 'aics-waha-c' || c.id END,
       c.wa_webhook_secret, c.wa_enabled, c.wa_me, c.wa_status
  FROM companies c
 WHERE c.wa_session IS NOT NULL AND c.wa_webhook_secret IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM whatsapp_numbers w WHERE w.company_id = c.id);

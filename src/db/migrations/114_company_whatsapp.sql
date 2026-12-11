-- WhatsApp via WAHA (owner 2026-12-02): one WhatsApp number (WAHA session) per
-- company, webhook /whatsapp/webhook/c/<company id>. wa_webhook_secret is the
-- HMAC key WAHA signs each webhook with (write-only: never returned by the API).
ALTER TABLE companies ADD COLUMN IF NOT EXISTS wa_session TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS wa_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS wa_webhook_secret TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS wa_me TEXT;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS wa_status TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS companies_wa_session_idx ON companies (wa_session) WHERE wa_session IS NOT NULL;
-- The WAHA server this company's session lives on (NULL = the shared WAHA_URL).
-- WAHA Core allows one session per container, so each company's own number
-- gets its own container on 127.0.0.1:<3100+id> (src/admin/whatsapp-channel.ts).
ALTER TABLE companies ADD COLUMN IF NOT EXISTS wa_url TEXT;

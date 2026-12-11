-- Campaign broadcast over Telegram too (owner 2026-12-04). A broadcast now
-- has a channel: 'whatsapp' sends from a company number (wa_number_id),
-- 'telegram' from a brand's bot (tg_brand_id → brands.telegram_bot_token).
ALTER TABLE campaign_broadcasts ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'whatsapp';
ALTER TABLE campaign_broadcasts ADD COLUMN IF NOT EXISTS tg_brand_id INTEGER REFERENCES brands(id) ON DELETE CASCADE;
ALTER TABLE campaign_broadcasts ALTER COLUMN wa_number_id DROP NOT NULL;
DO $$ BEGIN
  ALTER TABLE campaign_broadcasts ADD CONSTRAINT campaign_broadcasts_sender_check CHECK (
    (channel = 'whatsapp' AND wa_number_id IS NOT NULL) OR (channel = 'telegram' AND tg_brand_id IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

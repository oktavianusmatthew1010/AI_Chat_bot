-- What the vision step read off a customer's screenshot, kept beside the raw
-- typed text (which stays untouched for the transcript). Lets identity
-- gathering see a phone number read from an image sent a turn earlier.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS vision_text TEXT;

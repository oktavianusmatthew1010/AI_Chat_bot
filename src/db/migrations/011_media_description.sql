-- Store an AI-generated text description (caption/OCR) of each knowledge
-- screenshot so the assistant KNOWS what the image shows — it can explain its
-- own screenshots in follow-ups, and the image's on-screen text becomes
-- searchable (a parallel 'screenshot'-category chunk carries it into retrieval).
ALTER TABLE knowledge_media ADD COLUMN IF NOT EXISTS description TEXT;

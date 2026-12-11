-- Codary side panel favourites (ReqAI TKT-0490): each console user stars
-- their own Codary responses. variant_id is Codary's variant id; the text is
-- always read live from Codary, never copied here.
CREATE TABLE IF NOT EXISTS codary_favourites (
  user_key    text NOT NULL,
  variant_id  integer NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_key, variant_id)
);

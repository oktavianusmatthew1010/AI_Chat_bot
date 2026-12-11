import { createHmac, timingSafeEqual } from 'node:crypto';

// LINE signs every webhook: X-Line-Signature = base64(HMAC-SHA256(channel
// secret, raw request body)).
// GUARD (rule 4c) — protects against forged webhooks (anyone could otherwise
// POST fake member messages and make the bot answer / hand off / raise tickets).
// Falsely triggers when: (a) the body is re-serialised before checking (the
// route keeps the RAW bytes for this reason), or (b) the channel secret was
// re-issued in the LINE console but not updated in Team > LINE. Bypass: none on
// purpose — fix the secret; LINE's "Verify" button in the console re-tests it.
export function verifyLineSignature(rawBody: Buffer | string, header: unknown, channelSecret: string | null | undefined): boolean {
  if (!channelSecret || typeof header !== 'string' || !header) return false;
  const want = createHmac('sha256', channelSecret).update(rawBody).digest();
  let got: Buffer;
  try { got = Buffer.from(header, 'base64'); } catch { return false; }
  return got.length === want.length && timingSafeEqual(got, want);
}

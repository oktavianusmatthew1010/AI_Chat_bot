import { createHmac, timingSafeEqual } from 'node:crypto';

// WAHA signs each webhook when the session's webhook has `hmac.key`:
// X-Webhook-Hmac = hex(HMAC-SHA512(key, raw request body)).
// GUARD (rule 4c) — protects against forged webhooks (anyone reaching the
// endpoint could otherwise POST fake customer messages and make the bot answer
// / hand off). Falsely triggers when: (a) the body is re-serialised before the
// check (the route keeps the RAW bytes for this reason), or (b) the WAHA
// session was created outside the admin (no / another key). Bypass: Team ›
// WhatsApp › "Hubungkan" re-applies the key to the session's webhook.
export function verifyWahaHmac(rawBody: Buffer | string, header: unknown, key: string | null | undefined): boolean {
  if (!key || typeof header !== 'string' || !/^[0-9a-f]{128}$/i.test(header)) return false;
  const want = createHmac('sha512', key).update(rawBody).digest();
  const got = Buffer.from(header, 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}
export function signWahaBody(rawBody: Buffer | string, key: string): string {
  return createHmac('sha512', key).update(rawBody).digest('hex');
}

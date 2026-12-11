// Webhook authenticity verification.
//
// Phase 1: body-field equality against the per-market `secret_key`
// configured via env (e.g. LIVECHAT_WEBHOOK_SECRET_PH).
//
// docs/livechat-api.md §4 (LiveChat webhook security): the documented
// scheme is `secret_key` shipped inside the JSON body. We do NOT yet
// know if Text Platform additionally sets an HMAC signature header —
// Phase 1 first-real-webhook will confirm. The `verifyHmacHeader`
// branch is wired up for that future case but currently disabled.
//
// Safety guard (per CLAUDE.md rule 4c):
//   PROTECTS: forged webhooks from unknown senders.
//   FALSE POSITIVE: rotating the secret without restarting the service
//     (env is loaded once). Bypass = restart with new secret in env.
//   NEVER BYPASS via "test mode" boolean — every code path must verify.

import { env } from '../../config/env.js';

export type VerifyResult =
  | { ok: true; market: string }
  | { ok: false; reason: 'no-market' | 'wrong-secret' | 'no-secret-in-payload' };

const SECRET_BY_MARKET: Record<string, () => string | undefined> = {
  PH: () => env().LIVECHAT_WEBHOOK_SECRET_PH,
  BD: () => env().LIVECHAT_WEBHOOK_SECRET_BD,
  PK: () => env().LIVECHAT_WEBHOOK_SECRET_PK,
  MX: () => env().LIVECHAT_WEBHOOK_SECRET_MX,
};

export function verifyWebhookBody(market: string, body: unknown): VerifyResult {
  const expected = SECRET_BY_MARKET[market]?.();
  if (!expected) return { ok: false, reason: 'no-market' };
  if (typeof body !== 'object' || body === null) {
    return { ok: false, reason: 'no-secret-in-payload' };
  }
  const sk = (body as { secret_key?: unknown }).secret_key;
  if (typeof sk !== 'string') {
    return { ok: false, reason: 'no-secret-in-payload' };
  }
  if (sk !== expected) return { ok: false, reason: 'wrong-secret' };
  return { ok: true, market };
}

// Reserved for Phase 1 live-validation. Activates if/when we observe
// a signature header on the real first webhook.
export function verifyHmacHeader(
  _market: string,
  _signatureHeader: string | undefined,
  _rawBody: string,
): VerifyResult {
  return { ok: false, reason: 'no-secret-in-payload' };
}

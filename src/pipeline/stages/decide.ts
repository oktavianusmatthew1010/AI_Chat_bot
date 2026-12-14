// Decision stage: auto-send vs human handoff.
// Auto-send ONLY when ALL hold:
//   - intent is in the FAQ allowlist (general info, no account data)
//   - not accountSpecific
//   - retrieval was non-empty and the reply is grounded
//   - confidence >= threshold
// Everything else → human handoff (with the AI draft attached as an internal note).
import { createHash } from 'node:crypto';
import type { GeneratedReply } from './generate.js';

// Graduated go-live ramp: deterministically decide whether an auto-send-eligible
// reply actually sends, given the market's auto_send_rate (0..1). Deterministic
// per conversation so a given chat is stable across its turns. rate=0 → always
// held (fully human); rate=1 → always sent.
export function passesRamp(rate: number, conversationKey: string): boolean {
  if (rate >= 1) return true;
  if (rate <= 0) return false;
  const h = createHash('sha256').update(conversationKey).digest();
  const frac = h.readUInt32BE(0) / 0xffffffff;
  return frac < rate;
}

export type Decision =
  | { action: 'auto_send'; reply: string; confidence: number }
  | { action: 'handoff'; reason: string; draft?: string; confidence: number };

// Intents safe to auto-answer from SOPs without any member/account data.
// password_reset qualifies ONLY for the generic "how do I reset it" ask —
// accountSpecific already short-circuits to human handoff above for a
// customer's own OTP/verification trouble, so adding it here just lets the
// self-service how-to (with its brand screenshot) through the same gate
// faq_how_to already uses, instead of always escalating a question Codary's
// own content says the customer can do independently.
export const FAQ_ALLOWLIST = new Set<string>([
  'faq_how_to',
  'promo_tnc',
  'bonus_rollover',
  'password_reset',
]);

// Per-market additions to FAQ_ALLOWLIST (config key extra_faq_intents, e.g. an
// information-only market like RRFX whose general questions classify as
// 'other'). GUARD (rule 4c): protects against a market config letting the AI
// auto-answer anything about a member's own money, account or a dispute —
// these intents can never be added. False trigger: none expected; such
// questions need BO data or a human anyway. Bypass: none (by design).
export const NEVER_EXTRA_INTENTS = new Set<string>([
  'balance_inquiry', 'transaction_inquiry', 'deposit_not_credited', 'withdrawal_delayed',
  'bonus_not_credited', 'free_spins_not_credited', 'prize_claim_general', 'spin_wheel_pending',
  'secret_code_redemption', 'promotion_claim_specific', 'kyc_verification', 'otp_not_received',
  'account_locked', 'balance_discrepancy', 'bet_not_settled', 'change_contact',
  'game_access_issue', 'account_deletion', 'complaint',
]);
export function safeExtraIntents(list: unknown): string[] {
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string' && !NEVER_EXTRA_INTENTS.has(x)) : [];
}

// The four claim intents (stages/intent.ts): the classifier sets
// accountSpecific=false for a general "how do I claim X?" and is told to answer
// with the general claim steps; a missing / not-credited / invalid reward is
// accountSpecific=true and hands off above. The allowlist held them back even
// with the approved answer in the KB (Tally 2026-12-13: "cara klaim BONUS VIP
// dimana?" → intent-not-allowlisted, chats 4200 / 4229 / 4268).
// GUARD (rule 4c): protects against auto-answering a member's own reward
// dispute (only reachable with accountSpecific=false) and against invented
// claim steps — the pipeline runs the evidence check INLINE for these intents
// and clears `grounded` when a claim is not in the retrieved KB (2026-12-13: a
// draft without KB support said "check promotion history in the BO"). False
// trigger: a "my bonus is missing" message the classifier marks
// accountSpecific=false gets the generic KB claim steps, never a credit
// decision. Bypass: none needed.
export const CLAIM_HOWTO_INTENTS = new Set<string>([
  'promotion_claim_specific', 'prize_claim_general', 'spin_wheel_pending', 'secret_code_redemption',
]);

const CONFIDENCE_THRESHOLD = 0.7;

export function decide(opts: {
  intent: string;
  accountSpecific: boolean;
  retrievalEmpty: boolean;
  reply: GeneratedReply;
  ownerTaught?: boolean;
  confidenceThreshold?: number;
  extraAllowedIntents?: string[];
}): Decision {
  const { intent, accountSpecific, retrievalEmpty, reply } = opts;
  const threshold = opts.confidenceThreshold ?? CONFIDENCE_THRESHOLD;

  if (accountSpecific) {
    return { action: 'handoff', reason: 'needs-account-data', draft: reply.reply, confidence: reply.confidence };
  }
  if (retrievalEmpty || !reply.grounded) {
    return { action: 'handoff', reason: 'low-retrieval', draft: reply.reply, confidence: reply.confidence };
  }
  const allowed = FAQ_ALLOWLIST.has(intent) || CLAIM_HOWTO_INTENTS.has(intent) || safeExtraIntents(opts.extraAllowedIntents).includes(intent);
  if (!allowed && !opts.ownerTaught) {
    return { action: 'handoff', reason: 'intent-not-allowlisted', draft: reply.reply, confidence: reply.confidence };
  }
  if (reply.confidence < threshold) {
    return { action: 'handoff', reason: 'low-confidence', draft: reply.reply, confidence: reply.confidence };
  }
  return { action: 'auto_send', reply: reply.reply, confidence: reply.confidence };
}

/** "AI tetap menjawab saat CS tidak aktif": only an intent-gate handoff of a
 *  KB-grounded, non-account reply may be reconsidered (the caller still runs
 *  the evidence check and confirms CS is unavailable). */
export function csOffAnswerEligible(d: Decision, o: { grounded: boolean; hits: number; accountSpecific: boolean }): boolean {
  return d.action === 'handoff' && d.reason === 'intent-not-allowlisted' && o.grounded && o.hits > 0 && !o.accountSpecific;
}

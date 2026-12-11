// Pre-send self-check: "does this reply actually respond to what the customer
// asked?"
//
// Every accuracy bug found on 2026-08-06 shared one shape — a confident reply
// about the WRONG thing:
//   "how do i get a gcash receipt?"        -> withdrawal steps
//   "live" (after a games menu)            -> slot recommendations
//   "i need to deposit to claim?" (Daily Free) -> first-deposit-bonus rules
// Each was patched with its own rule. This is the general net: one cheap call on
// the FAST model that reads the question and the drafted reply and blocks an
// off-topic answer, so the chat goes to a human instead of a confident mistake.
//
// Design rules:
//  • FAIL OPEN. If the check errors or times out, the reply is sent. A judge
//    outage must never mute the bot.
//  • A clarifying question ("GCash or Maya?") is a VALID response — the gates
//    depend on it, so the judge is told so explicitly.
//  • Toggleable: config `answer_check_enabled` (default on).
import { llm } from '../../llm/index.js';
import { recordLlmCall } from '../../llm/budget.js';
import { getConfig } from '../../config/store.js';
import { logger } from '../../lib/logger.js';

const SYSTEM = [
  'You check a customer-service reply before it is sent to a customer of an online casino.',
  'Given the CUSTOMER message and the DRAFT reply, decide whether the draft is an appropriate response.',
  '',
  'Answer ok=true when the draft:',
  '  - answers what was asked, even partially or with extra detail; or',
  '  - asks a necessary clarifying question (e.g. "which payment method?", "which device?"); or',
  '  - politely declines, or says it will connect the customer to a human; or',
  '  - is a greeting/acknowledgement responding to a greeting or thanks.',
  '',
  'Answer ok=false ONLY when the draft is about a DIFFERENT subject than the customer asked about',
  '- for example they asked how to get a receipt and the draft explains withdrawals,',
  'or they asked about live casino and the draft recommends slots,',
  'or they asked about one promotion and the draft describes a different one.',
  'The CUSTOMER line may include "(In context, the customer means: …)" — judge against that resolved meaning.',
  'When a "CUSTOMER (original words)" line is given, it is the exact message (often Indonesian / Tagalog) and wins over the English rendering when they differ (e.g. Indonesian "rekening" = a bank account, so "nomor rekening <company>" asks for the company\'s bank account numbers).',
  '',
  'Judge only topic match. Do NOT judge tone, length, formatting, or factual truth.',
  'When genuinely unsure, answer ok=true.',
  'Respond with a single JSON object.',
].join('\n');

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ok', 'why'],
  properties: {
    ok: { type: 'boolean', description: 'true if the draft appropriately responds to the customer' },
    why: { type: 'string', description: 'max 12 words' },
  },
} as const;

export interface AnswerVerdict { ok: boolean; why: string }

export async function answersTheQuestion(
  conversationId: number,
  market: string,
  customerMessage: string,
  draftReply: string,
  originalMessage?: string,
): Promise<AnswerVerdict> {
  const q = (customerMessage || '').trim();
  const a = (draftReply || '').trim();
  // Nothing meaningful to judge → let it through.
  if (!q || !a || a.length < 25) return { ok: true, why: 'too short to judge' };

  const enabled = await getConfig<boolean>(market, 'answer_check_enabled');
  if (enabled === false) return { ok: true, why: 'check disabled' };

  try {
    const r = await llm().classify<AnswerVerdict>({
      system: SYSTEM,
      // The customer's own words next to the English rendering: a translation
      // can lose the meaning ("nomor rekening Java" = Java's BANK account
      // numbers, read as "Java's account number" — UAT QA-CLI-024).
      user: `${originalMessage && originalMessage.trim() && originalMessage.trim() !== q ? `CUSTOMER (original words): ${originalMessage.trim().slice(0, 500)}\n` : ''}CUSTOMER: ${q.slice(0, 500)}\n\nDRAFT REPLY: ${a.slice(0, 1200)}`,
      schemaName: 'answer_check',
      schema: SCHEMA as unknown as Record<string, unknown>,
      cacheSystem: true,
    });
    // Telemetry must never break the actual verdict — same rule as
    // contextualize.ts's own recordLlmCall call.
    try {
      await recordLlmCall({ conversationId, stage: 'answer_check', model: r.model, usage: r.usage });
    } catch { /* ignore telemetry failure */ }
    return { ok: r.data?.ok !== false, why: (r.data?.why || '').slice(0, 80) };
  } catch (err) {
    // FAIL OPEN — never mute the bot because the judge is unavailable.
    logger.warn({ err: String(err) }, 'answer-check failed; sending reply anyway');
    return { ok: true, why: 'check unavailable' };
  }
}

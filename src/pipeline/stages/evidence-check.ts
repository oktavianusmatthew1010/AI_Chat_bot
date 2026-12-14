// Independent evidence-grounding check — a SECOND opinion on a drafted
// reply, separate from both:
//   - generateReply's own self-reported `grounded` flag (the same call that
//     wrote the answer grading its own homework), and
//   - answersTheQuestion (answer-check.ts), which judges topic match only
//     ("is this about the same subject the customer asked"), not whether the
//     specific facts in the draft actually appear in the retrieved evidence.
// This stage checks ONLY that: do the concrete facts/numbers/links/policy
// claims in DRAFT actually appear in CONTEXT. Keep the two checks single-
// responsibility, same convention as every other stage in this pipeline.
//
// Design rules:
//  - FAIL OPEN. If the check errors or times out, the reply is sent. A judge
//    outage must never mute the bot.
//  - Unlike answer-check.ts's own toggle, this check ALWAYS runs and its
//    verdict is always the caller's to log (pipeline.evidence_check in
//    metrics_events) — whether a grounded=false verdict is actually allowed
//    to block a send is the CALLER's decision (offTopicSoHandOff in
//    pipeline/index.ts, gated by getEvidenceCheckEnabled, default OFF), so
//    the owner can review real verdicts before this can affect a live reply.
import { llm } from '../../llm/index.js';
import { recordLlmCall } from '../../llm/budget.js';
import { logger } from '../../lib/logger.js';
import type { SopHit } from '../../retrieval/pgvector.js';

const SYSTEM = [
  'You check whether a drafted customer-service reply invents facts not present in its supporting evidence, for an online casino support chat.',
  'You are given CONTEXT (the retrieved knowledge chunks the reply is supposed to be based on) and a DRAFT reply.',
  '',
  'Answer grounded=true when every concrete claim in the draft — numbers, amounts, dates, links, promo codes, policy rules, steps — is actually present in CONTEXT (paraphrasing is fine; invented specifics are not).',
  'Answer grounded=false when the draft states a specific fact, number, link, or policy that does NOT appear anywhere in CONTEXT.',
  '',
  'Do NOT judge topic match, tone, or whether the draft actually answers the customer\'s question — only whether its factual claims are supported by CONTEXT.',
  'A yes/no verdict on whether something is allowed, permitted, supported or available (e.g. "using an EA is allowed") IS a concrete policy claim: grounded=false unless CONTEXT states it for that situation.',
  'A draft with no concrete claims at all (a greeting, an acknowledgement, a clarifying question, or a polite decline) is always grounded=true — there is nothing to hallucinate.',
  'When genuinely unsure, answer grounded=true.',
  'Respond with a single JSON object.',
].join('\n');

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['grounded', 'why'],
  properties: {
    grounded: { type: 'boolean', description: 'true if every concrete claim in the draft is supported by CONTEXT' },
    why: { type: 'string', description: 'max 12 words' },
  },
} as const;

export interface EvidenceVerdict { grounded: boolean; why: string }

export async function checkEvidenceGrounded(
  conversationId: number,
  hits: Array<Pick<SopHit, 'chunk_text'>>,
  draftReply: string,
): Promise<EvidenceVerdict> {
  const a = (draftReply || '').trim();
  // Nothing meaningful to check, or nothing it could be grounded against.
  if (!a || a.length < 25 || !hits.length) return { grounded: true, why: 'too short or no context to judge' };

  const context = hits.map((h, i) => `[${i + 1}] ${h.chunk_text}`).join('\n\n');
  try {
    const r = await llm().classify<EvidenceVerdict>({
      system: SYSTEM,
      user: `CONTEXT:\n${context.slice(0, 4000)}\n\nDRAFT REPLY:\n${a.slice(0, 1200)}`,
      schemaName: 'evidence_check',
      schema: SCHEMA as unknown as Record<string, unknown>,
      cacheSystem: false,
    });
    // Telemetry must never break the actual verdict — same rule as
    // contextualize.ts's own recordLlmCall call.
    try {
      await recordLlmCall({ conversationId, stage: 'evidence_check', model: r.model, usage: r.usage });
    } catch { /* ignore telemetry failure */ }
    return { grounded: r.data?.grounded !== false, why: (r.data?.why || '').slice(0, 80) };
  } catch (err) {
    // FAIL OPEN — never mute the bot because the judge is unavailable.
    logger.warn({ err: String(err) }, 'evidence-check failed; sending reply anyway');
    return { grounded: true, why: 'check unavailable' };
  }
}

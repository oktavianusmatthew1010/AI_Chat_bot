// Context-switch classifier — a second, independent signal on top of the
// existing RAG-query-anchoring heuristics in pipeline/index.ts (namesOwnTopic/
// referential/bareContinuation/isEscalation). Those already decide what to
// anchor the RETRIEVAL query to; this stage instead judges whether the
// customer's latest message continues the conversation topic at all, for use
// by stages that read the full history (currently: trimming what history the
// answer-generation call sees — see getContextSwitchEnabled in config/store).
//
// Deliberately does NOT judge safety — the RISK GATE (risk-gate.ts) is the
// sole authority there and always runs independently; this classifier's
// verdict must never be able to suppress or substitute for a risk escalation.
import { llm } from '../../llm/index.js';
import { recordLlmCall } from '../../llm/budget.js';
import { logger } from '../../lib/logger.js';

export interface ContextSwitchResult {
  action: 'continue' | 'switch' | 'ambiguous';
  confidence: number;
}

const SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['continue', 'switch', 'ambiguous'] },
    confidence: { type: 'number' },
  },
  required: ['action', 'confidence'],
};

const SYSTEM = [
  'You judge whether a customer\'s LATEST message continues the same topic as the RECENT CONVERSATION, for a Philippines iGaming support chat.',
  'Return \'continue\' when the latest message is a follow-up to, or a reply within, the topic already being discussed — a pronoun/back-reference, a short reply like "yes"/"how much"/"what else", or another question about the same subject.',
  'Return \'switch\' when the latest message raises a clearly different, self-contained topic with no real connection to what was just being discussed — a new product/feature/account question, a greeting after a long unrelated exchange, or an explicit new request.',
  'Return \'ambiguous\' ONLY when the message could plausibly refer to more than one earlier topic and you genuinely cannot tell which.',
  'When unsure between continue and switch, prefer continue — losing real context is worse than keeping one extra irrelevant turn.',
  'Judge ONLY topic continuity. Do NOT judge safety, urgency, or sentiment — those are handled elsewhere.',
  'Respond with a single JSON object.',
].join('\n');

export async function classifyContextSwitch(
  conversationId: number,
  englishText: string,
  historyText?: string,
): Promise<ContextSwitchResult> {
  // No history yet (first message of the chat) → trivially a continuation of
  // nothing, so there is nothing to switch away from.
  if (!historyText || !historyText.trim()) {
    return { action: 'continue', confidence: 1 };
  }
  try {
    const r = await llm().classify<ContextSwitchResult>({
      system: SYSTEM,
      user: `RECENT CONVERSATION:\n${historyText}\n\nLATEST MESSAGE:\n${englishText}`,
      schemaName: 'context_switch',
      schema: SCHEMA,
      cacheSystem: true,
    });
    // Telemetry must never break the actual verdict — same rule as
    // contextualize.ts's own recordLlmCall call.
    try {
      await recordLlmCall({ conversationId, stage: 'context_switch', model: r.model, usage: r.usage });
    } catch { /* ignore telemetry failure */ }
    const action = r.data?.action;
    return {
      action: action === 'switch' || action === 'ambiguous' ? action : 'continue',
      confidence: typeof r.data?.confidence === 'number' ? r.data.confidence : 0.5,
    };
  } catch (err) {
    // FAIL OPEN to 'continue' — an outage here must never change behavior on
    // its own; this stage only trims history when explicitly enabled (see
    // getContextSwitchEnabled), and the safe default is to keep full context.
    logger.warn({ err: String(err) }, 'context-switch classify failed; defaulting to continue');
    return { action: 'continue', confidence: 0 };
  }
}

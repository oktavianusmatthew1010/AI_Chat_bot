import { llm } from '../../llm/index.js';
import { recordLlmCall } from '../../llm/budget.js';

// Concise handoff summary so the human agent picks up an escalation instantly,
// instead of reading the whole transcript. Best-effort: callers must tolerate
// failure and fall back to the raw AI draft.
export interface HandoffSummary {
  summary: string;
  suggestedNextStep: string;
  priority: 'low' | 'medium' | 'high';
}

const SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    suggestedNextStep: { type: 'string' },
    priority: { type: 'string', enum: ['low', 'medium', 'high'] },
  },
  required: ['summary', 'suggestedNextStep', 'priority'],
};

const SYSTEM =
  'You summarize a customer-support chat for a human agent who is taking over. ' +
  'Be concise and factual. The transcript may span multiple topics from earlier in the ' +
  "conversation that have nothing to do with why this handoff is happening now — focus ONLY on " +
  "the customer's CURRENT concern, i.e. the one described in HANDOFF REASON below. If an earlier " +
  'topic was already resolved or is unrelated to the current concern, leave it out entirely — do ' +
  'not mention it, even briefly, in the summary or suggestedNextStep. ' +
  'summary = 1-2 sentences: who the customer is, what they need RIGHT NOW, and what the AI ' +
  'already tried for THIS concern only. suggestedNextStep = the single most useful next action for the agent. ' +
  'priority = high if money/account-access/angry-VIP is involved, medium for normal account issues, low for general questions. ' +
  'Do NOT invent facts not present in the conversation.';

export async function summarizeForHandoff(
  conversationId: number,
  history: string,
  context: { reason: string; identityStatus?: string | null; memberTier?: string | null },
): Promise<HandoffSummary> {
  const user =
    `HANDOFF REASON: ${context.reason}\n` +
    `IDENTITY STATUS: ${context.identityStatus ?? 'unknown'}\n` +
    `MEMBER TIER: ${context.memberTier ?? 'unknown'}\n\n` +
    `CONVERSATION:\n${history}`;
  const r = await llm().classify<HandoffSummary>({
    system: SYSTEM,
    user,
    schemaName: 'handoff_summary',
    schema: SCHEMA,
    cacheSystem: true,
  });
  await recordLlmCall({ conversationId, stage: 'summary', model: r.model, usage: r.usage });
  const p = r.data.priority;
  return {
    summary: String(r.data.summary ?? '').slice(0, 1000),
    suggestedNextStep: String(r.data.suggestedNextStep ?? '').slice(0, 500),
    priority: p === 'low' || p === 'high' ? p : 'medium',
  };
}

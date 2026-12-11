// Conversation recall: answer "what's my name?" / "how much did I say I
// deposited?" / "which username did I give you?" from what the customer
// THEMSELVES typed earlier in this chat — never from account records.
//
// Why a dedicated stage: the intent classifier read these as account-data
// lookups (kyc_verification / transaction_inquiry) and asked for verification,
// and retrieval matched them to how-to templates (QA 2026-09-28: "what's my
// name?" after "Hi, I'm Budi" got a username+phone request; "how much did I
// say I deposited?" got the Maya deposit steps).
//
// Safety: this only ever restates the customer's own words back to them in the
// same chat — it discloses nothing from the BO. The model sees ONLY customer
// lines (not our own replies), so it can't "recall" something the bot said or
// invented. When the fact was never stated, found=false and the caller falls
// through to the normal pipeline (e.g. the account flow for a real
// registered-detail lookup). FAIL CLOSED to found=false on any error.
import { llm } from '../../llm/index.js';
import { recordLlmCall } from '../../llm/budget.js';
import { logger } from '../../lib/logger.js';

export interface RecallResult { found: boolean; answer: string }

const SCHEMA = {
  type: 'object',
  properties: {
    found: { type: 'boolean' },
    answer: { type: 'string' },
  },
  required: ['found', 'answer'],
};

const SYSTEM = [
  'A customer in a support chat is asking you to recall something THEY said earlier in this same chat.',
  'You are given ONLY the customer\'s own earlier messages, oldest first, and their current question.',
  'If the customer\'s earlier messages contain the answer, set found=true and write a short, friendly answer in English',
  'that restates exactly what they said, framed as what they told you in this chat ("You mentioned your name is Budi",',
  '"You said you deposited 750 pesos through Maya at around 3pm").',
  'If they corrected a detail later (e.g. a username typo), use the corrected, most recent value and say so briefly.',
  'Never add facts they did not type. Never claim anything was verified or checked against their account.',
  'If the answer is not in their earlier messages, set found=false and answer="".',
  'Respond with a single JSON object.',
].join('\n');

export async function recallFromConversation(
  conversationId: number,
  customerLines: string[],
  question: string,
): Promise<RecallResult> {
  const lines = customerLines.map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { found: false, answer: '' };
  try {
    const r = await llm().classify<RecallResult>({
      system: SYSTEM,
      user: `CUSTOMER'S EARLIER MESSAGES:\n${lines.map((l, i) => `${i + 1}. ${l.slice(0, 400)}`).join('\n')}\n\nCURRENT QUESTION:\n${question}`,
      schemaName: 'conversation_recall',
      schema: SCHEMA,
      cacheSystem: true,
    });
    try {
      await recordLlmCall({ conversationId, stage: 'recall', model: r.model, usage: r.usage });
    } catch { /* telemetry must never break the verdict */ }
    const answer = (r.data?.answer || '').trim();
    return { found: !!r.data?.found && answer.length > 0, answer };
  } catch (err) {
    logger.warn({ err: String(err) }, 'conversation recall failed; falling through');
    return { found: false, answer: '' };
  }
}

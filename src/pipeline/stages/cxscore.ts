import { llm } from '../../llm/index.js';
import { recordLlmCall } from '../../llm/budget.js';

// AI-judged quality of an auto-sent reply (Intercom "CX Score" equivalent).
// Run fire-and-forget AFTER the reply is sent so it never adds to response time.
export interface CxScore {
  score: number; // 1 (poor) .. 5 (excellent)
  reason: string;
}

const SCHEMA = {
  type: 'object',
  properties: {
    score: { type: 'number' },
    reason: { type: 'string' },
  },
  required: ['score', 'reason'],
};

const SYSTEM =
  'You are a QA reviewer scoring an AI customer-support reply. Given the customer message ' +
  'and the AI reply, rate the reply 1-5 on correctness, helpfulness, and tone: ' +
  '5 = fully resolves the question, accurate, warm; 3 = partially helpful; ' +
  '1 = wrong, unhelpful, or evasive. Give a one-line reason. Score only the AI reply quality.';

export async function scoreCx(conversationId: number, customerMessage: string, reply: string): Promise<CxScore> {
  const r = await llm().classify<CxScore>({
    system: SYSTEM,
    user: `CUSTOMER:\n${customerMessage}\n\nAI REPLY:\n${reply}`,
    schemaName: 'cxscore',
    schema: SCHEMA,
    cacheSystem: true,
  });
  await recordLlmCall({ conversationId, stage: 'cxscore', model: r.model, usage: r.usage });
  const score = Math.max(1, Math.min(5, Math.round(Number(r.data.score ?? 3))));
  return { score, reason: String(r.data.reason ?? '').slice(0, 300) };
}

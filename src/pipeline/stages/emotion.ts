import { llm } from '../../llm/index.js';
import { recordLlmCall } from '../../llm/budget.js';

// Emotional/abuse tone signal — distinct from the RISK GATE (which is safety).
// Drives the tier-based de-escalation TONE, never escalation itself.
// Also emits a sentiment label/score (one classifier call powers both the
// de-escalation tone AND the sentiment-trend + passive-CSAT analytics).
//
// 5-category taxonomy (2026-08): "negative" was split into frustrated/angry/
// critical for finer-grained analytics. Historical rows written before this
// change still carry the legacy 'negative' label — readers (reports.ts) fold
// that into the 'frustrated' bucket rather than treating it as a 6th value.
export type Sentiment = 'positive' | 'neutral' | 'frustrated' | 'angry' | 'critical';
const SENTIMENTS: readonly Sentiment[] = ['positive', 'neutral', 'frustrated', 'angry', 'critical'];

export interface EmotionResult {
  emotional: boolean;
  abusive: boolean;
  severity: number; // 0..1
  sentiment: Sentiment;
  sentimentScore: number; // -1 (very negative) .. +1 (very positive)
}

const SCHEMA = {
  type: 'object',
  properties: {
    emotional: { type: 'boolean' },
    abusive: { type: 'boolean' },
    severity: { type: 'number' },
    sentiment: { type: 'string', enum: SENTIMENTS as unknown as string[] },
    sentiment_score: { type: 'number' },
  },
  required: ['emotional', 'abusive', 'severity', 'sentiment', 'sentiment_score'],
};

const SYSTEM =
  'Assess a customer support message. ' +
  'emotional=true if the customer is frustrated, upset, angry, distressed, dissatisfied, or disappointed (including mild, polite disappointment such as "I expected better" or "medyo nakakadismaya"). ' +
  'abusive=true if they use insults, profanity, or hostility toward staff. ' +
  'severity is 0 (calm) to 1 (extremely heated). ' +
  'sentiment is the overall feeling, exactly one of: ' +
  '"positive" (happy/satisfied/thankful); ' +
  '"neutral" (informational/asking, no notable emotion); ' +
  '"frustrated" (mildly-to-moderately unhappy — annoyed, impatient, dissatisfied, disappointed, repeating themselves — negative but not hostile); ' +
  '"angry" (hostile — insults, blaming, aggressive tone toward staff); ' +
  '"critical" (extreme distress or intensity — explicit threats to leave/report/chargeback, "worst ever", customer at a breaking point; reserve for severity around 0.85+). ' +
  'sentiment_score is -1 (very negative) to +1 (very positive). ' +
  'This is for tone calibration and analytics only, not safety — it never triggers escalation by itself; the separate RISK GATE owns safety escalation.';

function clampScore(n: unknown): number {
  return Math.max(-1, Math.min(1, Number(n ?? 0)));
}

export async function detectEmotion(conversationId: number, englishText: string): Promise<EmotionResult> {
  const r = await llm().classify<{ emotional: boolean; abusive: boolean; severity: number; sentiment: Sentiment; sentiment_score: number }>({
    system: SYSTEM,
    user: englishText,
    schemaName: 'emotion',
    schema: SCHEMA,
    cacheSystem: true,
  });
  await recordLlmCall({ conversationId, stage: 'emotion', model: r.model, usage: r.usage });
  const sentiment: Sentiment = SENTIMENTS.includes(r.data.sentiment) ? r.data.sentiment : 'neutral';
  return {
    emotional: !!r.data.emotional,
    abusive: !!r.data.abusive,
    severity: Math.max(0, Math.min(1, Number(r.data.severity ?? 0))),
    sentiment,
    sentimentScore: clampScore(r.data.sentiment_score),
  };
}

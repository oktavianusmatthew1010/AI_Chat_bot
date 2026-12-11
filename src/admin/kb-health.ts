// Knowledge Base Health: coverage/answered/no-answer/low-confidence stats
// plus a "top missing knowledge" ranking, for the admin dashboard.
import { db } from '../db/pool.js';
import { findKnowledgeGaps } from './gaps.js';

// Friendly labels for the fixed intent taxonomy (src/pipeline/stages/intent.ts).
// Falls back to the cluster's representative question when intent is unknown.
export const INTENT_LABELS: Record<string, string> = {
  balance_inquiry: 'Balance inquiries',
  deposit_not_credited: 'Deposit not credited',
  withdrawal_delayed: 'Withdrawal delays',
  bonus_not_credited: 'Bonus not credited',
  free_spins_not_credited: 'Free spins not credited',
  prize_claim_general: 'General prize claim inquiry',
  spin_wheel_pending: 'Spin Wheel reward pending',
  secret_code_redemption: 'Secret Code redemption',
  promotion_claim_specific: 'Specific promotion claim',
  password_reset: 'Password reset',
  kyc_verification: 'KYC verification',
  otp_not_received: 'OTP not received',
  account_locked: 'Account locked',
  balance_discrepancy: 'Balance discrepancy',
  promo_tnc: 'Promo terms & conditions',
  bet_not_settled: 'Bets not settled',
  change_contact: 'Change contact details',
  faq_how_to: 'General how-to questions',
  bonus_rollover: 'Bonus rollover rules',
};

export interface KnowledgeHealth {
  coveragePct: number;
  questionsAnswered: number;
  noAnswerQuestions: number;
  lowConfidenceAnswers: number;
  topMissing: Array<{ label: string; count: number }>;
}

export async function getKnowledgeHealth(market: string, days = 30): Promise<KnowledgeHealth> {
  const conn = await db();
  const mid = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0]?.id;
  if (mid == null) {
    return { coveragePct: 0, questionsAnswered: 0, noAnswerQuestions: 0, lowConfidenceAnswers: 0, topMissing: [] };
  }

  const { rows } = await conn.query<{ answered: number; no_answer: number; low_confidence: number }>(
    `SELECT
       count(*) FILTER (WHERE kind = 'pipeline.auto_sent')::int AS answered,
       count(*) FILTER (WHERE kind = 'pipeline.handed_off' AND value->>'reason' = 'low-retrieval')::int AS no_answer,
       count(*) FILTER (WHERE kind = 'pipeline.handed_off' AND value->>'reason' = 'low-confidence')::int AS low_confidence
     FROM metrics_events
     WHERE market_id = $1 AND created_at >= NOW() - ($2::int * INTERVAL '1 day')`,
    [mid, days],
  );
  const { answered = 0, no_answer: noAnswer = 0, low_confidence: lowConfidence = 0 } = rows[0] ?? {};
  const total = answered + noAnswer + lowConfidence;
  const coveragePct = total > 0 ? Math.round((answered / total) * 1000) / 10 : 0;

  const gaps = await findKnowledgeGaps(market, days);
  const topMissing = gaps
    .slice(0, 5)
    .map((g) => ({ label: (g.intent && INTENT_LABELS[g.intent]) || g.question.slice(0, 60), count: g.count }));

  return { coveragePct, questionsAnswered: answered, noAnswerQuestions: noAnswer, lowConfidenceAnswers: lowConfidence, topMissing };
}

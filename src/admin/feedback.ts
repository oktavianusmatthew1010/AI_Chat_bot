// Customer Feedback admin menu: read-only list + summary over the rich
// post-chat survey responses (feedback_responses, migration 039). Structured
// answers from our own widget only — see src/pipeline/simulate.ts's
// surveyCard field and src/server.ts's POST /chatbot/survey.
import { db } from '../db/pool.js';

export interface FeedbackRow {
  id: number;
  conversationId: number;
  company: string | null;
  overallRating: string;
  resolved: boolean | null;
  featureEnjoyed: string | null;
  positiveReason: string | null;
  submittedAt: string;
  /** JavaFX QA ADM-024: 'cs' when a human CS replied in the chat (or it was
   *  assigned to one), else 'bot' — the AI handled it alone. */
  handledBy: 'cs' | 'bot';
  /** The CS the customer saw last (author of the last agent reply, else the assigned agent). */
  agentName: string | null;
}

export interface FeedbackSummary {
  count: number;
  ratings: Record<string, number>;
  avgRating: number | null; // excellent=5, good=4, average=3
  resolvedPct: number | null;
  topFeature: string | null;
  topPositiveReason: string | null;
}

const RATING_SCORE: Record<string, number> = { excellent: 5, good: 4, average: 3 };
const FEEDBACK_LIST_CAP = 200;

export interface FeedbackDates { from: string; to: string }

export function feedbackDates(from?: string, to?: string): FeedbackDates | null {
  const valid = (value?: string): value is string => {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  return valid(from) && valid(to) && from <= to ? { from, to } : null;
}

function feedbackPeriod(marketId: number, days: number, dates?: FeedbackDates) {
  const clauses = ['f.market_id = $1'];
  const params: unknown[] = [marketId];
  if (dates) {
    clauses.push("f.submitted_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Jakarta')",
      "f.submitted_at < (($3::date + 1)::timestamp AT TIME ZONE 'Asia/Jakarta')");
    params.push(dates.from, dates.to);
  } else {
    clauses.push("f.submitted_at >= NOW() - ($2 || ' days')::interval");
    params.push(String(days));
  }
  return { clauses, params };
}

export async function listFeedback(
  market: string,
  opts: { days?: number; dates?: FeedbackDates; company?: string; rating?: string; resolved?: boolean; limit?: number; excludeAgentId?: number } = {},
): Promise<FeedbackRow[]> {
  const days = Math.min(Math.max(opts.days ?? 30, 1), 365);
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), FEEDBACK_LIST_CAP);
  const conn = await db();
  const mid = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0]?.id;
  if (mid == null) return [];
  const { clauses, params } = feedbackPeriod(mid, days, opts.dates);
  if (opts.company) { params.push(opts.company); clauses.push(`f.company = $${params.length}`); }
  if (opts.rating) { params.push(opts.rating); clauses.push(`f.overall_rating = $${params.length}`); }
  if (opts.resolved != null) { params.push(opts.resolved); clauses.push(`f.resolved = $${params.length}`); }
  // Excludes feedback for chats the viewing agent personally handled — an
  // agent grading their own work isn't useful and reads as self-review.
  if (opts.excludeAgentId != null) { params.push(opts.excludeAgentId); clauses.push(`c.assigned_agent_id IS DISTINCT FROM $${params.length}`); }
  params.push(limit);
  const { rows } = await conn.query<{
    id: number; conversation_id: number; company: string | null; overall_rating: string;
    resolved: boolean | null; feature_enjoyed: string | null; positive_reason: string | null; submitted_at: string;
    agent_name: string | null; human: boolean;
  }>(
    `SELECT f.id, f.conversation_id, f.company, f.overall_rating, f.resolved,
            COALESCE(f.feature_label, f.feature_enjoyed) AS feature_enjoyed, COALESCE(f.positive_label, f.positive_reason) AS positive_reason,
            to_char(f.submitted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS submitted_at,
            COALESCE(lm.author_name, ta.name) AS agent_name,
            (lm.author_name IS NOT NULL OR lm.any_agent OR c.assigned_agent_id IS NOT NULL) AS human
       FROM feedback_responses f
       JOIN conversations c ON c.id = f.conversation_id
       LEFT JOIN team_agents ta ON ta.id = c.assigned_agent_id
       LEFT JOIN LATERAL (
         SELECT (array_agg(m.author_name ORDER BY m.created_at DESC) FILTER (WHERE m.author_name IS NOT NULL))[1] AS author_name,
                count(*) > 0 AS any_agent
           FROM messages m WHERE m.conversation_id = c.id AND m.role = 'agent'
       ) lm ON TRUE
      WHERE ${clauses.join(' AND ')}
      ORDER BY f.submitted_at DESC
      LIMIT $${params.length}`,
    params,
  );
  return rows.map((r) => ({
    id: r.id,
    conversationId: r.conversation_id,
    company: r.company,
    overallRating: r.overall_rating,
    resolved: r.resolved,
    featureEnjoyed: r.feature_enjoyed,
    positiveReason: r.positive_reason,
    submittedAt: r.submitted_at,
    handledBy: r.human ? 'cs' as const : 'bot' as const,
    agentName: r.human ? r.agent_name : null,
  }));
}

export async function feedbackSummary(market: string, days = 30, excludeAgentId?: number, dates?: FeedbackDates): Promise<Record<'all' | 'cs' | 'bot', FeedbackSummary>> {
  const clampedDays = Math.min(Math.max(days, 1), 365);
  const conn = await db();
  const mid = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market.toUpperCase()])).rows[0]?.id;
  if (mid == null) return { all: summarize([]), cs: summarize([]), bot: summarize([]) };
  const { clauses, params } = feedbackPeriod(mid, clampedDays, dates);
  if (excludeAgentId != null) { params.push(excludeAgentId); clauses.push(`c.assigned_agent_id IS DISTINCT FROM $${params.length}`); }
  const { rows } = await conn.query<SummaryRow & { human: boolean }>(
    `SELECT f.overall_rating, f.resolved, COALESCE(f.feature_label, f.feature_enjoyed) AS feature_enjoyed, COALESCE(f.positive_label, f.positive_reason) AS positive_reason,
            (c.assigned_agent_id IS NOT NULL OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role = 'agent')) AS human
       FROM feedback_responses f
       JOIN conversations c ON c.id = f.conversation_id
      WHERE ${clauses.join(' AND ')}`,
    params,
  );
  return { all: summarize(rows), cs: summarize(rows.filter((r) => r.human)), bot: summarize(rows.filter((r) => !r.human)) };
}

interface SummaryRow {
  overall_rating: string;
  resolved: boolean | null;
  feature_enjoyed: string | null;
  positive_reason: string | null;
}

function summarize(rows: SummaryRow[]): FeedbackSummary {
  const ratings: Record<string, number> = Object.create(null);
  for (const row of rows) ratings[row.overall_rating] = (ratings[row.overall_rating] ?? 0) + 1;
  const scores = rows.map((r) => RATING_SCORE[r.overall_rating] ?? null).filter((n): n is number => n != null);
  const resolvedRows = rows.filter((r) => r.resolved != null);
  const tally = (values: Array<string | null>): string | null => {
    const counts = new Map<string, number>();
    for (const v of values) { if (!v) continue; counts.set(v, (counts.get(v) ?? 0) + 1); }
    let top: string | null = null, topCount = 0;
    for (const [v, c] of counts) { if (c > topCount) { top = v; topCount = c; } }
    return top;
  };
  return {
    count: rows.length,
    ratings,
    avgRating: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null,
    resolvedPct: resolvedRows.length ? (resolvedRows.filter((r) => r.resolved).length / resolvedRows.length) * 100 : null,
    topFeature: tally(rows.map((r) => r.feature_enjoyed)),
    topPositiveReason: tally(rows.map((r) => r.positive_reason)),
  };
}

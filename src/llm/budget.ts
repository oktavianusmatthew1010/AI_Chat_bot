// Per-market daily LLM budget guard (CLAUDE.md rule 4c).
//
// PROTECTS AGAINST: an ad campaign + a runaway loop quietly spending thousands
//   of dollars on LLM calls in a few hours.
// FALSE POSITIVE: a legitimately high-traffic day trips the cap and degrades
//   real customers to human handoff. That is the intended safe failure mode —
//   raise LLM_DAILY_BUDGET_USD_<MARKET> if the cap is wrong for the market.
// BYPASS: there is intentionally no per-request bypass. The only lever is the
//   per-market env budget. Degrading to a human is always safe.
import { db } from '../db/pool.js';
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import type { LlmUsage } from './types.js';

const BUDGET_BY_MARKET: Record<string, () => number> = {
  PH: () => env().LLM_DAILY_BUDGET_USD_PH,
};

// The "daily" window must reset at LOCAL midnight for the market, not at the DB
// session tz (UTC on a default droplet), which would reset the PH cap at 08:00
// PH time. Map each market to an IANA tz; unknown → UTC. (Fixed allowlist, so it
// is safe to interpolate the literal into `AT TIME ZONE`.)
export const MARKET_TZ: Record<string, string> = {
  PH: 'Asia/Manila',
  TH: 'Asia/Bangkok', THB: 'Asia/Bangkok',
  MY: 'Asia/Kuala_Lumpur', MYR: 'Asia/Kuala_Lumpur',
  BD: 'Asia/Dhaka', BDT: 'Asia/Dhaka',
};

export class BudgetExceededError extends Error {
  constructor(public market: string, public spentUsd: number, public capUsd: number) {
    super(`LLM daily budget exceeded for ${market}: $${spentUsd.toFixed(2)} >= $${capUsd.toFixed(2)}`);
    this.name = 'BudgetExceededError';
  }
}

export async function assertWithinBudget(market: string): Promise<void> {
  const cap = BUDGET_BY_MARKET[market]?.();
  if (cap == null) return; // unknown market: no cap configured
  const conn = await db();
  const tz = MARKET_TZ[market] ?? 'UTC';
  // Local-midnight day boundary for this market's timezone. Two guards keep
  // non-billing rows out of a real customer's budget: (1) join to the market
  // via conversation, so one market's traffic can never trip another's cap —
  // llm_calls has no market column of its own; (2) conversation_id IS NOT NULL,
  // since recordLlmCall() always attaches a real call to a real conversation —
  // only a manual/seed insert (e.g. a test fixture) ever leaves it NULL. A
  // leaked test row with conversation_id=NULL previously inflated a market's
  // daily spend to ~$20k and handed off every real chat until found by hand.
  const { rows } = await conn.query<{ spent: number }>(
    `SELECT COALESCE(SUM(lc.cost_usd), 0)::float AS spent
       FROM llm_calls lc
       JOIN conversations c ON c.id = lc.conversation_id
       JOIN markets m ON m.id = c.market_id
      WHERE m.code = $2
        AND lc.created_at >= date_trunc('day', NOW() AT TIME ZONE $1) AT TIME ZONE $1`,
    [tz, market],
  );
  const spent = rows[0]?.spent ?? 0;
  if (spent >= cap) {
    logger.warn({ market, spent, cap }, 'LLM budget exceeded; degrading to handoff');
    throw new BudgetExceededError(market, spent, cap);
  }
}

export async function recordLlmCall(opts: {
  conversationId: number;
  stage: string;
  model: string;
  usage: LlmUsage;
}): Promise<void> {
  const conn = await db();
  await conn.query(
    `INSERT INTO llm_calls (conversation_id, stage, model, input_tokens, output_tokens, cost_usd)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      opts.conversationId,
      opts.stage,
      opts.model,
      opts.usage.inputTokens,
      opts.usage.outputTokens,
      opts.usage.costUsd,
    ],
  );
}

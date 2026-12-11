// Member value tier from BO stats. INTERNAL only — never surfaced to the
// customer. Thresholds default here and become editable via the config store
// in Phase 4c.
import type { Member } from '../adapters/bo/types.js';

export type Tier = 'vip' | 'high' | 'mid' | 'new' | 'low' | 'default';

export interface TierThresholds {
  vipNetFunding: number;
  highNetFunding: number;
  midDepositCount: number;
}

export const DEFAULT_THRESHOLDS: TierThresholds = {
  vipNetFunding: 100_000,
  highNetFunding: 20_000,
  midDepositCount: 3,
};

// Unverified customers (no member/stats) get 'default'.
export function computeTier(member: Member | undefined, t: TierThresholds = DEFAULT_THRESHOLDS): Tier {
  if (!member || !member.stats) return 'default';
  const net = member.stats.totalNetFunding ?? 0;
  const deposits = member.stats.totalDepositCount ?? 0;
  if (net >= t.vipNetFunding) return 'vip';
  if (net >= t.highNetFunding) return 'high';
  if (deposits >= t.midDepositCount) return 'mid';
  if (deposits === 0) return 'new';
  return 'low';
}

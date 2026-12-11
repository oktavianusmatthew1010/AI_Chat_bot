// Pure handoff-routing decision (kept separate so it's unit-testable).
// VIP/high-tier verified escalations go to a configured senior group; risk
// handoffs keep their category group untouched.
export function chooseHandoffGroup(opts: {
  isRisk: boolean;
  tier: string | null;
  vipGroupId: number | null;
  defaultGroup: number;
}): { group: number; priority: 'vip' | 'standard' } {
  if (!opts.isRisk && opts.vipGroupId && (opts.tier === 'vip' || opts.tier === 'high')) {
    return { group: opts.vipGroupId, priority: 'vip' };
  }
  return { group: opts.defaultGroup, priority: 'standard' };
}

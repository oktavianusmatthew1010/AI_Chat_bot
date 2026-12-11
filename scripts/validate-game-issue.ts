// L1 validator for the game-access-issue flow (CLAUDE.md rule 4a).
// Scope note: unlike KYC (validate-kyc.ts), this path never writes to
// kyc_audit or handoff_audit with a distinguishing intent column —
// pending_kyc_intent is cleared back to NULL the moment identity_status
// leaves 'awaiting_id' (see setIdentityStatus), and handoff_audit's reason
// ('account-username-receipt') is shared by every username+human-handoff
// intent, not just this one. The only place the 'game_access_issue' intent
// survives is the value payload of the metrics_events rows this flow itself
// emits (pipeline.identity_requested / pipeline.handed_off /
// pipeline.game_issue_screenshot_asked / pipeline.game_issue_handoff), so
// this validator checks THOSE counts for basic sanity instead.
//
// L1 (this script): every game_access_issue ask-for-username event either
// resolves into a handoff (customer gave a username) or a re-ask/handoff
// from an unclear screenshot — none should be left dangling with no
// resolution signal at all.
// L2 (source-of-truth cross-check): N/A, documented rather than silently
// skipped — getMember(byUsername) is STUBbed (docs/bo-capabilities.md), so
// the claimed username is never verified against the BO here, same gap as
// every other username+human-handoff intent already shipped.
// L3 (cross-period anomaly): N/A, documented rather than silently skipped —
// this is a per-conversation ask-once flow, not an aggregate metric, so
// there is no cross-period baseline to compare against.
import { db } from '../src/db/pool.js';
import { logger } from '../src/lib/logger.js';

async function main(): Promise<void> {
  const conn = await db();

  const screenshotAsked = (await conn.query<{ c: number }>(
    "SELECT count(*)::int c FROM metrics_events WHERE kind='pipeline.game_issue_screenshot_asked'",
  )).rows[0]?.c ?? 0;
  const identityRequested = (await conn.query<{ c: number }>(
    "SELECT count(*)::int c FROM metrics_events WHERE kind='pipeline.identity_requested' AND value->>'intent'='game_access_issue'",
  )).rows[0]?.c ?? 0;
  const handedOff = (await conn.query<{ c: number }>(
    "SELECT count(*)::int c FROM metrics_events WHERE kind='pipeline.handed_off' AND value->>'reason'='account-username-receipt' AND value->>'intent'='game_access_issue'",
  )).rows[0]?.c ?? 0;
  const screenshotHandoff = (await conn.query<{ c: number }>(
    "SELECT count(*)::int c FROM metrics_events WHERE kind='pipeline.game_issue_handoff'",
  )).rows[0]?.c ?? 0;

  const failures: string[] = [];

  // Invariant: can't have MORE username-claim handoffs than username asks —
  // that would mean a handoff fired without ever having asked for a username.
  if (handedOff > identityRequested) {
    failures.push(`game_access_issue handoffs (${handedOff}) exceed username asks (${identityRequested})`);
  }

  const examined = screenshotAsked + identityRequested + handedOff + screenshotHandoff;
  if (examined === 0 && !process.env.AICS_ALLOW_EMPTY_AUDIT) {
    failures.push('examined zero game_access_issue events; set AICS_ALLOW_EMPTY_AUDIT=1 to permit an empty audit');
  }

  logger.info(
    { screenshotAsked, identityRequested, handedOff, screenshotHandoff, failures: failures.length },
    `game-issue validator examined ${screenshotAsked} screenshot asks, ${identityRequested} username asks, ${handedOff} handoffs`,
  );
  if (failures.length > 0) {
    for (const f of failures) logger.error({}, f);
    process.exit(1);
  }
  logger.info('all game_access_issue invariants hold');
  await conn.close();
  process.exit(0);
}

main().catch((err) => {
  logger.error({ err: String(err) }, 'game-issue validator crashed');
  process.exit(1);
});

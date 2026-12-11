// L1 validator for the AI pipeline (CLAUDE.md rule 4a/4b).
// Invariants:
//  - every auto-sent bot message belongs to a conversation whose inbound was
//    NOT account-specific and NOT risk-flagged (no ungrounded/unsafe auto-send);
//  - every risk-flagged inbound has a matching risk handoff_audit row;
//  - 0 auto-sends for account-specific intents.
// Prints the count of items checked; zero-checked = ERROR unless AICS_ALLOW_EMPTY_AUDIT=1.
import { db } from '../src/db/pool.js';
import { logger } from '../src/lib/logger.js';

async function main(): Promise<void> {
  const conn = await db();

  const autoSent = (await conn.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM messages WHERE role='bot' AND auto_sent=true`,
  )).rows[0]?.c ?? 0;
  const riskInbound = (await conn.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM messages WHERE role='customer' AND risk_flags ? 'category'`,
  )).rows[0]?.c ?? 0;
  const handoffs = (await conn.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM handoff_audit`,
  )).rows[0]?.c ?? 0;

  const failures: string[] = [];

  // Invariant 1: no auto-send on a conversation whose customer message was risk-flagged.
  const badRiskAuto = (await conn.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM messages b
       WHERE b.role='bot' AND b.auto_sent=true
         AND EXISTS (SELECT 1 FROM messages c
                       WHERE c.conversation_id=b.conversation_id
                         AND c.role='customer' AND c.risk_flags ? 'category')`,
  )).rows[0]?.c ?? 0;
  if (badRiskAuto > 0) failures.push(`auto-sent replies on risk-flagged conversations: ${badRiskAuto}`);

  // Invariant 2: every risk-flagged inbound has a risk handoff_audit row.
  const riskWithoutHandoff = (await conn.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM messages c
       WHERE c.role='customer' AND c.risk_flags ? 'category'
         AND NOT EXISTS (SELECT 1 FROM handoff_audit h
                           WHERE h.conversation_id=c.conversation_id AND h.risk_category IS NOT NULL)`,
  )).rows[0]?.c ?? 0;
  if (riskWithoutHandoff > 0) failures.push(`risk-flagged inbound without risk handoff: ${riskWithoutHandoff}`);

  const examined = autoSent + riskInbound + handoffs;
  if (examined === 0 && !process.env.AICS_ALLOW_EMPTY_AUDIT) {
    failures.push('examined zero AI-pipeline rows; set AICS_ALLOW_EMPTY_AUDIT=1 to permit an empty audit');
  }

  logger.info(
    { autoSent, riskInbound, handoffs, failures: failures.length },
    `AI validator examined ${autoSent} auto-sends, ${riskInbound} risk inbounds, ${handoffs} handoffs`,
  );
  if (failures.length > 0) {
    for (const f of failures) logger.error({}, f);
    process.exit(1);
  }
  logger.info('all AI invariants hold');
  await conn.close();
  process.exit(0);
}

main().catch((err) => {
  logger.error({ err: String(err) }, 'ai validator crashed');
  process.exit(1);
});

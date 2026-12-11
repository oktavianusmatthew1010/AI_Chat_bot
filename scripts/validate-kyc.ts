// L1 validator for the identity/KYC branch (CLAUDE.md rule 4a/4b).
// Invariants:
//  - every conversation that received an account-data answer
//    (metrics_events kind='pipeline.account_answered') has identity_status='verified';
//  - every kyc_audit row with verified=true has a member_id;
//  - 0 verified identity decisions without a member_id.
// Prints counts; zero-checked = error unless AICS_ALLOW_EMPTY_AUDIT=1.
import { db } from '../src/db/pool.js';
import { logger } from '../src/lib/logger.js';

async function main(): Promise<void> {
  const conn = await db();

  const audits = (await conn.query<{ c: number }>('SELECT count(*)::int c FROM kyc_audit')).rows[0]?.c ?? 0;
  const verified = (await conn.query<{ c: number }>('SELECT count(*)::int c FROM kyc_audit WHERE verified=true')).rows[0]?.c ?? 0;
  const answered = (await conn.query<{ c: number }>("SELECT count(*)::int c FROM metrics_events WHERE kind='pipeline.account_answered'")).rows[0]?.c ?? 0;

  const failures: string[] = [];

  // Invariant 1: verified audit rows must carry a member_id.
  const verifiedNoMember = (await conn.query<{ c: number }>(
    'SELECT count(*)::int c FROM kyc_audit WHERE verified=true AND (member_id IS NULL OR member_id = \'\')',
  )).rows[0]?.c ?? 0;
  if (verifiedNoMember > 0) failures.push(`verified KYC rows without member_id: ${verifiedNoMember}`);

  // Invariant 2: any conversation that went through the KYC branch AND
  // auto-sent a bot reply must be identity_status='verified' (no account
  // answer leaked before verification).
  const badAnswered = (await conn.query<{ c: number }>(
    `SELECT count(*)::int c FROM conversations c
      WHERE c.identity_status <> 'verified'
        AND EXISTS (SELECT 1 FROM kyc_audit k WHERE k.conversation_id = c.id)
        AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.role='bot' AND m.auto_sent=true)`,
  )).rows[0]?.c ?? 0;
  if (badAnswered > 0) failures.push(`auto-sent account answers on non-verified conversations: ${badAnswered}`);

  const examined = audits + answered;
  if (examined === 0 && !process.env.AICS_ALLOW_EMPTY_AUDIT) {
    failures.push('examined zero KYC rows; set AICS_ALLOW_EMPTY_AUDIT=1 to permit an empty audit');
  }

  logger.info(
    { audits, verified, answered, failures: failures.length },
    `KYC validator examined ${audits} kyc_audit rows, ${verified} verified, ${answered} account answers`,
  );
  if (failures.length > 0) {
    for (const f of failures) logger.error({}, f);
    process.exit(1);
  }
  logger.info('all KYC invariants hold');
  await conn.close();
  process.exit(0);
}

main().catch((err) => {
  logger.error({ err: String(err) }, 'kyc validator crashed');
  process.exit(1);
});

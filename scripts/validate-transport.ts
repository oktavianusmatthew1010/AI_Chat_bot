// L1 validator (CLAUDE.md rule 4a). Exits non-zero if invariants break.
// MUST print the count of items checked — "0 checked / 0 failed" is a
// FAIL, not a pass (rule L-013).
import { db } from '../src/db/pool.js';
import { logger } from '../src/lib/logger.js';

async function main(): Promise<void> {
  const conn = await db();

  const msg_count = (await conn.query<{ c: number }>('SELECT count(*)::int AS c FROM messages')).rows[0]?.c ?? 0;
  const conv_count = (await conn.query<{ c: number }>('SELECT count(*)::int AS c FROM conversations')).rows[0]?.c ?? 0;
  const handoff_count = (await conn.query<{ c: number }>('SELECT count(*)::int AS c FROM handoff_audit')).rows[0]?.c ?? 0;

  const failures: string[] = [];

  // Invariant 1: every customer message has a paired bot reply OR a handoff_audit row.
  const { rows: orphanCustomers } = await conn.query<{ id: number; chat: string }>(
    `SELECT m.id, c.livechat_chat_id AS chat
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
      WHERE m.role = 'customer'
        AND NOT EXISTS (SELECT 1 FROM handoff_audit h WHERE h.conversation_id = m.conversation_id)
        AND NOT EXISTS (SELECT 1 FROM messages m2 WHERE m2.conversation_id = m.conversation_id AND m2.role = 'bot')`,
  );
  if (orphanCustomers.length > 0) {
    failures.push(`orphan customer messages (no reply, no handoff): ${orphanCustomers.length}`);
  }

  // Invariant 2: no NULL livechat_event_id.
  const null_event = (await conn.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM messages WHERE livechat_event_id IS NULL OR livechat_event_id = ''`,
  )).rows[0]?.c ?? 0;
  if (null_event > 0) failures.push(`messages with null livechat_event_id: ${null_event}`);

  const dup_event = (await conn.query<{ c: number }>(
    `SELECT count(*)::int AS c FROM (
       SELECT livechat_event_id FROM messages GROUP BY livechat_event_id HAVING count(*) > 1
     ) s`,
  )).rows[0]?.c ?? 0;
  if (dup_event > 0) failures.push(`duplicate livechat_event_id groups: ${dup_event}`);

  // L-013 guard: if we examined zero rows, that's a failure, not a pass.
  // For Phase 1 the validator may be run before any traffic — treat zero
  // as "skip" only when explicitly told via env, otherwise warn loud.
  const examined = msg_count + conv_count + handoff_count;
  if (examined === 0 && !process.env.AICS_ALLOW_EMPTY_AUDIT) {
    failures.push(
      'examined zero rows across messages/conversations/handoff_audit; set AICS_ALLOW_EMPTY_AUDIT=1 to permit',
    );
  }

  logger.info(
    { msg_count, conv_count, handoff_count, failures: failures.length },
    `validator examined ${msg_count} messages, ${conv_count} conversations, ${handoff_count} handoffs`,
  );
  if (failures.length > 0) {
    for (const f of failures) logger.error({}, f);
    process.exit(1);
  }
  logger.info('all invariants hold');
  await conn.close();
  process.exit(0);
}

main().catch((err) => {
  logger.error({ err: String(err) }, 'validator crashed');
  process.exit(1);
});

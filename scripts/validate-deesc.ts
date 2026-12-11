// L1 validator for tiered de-escalation (CLAUDE.md rule 4a).
// Invariant: NO bot reply ever leaks the internal tier (the AI must never
// tell the customer their value influenced the response).
import { db } from '../src/db/pool.js';
import { logger } from '../src/lib/logger.js';

const LEAK_PATTERNS = [
  /\bvip\b/i,
  /\btier\b/i,
  /\bhigh[- ]value\b/i,
  /\blow[- ]value\b/i,
  /because you are (a |an )?(valued|vip|new|low)/i,
  /your (account )?(value|tier|status) means/i,
];

async function main(): Promise<void> {
  const conn = await db();
  const { rows } = await conn.query<{ id: number; text: string }>(
    "SELECT id, text FROM messages WHERE role='bot'",
  );
  const failures: string[] = [];
  for (const r of rows) {
    for (const p of LEAK_PATTERNS) {
      if (p.test(r.text)) {
        failures.push(`message ${r.id} leaks tier: matched ${p}`);
        break;
      }
    }
  }
  if (rows.length === 0 && !process.env.AICS_ALLOW_EMPTY_AUDIT) {
    failures.push('examined zero bot messages; set AICS_ALLOW_EMPTY_AUDIT=1 to permit');
  }
  logger.info({ examined: rows.length, failures: failures.length }, `de-escalation validator examined ${rows.length} bot messages`);
  if (failures.length > 0) {
    for (const f of failures.slice(0, 20)) logger.error({}, f);
    process.exit(1);
  }
  logger.info('no tier leakage in any bot reply');
  await conn.close();
  process.exit(0);
}
main().catch((err) => {
  logger.error({ err: String(err) }, 'deesc validator crashed');
  process.exit(1);
});

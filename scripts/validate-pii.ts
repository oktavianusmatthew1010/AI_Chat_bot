// L1 validator: no transcript-sourced SOP chunk may contain residual PII.
import { db } from '../src/db/pool.js';
import { logger } from '../src/lib/logger.js';
import { hasResidualPii } from '../src/ingest/pii-scrub.js';

async function main(): Promise<void> {
  const conn = await db();
  const { rows } = await conn.query<{ id: number; chunk_text: string }>(
    "SELECT id, chunk_text FROM sop_chunks WHERE source_file='transcript'",
  );
  const failures: string[] = [];
  for (const r of rows) {
    if (hasResidualPii(r.chunk_text)) failures.push(`chunk ${r.id} contains residual PII`);
  }
  if (rows.length === 0 && !process.env.AICS_ALLOW_EMPTY_AUDIT) {
    failures.push('examined zero transcript chunks; set AICS_ALLOW_EMPTY_AUDIT=1 to permit');
  }
  logger.info({ examined: rows.length, failures: failures.length }, `PII validator examined ${rows.length} transcript chunks`);
  if (failures.length > 0) {
    for (const f of failures.slice(0, 20)) logger.error({}, f);
    process.exit(1);
  }
  logger.info('no residual PII in transcript chunks');
  await conn.close();
  process.exit(0);
}
main().catch((err) => {
  logger.error({ err: String(err) }, 'pii validator crashed');
  process.exit(1);
});

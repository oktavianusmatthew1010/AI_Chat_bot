// Drop & rerun. Dev only.
import { db } from './pool.js';
import { runMigrations } from './migrate.js';
import { logger } from '../lib/logger.js';

const TABLES = [
  'metrics_events',
  'handoff_audit',
  'messages',
  'conversations',
  'brands',
  'markets',
  'schema_migrations',
];

async function main(): Promise<void> {
  const conn = await db();
  for (const t of TABLES) {
    await conn.exec(`DROP TABLE IF EXISTS ${t} CASCADE`);
  }
  logger.info('tables dropped; running migrations');
  await runMigrations();
  logger.info('reset complete');
  await conn.close();
}

main().catch((err) => {
  logger.error({ err: String(err) }, 'reset failed');
  process.exit(1);
});

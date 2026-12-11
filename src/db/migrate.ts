// Tiny forward-only migrator. Reads src/db/migrations/*.sql in order,
// applies any not in schema_migrations.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from './pool.js';
import { logger } from '../lib/logger.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, 'migrations');

export async function runMigrations(): Promise<{ applied: string[]; skipped: string[] }> {
  const conn = await db();
  await conn.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );`);
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  const { rows } = await conn.query<{ version: string }>('SELECT version FROM schema_migrations');
  const applied = new Set(rows.map((r) => r.version));
  const ranNow: string[] = [];
  const skipped: string[] = [];
  for (const f of files) {
    const version = f.replace(/\.sql$/, '');
    if (applied.has(version)) {
      skipped.push(version);
      continue;
    }
    const sql = readFileSync(join(MIGRATIONS_DIR, f), 'utf8');
    logger.info({ migration: version }, 'applying migration');
    await conn.exec(sql);
    await conn.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version]);
    ranNow.push(version);
  }
  return { applied: ranNow, skipped };
}

// CLI entry
if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('migrate.ts')) {
  runMigrations()
    .then(({ applied, skipped }) => {
      logger.info({ applied, skipped }, 'migrations done');
      process.exit(0);
    })
    .catch((err) => {
      logger.error({ err: String(err) }, 'migration failed');
      process.exit(1);
    });
}

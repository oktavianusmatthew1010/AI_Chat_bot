// Single DB abstraction: real Postgres pool in prod, pglite in dev/test.
// Both expose the same `query(text, params)` -> { rows, rowCount }.
import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';

export interface DBResult<T = any> {
  rows: T[];
  rowCount: number;
}

export interface DB {
  query<T = any>(text: string, params?: unknown[]): Promise<DBResult<T>>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

let cached: DB | null = null;

export async function db(): Promise<DB> {
  if (cached) return cached;
  const url = env().DATABASE_URL;
  cached = url ? await openPg(url) : await openPglite();
  return cached;
}

async function openPg(url: string): Promise<DB> {
  const { Pool } = await import('pg');
  // jit=off (owner 2026-10-26: opening a chat took 2–11 s): Postgres JIT-compiles
  // any query whose estimated cost is over 100k — the chats list is — and on
  // this 2-CPU box that compile alone took 1.5 s of the list's 1.8 s, on every
  // poll from every console. Our queries are short OLTP lookups; JIT never pays.
  const pool = new Pool({ connectionString: url, max: 10, options: '-c jit=off' });
  // pg's own docs: an idle client can emit 'error' independently of any query
  // in flight (backend restart, admin-killed connection, network blip) — e.g.
  // Ubuntu's unattended-upgrades restarting Postgres for a routine security
  // patch. Pool extends EventEmitter, so an unhandled 'error' event throws and
  // takes the whole process down; a listener here just logs it and lets the
  // pool evict the broken client and open a fresh one on the next query.
  pool.on('error', (err) => {
    logger.warn({ err: String(err) }, 'pg pool: idle client error (connection dropped, pool will reconnect)');
  });
  return {
    async query(text, params) {
      const r = await pool.query(text, params as any[]);
      return { rows: r.rows, rowCount: r.rowCount ?? 0 };
    },
    async exec(sql) {
      await pool.query(sql);
    },
    async close() {
      await pool.end();
    },
  };
}

async function openPglite(): Promise<DB> {
  const { PGlite } = await import('@electric-sql/pglite');
  const { mkdirSync } = await import('node:fs');
  let dataDir: string | undefined;
  if (env().NODE_ENV !== 'test') {
    dataDir = './.data/dev';
    mkdirSync(dataDir, { recursive: true });
  }
  // pgvector for migration 098 (TKT-0623 review vectors) — without it every
  // pglite-backed test failed at migration time (found 2026-11-06).
  const { vector } = await import('@electric-sql/pglite/vector');
  const lite = await PGlite.create({ dataDir, extensions: { vector } });
  return {
    async query(text, params) {
      const r = await lite.query(text, params as any[]);
      return { rows: r.rows as any[], rowCount: r.affectedRows ?? r.rows.length };
    },
    async exec(sql) {
      await lite.exec(sql);
    },
    async close() {
      await lite.close();
    },
  };
}

// Test helper: blow the cache so a fresh DB can be opened.
export function _resetDbForTest(): void {
  cached = null;
}

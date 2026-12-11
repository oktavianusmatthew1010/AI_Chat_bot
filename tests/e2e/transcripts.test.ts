import { afterAll, beforeAll, expect, test } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = ''; // pglite in-memory for test. MUST be '' not `delete` —
// dotenv/config (imported inside config/env.ts) re-populates a DELETED key from .env
// the moment anything first imports env.ts, silently undoing the isolation and
// hitting production. An empty string survives: dotenv only fills in ABSENT keys.

const { runMigrations } = await import('../../src/db/migrate.js');
const { reconcileMarketsToDb } = await import('../../src/config/markets.js');
const { db } = await import('../../src/db/pool.js');
const { ingestTranscripts } = await import('../../src/ingest/transcripts.js');
const { searchSop } = await import('../../src/retrieval/pgvector.js');

beforeAll(async () => {
  await runMigrations();
  await reconcileMarketsToDb();
});
afterAll(async () => {
  await (await db()).close();
});

test('approved transcript with PII → scrubbed + retrievable; unapproved skipped', async () => {
  const res = await ingestTranscripts('PH', [
    {
      approved: true,
      intent: 'faq_how_to',
      turns: [
        { role: 'customer', text: 'I am juan@example.com / 09171234567, how do I withdraw my winnings?' },
        { role: 'agent', text: 'To withdraw, go to the Withdraw tab, choose your payout method, and confirm.' },
      ],
    },
    {
      approved: false,
      intent: 'faq_how_to',
      turns: [
        { role: 'customer', text: 'secret unapproved 09998887777' },
        { role: 'agent', text: 'should not be ingested' },
      ],
    },
  ]);
  expect(res.ingested).toBe(1);
  expect(res.skipped).toBe(1);

  // No residual PII stored.
  const conn = await db();
  const chunks = await conn.query<{ chunk_text: string }>("SELECT chunk_text FROM sop_chunks WHERE source_file='transcript'");
  expect(chunks.rows.length).toBe(1);
  expect(chunks.rows[0]!.chunk_text).toContain('<EMAIL>');
  expect(chunks.rows[0]!.chunk_text).toContain('<PHONE>');
  expect(chunks.rows[0]!.chunk_text).not.toMatch(/09171234567|juan@example/);
  // Unapproved content never stored.
  expect(chunks.rows[0]!.chunk_text).not.toMatch(/unapproved|09998887777/);

  // Retrievable for a withdrawal query.
  const hits = await searchSop('how do I withdraw?', { market: 'PH' }, 5, 0.0);
  expect(hits.some((h) => h.source_file === 'transcript')).toBe(true);
});

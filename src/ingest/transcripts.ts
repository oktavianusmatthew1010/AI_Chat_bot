// Transcript ingestion: approved real chats → PII-scrubbed Q/A chunks in the
// retrieval KB (source_file='transcript'). NOT fine-tuning — improves the next
// message via retrieval + few-shot. CLI: npm run transcripts:ingest -- --market PH --file <path.jsonl>
import { readFileSync } from 'node:fs';
import { db } from '../db/pool.js';
import { runMigrations } from '../db/migrate.js';
import { logger } from '../lib/logger.js';
import { upsertChunks } from '../retrieval/pgvector.js';
import { scrub, hasResidualPii } from './pii-scrub.js';

interface Turn { role: 'customer' | 'agent'; text: string }
interface Transcript { approved?: boolean; intent?: string; turns: Turn[] }

// Build Q→A pairs: a customer turn followed by the next agent turn.
function toPairs(t: Transcript): Array<{ q: string; a: string }> {
  const pairs: Array<{ q: string; a: string }> = [];
  for (let i = 0; i < t.turns.length - 1; i++) {
    if (t.turns[i]!.role === 'customer' && t.turns[i + 1]!.role === 'agent') {
      pairs.push({ q: t.turns[i]!.text, a: t.turns[i + 1]!.text });
    }
  }
  return pairs;
}

export async function ingestTranscripts(market: string, transcripts: Transcript[]): Promise<{ ingested: number; skipped: number }> {
  await runMigrations();
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market])).rows[0]?.id;
  if (marketId == null) {
    const { reconcileMarketsToDb } = await import('../config/markets.js');
    await reconcileMarketsToDb();
  }
  const mid = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [market])).rows[0]?.id;
  if (mid == null) throw new Error(`market ${market} not found`);

  const chunks: Array<{ intent: string | null; lang: string; heading: string | null; text: string; sourceFile: string }> = [];
  let skipped = 0;
  for (const t of transcripts) {
    if (!t.approved) { skipped++; continue; }
    for (const { q, a } of toPairs(t)) {
      const sq = await scrub(q);
      const sa = await scrub(a);
      const text = `Q: ${sq.text}\nA: ${sa.text}`;
      if (hasResidualPii(text)) {
        logger.error({ text: text.slice(0, 80) }, 'residual PII after scrub — skipping chunk');
        skipped++;
        continue;
      }
      chunks.push({ intent: t.intent ?? null, lang: 'en', heading: 'Transcript exemplar', text, sourceFile: 'transcript' });
    }
  }
  const ingested = await upsertChunks(mid, chunks);
  logger.info({ market, ingested, skipped }, 'transcript ingest complete');
  return { ingested, skipped };
}

async function main(): Promise<void> {
  const arg = (n: string): string | undefined => {
    const i = process.argv.indexOf(`--${n}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const market = (arg('market') ?? 'PH').toUpperCase();
  const file = arg('file');
  if (!file) {
    console.error('usage: transcripts:ingest -- --market PH --file <transcripts.jsonl>');
    process.exit(2);
  }
  const transcripts = readFileSync(file, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Transcript);
  await ingestTranscripts(market, transcripts);
  process.exit(0);
}

if (process.argv[1]?.endsWith('transcripts.ts')) {
  main().catch((err) => {
    logger.error({ err: String(err) }, 'transcript ingest failed');
    process.exit(1);
  });
}

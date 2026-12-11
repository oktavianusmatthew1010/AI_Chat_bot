// CLI: npm run sop:ingest -- --market PH
// Reads config/sop/<market>/*.md, splits on "# " headings (each carrying an
// optional `intent:` line), embeds, and upserts into sop_chunks.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from '../db/pool.js';
import { runMigrations } from '../db/migrate.js';
import { logger } from '../lib/logger.js';
import { clearChunks, upsertChunks } from './pgvector.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

interface Chunk {
  intent: string | null;
  lang: string;
  company?: string | null;
  heading: string | null;
  text: string;
  sourceFile: string;
}

function parseSopFile(path: string, fileName: string): Chunk[] {
  const raw = readFileSync(path, 'utf8');
  const sections = raw.split(/^# /m).map((s) => s.trim()).filter(Boolean);
  const chunks: Chunk[] = [];
  for (const sec of sections) {
    const lines = sec.split('\n');
    const heading = lines[0]?.trim() ?? null;
    let intent: string | null = null;
    const bodyLines: string[] = [];
    for (const line of lines.slice(1)) {
      const m = line.match(/^intent:\s*(.+)$/i);
      if (m) {
        intent = m[1]!.trim();
      } else {
        bodyLines.push(line);
      }
    }
    const body = bodyLines.join('\n').trim();
    if (body.length === 0) continue;
    // Embed heading + body together so the heading's keywords help retrieval.
    chunks.push({ intent, lang: 'en', company: null, heading, text: `${heading}\n${body}`, sourceFile: fileName });
  }
  return chunks;
}

async function main(): Promise<void> {
  const marketArg = (() => {
    const i = process.argv.indexOf('--market');
    return i >= 0 ? process.argv[i + 1] : 'PH';
  })()!.toUpperCase();

  await runMigrations();
  const conn = await db();
  const marketRow = (
    await conn.query<{ id: number }>('SELECT id FROM markets WHERE code = $1', [marketArg])
  ).rows[0];
  if (!marketRow) {
    // Reconcile markets if missing (fresh DB).
    const { reconcileMarketsToDb } = await import('../config/markets.js');
    await reconcileMarketsToDb();
  }
  const marketId = (
    await conn.query<{ id: number }>('SELECT id FROM markets WHERE code = $1', [marketArg])
  ).rows[0]?.id;
  if (marketId == null) throw new Error(`market ${marketArg} not found`);

  const dir = join(__dirname, '..', '..', 'config', 'sop', marketArg.toLowerCase());
  const files = readdirSync(dir).filter((f) => f.endsWith('.md'));
  let all: Chunk[] = [];
  for (const f of files) {
    all = all.concat(parseSopFile(join(dir, f), f));
  }

  await clearChunks(marketId);
  const n = await upsertChunks(
    marketId,
    all.map((c) => ({ intent: c.intent, lang: c.lang, company: c.company ?? null, heading: c.heading, text: c.text, sourceFile: c.sourceFile })),
  );
  logger.info({ market: marketArg, files: files.length, chunks: n }, 'SOP ingest complete');
  await conn.close();
}

if (process.argv[1]?.endsWith('ingest.ts')) {
  main().catch((err) => {
    logger.error({ err: String(err) }, 'ingest failed');
    process.exit(1);
  });
}

export { parseSopFile };

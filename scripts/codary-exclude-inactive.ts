// Take Codary content filed under an inactive-promotion category (see
// INACTIVE_CODARY_CATEGORY_IDS) out of retrieval. Chunks are matched by TEXT,
// because imported chunks only carry a source_file slug (e.g. "codary:meaning"
// holds both Prize Ball and Kick and Win). A chunk is moved when it contains
// an inactive variant's body, unless the same body also sits on an active page.
// Rows move to sop_chunks_excluded (not deleted), and their screenshots are
// set send_enabled=false.
//
//   tsx scripts/codary-exclude-inactive.ts [--dry-run]
//   tsx scripts/codary-exclude-inactive.ts --restore   # put every moved row back
//
// Re-run it whenever the owner moves another promotion into that category.
import { listCategories, listPages, listSections, listVariants, INACTIVE_CODARY_CATEGORY_IDS } from '../src/connectors/codary/client.js';
import { db } from '../src/db/pool.js';

const flag = (name: string): boolean => process.argv.includes(`--${name}`);
const norm = (s: string | null | undefined): string => (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// A body shorter than this ("Thank you!") would match unrelated chunks.
const MIN_BODY = 40;
const PROBE = 150;
const REASON = 'codary-inactive-category';

async function bodiesByStatus(): Promise<{ inactive: string[]; active: string[] }> {
  const inactive = new Set<string>();
  const active = new Set<string>();
  for (const cat of await listCategories()) {
    const target = INACTIVE_CODARY_CATEGORY_IDS.includes(cat.id) ? inactive : active;
    const sections = await listSections((await listPages(cat.id)).map((p) => p.id));
    for (let i = 0; i < sections.length; i += 80) {
      for (const v of await listVariants(sections.slice(i, i + 80).map((s) => s.id))) {
        const n = norm(v.body);
        if (n.length >= MIN_BODY) target.add(n.slice(0, PROBE));
      }
    }
  }
  return { inactive: [...inactive], active: [...active] };
}

async function main(): Promise<void> {
  const conn = await db();
  if (flag('restore')) {
    const cols = (await conn.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name='sop_chunks' ORDER BY ordinal_position",
    )).rows.map((r) => r.column_name).join(', ');
    const moved = await conn.query(`WITH m AS (DELETE FROM sop_chunks_excluded WHERE excluded_reason=$1 RETURNING ${cols}) INSERT INTO sop_chunks (${cols}) SELECT ${cols} FROM m`, [REASON]);
    console.log(`restored ${moved.rowCount} chunk(s); re-enable their screenshots in the admin if needed`);
    return;
  }
  const { inactive, active } = await bodiesByStatus();
  console.log(`Codary bodies: ${inactive.length} inactive, ${active.length} active`);
  const rows = (await conn.query<{ id: number; source_file: string | null; heading: string; company: string | null; market_id: number; chunk_text: string }>(
    'SELECT id, source_file, heading, company, market_id, chunk_text FROM sop_chunks',
  )).rows;
  const hits = rows.filter((r) => {
    const t = norm(r.chunk_text);
    return inactive.some((b) => t.includes(b)) && !active.some((b) => t.includes(b));
  });
  for (const h of hits) console.log(`exclude #${h.id} ${h.company ?? '(all)'} ${h.heading} [${h.source_file}]`);
  if (flag('dry-run') || !hits.length) {
    console.log(`${flag('dry-run') ? 'dry-run: would exclude' : 'nothing to exclude:'} ${hits.length} chunk(s)`);
    return;
  }
  const ids = hits.map((h) => h.id);
  // One statement, so a failure never leaves a row deleted but not saved (the
  // pool gives no multi-statement transaction).
  const moved = await conn.query(
    `WITH m AS (DELETE FROM sop_chunks WHERE id = ANY($1::int[]) RETURNING *)
     INSERT INTO sop_chunks_excluded SELECT m.*, $2, now() FROM m`, [ids, REASON]);
  // Screenshots attach by heading; switch off the ones for these chunks.
  const media = await conn.query(
    `UPDATE knowledge_media km SET send_enabled=false FROM sop_chunks_excluded x
      WHERE x.id = ANY($1::int[]) AND km.market_id=x.market_id AND km.heading=x.heading
        AND km.send_enabled`, [ids]);
  console.log(`excluded ${moved.rowCount} chunk(s), disabled ${media.rowCount} screenshot(s)`);
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(String(err));
  process.exit(1);
});

// The VIP Spin Wheel promotion has ended (owner 2026-10-23, #60227: it was
// WINMAYA-only and is over, yet a LUCKON loss complaint got "VIP 9 has access
// to the VIP Spin Wheel"). For every brand:
//  - a chunk that only names it in passing — the VIP-benefit list's
//    "(Spin Wheel)" — keeps the rest of its text, re-embedded;
//  - every other chunk about it moves to sop_chunks_excluded (not deleted),
//    and its screenshots stop sending.
// Questions about it get the ended-promotion reply (gate.ts INACTIVE_PROMO_STRONG).
//
//   tsx scripts/vip-spinwheel-ended.ts [--dry-run]
//   tsx scripts/vip-spinwheel-ended.ts --restore   # put the moved rows back (edited text stays)
import { db } from '../src/db/pool.js';
import { llm } from '../src/llm/index.js';

const flag = (name: string): boolean => process.argv.includes(`--${name}`);
const REASON = 'vip-spin-wheel-ended';
const MENTION_RE = /spin\s*-?\s*wheel|spinwheel/i;
const IN_PASSING_RE = /\s*\((?:VIP\s+)?Spin\s*-?\s*Wheel\)/gi;

async function main(): Promise<void> {
  const conn = await db();
  if (flag('restore')) {
    const cols = (await conn.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name='sop_chunks' ORDER BY ordinal_position",
    )).rows.map((r) => r.column_name).join(', ');
    const shared = (await conn.query<{ c: string }>(
      `SELECT a.column_name c FROM information_schema.columns a JOIN information_schema.columns b
         ON b.table_name = 'sop_chunks_excluded' AND b.column_name = a.column_name
        WHERE a.table_name = 'sop_chunks' ORDER BY a.ordinal_position`)).rows.map((r) => r.c).join(', ');
    void cols;
    const moved = await conn.query(`WITH m AS (DELETE FROM sop_chunks_excluded WHERE excluded_reason=$1 RETURNING ${shared}) INSERT INTO sop_chunks (${shared}) SELECT ${shared} FROM m`, [REASON]);
    console.log(`restored ${moved.rowCount} chunk(s); re-enable their screenshots in the admin if needed`);
    return;
  }
  const rows = (await conn.query<{ id: number; heading: string | null; company: string | null; source_file: string | null; chunk_text: string }>(
    `SELECT id, heading, company, source_file, chunk_text FROM sop_chunks WHERE chunk_text ~* 'spin\\s*-?\\s*wheel|spinwheel' OR heading ~* 'spin\\s*-?\\s*wheel|spinwheel'`,
  )).rows;
  const edit = rows.filter((r) => !MENTION_RE.test(r.heading ?? '') && !MENTION_RE.test(r.chunk_text.replace(IN_PASSING_RE, '')));
  const move = rows.filter((r) => !edit.includes(r));
  for (const r of edit) console.log(`edit    #${r.id} ${r.company ?? '(all)'} ${r.heading}`);
  for (const r of move) console.log(`exclude #${r.id} ${r.company ?? '(all)'} ${r.heading} [${r.source_file}]`);
  if (flag('dry-run')) { console.log(`dry-run: would edit ${edit.length}, exclude ${move.length}`); return; }
  if (edit.length) {
    const texts = edit.map((r) => r.chunk_text.replace(IN_PASSING_RE, ''));
    const { vectors } = await llm().embed(edit.map((r, i) => [r.heading, texts[i]].filter(Boolean).join('\n\n')));
    for (let i = 0; i < edit.length; i++) {
      const v = vectors[i] ?? [];
      await conn.query('UPDATE sop_chunks SET chunk_text = $2, embedding = $3, embedding_vector = $4::vector WHERE id = $1',
        [edit[i]!.id, texts[i], JSON.stringify(v), `[${v.join(',')}]`]);
    }
  }
  if (move.length) {
    const ids = move.map((r) => r.id);
    // One statement, so a failure never leaves a row deleted but not saved.
    // The columns both tables have — sop_chunks gained columns after the
    // excluded table was made on some installs (staging 2026-10-23).
    const shared = (await conn.query<{ c: string }>(
      `SELECT a.column_name c FROM information_schema.columns a JOIN information_schema.columns b
         ON b.table_name = 'sop_chunks_excluded' AND b.column_name = a.column_name
        WHERE a.table_name = 'sop_chunks' ORDER BY a.ordinal_position`)).rows.map((r) => r.c).join(', ');
    const moved = await conn.query(
      `WITH m AS (DELETE FROM sop_chunks WHERE id = ANY($1::int[]) RETURNING *)
       INSERT INTO sop_chunks_excluded (${shared}, excluded_reason, excluded_at) SELECT ${shared}, $2, now() FROM m`, [ids, REASON]);
    const media = await conn.query(
      `UPDATE knowledge_media km SET send_enabled=false FROM sop_chunks_excluded x
        WHERE x.id = ANY($1::int[]) AND km.market_id=x.market_id AND km.heading=x.heading AND km.send_enabled`, [ids]);
    console.log(`excluded ${moved.rowCount} chunk(s), disabled ${media.rowCount} screenshot(s)`);
  }
  console.log(`edited ${edit.length} chunk(s)`);
}

main().then(() => process.exit(0)).catch((err) => { console.error(String(err)); process.exit(1); });

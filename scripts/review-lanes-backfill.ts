// TKT-0623 phase 1: embed every chat leaders have already judged (ai_reviews)
// plus closed AI chats of the last N days, so lanes have a judged set to match
// against. Idempotent (skips chats that already have a vector).
//   env -u OPENAI_API_KEY npx tsx scripts/review-lanes-backfill.ts [days=14]
import { db } from '../src/db/pool.js';
import { embedChats } from '../src/admin/review-lanes.js';
import { AI_CONV_SQL, REAL_CHAT_SQL } from '../src/admin/ai-review.js';

const days = Number(process.argv[2] ?? 14);
const conn = await db();
const ids = (await conn.query<{ id: number }>(
  `SELECT c.id FROM conversations c
    WHERE (EXISTS (SELECT 1 FROM ai_reviews r WHERE r.conversation_id = c.id)
       OR (c.closed_at > now() - make_interval(days => $1) AND c.closed_at IS NOT NULL AND ${AI_CONV_SQL} AND ${REAL_CHAT_SQL}))
      AND NOT EXISTS (SELECT 1 FROM ai_review_vectors v WHERE v.conversation_id = c.id)
    ORDER BY c.id`, [days])).rows.map((r) => r.id);
console.log('to embed:', ids.length);
let done = 0;
for (let i = 0; i < ids.length; i += 256) {
  done += await embedChats(ids.slice(i, i + 256));
  if ((i / 256) % 5 === 0) console.log('stored', done, '/', ids.length);
}
console.log('stored total', done);
process.exit(0);

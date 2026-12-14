// QA: how often does the LLM reranker change the vector top-1, bucketed by
// vector top score and margin? Decides the rerank-skip threshold.
// Run: env -u OPENAI_API_KEY node --import tsx scripts/qa/rerank-skip.mts
import { db } from '../../src/db/pool.js';
import { llm } from '../../src/llm/index.js';
import { searchSop } from '../../src/retrieval/pgvector.js';
import { rerankHits } from '../../src/pipeline/stages/retrieve.js';

const conn = await db();
const rows = (await conn.query<{ text: string; lang: string | null }>(
  `SELECT DISTINCT ON (lower(m.text)) m.text, m.lang_detected AS lang FROM messages m
    WHERE m.role = 'customer' AND m.intent IS NOT NULL AND length(m.text) BETWEEN 8 AND 200
      AND m.created_at > now() - interval '14 days' ORDER BY lower(m.text), m.id DESC LIMIT 90`)).rows;
const out: Array<Record<string, unknown>> = [];
for (const r of rows) {
  let q = r.text;
  if (r.lang !== 'en') {
    const t = await llm().classify<{ english: string }>({ system: 'Translate the customer message to natural English.', user: r.text, schemaName: 'translate_en', schema: { type: 'object', properties: { english: { type: 'string' } }, required: ['english'] } });
    q = t.data.english || q;
  }
  const hits = await searchSop(q, { market: 'PH', excludeCategories: ['transcript', 'human_only', 'needs_review'] }, 10, 0.3);
  if (hits.length < 2) continue;
  const rr = await rerankHits(null as unknown as number, q, hits, 6);
  out.push({ q: q.slice(0, 60), top: +hits[0]!.score.toFixed(3), margin: +(hits[0]!.score - hits[1]!.score).toFixed(3), same: rr[0]!.id === hits[0]!.id, rrInVecTop3: hits.slice(0, 3).some((h) => h.id === rr[0]!.id) });
}
console.log(JSON.stringify(out));
process.exit(0);

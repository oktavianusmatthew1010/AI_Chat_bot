import { recordLlmCall } from '../../llm/budget.js';
import { llm } from '../../llm/index.js';
import { logger } from '../../lib/logger.js';
import { getRerankerEnabled } from '../../config/store.js';
import { searchSop, type SopHit } from '../../retrieval/pgvector.js';
import { db } from '../../db/pool.js';

export interface RetrieveResult {
  hits: SopHit[];
  topScore: number;
}

// Pull a few grounding chunks now that searchSop diversifies by scenario (caps
// near-duplicates per heading) — gives the generate stage a broader, less
// repetitive context so the real answer isn't crowded out.
const K = 6;
const SCORE_FLOOR = 0.3; // default cosine floor; dashboard can override live

const RERANK_SCHEMA = {
  type: 'object',
  properties: {
    scores: {
      type: 'array',
      items: {
        type: 'object',
        properties: { i: { type: 'number' }, rel: { type: 'number' } },
        required: ['i', 'rel'],
      },
    },
  },
  required: ['scores'],
};
const RERANK_SYSTEM =
  'You are a retrieval relevance judge for a customer-support assistant. Given a ' +
  "customer's QUESTION and several candidate knowledge snippets, rate how well EACH " +
  'snippet helps answer THAT question. Scale: 0 = irrelevant, 1 = loosely related, ' +
  '2 = relevant, 3 = directly answers. Judge relevance to the question only — ignore ' +
  'writing style/language. Return a score for EVERY candidate index.';

// Re-score the vector-search candidates by actual relevance and keep the best.
// Never returns empty when given hits (falls back to vector order) so a stingy
// judge can't force a needless handoff; downstream confidence/grounded gates
// still catch a genuinely-irrelevant context.
export async function rerankHits(
  conversationId: number,
  query: string,
  hits: SopHit[],
  k: number,
): Promise<SopHit[]> {
  if (hits.length <= 1) return hits.slice(0, k);
  const list = hits
    .map((h, i) => `[${i}] ${h.heading ? h.heading + ': ' : ''}${h.chunk_text.slice(0, 240).replace(/\s+/g, ' ')}`)
    .join('\n');
  try {
    const r = await llm().classify<{ scores: Array<{ i: number; rel: number }> }>({
      system: RERANK_SYSTEM,
      user: `QUESTION: ${query}\n\nCANDIDATES:\n${list}\n\nReturn {"scores":[{"i":<index>,"rel":0-3}, ...]} covering all ${hits.length} candidates.`,
      schemaName: 'rerank',
      schema: RERANK_SCHEMA,
      cacheSystem: true,
    });
    await recordLlmCall({ conversationId, stage: 'rerank', model: r.model, usage: r.usage });
    const idxs = (r.data.scores ?? []).map((s) => s?.i).filter((i): i is number => Number.isInteger(i));
    // Guard the common LLM off-by-one: if the model returned 1-based indices
    // (1..N, no 0), positional mapping would shift every relevance onto its
    // neighbour — safer to fall back to vector order than mis-rank.
    const looksOneBased = idxs.length > 0 && !idxs.includes(0) && Math.min(...idxs) === 1 && Math.max(...idxs) === hits.length;
    if (looksOneBased) return hits.slice(0, k);
    const relById = new Map<number, number>();
    for (const s of r.data.scores ?? []) {
      if (Number.isInteger(s?.i) && s.i >= 0 && s.i < hits.length) relById.set(s.i, Number(s.rel) || 0);
    }
    const scored = hits.map((h, i) => ({ h, rel: relById.get(i) ?? 0 }));
    const kept = scored.filter((x) => x.rel >= 2);
    const pool = kept.length ? kept : scored; // never zero out
    pool.sort((a, b) => b.rel - a.rel || b.h.score - a.h.score);
    return pool.slice(0, k).map((x) => x.h);
  } catch (err) {
    logger.warn({ err: String(err) }, 'rerank failed; using vector order');
    return hits.slice(0, k);
  }
}

async function preferHitLanguages(hits: SopHit[], lang?: string): Promise<SopHit[]> {
  if (!lang) return hits;
  const wantTag = lang.toLowerCase().startsWith('tl');
  const conn = await db();
  const out: SopHit[] = [];
  for (const h of hits) {
    if (h.category !== 'template' || !h.heading || h.lang === lang) {
      out.push(h);
      continue;
    }
    const candidates = wantTag
      ? [
        h.heading.replace(/\bENG\b/g, 'TAG').replace(/\bEnglish\b/g, 'Tagalog'),
        h.heading.replace(/\bENG\b/g, 'TAG').replace(/\bEnglish\b/g, 'TAG'),
      ]
      : [
        h.heading.replace(/\bTAG\b/g, 'ENG').replace(/\bTagalog\b/g, 'English'),
        h.heading.replace(/\bTAG\b/g, 'ENG').replace(/\bTagalog\b/g, 'ENG'),
      ];
    let replacement: SopHit | undefined;
    for (const heading of candidates) {
      replacement = (await conn.query<SopHit>(
        `SELECT id, intent, lang, company, heading, chunk_text, source_file, category, $3::float AS score
           FROM sop_chunks
          WHERE source_file = $1 AND category = 'template' AND heading = $2
          LIMIT 1`,
        [h.source_file, heading, h.score],
      )).rows[0];
      if (replacement) break;
    }
    out.push(replacement ?? h);
  }
  return out;
}

// Diagnostics: show the owner what a query matches (top candidates by raw cosine,
// floor 0 so near-misses are visible too). No rerank — this is the raw signal.
export async function diagnoseRetrieval(
  market: string,
  query: string,
  intent?: string,
): Promise<Array<{ score: number; source: string | null; heading: string | null; category: string | null; intent: string | null; preview: string }>> {
  const hits = await searchSop(query, { market, intent: intent || undefined, excludeCategories: ['transcript', 'human_only', 'needs_review'] }, 8, 0);
  return hits.map((h) => ({
    score: Number(h.score.toFixed(3)),
    source: h.source_file,
    heading: h.heading,
    category: h.category,
    intent: h.intent,
    preview: h.chunk_text.slice(0, 160).replace(/\s+/g, ' '),
  }));
}

export async function retrieveSop(
  conversationId: number,
  market: string,
  englishQuery: string,
  intent: string,
  lang?: string,
  company?: string,
  scoreFloor: number = SCORE_FLOOR,
): Promise<RetrieveResult> {
  const rerank = await getRerankerEnabled(market);
  // With reranking on, pull a wider candidate pool so the judge has material to
  // pick from, then trim back to K. Off → just take K directly.
  const poolK = rerank ? Math.max(K, 10) : K;
  // Transcripts are STYLE-ONLY training material (how to reply / tone / emotion).
  // They are never used as a factual answer or screenshot source, so exclude them
  // from grounding — this also prevents leaking raw chat content into replies.
  let hits = await searchSop(
    englishQuery,
    { market, intent: intent || undefined, lang: lang || undefined, company: company || undefined, excludeCategories: ['transcript', 'human_only', 'needs_review'] },
    poolK,
    scoreFloor,
  );
  // Embedding cost is recorded inside searchSop via the llm().embed path; record
  // a nominal retrieval marker here for stage accounting.
  await recordLlmCall({
    conversationId,
    stage: 'retrieve',
    model: 'text-embedding-3-small',
    usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
  });
  // The owner's own trained corrections must survive reranking. The LLM judge was
  // observed discarding 'fix: I keep losing' for the literal query "i keep
  // losing", so remember the best correction from the PRE-rerank pool and put it
  // back if the judge dropped it. (Training outranks Codary downstream, so losing
  // it here silently defeated the whole Training feature.)
  const bestFix = hits
    .filter((h) => (h.source_file || '').startsWith('fix:'))
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0];
  const prePool = hits;
  if (rerank && hits.length > 1) hits = await rerankHits(conversationId, englishQuery, hits, K);
  else hits = hits.slice(0, K);
  const revived: SopHit[] = [];
  if (bestFix && !hits.some((h) => h.id === bestFix.id)) revived.push(bestFix);
  // A scenario's OTHER facets (e.g. "How to Access X" alongside "What is X") can
  // get silently dropped by the reranker even though it judges the topic's own
  // primary chunk relevant — the judge scores each chunk's fit to the query in
  // isolation, and "how to access X" fits "what is X?" more weakly than X's own
  // definition does, even though they're literally sub-sections of the SAME
  // scenario document. selectScenarioMedia (src/pipeline/index.ts) depends on
  // finding that sibling in THIS hit list to attach the scenario's screenshot,
  // so — same rationale as bestFix above, just for "the topic's other chunks"
  // instead of "the owner's own correction" — remember the best-scoring sibling
  // (same source_file as whichever non-correction hit actually SURVIVED
  // reranking) from the PRE-rerank pool and put it back if the judge dropped it.
  // Anchoring on the SURVIVOR (not the pre-rerank top hit) matters: the judge
  // can drop either sibling, and anchoring on the wrong one silently protects a
  // chunk that was never actually at risk. Confirmed live 2026-09-05: "what is
  // slothack", asked right after a loss-complaint detour, consistently lost its
  // "How to Access" sibling to reranking across repeated tries even though it
  // scored well within selectScenarioMedia's own margin — no screenshot was ever
  // even attempted, unlike the isClarifyingQuestion-gated case v1.44.95 fixed.
  const survivor = hits.find((h) => !(h.source_file || '').startsWith('fix:'));
  const bestSibling = survivor
    ? prePool
        .filter((h) => h.id !== survivor.id && h.source_file === survivor.source_file && !hits.some((x) => x.id === h.id))
        .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0]
    : undefined;
  if (bestSibling && !revived.some((h) => h.id === bestSibling.id)) revived.push(bestSibling);
  if (revived.length) hits = [...revived, ...hits].slice(0, K);
  hits = await preferHitLanguages(hits, lang);
  return { hits, topScore: hits[0]?.score ?? 0 };
}

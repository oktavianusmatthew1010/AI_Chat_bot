// SopRetriever (ADR-0001 interface). Embeddings stored as JSON text; cosine
// computed in JS — fine for the Phase 2 corpus size. Swap to a vector(1536)
// column + HNSW on real Postgres when the corpus crosses a few thousand chunks.
import { db } from '../db/pool.js';
import { llm } from '../llm/index.js';
import { resolveContentCompany } from './company-alias.js';
import { detectCompany } from '../ingest/knowledge.js';

export interface SopChunk {
  id: number;
  intent: string | null;
  lang: string;
  company: string | null;
  heading: string | null;
  chunk_text: string;
  source_file: string | null;
  category: string | null;
}

export interface SopHit extends SopChunk {
  score: number; // cosine similarity in [-1, 1]
}

// Content imported from Codary (the owner's CMS) is tagged on ingest with a
// `source_file` starting `codary:<slug>` (scripts/codary-import-test.ts) or,
// for the delta-sync import, `codary-<slug>`. Anything else — manually
// uploaded knowledge files, `fix:` owner corrections, transcripts — is not
// Codary content.
export function isCodarySourceFile(sourceFile: string | null | undefined): boolean {
  return /^codary[:-]/i.test(sourceFile ?? '');
}

export interface SopFilters {
  market: string;
  intent?: string;
  lang?: string;
  company?: string;
  // Categories to EXCLUDE from grounding (e.g. 'transcript' — used only to teach
  // reply style, never delivered as an answer or screenshot source).
  excludeCategories?: string[];
}

// In-process cache of parsed embeddings, keyed by (immutable) chunk id. Cleared
// wholesale past a size ceiling so it can't grow unbounded across many re-uploads.
const EMBED_CACHE = new Map<number, number[]>();
const EMBED_CACHE_MAX = 50_000;
let pgvectorAvailable: boolean | null = null;

async function hasPgvector(): Promise<boolean> {
  if (pgvectorAvailable != null) return pgvectorAvailable;
  try {
    const conn = await db();
    const { rows } = await conn.query<{ ok: boolean }>(
      "SELECT to_regtype('vector') IS NOT NULL AS ok",
    );
    pgvectorAvailable = !!rows[0]?.ok;
  } catch {
    pgvectorAvailable = false;
  }
  return pgvectorAvailable;
}

function vectorLiteral(v: number[]): string {
  return `[${v.map((n) => Number.isFinite(n) ? String(n) : '0').join(',')}]`;
}

// The market whose knowledge answers a chat: the company's own market when it
// borrows `market`'s AI (markets.ai_market) — so a BDT company is answered
// from BDT's Codary (scripts/codary-import-market.ts), not PH's.
// GUARD (rule 4c, owner 2026-11-11): a borrowing market NEVER falls back to
// `market`'s knowledge, even while it has none — a THB chat was told to
// deposit with PayMaya from PH's content. Protects every member from another
// country's payment methods / links / promotions. False trigger: a newly added
// market with no knowledge yet finds nothing, so its questions hand off to a
// human (RAG: empty retrieval → escalate). Bypass: import its Codary team
// (or save Training on it) — its own knowledge is used at once.
const KNOWLEDGE_MARKET_TTL_MS = 60_000;
const knowledgeMarketCache = new Map<string, { id: number | null; at: number }>();
export async function knowledgeMarketId(market: string, company?: string | null): Promise<number | null> {
  const key = `${market.toUpperCase()}|${(company ?? '').toLowerCase()}`;
  const hit = knowledgeMarketCache.get(key);
  if (hit && Date.now() - hit.at < KNOWLEDGE_MARKET_TTL_MS) return hit.id;
  const { rows } = await (await db()).query<{ id: number }>(
    `SELECT COALESCE(
       (SELECT mk.id FROM companies c JOIN markets mk ON mk.id = c.market_id
         WHERE $2::text <> '' AND lower(c.name) = lower($2) AND mk.ai_market = $1 LIMIT 1),
       (SELECT id FROM markets WHERE code = $1)) AS id`,
    [market.toUpperCase(), company ?? ''],
  );
  const id = rows[0]?.id ?? null;
  knowledgeMarketCache.set(key, { id, at: Date.now() });
  return id;
}

export async function searchSop(query: string, filters: SopFilters, k: number, scoreFloor: number): Promise<SopHit[]> {
  const conn = await db();
  const market = await knowledgeMarketId(filters.market, filters.company);
  if (market == null) return [];

  const { vectors } = await llm().embed([query]);
  const q = vectors[0]!;

  // A company can be linked to follow another company's content (see
  // company-alias.ts) — resolve it ONCE here so both the SQL filter below and
  // the exact-match ranking bonus further down use the same, actual content
  // owner (e.g. Acemaya's queries transparently look up YesPH's chunks).
  const contentCompany = await resolveContentCompany(filters.company);

  const params: unknown[] = [market];
  let exclClause = '';
  if (filters.excludeCategories && filters.excludeCategories.length) {
    params.push(filters.excludeCategories);
    exclClause = ` AND (category IS NULL OR NOT (category = ANY($${params.length})))`;
  }
  let companyClause = '';
  if (contentCompany) {
    params.push(contentCompany);
    companyClause = ` AND (company IS NULL OR company = $${params.length})`;
  }
  const { rows } = await conn.query<{
    id: number;
    intent: string | null;
    lang: string;
    company: string | null;
    heading: string | null;
    chunk_text: string;
    embedding: string;
    source_file: string | null;
    category: string | null;
  }>(`SELECT id, intent, lang, company, heading, chunk_text, embedding, source_file, category
        FROM sop_chunks WHERE market_id = $1${exclClause}${companyClause}`, params);

  const hits: SopHit[] = [];
  for (const r of rows) {
    // Parse each stored embedding at most once and cache by chunk id. A chunk's
    // embedding never changes once inserted (re-upload deletes rows and inserts
    // NEW ids), so id -> vector is stable and safe to cache — this removes the
    // per-query JSON.parse of every chunk's ~1536-float vector.
    let emb = EMBED_CACHE.get(r.id);
    if (!emb) {
      try {
        emb = JSON.parse(r.embedding) as number[];
      } catch {
        continue;
      }
      if (EMBED_CACHE.size > EMBED_CACHE_MAX) EMBED_CACHE.clear();
      EMBED_CACHE.set(r.id, emb);
    }
    const score = cosine(q, emb);
    if (score >= scoreFloor) {
      hits.push({
        id: r.id,
        intent: r.intent,
        lang: r.lang,
        company: r.company,
        heading: r.heading,
        chunk_text: r.chunk_text,
        source_file: r.source_file,
        category: r.category,
        score,
      });
    }
  }
  // Intent-aware ranking (soft boost, not a hard filter): a chunk tagged with the
  // SAME intent the message was classified as gets a small ranking bump, so an
  // on-topic SOP wins ties over a keyword-similar chunk from another topic (e.g.
  // "how much?" in a deposit chat should prefer deposit chunks over bonus ones).
  // NULL-intent chunks are universal (no penalty). The raw cosine `score` (used
  // for the floor + returned to the caller) is untouched — this only reorders.
  const qIntent = filters.intent;
  const qLang = filters.lang;
  const qCompany = contentCompany;
  const rankScore = (h: SopHit): number =>
    h.score
    + (qIntent && h.intent && h.intent === qIntent ? 0.06 : 0)
    + (qCompany && h.company === qCompany ? 0.2 : 0);
  // Language match is a PRIMARY sort key, not just an additive bonus: a Tagalog
  // customer must get the Tagalog knowledge whenever it exists, even when an
  // English chunk scores meaningfully higher on raw cosine similarity (a plain
  // +bonus could still lose to a big similarity gap). This still isn't a hard
  // filter — a different-language chunk that cleared the score floor is still
  // eligible and wins when NO same-language chunk exists for that topic, so a
  // Tagalog question about something only documented in English still gets
  // answered instead of empty-retrieval handing off.
  const langMatch = (h: SopHit): number => (qLang && h.lang === qLang ? 1 : 0);
  hits.sort((a, b) => langMatch(b) - langMatch(a) || rankScore(b) - rankScore(a));
  // Diversify before slicing to k: cap how many chunks share one heading /
  // scenario so a single edge-case template (e.g. all the near-duplicate
  // "REGISTER — IF ALREADY REGISTER" fragments) can't monopolise every top-k
  // slot and crowd out the real answer (e.g. the basic "how to register" guide).
  // Keep the highest-scoring few per heading; fall back to source_file/id when a
  // chunk has no heading so null-heading chunks from one file don't dominate.
  const PER_HEADING_CAP = 3;
  // Owner `fix:` corrections are a SEPARATE pathology from the one above: the
  // corrections tool saves a new `fix:` source (its own unique heading = the
  // verbatim customer message that was corrected) every time, so the SAME
  // underlying scenario accumulates several near-duplicate `fix:` sources
  // worded slightly differently over time — each with its own heading, so
  // PER_HEADING_CAP never catches them. Confirmed live 2026-09-15: "how can I
  // download the Android app" had SIX separate `fix:` sources ("download the
  // app", "How to download?", "how to download", "How can I download the iOS
  // app?", "paano magdownload?", plus itself) that filled 6 of the top-10 pool
  // slots, pushing the Codary "DOWNLOAD APP — ANDROID" chunk — the one that
  // actually owns the uploaded screenshot — past even the rerank candidate
  // pool, so the reply text promised a screenshot that could never attach.
  // Cap `fix:` hits as one shared group instead of per-heading so a pile-up of
  // corrections can't starve the pool the same way duplicate headings can; the
  // single best-scoring `fix:` chunk still always wins as the actual reply
  // (see retrieveSop's bestFix revival) regardless of this cap.
  const FIX_GROUP_CAP = 2;
  const seen = new Map<string, number>();
  let fixCount = 0;
  const diversified: SopHit[] = [];
  // A brand-less chunk that names ANOTHER brand is that brand's content
  // (ReqAI TKT-0477 / #87602: a "[proph] … telegram.me/proph_bot" chunk with
  // company NULL went into a LUCKON reply). Skipped for this chat.
  const own = [contentCompany, filters.company].filter(Boolean).map((c) => String(c).toLowerCase());
  const otherBrand = (h: SopHit): boolean => {
    if (h.company || !own.length) return false;
    const d = detectCompany(h.heading, h.chunk_text);
    return !!d && !own.includes(d.toLowerCase());
  };
  for (const h of hits) {
    if (otherBrand(h)) continue;
    const isFix = (h.source_file || '').startsWith('fix:');
    if (isFix && fixCount >= FIX_GROUP_CAP) continue;
    const key = h.heading && h.heading.trim()
      ? `h:${h.heading.trim().toLowerCase()}`
      : `s:${h.source_file ?? h.id}`;
    const n = seen.get(key) ?? 0;
    if (n >= PER_HEADING_CAP) continue;
    seen.set(key, n + 1);
    if (isFix) fixCount += 1;
    diversified.push(h);
    if (diversified.length >= k) break;
  }
  return diversified;
}

// Embed + insert in batches. A big SOP/handbook can produce hundreds or
// thousands of chunks; sending them all in one embeddings request exceeds
// OpenAI's per-request input limit (2048) and/or makes one huge slow call that
// times out behind the tunnel. Batching keeps every request small and fast.
const EMBED_BATCH = 96;
export async function upsertChunks(
  marketId: number,
  // `text` is what's stored + shown to the generator. Optional `embedText` is what
  // gets embedded for search (e.g. synthetic customer questions + the answer), so
  // retrieval matches how customers actually ask without changing the answer text.
  chunks: Array<{ intent: string | null; lang: string; company?: string | null; heading: string | null; text: string; embedText?: string; sourceFile: string; category?: string | null }>,
): Promise<number> {
  if (chunks.length === 0) return 0;
  const conn = await db();
  let n = 0;
  for (let start = 0; start < chunks.length; start += EMBED_BATCH) {
    const batch = chunks.slice(start, start + EMBED_BATCH);
    const { vectors } = await llm().embed(batch.map((c) => c.embedText ?? c.text));
    // One multi-row INSERT per batch instead of N single-row round-trips (768
    // params/batch << the 65535 param limit) — a big upload is a few INSERTs, not
    // thousands of sequential awaits.
    const useVector = await hasPgvector();
    const COLS = useVector ? 10 : 9;
    const tuples: string[] = [];
    const params: unknown[] = [];
    batch.forEach((c, i) => {
      const b = i * COLS;
      if (useVector) {
        tuples.push(`($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8}::vector,$${b + 9},$${b + 10})`);
        params.push(marketId, c.intent, c.lang, c.company ?? null, c.heading, c.text, JSON.stringify(vectors[i]), vectorLiteral(vectors[i] ?? []), c.sourceFile, c.category ?? null);
      } else {
        tuples.push(`($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9})`);
        params.push(marketId, c.intent, c.lang, c.company ?? null, c.heading, c.text, JSON.stringify(vectors[i]), c.sourceFile, c.category ?? null);
      }
    });
    const columns = useVector
      ? 'market_id, intent, lang, company, heading, chunk_text, embedding, embedding_vector, source_file, category'
      : 'market_id, intent, lang, company, heading, chunk_text, embedding, source_file, category';
    await conn.query(`INSERT INTO sop_chunks (${columns}) VALUES ${tuples.join(',')}`, params);
    n += batch.length;
  }
  return n;
}

export async function clearChunks(marketId: number): Promise<void> {
  const conn = await db();
  await conn.query('DELETE FROM sop_chunks WHERE market_id = $1', [marketId]);
}

// Replace just one uploaded source (so re-uploading a file updates only it,
// without wiping the rest of the knowledge base).
export async function deleteChunksBySource(marketId: number, source: string): Promise<number> {
  const conn = await db();
  const r = await conn.query('DELETE FROM sop_chunks WHERE market_id = $1 AND source_file = $2', [marketId, source]);
  return r.rowCount ?? 0;
}

// List uploaded sources for the dashboard: one row per (source, category) with
// chunk count + last-updated.
export async function listChunkSources(marketId: number): Promise<Array<{ source: string; category: string | null; companies: string[]; chunks: number; updatedAt: string }>> {
  const conn = await db();
  const { rows } = await conn.query<{ source: string; category: string | null; companies: string | null; chunks: number; updatedat: string }>(
    `SELECT COALESCE(source_file,'(unnamed)') source, category,
            string_agg(DISTINCT company, ', ' ORDER BY company) FILTER (WHERE company IS NOT NULL) companies,
            count(*)::int chunks, to_char(max(created_at),'YYYY-MM-DD HH24:MI') updatedat
       FROM sop_chunks WHERE market_id = $1
      GROUP BY source_file, category ORDER BY max(created_at) DESC`,
    [marketId],
  );
  return rows.map((r) => ({ source: r.source, category: r.category, companies: r.companies ? r.companies.split(', ').filter(Boolean) : [], chunks: r.chunks, updatedAt: r.updatedat }));
}

function cosine(a: number[], b: number[]): number {
  // Dimension mismatch (e.g. embed model changed, or a corrupt/truncated stored
  // vector) → NOT a valid match. Return -1 so it's below any score floor and gets
  // excluded, rather than scoring a meaningless prefix that could look "grounded".
  if (a.length !== b.length) return -1;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

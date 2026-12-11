// A company's AI answers can be permanently linked to another company's
// knowledge base (sop_chunks/knowledge_media) instead of needing separately
// trained content. Resolved here, once, and used by every low-level
// retrieval query (src/retrieval/pgvector.ts's searchSop, src/retrieval/
// media.ts's getMediaForChunk) so every reply/screenshot lookup path picks
// it up automatically. Content-only: callers still use the ORIGINAL company
// for conversation identity, logging, and routing — only the content lookup
// itself is redirected.
import { db } from '../db/pool.js';

const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { resolved: string | undefined; at: number }>();

export async function resolveContentCompany(company: string | undefined | null): Promise<string | undefined> {
  if (!company) return company ?? undefined;
  const hit = cache.get(company);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.resolved;
  const conn = await db();
  const { rows } = await conn.query<{ source_company: string }>(
    'SELECT source_company FROM company_content_aliases WHERE company = $1', [company],
  );
  const resolved = rows[0]?.source_company ?? company;
  cache.set(company, { resolved, at: Date.now() });
  return resolved;
}

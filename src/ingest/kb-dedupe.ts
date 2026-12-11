// Duplicate-content check for Knowledge Base uploads (owner 2026-12-08: "jika
// knowledge base punya content yang sama maka dibuatkan konfirmasi agar user
// terinfo dan alert").
//
// Before a paste / file / approved gap answer is ingested, its chunks are
// compared with the market's existing knowledge. Same or overlapping content
// → the upload endpoint answers 409 with this report; the dashboard shows it
// and the user either cancels or confirms (confirmDuplicate = the bypass).
//
// Deterministic word-shingle overlap (no LLM / embedding call): free, instant,
// and the % shown is explainable ("85% of this part is already in X").
//   same    — identical after normalising, or ≥ SAME_MIN of the new part's
//             3-word phrases already exist in one chunk (and vice versa ≥ 0.7)
//   similar — ≥ SIMILAR_MIN of the new part's phrases exist in one chunk
// GUARD (rule 4c): protects retrieval from two copies of one answer (an
// outdated copy can win and the AI quotes the old rule). Falsely triggers on
// knowledge that legitimately repeats a boilerplate paragraph (e.g. the same
// closing line in many SOPs) — the user confirms "Tetap upload". Paraphrased
// content with different wording is NOT caught (by design: no guessing).
// Re-uploading under an existing source name REPLACES that source — reported
// separately as `replaces` so the user knows the old version will go.

import { db } from '../db/pool.js';

export const SAME_MIN = 0.9;
export const SIMILAR_MIN = 0.6;
export const SHORT_PARTS = 8; // 3-word phrases ≈ a 10-word part

export interface KbChunkIn { heading: string | null; text: string }
export interface KbExisting { id: number; source: string; heading: string | null; text: string; category: string | null }
export interface KbDupMatch {
  index: number;                 // which part of the new upload (0-based)
  newHeading: string | null; newPreview: string;
  source: string; category: string | null; heading: string | null; preview: string; chunkId: number;
  kind: 'same' | 'similar'; score: number;      // share of the new part already present (0–1)
}
export interface KbDupReport {
  parts: number;                                // chunks in the new upload
  same: number; similar: number;                // parts already present
  bySource: Array<{ source: string; category: string | null; same: number; similar: number }>;
  matches: KbDupMatch[];                        // best match per duplicated part (max 30)
  replaces: { source: string; chunks: number } | null;
}

export function normKb(s: string): string {
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/(https?:\/\/[^/?#\s]+)\S*/g, '$1') // a URL's host only
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
function shingles(norm: string): Set<string> {
  const w = norm ? norm.split(' ') : [];
  const out = new Set<string>();
  if (w.length < 3) { if (w.length) out.add(w.join(' ')); return out; }
  for (let i = 0; i + 3 <= w.length; i++) out.add(`${w[i]} ${w[i + 1]} ${w[i + 2]}`);
  return out;
}
const preview = (s: string) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > 220 ? `${t.slice(0, 220)}…` : t; };

/** Pure comparison (unit-tested): new parts vs existing chunks. */
export function compareKnowledge(parts: KbChunkIn[], existing: KbExisting[]): Omit<KbDupReport, 'replaces'> {
  const ex = existing.map((e) => { const n = normKb(e.text); return { e, n, sh: shingles(n) }; });
  const byShingle = new Map<string, number[]>();
  ex.forEach((x, i) => { for (const s of x.sh) { const l = byShingle.get(s); if (l) l.push(i); else byShingle.set(s, [i]); } });
  const byExact = new Map<string, number>();
  ex.forEach((x, i) => { if (x.n && !byExact.has(x.n)) byExact.set(x.n, i); });

  const matches: KbDupMatch[] = [];
  parts.forEach((p, index) => {
    const n = normKb(p.text);
    if (!n) return;
    const sh = shingles(n);
    let best: { i: number; score: number; back: number } | null = null;
    const exact = byExact.get(n);
    if (exact != null) best = { i: exact, score: 1, back: 1 };
    else {
      const hits = new Map<number, number>();
      for (const s of sh) for (const i of byShingle.get(s) ?? []) hits.set(i, (hits.get(i) ?? 0) + 1);
      for (const [i, h] of hits) {
        const score = h / sh.size;                        // share of the NEW part found in chunk i
        const back = h / Math.max(1, ex[i]!.sh.size);     // share of chunk i found in the new part
        if (!best || score > best.score || (score === best.score && back > best.back)) best = { i, score, back };
      }
    }
    if (!best || best.score < SIMILAR_MIN) return;
    const x = ex[best.i]!.e;
    const kind = best.score === 1 && best.back === 1 ? 'same' : best.score >= SAME_MIN && best.back >= 0.7 ? 'same' : 'similar';
    // A short part (a title, one line: < SHORT_PARTS phrases) shares most words with
    // many neighbours ("Waktu trading Emas" ~ "Waktu trading XAUUSD") — flag it only when identical.
    if (kind === 'similar' && sh.size < SHORT_PARTS) return;
    matches.push({ index, newHeading: p.heading, newPreview: preview(p.text), source: x.source, category: x.category, heading: x.heading, preview: preview(x.text), chunkId: x.id, kind, score: Math.round(best.score * 100) / 100 });
  });
  const bySrc = new Map<string, { source: string; category: string | null; same: number; similar: number }>();
  for (const m of matches) {
    const r = bySrc.get(m.source) ?? { source: m.source, category: m.category, same: 0, similar: 0 };
    r[m.kind]++; bySrc.set(m.source, r);
  }
  return {
    parts: parts.length,
    same: matches.filter((m) => m.kind === 'same').length,
    similar: matches.filter((m) => m.kind === 'similar').length,
    bySource: [...bySrc.values()].sort((a, b) => b.same + b.similar - (a.same + a.similar)),
    matches: matches.sort((a, b) => b.score - a.score).slice(0, 30),
  };
}

/**
 * Report for an upload to `market` under `source`. Existing chunks of the SAME
 * source are left out of the comparison (the upload replaces them) and
 * reported as `replaces`. Screenshot captions are not compared.
 */
export async function checkKnowledgeDuplicates(market: string, source: string, parts: KbChunkIn[]): Promise<KbDupReport> {
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code = $1', [market.toUpperCase()])).rows[0]?.id;
  if (marketId == null) return { parts: parts.length, same: 0, similar: 0, bySource: [], matches: [], replaces: null };
  const { rows } = await conn.query<{ id: number; source_file: string; heading: string | null; chunk_text: string; category: string | null }>(
    `SELECT id, source_file, heading, chunk_text, category FROM sop_chunks
      WHERE market_id = $1 AND COALESCE(category, '') <> 'screenshot'`, [marketId]);
  const src = source.trim();
  const own = rows.filter((r) => r.source_file === src);
  const others = rows.filter((r) => r.source_file !== src).map((r) => ({ id: r.id, source: r.source_file, heading: r.heading, text: r.chunk_text, category: r.category }));
  return { ...compareKnowledge(parts, others), replaces: own.length ? { source: src, chunks: own.length } : null };
}

/** Anything worth asking the user about. */
export const hasKbDuplicates = (r: KbDupReport) => r.same + r.similar > 0 || !!r.replaces;

// ── Answer variants (QA 2026-12-08) ──────────────────────────────────────────
// "Same question, different answer (sales-oriented version)" was only offered
// cancel / upload-anyway. A variant is kept ON PURPOSE next to the existing
// answer: saved under its own source name (never replaces the original) and
// each chunk opens with a tag telling the AI that other answers to the same
// question exist and when this one fits. Retrieval is unchanged — the AI sees
// the tag inside the chunk text and picks the fitting answer.
export interface KbVariant { label: string; when?: string | null }

/** Cleaned variant, or an error message. */
export function sanitizeVariant(v: unknown): KbVariant | string | null {
  if (v == null || v === '') return null;
  const o = (typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const label = String(o.label ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!label) return 'Isi nama varian (mis. "Sales").';
  const when = String(o.when ?? '').replace(/\s+/g, ' ').trim().slice(0, 200) || null;
  return { label, when };
}

/** "faq-deposit — varian Sales": the variant's own source (re-saving the same label updates it). */
export const variantSource = (source: string, v: KbVariant) => `${source.trim()} — varian ${v.label}`;

/** The tag every chunk of a variant starts with (English: the pipeline works in English). */
export const variantTag = (v: KbVariant) =>
  `[Answer variant "${v.label}"${v.when ? ` — use when: ${v.when}` : ''}. Other answers to the same question exist in the knowledge base; use the one that best fits this customer's situation.]`;

/** Prefix the variant tag onto every chunk of `source` (after ingest). */
export async function tagVariantChunks(market: string, source: string, v: KbVariant): Promise<number> {
  const conn = await db();
  const tag = variantTag(v);
  const r = await conn.query(
    `UPDATE sop_chunks SET chunk_text = $3 || E'\\n' || chunk_text
      WHERE market_id = (SELECT id FROM markets WHERE code = $1) AND source_file = $2 AND left(chunk_text, 17) <> '[Answer variant "'`,
    [market.toUpperCase(), source, tag]);
  return r.rowCount ?? 0;
}

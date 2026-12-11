// FAQ fast path store (owner 2026-11-17: "target under 3 seconds").
//
// An uploaded FAQ sheet (CSV with a question column and an answer column) is
// ALSO stored as exact question → approved-answer pairs. A customer message
// that is one of those questions — every Suggested Services button sends the
// FAQ title verbatim — or a very close paraphrase gets that approved answer
// directly (src/pipeline/stages/faq-fast.ts), skipping translate / intent /
// rerank / generate / judges (~8 s → ~1 s).
//
// GUARD (rule 4c): only APPROVED rows are stored — when the sheet has a status
// column, a row needs an approved-looking status ("Sudah Revisi", "Approved",
// "Final"…) and is dropped on "Hold" / "Tidak Perlu" / "Draft" / blank.
// Protects against: unreviewed answers going to customers word-for-word.
// False trigger: an approved row with an unusual status word ("Live") — add
// the word to APPROVED_RE, or clear the status column. Bypass: a sheet with no
// status column stores every row that has an answer.
import * as XLSX from 'xlsx';
import { db } from '../db/pool.js';
import { llm } from '../llm/index.js';
import { recordLlmCall } from '../llm/budget.js';

export interface FaqPair { category: string | null; question: string; answer: string }
export interface FaqEntry { id: number; question: string; answer: string; lang: string | null; sourceFile: string; vec: number[] | null; norm: string }

const QUESTION_COL = /^(title|judul|question|pertanyaan|faq|q)$/i;
const QUESTION_COL_LOOSE = /(question|pertanyaan|title|judul)/i;
const ANSWER_COL = /(answer|jawaban|content|konten|isi|response)/i;
const CATEGORY_COL = /(category|kategori|topic|topik)/i;
const STATUS_COL = /^status$/i;
const APPROVED_RE = /(sudah|revisi|approved|approve|final|done|ok\b|aktif|active|publish|siap)/i;
const SKIP_RE = /(tidak perlu|hold|draft|pending|belum|reject|tolak|no faq)/i;

export function normalizeQuestion(s: string): string {
  return s.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Approved question/answer pairs of a CSV FAQ sheet ([] when it doesn't look like one). */
export function extractFaqPairs(csvText: string): FaqPair[] {
  const wb = XLSX.read(csvText.replace(/^﻿/, ''), { type: 'string', raw: true });
  const ws = wb.Sheets[wb.SheetNames[0]!];
  if (!ws) return [];
  const rows = XLSX.utils.sheet_to_json<string[]>(ws, { header: 1, raw: false, defval: '', blankrows: false });
  if (rows.length < 2) return [];
  const head = rows[0]!.map((h) => String(h ?? '').trim());
  const qi = head.findIndex((h) => QUESTION_COL.test(h)) >= 0 ? head.findIndex((h) => QUESTION_COL.test(h)) : head.findIndex((h) => QUESTION_COL_LOOSE.test(h));
  // The first answer-like column (a sheet with "Content (Service)" and
  // "Content (Sales)" uses the first — the service answer).
  const ai = head.findIndex((h, i) => i !== qi && ANSWER_COL.test(h));
  if (qi < 0 || ai < 0) return [];
  const ci = head.findIndex((h, i) => i !== qi && i !== ai && CATEGORY_COL.test(h));
  const si = head.findIndex((h) => STATUS_COL.test(h));
  const out: FaqPair[] = [];
  const seen = new Set<string>();
  for (const r of rows.slice(1)) {
    const question = String(r[qi] ?? '').replace(/\s+/g, ' ').trim();
    const answer = String(r[ai] ?? '').replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!question || !answer) continue;
    if (si >= 0) {
      const st = String(r[si] ?? '').trim();
      if (!st || SKIP_RE.test(st) || !APPROVED_RE.test(st)) continue;
    }
    const norm = normalizeQuestion(question);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push({ category: ci >= 0 ? String(r[ci] ?? '').trim() || null : null, question, answer });
  }
  return out;
}

// In-memory per market: a market has tens to a few hundred entries.
const cache = new Map<number, { at: number; entries: FaqEntry[] }>();
const TTL_MS = 60_000;
export function clearFaqCache(): void { cache.clear(); }

async function loadEntries(marketId: number): Promise<FaqEntry[]> {
  const hit = cache.get(marketId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.entries;
  const { rows } = await (await db()).query<{ id: number; question: string; question_norm: string; answer: string; lang: string | null; source_file: string; embedding: string | null }>(
    'SELECT id, question, question_norm, answer, lang, source_file, embedding FROM faq_entries WHERE market_id = $1 ORDER BY id', [marketId]);
  const entries = rows.map((r) => {
    let vec: number[] | null = null;
    try { vec = r.embedding ? (JSON.parse(r.embedding) as number[]) : null; } catch { vec = null; }
    return { id: r.id, question: r.question, answer: r.answer, lang: r.lang, sourceFile: r.source_file, vec, norm: r.question_norm };
  });
  cache.set(marketId, { at: Date.now(), entries });
  return entries;
}

export async function hasFaqEntries(marketId: number): Promise<boolean> {
  return (await loadEntries(marketId)).length > 0;
}

/** Replace a source file's FAQ pairs for a market (embeds every question). */
export async function replaceFaqEntries(marketId: number, sourceFile: string, pairs: FaqPair[], lang: string | null): Promise<number> {
  const conn = await db();
  const vectors: Array<number[] | null> = new Array(pairs.length).fill(null);
  for (let i = 0; i < pairs.length; i += 96) {
    const batch = pairs.slice(i, i + 96).map((p) => p.question);
    const r = await llm().embed(batch);
    r.vectors.forEach((v, j) => { vectors[i + j] = v?.length ? v : null; });
  }
  await conn.query('DELETE FROM faq_entries WHERE market_id = $1 AND source_file = $2', [marketId, sourceFile]);
  for (let i = 0; i < pairs.length; i++) {
    const p = pairs[i]!;
    await conn.query(
      'INSERT INTO faq_entries (market_id, source_file, category, question, question_norm, answer, lang, embedding) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [marketId, sourceFile, p.category, p.question, normalizeQuestion(p.question), p.answer, lang, vectors[i] ? JSON.stringify(vectors[i]) : null]);
  }
  cache.delete(marketId);
  return pairs.length;
}

function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length && i < b.length; i++) { dot += a[i]! * b[i]!; na += a[i]! * a[i]!; nb += b[i]! * b[i]!; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export interface FaqMatch { entry: FaqEntry; score: number; margin: number; exact: boolean }

/** Best FAQ question for `text`: exact (normalised) match first, else embedding similarity. */
export async function matchFaq(marketId: number, text: string, conversationId: number | null): Promise<FaqMatch | null> {
  const entries = await loadEntries(marketId);
  if (!entries.length) return null;
  const norm = normalizeQuestion(text);
  if (!norm) return null;
  const exact = entries.find((e) => e.norm === norm);
  if (exact) return { entry: exact, score: 1, margin: 1, exact: true };
  const withVec = entries.filter((e) => e.vec);
  if (!withVec.length) return null;
  const r = await llm().embed([text.slice(0, 500)]);
  if (conversationId != null) await recordLlmCall({ conversationId, stage: 'faq_match', model: 'embedding', usage: r.usage }).catch(() => {});
  const q = r.vectors[0];
  if (!q?.length) return null;
  let best: FaqEntry | null = null, s1 = -1, s2 = -1;
  for (const e of withVec) {
    const s = cosine(q, e.vec!);
    if (s > s1) { s2 = s1; s1 = s; best = e; } else if (s > s2) s2 = s;
  }
  return best ? { entry: best, score: s1, margin: s1 - Math.max(s2, 0), exact: false } : null;
}

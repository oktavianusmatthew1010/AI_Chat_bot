// Knowledge Base search with duplicate flags (owner 2026-12-10: "buatkan search
// untuk knowledge base … agar user bisa tau ada yang duplicate atau tidak, misal
// search deposit muncul 2 lalu infokan juga ada di file faq apa").
//
// Searches one market's knowledge — the retrieval chunks (sop_chunks) and the
// FAQ fast-path pairs (faq_entries) — for every word of the query, and tells
// for each hit which file it comes from. Hits that say the same thing are put
// in one duplicate group, so the user sees "deposit" answered in two files.
//
// Duplicate rule (same deterministic word-phrase overlap as kb-dedupe.ts, no
// LLM): same question/heading after normalising → "same"; ≥ 90 % of the
// shorter text's 3-word phrases in the other (and ≥ 70 % back) → "same";
// ≥ 60 % → "similar". A FAQ pair and the chunk the same upload made from it
// (same file, same question) are ONE entry, not a duplicate.
import { db } from '../db/pool.js';
import { normKb } from './kb-dedupe.js';

export interface KbSearchItem {
  id: string;                       // "c:<chunk id>" or "f:<faq id>"
  source: string; category: string | null; company: string | null;
  title: string | null;             // FAQ question or chunk heading
  snippet: string;                  // text around the first match
  dup: number | null;               // duplicate group id (index into groups)
}
export interface KbSearchGroup { id: number; kind: 'same' | 'similar'; items: string[]; sources: string[] }
export interface KbSearchResult {
  query: string; total: number; truncated: boolean;
  items: KbSearchItem[];
  sources: Array<{ source: string; category: string | null; hits: number }>;
  groups: KbSearchGroup[];
}

const MAX_ROWS = 300;
const esc = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

export function queryTerms(q: string): string[] {
  return [...new Set(normKb(q).split(' ').filter((w) => w.length >= 2))].slice(0, 6);
}

export function snippetAround(text: string, terms: string[], width = 220): string {
  const t = text.replace(/\s+/g, ' ').trim();
  const low = t.toLowerCase();
  let at = -1;
  for (const w of terms) { const i = low.indexOf(w); if (i >= 0 && (at < 0 || i < at)) at = i; }
  if (at < 0 || t.length <= width) return t.length > width ? `${t.slice(0, width)}…` : t;
  const start = Math.max(0, at - Math.floor(width / 3));
  const end = Math.min(t.length, start + width);
  return `${start > 0 ? '…' : ''}${t.slice(start, end)}${end < t.length ? '…' : ''}`;
}

function shingles(norm: string): Set<string> {
  const w = norm ? norm.split(' ') : [];
  const out = new Set<string>();
  if (w.length < 3) { if (w.length) out.add(w.join(' ')); return out; }
  for (let i = 0; i + 3 <= w.length; i++) out.add(`${w[i]} ${w[i + 1]} ${w[i + 2]}`);
  return out;
}

export interface Hit { id: string; source: string; category: string | null; company: string | null; title: string | null; text: string; faq: boolean }

/** Pure (unit-tested): merge FAQ/chunk twins, then group duplicates. */
export function groupDuplicates(hits: Hit[]): { items: Hit[]; groups: Array<{ kind: 'same' | 'similar'; idx: number[] }> } {
  // 1. A FAQ pair + the chunk made from it in the same file = one entry (keep the FAQ).
  const key = (h: Hit) => `${h.source}\u0000${normKb(h.title ?? '')}`;
  const faqKeys = new Set(hits.filter((h) => h.faq && h.title).map(key));
  const items = hits.filter((h) => h.faq || !h.title || !faqKeys.has(key(h)));
  // 2. Union-find over pairs that are the same / similar.
  const parent = items.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const kindOf = new Map<number, 'same' | 'similar'>();
  const prep = items.map((h) => {
    const nt = normKb(h.title ?? '');
    const body = normKb(h.text);
    return { nt, sh: shingles(body) };
  });
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      // One upload stores a CSV/FAQ twice (Q&A pairs + section chunks), so a FAQ pair
      // vs a chunk of the SAME file is that file's own copy, not a duplicate.
      if (items[i]!.source === items[j]!.source && items[i]!.faq !== items[j]!.faq) continue;
      const a = prep[i]!, b = prep[j]!;
      let kind: 'same' | 'similar' | null = null;
      if (a.nt && a.nt.split(' ').length >= 3 && a.nt === b.nt) kind = 'same';
      else {
        const [s, l] = a.sh.size <= b.sh.size ? [a.sh, b.sh] : [b.sh, a.sh];
        if (s.size >= 8) {
          let h = 0; for (const x of s) if (l.has(x)) h++;
          const fw = h / s.size, back = h / Math.max(1, l.size);
          if (fw >= 0.9 && back >= 0.7) kind = 'same';
          else if (fw >= 0.6) kind = 'similar';
        }
      }
      if (!kind) continue;
      const ri = find(i), rj = find(j);
      const k = kindOf.get(ri) === 'similar' || kindOf.get(rj) === 'similar' || kind === 'similar' ? 'similar' : 'same';
      parent[ri] = rj; kindOf.set(rj, k);
    }
  }
  const byRoot = new Map<number, number[]>();
  items.forEach((_, i) => { const r = find(i); const l = byRoot.get(r); if (l) l.push(i); else byRoot.set(r, [i]); });
  const groups = [...byRoot.entries()].filter(([, l]) => l.length > 1).map(([r, idx]) => ({ kind: kindOf.get(r) ?? 'same', idx }));
  return { items, groups };
}

export async function searchKnowledge(market: string, q: string): Promise<KbSearchResult> {
  const terms = queryTerms(q);
  const empty: KbSearchResult = { query: q, total: 0, truncated: false, items: [], sources: [], groups: [] };
  if (!terms.length) return empty;
  const conn = await db();
  const marketId = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code = $1', [market.toUpperCase()])).rows[0]?.id;
  if (marketId == null) return empty;
  const pats = terms.map((t) => `%${esc(t)}%`);
  // Every term must appear (AND), in the heading/question or the body.
  const condC = terms.map((_, i) => `(coalesce(heading,'') || ' ' || chunk_text) ILIKE $${i + 2}`).join(' AND ');
  const condF = terms.map((_, i) => `(question || ' ' || answer) ILIKE $${i + 2}`).join(' AND ');
  const [chunks, faqs] = await Promise.all([
    conn.query<{ id: number; source_file: string | null; category: string | null; company: string | null; heading: string | null; chunk_text: string }>(
      `SELECT id, source_file, category, company, heading, chunk_text FROM sop_chunks WHERE market_id = $1 AND ${condC} ORDER BY source_file, id LIMIT ${MAX_ROWS + 1}`, [marketId, ...pats]),
    conn.query<{ id: number; source_file: string | null; category: string | null; question: string; answer: string }>(
      `SELECT id, source_file, category, question, answer FROM faq_entries WHERE market_id = $1 AND ${condF} ORDER BY source_file, id LIMIT ${MAX_ROWS + 1}`, [marketId, ...pats]),
  ]);
  const truncated = chunks.rows.length > MAX_ROWS || faqs.rows.length > MAX_ROWS;
  const hits: Hit[] = [
    ...faqs.rows.slice(0, MAX_ROWS).map((r) => ({ id: `f:${r.id}`, source: r.source_file ?? '(tanpa nama)', category: r.category, company: null, title: r.question, text: `${r.question}\n${r.answer}`, faq: true })),
    ...chunks.rows.slice(0, MAX_ROWS).map((r) => ({ id: `c:${r.id}`, source: r.source_file ?? '(tanpa nama)', category: r.category, company: r.company, title: r.heading, text: r.chunk_text, faq: false })),
  ];
  const { items, groups } = groupDuplicates(hits);
  const groupOf = new Map<number, number>();
  groups.forEach((g, gi) => g.idx.forEach((i) => groupOf.set(i, gi)));
  const out: KbSearchItem[] = items.map((h, i) => ({
    id: h.id, source: h.source, category: h.category, company: h.company, title: h.title,
    snippet: snippetAround(h.faq ? h.text.slice((h.title ?? '').length).trim() || h.text : h.text, terms),
    dup: groupOf.get(i) ?? null,
  }));
  // Duplicates first, then by file.
  const order = out.map((x, i) => ({ x, i })).sort((a, b) => (a.x.dup ?? 1e9) - (b.x.dup ?? 1e9) || a.x.source.localeCompare(b.x.source) || a.i - b.i).map((o) => o.x);
  const srcMap = new Map<string, { source: string; category: string | null; hits: number }>();
  for (const it of out) { const s = srcMap.get(it.source) ?? { source: it.source, category: it.category, hits: 0 }; s.hits++; srcMap.set(it.source, s); }
  return {
    query: q, total: out.length, truncated,
    items: order,
    sources: [...srcMap.values()].sort((a, b) => b.hits - a.hits),
    groups: groups.map((g, gi) => ({ id: gi, kind: g.kind, items: g.idx.map((i) => items[i]!.id), sources: [...new Set(g.idx.map((i) => items[i]!.source))] })),
  };
}

// "Sync with Codary" (owner request 2026-10-05): after CS edits a script in
// Codary, pull the new wording into our knowledge (sop_chunks rows whose
// source_file is `codary:*`). The original import wasn't structural (headings
// were curated — "DEPOSIT GENERAL — HOW TO DEPOSIT GCASH" — and don't map 1:1
// to Codary's section/subtab names), so each local chunk is matched to Codary
// by CONTENT: the most similar Codary text in the same language (and, for a
// brand copy, the same brand's subtab). Then:
//   identical            → unchanged
//   similar ≥ MIN_SIM    → Codary was edited → our copy is updated in place
//                          (same id + heading, so linked screenshots stay)
//   below MIN_SIM        → reported as "not matched", never touched
// GUARDS (rule 4c):
//  - Codary text with blanks ([XXXX], [AGENT], XXXXX) is never copied in — our
//    copy may hold the filled-in version. Reported as "needs manual review".
//    False trigger: a script that really means a literal "XXXX" — edit it here.
//  - Inactive-promotion categories (INACTIVE_CODARY_CATEGORY_IDS) are skipped.
//  - Owner corrections (`fix:*` sources) are never touched — training wins.
//  - Nothing is created or deleted; only text of matched chunks changes.
// Bypass: edit the chunk on the Knowledge Base page instead.
import { db } from '../db/pool.js';
import { llm } from '../llm/index.js';
import { logger } from '../lib/logger.js';
import { listCategories, listPages, listSections, listSubtabs, listVariantsDetailed, listBrands, listTeams, INACTIVE_CODARY_CATEGORY_IDS } from '../connectors/codary/client.js';
import { codaryTeamFor } from '../retrieval/codary-market.js';
import { hasPlaceholder } from '../pipeline/stages/gate.js';

const MIN_SIM = 0.72;
const BATCH = 80;

export interface CodarySyncChange {
  chunkId: number; source: string; heading: string | null; company: string | null; lang: string;
  similarity: number; before: string; after: string; codaryWhere: string;
  /** Pre-ticked: Codary was edited after our copy, and the texts are close in content and length. */
  recommended: boolean; reason: string;
  codaryEditedAt: string | null; ourCopyAt: string;
}
export interface CodarySyncResult {
  checked: number; unchanged: number;
  changes: CodarySyncChange[];          // would be / were applied
  needsReview: CodarySyncChange[];      // Codary text has blanks — not copied
  unmatched: Array<{ chunkId: number; source: string; heading: string | null; company: string | null; lang: string; bestSimilarity: number }>;
  applied: boolean; appliedIds?: number[]; codaryTexts: number; ms: number;
}

const norm = (s: string): string => s.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
const key = (s: string): string => norm(s).toLowerCase().replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ');
// Dice coefficient on character trigrams of the normalised text.
function grams(s: string): Map<string, number> {
  const t = ` ${key(s)} `; const m = new Map<string, number>();
  for (let i = 0; i < t.length - 2; i++) { const g = t.slice(i, i + 3); m.set(g, (m.get(g) ?? 0) + 1); }
  return m;
}
function dice(a: Map<string, number>, b: Map<string, number>, na: number, nb: number): number {
  if (!na || !nb) return 0;
  let inter = 0;
  for (const [g, n] of a) { const o = b.get(g); if (o) inter += Math.min(n, o); }
  return (2 * inter) / (na + nb);
}
const total = (m: Map<string, number>): number => { let n = 0; for (const v of m.values()) n += v; return n; };
const langOf = (codaryLang: string, body: string): 'en' | 'tl' | null => {
  const l = codaryLang.toLowerCase();
  if (l === 'english') return 'en';
  if (l === 'tagalog') return 'tl';
  if (/extra/.test(l)) return /^(bilang|mangyaring|pakitandaan|tandaan)\b|\b(ng|ang|mga|iyong|ninyo)\b/i.test(body.trim().slice(0, 80)) ? 'tl' : 'en';
  return null;
};

interface Cand { text: string; lang: 'en' | 'tl'; brand: string | null; where: string; question: string; editedAt: number; g: Map<string, number>; n: number }

// teamId = the market's own Codary team (PHP / BDT / PKR / MXN) — a PH chunk
// must never be "synced" to another market's look-alike text.
async function loadCodary(teamId: number | null): Promise<Cand[]> {
  const cats = (await listCategories(teamId)).filter((c) => !INACTIVE_CODARY_CATEGORY_IDS.includes(c.id));
  const pages = (await Promise.all(cats.map((c) => listPages(c.id)))).flat();
  const pageName = new Map(pages.map((p) => [p.id, p.name]));
  const sections = [];
  for (let i = 0; i < pages.length; i += BATCH) sections.push(...await listSections(pages.slice(i, i + BATCH).map((p) => p.id)));
  const secById = new Map(sections.map((s) => [s.id, s]));
  const ids = sections.map((s) => s.id);
  const subtabs = []; const variants = [];
  for (let i = 0; i < ids.length; i += BATCH) {
    const part = ids.slice(i, i + BATCH);
    const [st, vs] = await Promise.all([listSubtabs(part), listVariantsDetailed(part)]);
    subtabs.push(...st); variants.push(...vs);
  }
  const subName = new Map(subtabs.map((s) => [s.id, s.name]));
  const brands = new Map((await listBrands().catch(() => [])).map((b) => [b.id, b.name]));
  const out: Cand[] = [];
  // Plain bodies, plus "body + Extra miles" for the same section/subtab/brand
  // (an import joined a scenario's closing paragraph onto its answer).
  const groups = new Map<string, { en?: string; tl?: string; xen?: string; xtl?: string; brand: string | null; where: string; question: string; editedAt: number }>();
  for (const v of variants) {
    if (v.hidden) continue;
    const body = (v.body ?? '').trim();
    if (!body) continue;
    const editedAt = v.content_updated_at ? Date.parse(v.content_updated_at) || 0 : 0;
    const lang = langOf(v.language ?? '', body);
    if (!lang) continue;
    const sec = secById.get(v.section_id);
    const sub = v.subtab_id != null ? subName.get(v.subtab_id) ?? null : null;
    const brand = v.brand_id != null ? brands.get(v.brand_id) ?? null : null;
    const where = [sec ? pageName.get(sec.page_id) : null, sec?.name, sub].filter(Boolean).join(' › ');
    const question = [sec?.name, sub].filter(Boolean).join(' — ');
    const isExtra = /extra/i.test(v.language ?? '');
    if (!isExtra) out.push({ text: body, lang, brand: brand ?? sub, where, question, editedAt, g: new Map(), n: 0 });
    const gk = `${v.section_id}|${v.subtab_id ?? ''}|${v.brand_id ?? ''}`;
    const g = groups.get(gk) ?? { brand: brand ?? sub, where, question, editedAt: 0 };
    g.editedAt = Math.max(g.editedAt, editedAt);
    if (isExtra) { if (lang === 'en') g.xen = body; else g.xtl = body; } else { if (lang === 'en') g.en = body; else g.tl = body; }
    groups.set(gk, g);
  }
  for (const g of groups.values()) {
    if (g.en && g.xen) out.push({ text: `${g.en}\n\n${g.xen}`, lang: 'en', brand: g.brand, where: `${g.where} (+ Extra miles)`, question: g.question, editedAt: g.editedAt, g: new Map(), n: 0 });
    if (g.tl && g.xtl) out.push({ text: `${g.tl}\n\n${g.xtl}`, lang: 'tl', brand: g.brand, where: `${g.where} (+ Extra miles)`, question: g.question, editedAt: g.editedAt, g: new Map(), n: 0 });
  }
  for (const c of out) { c.g = grams(c.text); c.n = total(c.g); }
  return out;
}

// apply = false → preview. apply = true → apply `onlyIds` (the ticked rows), or every recommended change when onlyIds is omitted.
export async function syncCodary(market: string, opts: { apply: boolean; onlyIds?: number[] }): Promise<CodarySyncResult> {
  const t0 = Date.now();
  const conn = await db();
  const mk = (await conn.query<{ id: number; name: string }>('SELECT id, name FROM markets WHERE code = $1', [market.toUpperCase()])).rows[0];
  if (mk == null) throw new Error(`market ${market} not found`);
  const mid = mk.id;
  const teams = await listTeams();
  const cands = await loadCodary(codaryTeamFor(mk.name, teams) ?? codaryTeamFor(market, teams));
  const exact = new Map<string, Cand>();
  for (const c of cands) exact.set(`${c.lang}|${key(c.text)}`, c);
  const chunks = (await conn.query<{ id: number; source_file: string; heading: string | null; company: string | null; lang: string; chunk_text: string; copy_at: Date }>(
    `SELECT id, source_file, heading, company, lang, chunk_text, COALESCE(codary_synced_at, created_at) copy_at FROM sop_chunks WHERE market_id = $1 AND source_file LIKE 'codary:%' ORDER BY id`, [mid],
  )).rows;
  const res: CodarySyncResult = { checked: chunks.length, unchanged: 0, changes: [], needsReview: [], unmatched: [], applied: false, codaryTexts: cands.length, ms: 0 };
  const chosen = new Map<number, Cand>();
  for (const ch of chunks) {
    const lang = ch.lang === 'tl' ? 'tl' : 'en';
    if (exact.has(`${lang}|${key(ch.chunk_text)}`)) { res.unchanged++; continue; }
    const g = grams(ch.chunk_text); const n = total(g);
    const brandUp = ch.company?.toUpperCase() ?? null;
    let best: Cand | null = null; let bestS = 0;
    for (const c of cands) {
      if (c.lang !== lang) continue;
      // A brand copy only matches that brand's text (or a generic one); a
      // generic chunk prefers generic text (small penalty for brand copies).
      const cb = c.brand?.toUpperCase() ?? null;
      const isBrandTab = cb != null && /^[A-Z0-9]+$/.test(cb.replace(/\s/g, '')) && cb.length <= 12;
      if (brandUp && isBrandTab && cb !== brandUp) continue;
      let s = dice(g, c.g, n, c.n);
      if (!brandUp && isBrandTab) s -= 0.02;
      if (brandUp && cb === brandUp) s += 0.02;
      if (s > bestS) { bestS = s; best = c; }
    }
    const sim = Math.round(Math.min(1, bestS) * 1000) / 1000;
    if (!best || bestS < MIN_SIM) {
      res.unmatched.push({ chunkId: ch.id, source: ch.source_file, heading: ch.heading, company: ch.company, lang, bestSimilarity: sim });
      continue;
    }
    if (key(best.text) === key(ch.chunk_text)) { res.unchanged++; continue; }
    const copyAt = new Date(ch.copy_at).getTime();
    const ratio = norm(best.text).length / Math.max(1, norm(ch.chunk_text).length);
    const codaryNewer = best.editedAt > copyAt;
    const close = sim >= 0.8 && ratio >= 0.6 && ratio <= 1.6;
    const reason = !codaryNewer
      ? 'Our copy is newer than Codary’s last edit — the difference may be our own fix'
      : !close ? (ratio < 0.6 ? 'Codary’s text is much shorter — our copy may combine several Codary pieces' : ratio > 1.6 ? 'Codary’s text is much longer' : 'Texts differ a lot — check it is the same script')
        : 'Edited in Codary after our copy';
    const change: CodarySyncChange = { chunkId: ch.id, source: ch.source_file, heading: ch.heading, company: ch.company, lang, similarity: sim, before: ch.chunk_text, after: norm(best.text), codaryWhere: best.where,
      recommended: codaryNewer && close, reason, codaryEditedAt: best.editedAt ? new Date(best.editedAt).toISOString() : null, ourCopyAt: new Date(copyAt).toISOString() };
    if (hasPlaceholder(best.text) && !hasPlaceholder(ch.chunk_text)) { res.needsReview.push(change); continue; }
    res.changes.push(change);
    chosen.set(ch.id, best);
  }
  const toApply = opts.apply ? res.changes.filter((c) => (opts.onlyIds ? opts.onlyIds.includes(c.chunkId) : c.recommended)) : [];
  if (toApply.length) {
    // Re-embed on heading + Codary's own question wording + the new answer.
    for (let i = 0; i < toApply.length; i += 64) {
      const part = toApply.slice(i, i + 64);
      const { vectors } = await llm().embed(part.map((c) => [c.heading, chosen.get(c.chunkId)?.question, c.after].filter(Boolean).join('\n\n')));
      for (let j = 0; j < part.length; j++) {
        const c = part[j]!; const v = vectors[j] ?? [];
        await conn.query(
          `UPDATE sop_chunks SET chunk_text = $2, embedding = $3, embedding_vector = $4::vector, codary_synced_at = NOW() WHERE id = $1 AND source_file LIKE 'codary:%'`,
          [c.chunkId, c.after, JSON.stringify(v), `[${v.join(',')}]`],
        );
      }
    }
    res.applied = true;
    res.appliedIds = toApply.map((c) => c.chunkId);
    logger.info({ market, updated: toApply.length }, 'codary sync applied');
  }
  res.ms = Date.now() - t0;
  return res;
}

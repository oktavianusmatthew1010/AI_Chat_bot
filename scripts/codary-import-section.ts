// Import ONE Codary section's per-brand variants as verbatim `template` chunks
// for every brand at once. Codary keeps brand-specific copies of a scenario as
// subtabs named after the brand (YESPH, LUCKON, …); historically only WINMAYA's
// copy got ingested while every other brand's screenshot WAS ingested, so a
// how-to question on those brands fell through to a paraphrase with no image
// (L-033, L-089). Text-only: knowledge_media rows are never touched — the
// `--heading` you pass must be the media rows' heading prefix (everything
// before " — ENG"/" — TAG") or the screenshot will not attach.
//
//   tsx scripts/codary-import-section.ts --section 352 \
//     --source codary:daily-free-meaning \
//     --heading "DAILY FREE MEANING — HOW TO CLAIM DAILY FREE" \
//     [--market PH] [--replace] [--dry-run]
//
// Idempotent: brands that already have a chunk for (source, heading, company)
// are skipped unless --replace, which deletes those rows first (so a stale copy
// is refreshed to Codary's current text and re-embedded).
import { getSectionsByIds, getPagesByIds, listSubtabs, listVariants, INACTIVE_CODARY_CATEGORY_IDS } from '../src/connectors/codary/client.js';
import { upsertChunks } from '../src/retrieval/pgvector.js';
import { generateSearchQuestions } from '../src/ingest/refine.js';
import { getKnowledgeSynthQuestions } from '../src/config/store.js';
import { db } from '../src/db/pool.js';

type ChunkRow = { intent: string | null; lang: string; company: string; heading: string; text: string; embedText?: string; sourceFile: string; category: string };

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string): boolean => process.argv.includes(`--${name}`);

// Codary labels BOTH languages of the closing paragraph "Extra miles", so tell
// them apart by the text itself.
const TL_RE = /^(bilang|mangyaring|pakitandaan|tandaan)\b|\b(ng|ang|mga|iyong|ninyo)\b/i;
const extraLang = (body: string): 'en' | 'tl' => (TL_RE.test(body.trim().slice(0, 80)) ? 'tl' : 'en');

async function main(): Promise<void> {
  const sectionId = Number(arg('section'));
  const source = arg('source');
  const headingPrefix = arg('heading');
  const marketCode = (arg('market') ?? 'PH').toUpperCase();
  if (!sectionId || !source || !headingPrefix) {
    throw new Error('usage: --section <id> --source <source_file> --heading "<PAGE — SCENARIO>" [--market PH] [--replace] [--dry-run]');
  }
  const conn = await db();
  const market = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [marketCode])).rows[0];
  if (!market) throw new Error(`market ${marketCode} not found`);
  const companies = (await conn.query<{ name: string }>('SELECT name FROM companies WHERE market_id=$1', [market.id])).rows.map((r) => r.name);
  const byUpper = new Map(companies.map((c) => [c.toUpperCase(), c]));

  // GUARD: a section filed under an inactive-promotion category is never
  // imported (see INACTIVE_CODARY_CATEGORY_IDS). False trigger: a promo the
  // owner reactivated but left in that category — move it back to an active
  // category in Codary, or pass --allow-inactive.
  const section = (await getSectionsByIds([sectionId]))[0];
  const page = section ? (await getPagesByIds([section.page_id]))[0] : undefined;
  if (page && INACTIVE_CODARY_CATEGORY_IDS.includes(page.category_id) && !flag('allow-inactive')) {
    throw new Error(`section ${sectionId} (${page.name}) is in an inactive-promotion Codary category ${page.category_id} — not imported (--allow-inactive to override)`);
  }

  const subtabs = await listSubtabs([sectionId]);
  const subtabName = new Map(subtabs.map((s) => [s.id, s.name]));
  const variants = await listVariants([sectionId]);

  const perBrand = new Map<string, { en?: string; tl?: string; extraEn?: string; extraTl?: string }>();
  for (const v of variants) {
    const tab = v.subtab_id != null ? subtabName.get(v.subtab_id) : undefined;
    const company = tab ? byUpper.get(tab.toUpperCase()) : undefined;
    if (!company) continue; // a question-titled subtab, not a brand
    const body = (v.body ?? '').trim();
    if (!body) continue;
    const g = perBrand.get(company) ?? {};
    const lang = (v.language ?? '').toLowerCase();
    if (lang === 'english') g.en = body;
    else if (lang === 'tagalog') g.tl = body;
    else if (/extra/.test(lang)) {
      if (extraLang(body) === 'tl') g.extraTl = body;
      else g.extraEn = body;
    }
    perBrand.set(company, g);
  }

  const rows: ChunkRow[] = [];
  for (const [company, g] of perBrand) {
    if (g.en) rows.push({ intent: null, lang: 'en', company, heading: `${headingPrefix} — ENG`, text: g.extraEn ? `${g.en}\n\n${g.extraEn}` : g.en, sourceFile: source, category: 'template' });
    if (g.tl) rows.push({ intent: null, lang: 'tl', company, heading: `${headingPrefix} — TAG`, text: g.extraTl ? `${g.tl}\n\n${g.extraTl}` : g.tl, sourceFile: source, category: 'template' });
  }
  rows.sort((a, b) => a.company.localeCompare(b.company) || a.lang.localeCompare(b.lang));

  // Embed the way src/ingest/knowledge.ts does — synthetic customer phrasings
  // alongside the answer — plus Codary's own section title, which is already
  // written as the customer's question ("Member Asking How to Claim …"). The
  // bare answer body alone embeds too far from the question to clear the
  // template-match threshold (confirmed 2026-09-17: 0.646 vs 0.7 for
  // "How to Claim the Daily Free Reward"), so the verbatim template path
  // never fired and the reply fell to an LLM paraphrase that dropped the link.
  const sectionTitle = (await getSectionsByIds([sectionId]))[0]?.name ?? '';
  const synth = await getKnowledgeSynthQuestions(marketCode);
  const qs = synth ? await generateSearchQuestions(rows.map((r) => r.text)) : [];
  // Loose procedural phrasings the LLM-generated questions did not cover
  // (confirmed 2026-09-17: with section title + synthetic questions the
  // HOW TO CLAIM DAILY FREE chunk still scored 0.544–0.697 for "daily free
  // claim" / "how to get daily free" / "where to claim daily free reward",
  // under the 0.7 template threshold). Derived from the heading's own verb +
  // noun, so it applies to every "… — HOW TO CLAIM/GET/JOIN X" scenario.
  const proc = headingPrefix.match(/HOW TO (CLAIM|GET|JOIN|ACCESS|OPEN|USE)\s+(.+)$/i);
  const noun = proc?.[2]?.trim().toLowerCase();
  const procEn = noun ? [`how to get ${noun}`, `how to claim ${noun}`, `how do I claim my ${noun} bonus?`, `how can I get the ${noun} reward?`, `where to claim ${noun}`, `${noun} claim`, `steps to claim ${noun}`, `paano i-claim ang ${noun}?`, `paano makuha ang ${noun}?`, `saan i-claim ang ${noun}?`] : [];
  rows.forEach((r, i) => {
    const parts = [sectionTitle, headingPrefix, procEn.length ? `Questions customers ask:\n${procEn.join('\n')}` : '', qs[i] ? qs[i] : '', r.text].filter(Boolean);
    r.embedText = parts.join('\n\n');
  });

  const existing = (await conn.query<{ id: number; company: string; heading: string }>(
    'SELECT id, company, heading FROM sop_chunks WHERE market_id=$1 AND source_file=$2 AND heading LIKE $3 AND company IS NOT NULL',
    [market.id, source, `${headingPrefix} — %`],
  )).rows;
  const key = (r: { company: string; heading: string }): string => `${r.company}|${r.heading}`;
  const have = new Set(existing.map(key));
  const replace = flag('replace');
  const toInsert = replace ? rows : rows.filter((r) => !have.has(key(r)));
  const toDelete = replace ? existing.filter((e) => rows.some((r) => key(r) === key(e))) : [];

  for (const r of rows) {
    const state = have.has(key(r)) ? (replace ? 'REPLACE' : 'skip   ') : 'insert ';
    console.log(`${state} ${r.company.padEnd(8)} ${r.heading}  (${r.text.length} chars)`);
  }
  const brandsInCodary = [...perBrand.keys()];
  const missing = companies.filter((c) => !brandsInCodary.includes(c));
  if (missing.length) console.log(`no Codary subtab for: ${missing.join(', ')} (served via company_content_aliases or the generic chunk)`);
  if (flag('dry-run')) {
    console.log(`dry-run: would insert ${toInsert.length}, delete ${toDelete.length}`);
    return;
  }
  // Insert (which embeds, and can fail on the embeddings call) BEFORE deleting
  // the rows being replaced, so a failed run never leaves a brand with no chunk.
  const n = await upsertChunks(market.id, toInsert);
  if (toDelete.length) await conn.query('DELETE FROM sop_chunks WHERE id = ANY($1::int[])', [toDelete.map((e) => e.id)]);
  console.log(`inserted ${n}, deleted ${toDelete.length}`);
}

main().then(() => process.exit(0)).catch((err) => {
  console.error(String(err));
  process.exit(1);
});

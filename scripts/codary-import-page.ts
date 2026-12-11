// Import ONE Codary page whose sections are generic (not per-brand) — every
// section × question subtab becomes a verbatim `template` chunk for all brands
// (company NULL), ENG and TAG. scripts/codary-import-section.ts only takes
// brand-named subtabs, so a page like PUMPKIN PATCH (subtabs "Main" and the
// member's questions) was never ingested and the AI asked "which Pumpkin Patch
// promotion?" instead of answering (owner 2026-10-26, #71642).
// A variant with a fill-in blank (₱[XXX]) is an agent's reply → `human_only`
// (out of AI retrieval, L-109).
//
//   tsx scripts/codary-import-page.ts --page 1033 --source codary:pumpkin-patch [--market PH] [--replace] [--dry-run] [--skip-sections 3621,…]
//
// --skip-sections: sections whose subtabs are brand copies (WINMAYA / LUCKPH …)
// — import those with codary-import-section.ts so each brand keeps its own
// text (e.g. its own Telegram link, 11.11 Mystery Rewards, ReqAI TKT-1081).
//
// Idempotent: headings already present for --source are skipped unless
// --replace (insert first, then delete the old rows).
import { getPagesByIds, listSections, listSubtabs, listVariants, INACTIVE_CODARY_CATEGORY_IDS } from '../src/connectors/codary/client.js';
import { upsertChunks } from '../src/retrieval/pgvector.js';
import { generateSearchQuestions } from '../src/ingest/refine.js';
import { db } from '../src/db/pool.js';

const arg = (n: string): string | undefined => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const flag = (n: string): boolean => process.argv.includes(`--${n}`);

async function main(): Promise<void> {
  const pageId = Number(arg('page')); const source = arg('source');
  const marketCode = (arg('market') ?? 'PH').toUpperCase();
  if (!pageId || !source) throw new Error('usage: --page <id> --source codary:<slug> [--market PH] [--replace] [--dry-run]');
  const conn = await db();
  const market = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code=$1', [marketCode])).rows[0];
  if (!market) throw new Error(`market ${marketCode} not found`);
  const page = (await getPagesByIds([pageId]))[0];
  if (!page) throw new Error(`Codary page ${pageId} not found`);
  if (INACTIVE_CODARY_CATEGORY_IDS.includes(page.category_id) && !flag('allow-inactive')) throw new Error(`page ${pageId} is in an inactive-promotion category — not imported`);
  const pageName = String((page as { title?: string; name?: string }).title ?? (page as { name?: string }).name ?? '').trim().toUpperCase();
  const skip = new Set((arg('skip-sections') ?? '').split(',').map((x) => Number(x.trim())).filter(Boolean));
  const sections = (await listSections([pageId])).filter((x) => !skip.has(x.id));
  const subtabs = await listSubtabs(sections.map((s) => s.id));
  const variants = await listVariants(sections.map((s) => s.id));
  type Row = { intent: null; lang: string; company: null; heading: string; text: string; embedText?: string; sourceFile: string; category: string; q: string };
  const rows: Row[] = [];
  for (const s of sections) {
    const title = String((s as { name?: string; title?: string }).name ?? (s as { title?: string }).title ?? '').replace(new RegExp(`^${pageName}\\s*[–—-]\\s*`, 'i'), '').replace(/^[–—-]\s*/, '').trim();
    for (const v of variants.filter((x) => x.section_id === s.id)) {
      const body = (v.body ?? '').trim(); if (!body) continue;
      const lang = /tagalog/i.test(v.language ?? '') ? 'tl' : /english/i.test(v.language ?? '') ? 'en' : null; if (!lang) continue;
      const tab = subtabs.find((t) => t.id === v.subtab_id)?.name?.trim();
      const scenario = tab && !/^main$/i.test(tab) && tab.toLowerCase() !== title.toLowerCase() ? `${title} — ${tab}` : title;
      rows.push({ intent: null, lang, company: null, heading: `${pageName} — ${scenario.toUpperCase()} — ${lang === 'tl' ? 'TAG' : 'ENG'}`, text: body, sourceFile: source,
        category: /\[\s*X+\s*\]/i.test(body) ? 'human_only' : 'template', q: [title, tab && !/^main$/i.test(tab) ? tab : ''].filter(Boolean).join('\n') });
    }
  }
  // Embedded with the member's question (section title + subtab) and synthetic
  // phrasings — the answer body alone embeds too far from how it is asked (see
  // codary-import-section.ts).
  const qs = await generateSearchQuestions(rows.map((r) => r.text));
  const noun = pageName.toLowerCase();
  const proc = [`how to join ${noun}`, `how to claim ${noun}`, `how to claim the ${noun} reward`, `paano sumali sa ${noun}`, `pano iclaim ang ${noun}`, `paano i-claim ang ${noun}`, `${noun} claim`];
  rows.forEach((r, i) => { r.embedText = [pageName, r.q, /JOIN|CREDITED/i.test(r.heading) ? `Questions customers ask:\n${proc.join('\n')}` : '', qs[i] ?? '', r.text].filter(Boolean).join('\n\n'); });
  const existing = (await conn.query<{ id: number; heading: string }>('SELECT id, heading FROM sop_chunks WHERE market_id=$1 AND source_file=$2', [market.id, source])).rows;
  const have = new Set(existing.map((e) => e.heading));
  const toInsert = flag('replace') ? rows : rows.filter((r) => !have.has(r.heading));
  for (const r of rows) console.log(`${have.has(r.heading) ? (flag('replace') ? 'REPLACE' : 'skip   ') : 'insert '} ${r.category.padEnd(10)} ${r.heading} (${r.text.length})`);
  if (flag('dry-run')) { console.log(`dry-run: would insert ${toInsert.length}`); return; }
  const n = await upsertChunks(market.id, toInsert.map(({ q: _q, ...r }) => r));
  if (flag('replace') && existing.length) await conn.query('DELETE FROM sop_chunks WHERE id = ANY($1::int[])', [existing.map((e) => e.id)]);
  console.log(`inserted ${n}${flag('replace') ? `, deleted ${existing.length}` : ''}`);
}
main().then(() => process.exit(0)).catch((err) => { console.error(String(err)); process.exit(1); });

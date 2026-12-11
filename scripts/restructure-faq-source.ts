// Rebuild a market's FAQ knowledge as one question per chunk (UAT 2026-12-02).
//
// The JavaFX FAQ PDF was ingested twice ("FAQ" and "Copy of FAQ CS - Copy of
// FAQ.pdf", 133 chunks each, ~24 differing only in wording) and cut into
// fixed-size chunks holding several questions each, so answers got mixed.
// This rebuilds the text from the stored chunks, splits it per "## question"
// (src/ingest/qa-split.ts), and replaces both sources with ONE source:
//   • knowledge chunks — one per question (+ synthetic customer phrasings);
//   • FAQ fast-path pairs — the exact FAQ answer for a matching question.
// The old rows are written to backups/ first (restore = re-insert that JSON).
//
//   dry run:  env -u OPENAI_API_KEY npx tsx scripts/restructure-faq-source.ts JAVA
//   apply:    env -u OPENAI_API_KEY npx tsx scripts/restructure-faq-source.ts JAVA --apply
import { writeFileSync, mkdirSync } from 'node:fs';
import { db } from '../src/db/pool.js';
import { splitQa, type QaPair } from '../src/ingest/qa-split.js';
import { upsertChunks } from '../src/retrieval/pgvector.js';
import { replaceFaqEntries } from '../src/retrieval/faq.js';
import { generateSearchQuestions } from '../src/ingest/refine.js';

const MARKET = (process.argv[2] ?? '').toUpperCase();
const APPLY = process.argv.includes('--apply');
const SOURCES = ['Copy of FAQ CS - Copy of FAQ.pdf', 'FAQ']; // first = preferred wording
const NEW_SOURCE = 'FAQ JavaFX (per pertanyaan)';
const Q_START = /\b(Apa|Apakah|Bagaimana|Berapa|Kenapa|Mengapa|Di\s?mana|Kapan|Siapa|Saya|Jam|Server|Ke\s?mana|Bisakah|Jika|Kalau)\b/;

type Row = { id: number; heading: string | null; chunk_text: string };
function rebuild(rows: Row[]): string {
  let doc = '';
  for (const r of rows) {
    const lines = r.chunk_text.replace(/\r\n/g, '\n').split('\n');
    const heading = (r.heading ?? lines[0] ?? '').trim();
    let body = (lines[0]?.trim() === heading ? lines.slice(1) : lines).join('\n').trim();
    const firstQ = body.search(/(^|\s)##\s/);
    if (firstQ >= 0) {
      const pre = body.slice(0, firstQ).trim();
      let rest = body.slice(firstQ).trim();
      // "Client Cabinet di Dekstop" / "MT5 di Mobile" sections are titled
      // "## Cara Mengganti Password … Melalui …:" (one even says Mobile under
      // the Desktop heading) — the section heading is the reliable platform.
      if (/^(Client Cabinet|MT5)\b.*\bdi\b/i.test(heading) && /^##\s+Cara Mengganti Password[^\n]*?:/i.test(rest)) {
        rest = rest.replace(/^##\s+Cara Mengganti Password[^\n]*?:/i, `## Bagaimana cara mengganti password ${heading}?`);
      }
      doc += `${pre ? `\n${pre}` : ''}\n# ${heading}\n${rest}\n`;
    } else if (heading.includes('?')) {
      const m = Q_START.exec(heading);
      const at = m ? m.index : 0;
      const cat = heading.slice(0, at).trim();
      doc += `\n${cat ? `# ${cat}\n` : ''}## ${heading.slice(at).trim()}\n${body}\n`;
    } else {
      doc += `\n${body}\n`; // continuation of the previous question's answer
    }
  }
  return doc;
}

const conn = await db();
const mk = (await conn.query<{ id: number }>('SELECT id FROM markets WHERE code = $1', [MARKET])).rows[0];
if (!mk) { console.error('unknown market'); process.exit(1); }
const pairs = new Map<string, QaPair>();
const old: Record<string, unknown[]> = {};
for (const src of SOURCES) {
  const rows = (await conn.query<Row & Record<string, unknown>>('SELECT * FROM sop_chunks WHERE market_id = $1 AND source_file = $2 ORDER BY id', [mk.id, src])).rows;
  old[src] = rows;
  for (const p of splitQa(rebuild(rows))) {
    const k = p.question.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (!pairs.has(k)) pairs.set(k, p);
  }
}
const list = [...pairs.values()];
mkdirSync('backups', { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
writeFileSync(`backups/${MARKET}-faq-pairs-${stamp}.json`, JSON.stringify(list, null, 1));
console.log(`${list.length} questions → backups/${MARKET}-faq-pairs-${stamp}.json`);
for (const p of list.slice(0, 200)) console.log(`- [${p.category ?? ''}] ${p.question}  ⟶ ${p.answer.replace(/\n/g, ' ⏎ ').slice(0, 90)}`);
if (!APPLY) { console.log('\n(dry run — add --apply to replace the sources)'); process.exit(0); }

writeFileSync(`backups/${MARKET}-kb-before-restructure-${stamp}.json`, JSON.stringify(old));
const qs = await generateSearchQuestions(list.map((p) => `${p.question}\n${p.answer}`));
await conn.query('DELETE FROM sop_chunks WHERE market_id = $1 AND source_file = $2', [mk.id, NEW_SOURCE]);
const n = await upsertChunks(mk.id, list.map((p, i) => ({
  intent: null, lang: 'id', company: null, heading: p.question, text: `${p.question}\n${p.answer}`,
  embedText: qs[i] ? `Questions customers ask:\n${qs[i]}\n\n${p.question}\n${p.answer}` : `${p.question}\n${p.answer}`,
  sourceFile: NEW_SOURCE, category: 'sop',
})));
const f = await replaceFaqEntries(mk.id, NEW_SOURCE, list.map((p) => ({ category: p.category, question: p.question, answer: p.answer })), 'id');
const del = await conn.query('DELETE FROM sop_chunks WHERE market_id = $1 AND source_file = ANY($2::text[])', [mk.id, SOURCES]);
console.log(`applied: ${n} chunks, ${f} FAQ pairs; removed ${del.rowCount} old chunks (backup: backups/${MARKET}-kb-before-restructure-${stamp}.json)`);
process.exit(0);

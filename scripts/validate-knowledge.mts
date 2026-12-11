// Knowledge / training data validator.
//
//   npm run validate:knowledge          # report problems
//   npm run validate:knowledge -- --fix  # also auto-fix the safe ones (language tags)
//
// Every bug class below cost real debugging time on 2026-08-06, and each will
// recur every time the team adds templates or trains corrections. Run this after
// any training batch or knowledge import.
//
// Exits non-zero if any BLOCKER is found, or if it inspected nothing.
import { db } from '../src/db/pool.js';

const MARKET_ID = Number(process.env.VALIDATE_MARKET_ID ?? 1);
const FIX = process.argv.includes('--fix');

interface Row {
  id: number; heading: string | null; chunk_text: string; source_file: string | null;
  category: string | null; lang: string | null;
}
interface Finding { level: 'BLOCKER' | 'WARN'; check: string; id: number; what: string; detail: string }

// Tagalog detector (same heuristic used to re-tag corrections).
const TAG_WORDS = new Set(('ang ng sa po ninyo iyong kayo namin ako maaari salamat mangyaring hindi upang para kong '
  + 'naming inyong iyo mga ay na ito kami yung nyo mo ka pa naman ba bang kung wala meron may dahil kasi '
  + 'nakaka pasensya paano bakit ilan magkano puwede pwede tayo sila niya nila ninyong').split(' '));
function isTagalog(text: string): boolean {
  const w = text.toLowerCase().replace(/[^a-zñáéíóú\s]/g, ' ').split(/\s+/).filter(Boolean);
  if (w.length < 4) return false;
  let hits = 0;
  for (const x of w) if (TAG_WORDS.has(x)) hits++;
  return hits / w.length > 0.14;
}

// A reply that promises something only a human agent can do.
const PROMISES = [
  /\b(?:please|kindly)\s+hold\b/i, /\bhold\s+on\b/i,
  /\blet me\s+(?:check|verify|confirm|look|review)\b/i,
  /\bi(?:'ll| will)\s+(?:check|verify|get back|revert)\b/i,
  /\bget back to you\b/i, /\bmaghintay\b/i, /\b(?:titingnan|susuriin|i-?check)\s+ko\b/i,
];
// Boilerplate that cannot be a real answer to a specific question.
const BOILERPLATE = [
  /you are now connected with the customer support/i,
  /konektado ka na ngayon sa .* customer support/i,
];

function body(r: Row): string {
  const h = (r.heading || '').trim();
  const t = (r.chunk_text || '').trim();
  return (h && t.startsWith(h) ? t.slice(h.length) : t).trim();
}

async function main(): Promise<void> {
  const conn = await db();
  const { rows } = await conn.query<Row>(
    `SELECT id, heading, chunk_text, source_file, category, lang
       FROM sop_chunks WHERE market_id = $1 AND category IN ('template','sop')`,
    [MARKET_ID],
  );

  if (rows.length === 0) {
    console.error('\n✖ FAIL: 0 knowledge rows inspected. Wrong market id, or the knowledge base is empty.');
    process.exit(2);
  }

  const f: Finding[] = [];
  const corrections = rows.filter((r) => (r.source_file || '').startsWith('fix:'));
  const templates = rows.filter((r) => r.category === 'template');
  const langFixes: number[] = [];

  for (const r of rows) {
    const b = body(r);
    const name = (r.source_file || '').replace('fix: ', '').slice(0, 44) || `#${r.id}`;
    const isCorrection = (r.source_file || '').startsWith('fix:');

    // 1) Answer is generic boilerplate — cannot answer its own question.
    if (BOILERPLATE.some((re) => re.test(b))) {
      f.push({ level: 'BLOCKER', check: 'boilerplate-answer', id: r.id, what: name,
        detail: 'the ANSWER is a greeting/connection message, not an answer to this question' });
    }
    // 2) Promises a human-only action. Blocker for corrections (they now send
    //    verbatim and outrank Codary); templates are caught at runtime too.
    if (PROMISES.some((re) => re.test(b))) {
      f.push({ level: isCorrection ? 'BLOCKER' : 'WARN', check: 'promises-human-action', id: r.id, what: name,
        detail: 'promises a check/hold the AI cannot perform — it never follows up' });
    }
    // 3) Language tag disagrees with the text (Tagalog training saved as 'en'
    //    can never fire for a Tagalog customer).
    const looksTl = isTagalog(b);
    if (looksTl && r.lang !== 'tl') {
      f.push({ level: 'BLOCKER', check: 'wrong-language-tag', id: r.id, what: name,
        detail: `text is Tagalog but tagged lang='${r.lang}' — it will never fire for Tagalog customers` });
      langFixes.push(r.id);
    }
    // 4) Empty or stub answer.
    if (b.replace(/\s/g, '').length < 15) {
      f.push({ level: 'BLOCKER', check: 'empty-answer', id: r.id, what: name, detail: 'answer is empty or too short to send' });
    }
    // 5) Unfilled agent placeholders that would be sent literally.
    if (/\[[A-Z ]{2,}\]|\bX{4,}\b/.test(b)) {
      f.push({ level: 'WARN', check: 'unfilled-placeholder', id: r.id, what: name,
        detail: 'contains [PLACEHOLDER]/XXXX — the AI may send it literally or invent a value' });
    }
  }

  // 6) Duplicate answers competing in retrieval (a coin-flip on which wins).
  const byBody = new Map<string, Row[]>();
  for (const r of rows) {
    const k = body(r).replace(/\s+/g, ' ').toLowerCase().slice(0, 110);
    if (k.length < 40) continue;
    byBody.set(k, [...(byBody.get(k) ?? []), r]);
  }
  for (const [, group] of byBody) {
    if (group.length < 2) continue;
    f.push({ level: 'WARN', check: 'duplicate-answer', id: group[0]!.id,
      what: group.map((g) => (g.source_file || '').replace('fix: ', '').slice(0, 26)).join(' vs '),
      detail: 'near-identical answers compete in search — which one wins is unstable' });
  }

  // ── report ────────────────────────────────────────────────────────────────
  const blockers = f.filter((x) => x.level === 'BLOCKER');
  const warns = f.filter((x) => x.level === 'WARN');
  console.log(`\nKnowledge validator — market ${MARKET_ID}`);
  console.log(`inspected ${rows.length} rows (${templates.length} templates, ${corrections.length} training corrections)\n`);

  for (const level of ['BLOCKER', 'WARN'] as const) {
    const list = f.filter((x) => x.level === level);
    if (!list.length) continue;
    console.log(`${level === 'BLOCKER' ? '✖ BLOCKERS' : '! WARNINGS'} (${list.length}):`);
    for (const x of list) console.log(`   [${x.check}] #${x.id} ${x.what}\n        ${x.detail}`);
    console.log('');
  }

  if (FIX && langFixes.length) {
    await conn.query("UPDATE sop_chunks SET lang='tl' WHERE id = ANY($1)", [langFixes]);
    console.log(`--fix: re-tagged ${langFixes.length} rows to lang='tl'\n`);
  } else if (langFixes.length) {
    console.log(`(re-run with --fix to auto-correct the ${langFixes.length} language tags)\n`);
  }

  console.log('─'.repeat(72));
  console.log(`RESULT: ${blockers.length} blocker(s), ${warns.length} warning(s) across ${rows.length} rows checked`);
  console.log('─'.repeat(72) + '\n');
  process.exit(blockers.length && !FIX ? 1 : 0);
}

main().catch((e) => { console.error('validator crashed:', e); process.exit(2); });

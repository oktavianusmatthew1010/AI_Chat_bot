// Load an FAQ CSV's approved question/answer pairs into the FAQ fast path
// (same code path as a dashboard upload of a .csv — src/admin/api.ts).
//   npx tsx scripts/faq-import.ts <MARKET> <file.csv> [source name]
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { db } from '../src/db/pool.js';
import { extractFaqPairs, replaceFaqEntries } from '../src/retrieval/faq.js';
import { localLangFor } from '../src/pipeline/stages/market-lang.js';

const [market, file, source] = process.argv.slice(2);
if (!market || !file) { console.error('usage: faq-import.ts <MARKET> <file.csv> [source]'); process.exit(1); }
const mk = (await (await db()).query<{ id: number; code: string; name: string; default_lang: string }>('SELECT id, code, name, default_lang FROM markets WHERE code = $1', [market.toUpperCase()])).rows[0];
if (!mk) { console.error(`market ${market} not found`); process.exit(1); }
const pairs = extractFaqPairs(readFileSync(file, 'utf8'));
const local = localLangFor(mk.code, mk.name, mk.default_lang).code;
const n = await replaceFaqEntries(mk.id, source || basename(file), pairs, local === 'tl' ? null : local);
console.log(JSON.stringify({ market: mk.code, source: source || basename(file), pairs: n, lang: local }));
process.exit(0);

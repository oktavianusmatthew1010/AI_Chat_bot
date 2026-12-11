// Installs a company-type starter pack (src/kb/starter-packs.ts) on a market.
//
// GUARD (rule 4c) — what it touches:
//   • knowledge + FAQ rows of source "default:<type>" ONLY (every other
//     default:* source of the market is removed first, so switching the company
//     type swaps the pack instead of mixing two). The owner's own uploads are
//     never touched.
//   • the market's Suggested Services menu ONLY when none is saved yet.
// Protects against: a default pack overwriting the company's real FAQ / menu.
// False trigger: the owner deleted their menu on purpose and then re-installs
// the pack → it gets the pack's menu (edit / delete it in Suggested Services).
// Bypass: delete the "default:<type>" source in Knowledge Base to remove it.
import { db } from '../db/pool.js';
import { upsertChunks } from '../retrieval/pgvector.js';
import { replaceFaqEntries, clearFaqCache } from '../retrieval/faq.js';
import { saveMenu } from '../lib/quick-menu-store.js';
import { starterPack, starterMenu } from './starter-packs.js';
import { logger } from '../lib/logger.js';

export const STARTER_SOURCE_PREFIX = 'default:';

export async function applyStarterPack(market: string, type: string, by: string | null):
  Promise<{ ok: true; source: string; chunks: number; faq: number; menu: boolean } | { ok: false; reason: string }> {
  let pack = starterPack(type);
  if (!pack) return { ok: false, reason: `No default knowledge for company type "${type}".` };
  const conn = await db();
  const mk = (await conn.query<{ id: number; code: string }>('SELECT id, code FROM markets WHERE code = $1', [market.toUpperCase()])).rows[0];
  if (!mk) return { ok: false, reason: `Market "${market}" not found.` };
  const source = `${STARTER_SOURCE_PREFIX}${type}`;

  // Knowledge in the market's language (owner 2026-12-05): the packs are
  // Bahasa Indonesia; an English market gets them translated (failure → kept
  // in Indonesian, the reply is still sent in English).
  const ml = (await conn.query<{ code: string; name: string; default_lang: string | null }>('SELECT code, name, default_lang FROM markets WHERE id = $1', [mk.id])).rows[0];
  const { localLangFor } = await import('../pipeline/stages/market-lang.js');
  const marketLang = ml ? localLangFor(ml.code, ml.name, ml.default_lang).code : 'id';
  let packLang: 'id' | 'en' = 'id';
  if (marketLang === 'en') {
    const { listToEnglish } = await import('../ingest/kb-language.js');
    const flat = pack.categories.flatMap((c) => [c.name, ...c.items.flatMap((it) => [it.label, it.question, it.answer])]);
    const en = await listToEnglish(flat);
    if (en) {
      let k = 0;
      pack = { ...pack, categories: pack.categories.map((c) => ({ ...c, name: en[k++]!, items: c.items.map(() => ({ label: en[k++]!, question: en[k++]!, answer: en[k++]! })) })) };
      packLang = 'en';
    }
  }
  const items = pack.categories.flatMap((c) => c.items.map((it) => ({ category: c.name, ...it })));
  // Remove any earlier pack (this type or another) — chunks and FAQ pairs.
  await conn.query('DELETE FROM sop_chunks WHERE market_id = $1 AND source_file LIKE $2', [mk.id, `${STARTER_SOURCE_PREFIX}%`]);
  await conn.query('DELETE FROM faq_entries WHERE market_id = $1 AND source_file LIKE $2', [mk.id, `${STARTER_SOURCE_PREFIX}%`]);
  clearFaqCache();

  const chunks = await upsertChunks(mk.id, items.map((it) => ({
    intent: null, lang: packLang, company: null, heading: it.question,
    text: `${it.question}\n${it.answer}`, embedText: `${it.question}\n${it.answer}`,
    sourceFile: source, category: 'sop',
  })));
  // The fast path only serves chats replying in the pack's language.
  const faq = await replaceFaqEntries(mk.id, source, items.map((it) => ({ category: it.category, question: it.question, answer: it.answer })), packLang);

  let menu = false;
  const hasMenu = (await conn.query('SELECT 1 FROM quick_menus WHERE market_id = $1 AND company_id IS NULL', [mk.id])).rowCount;
  if (!hasMenu) {
    // An English market gets the menu in English (owner 2026-12-05); the pack is
    // already translated above, menuInEnglish() covers a failed translation.
    let tree: import("../lib/quick-menu.js").MenuNode[] = starterMenu(pack);
    if (marketLang === 'en') tree = await (await import('../lib/quick-menu-l10n.js')).menuInEnglish(tree);
    const r = await saveMenu(mk.code, null, tree, by ?? 'default-pack');
    menu = r.ok;
    if (!r.ok) logger.warn({ market: mk.code, type, reason: r.reason }, 'starter pack menu not saved');
  }
  logger.info({ market: mk.code, type, chunks, faq, menu, by }, 'starter knowledge pack applied');
  return { ok: true, source, chunks, faq, menu };
}

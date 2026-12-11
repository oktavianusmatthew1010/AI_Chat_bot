// Quick menu in the market's language (owner 2026-12-05: "jika pilihan bahasa
// market adalah english maka greeting / balasan harus dalam bahasa inggris").
// The starter packs (src/kb/starter-packs.ts) are Bahasa Indonesia; an English
// market's menu showed "Apa saja menu yang tersedia?" and tapping it sent an
// Indonesian message. This translates every label / button text of a menu
// tree in ONE LLM call (a flat string list in, the same list out) and maps the
// answers back by position. Any mismatch or failure → the tree unchanged.
import { createHash } from 'node:crypto';
import { llm } from '../llm/index.js';
import { logger } from './logger.js';
import { readsAsLocal } from '../pipeline/stages/market-lang.js';
import { validateMenu, type MenuNode } from './quick-menu.js';

function strings(tree: MenuNode[], out: string[] = []): string[] {
  for (const n of tree) {
    out.push(n.label);
    if (n.text != null) out.push(n.text);
    if (n.subs) strings(n.subs, out);
  }
  return out;
}
function rebuild(tree: MenuNode[], it: Iterator<string>): MenuNode[] {
  return tree.map((n) => {
    const label = it.next().value as string;
    const text = n.text != null ? (it.next().value as string) : undefined;
    return { ...n, label, ...(text != null ? { text } : {}), ...(n.subs ? { subs: rebuild(n.subs, it) } : {}) };
  });
}

/** True when the tree has Indonesian wording an English market must not show. */
export function menuNeedsEnglish(tree: MenuNode[]): boolean {
  return strings(tree).some((s) => readsAsLocal(s, 'id'));
}

const cache = new Map<string, MenuNode[]>();
/** The tree in English (cached by content). Never throws. */
export async function menuInEnglish(tree: MenuNode[]): Promise<MenuNode[]> {
  if (!tree.length || !menuNeedsEnglish(tree)) return tree;
  const src = strings(tree);
  const key = createHash('sha1').update(JSON.stringify(src)).digest('hex');
  const hit = cache.get(key);
  if (hit) return hit;
  try {
    const r = await llm().classify<{ items: string[] }>({
      system: 'Translate each item of the list (customer-service quick-menu labels and the question a customer sends when tapping them) into natural, short English. '
        + 'Return the SAME number of items in the SAME order. Keep emojis, brand names and numbers. Short labels stay short (2–4 words).',
      user: JSON.stringify(src),
      schemaName: 'menu_en',
      schema: { type: 'object', properties: { items: { type: 'array', items: { type: 'string' } } }, required: ['items'] },
    });
    const items = r.data?.items;
    if (!Array.isArray(items) || items.length !== src.length || items.some((x) => typeof x !== 'string' || !x.trim())) {
      logger.warn({ want: src.length, got: Array.isArray(items) ? items.length : null }, 'menu translation: shape mismatch, serving original');
      return tree;
    }
    const built = rebuild(tree, items.map((x) => x.trim())[Symbol.iterator]());
    const v = validateMenu(built); // e.g. a translated label over the length limit
    if (!v.ok) { logger.warn({ reason: v.reason }, 'menu translation: invalid tree, serving original'); return tree; }
    const out = v.tree;
    if (cache.size > 200) cache.clear();
    cache.set(key, out);
    return out;
  } catch (err) {
    logger.warn({ err: String(err) }, 'menu translation failed, serving original');
    return tree;
  }
}

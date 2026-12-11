// Duplicate / look-alike product detection (owner 2026-12-08: "ketika di upload
// jika sama dan mirip AI bisa mendeteksi dan konfirmasi ke user, sehingga
// tidak ada yang duplicate atau double").
//
// Deterministic (no LLM call): same input → same answer, free, instant even
// for a 2000-row file. Used by the product form (src/admin/api.ts → 409 until
// the user confirms) and the CSV/Excel import preview (store.ts planImport).
//
//   same    — same SKU, or the same name once case, punctuation, spacing and
//             word order are ignored ("Kaos Polos-Hitam" = "kaos hitam polos").
//   similar — name similarity ≥ SIMILAR_MIN (typos, an extra word:
//             "Hoodie Oversize Fleece" ~ "Hoodie Oversize Fleece Premium").
//
// GUARD (rule 4c) — protects the catalog from double products (the AI would
// then quote two prices for one item). Falsely triggers on genuinely separate
// products with near-identical names (a "Premium" edition, a bundle); the user
// confirms "Tambah sebagai baru" and it is saved — that confirmation IS the
// bypass. Variants that differ by colour / size / a number ("Kaos Hitam" vs
// "Kaos Putih", "500ml" vs "1L", "Size M" vs "Size L") are NOT flagged.

export const SIMILAR_MIN = 0.8;

export interface DedupeItem { id: number; name: string; sku: string | null; price?: number }
export interface DedupeMatch { id: number; name: string; sku: string | null; price?: number; kind: 'same' | 'similar'; score: number; by: 'sku' | 'name' }

// Words that make two otherwise-equal names different variants, not duplicates.
const VARIANT_WORDS = new Set([
  // colours (id / en)
  'hitam', 'putih', 'merah', 'biru', 'hijau', 'kuning', 'abu', 'abuabu', 'coklat', 'cokelat', 'ungu', 'pink', 'oranye', 'orange', 'navy', 'maroon', 'cream', 'krem', 'emas', 'gold', 'silver', 'perak', 'tosca', 'mocca', 'beige', 'khaki', 'olive', 'army', 'misty', 'salem', 'lilac', 'mint', 'muda', 'tua',
  'black', 'white', 'red', 'blue', 'green', 'yellow', 'grey', 'gray', 'brown', 'purple', 'rose',
  // sizes
  'xs', 's', 'm', 'l', 'xl', 'xxl', 'xxxl', '2xl', '3xl', '4xl', 'small', 'medium', 'large', 'kecil', 'sedang', 'besar', 'jumbo', 'mini',
  // flavours / sides commonly used as variants
  'kiri', 'kanan', 'left', 'right', 'pria', 'wanita', 'men', 'women', 'anak', 'dewasa', 'kids',
]);

export function normName(s: string): string {
  return s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/(\d)\s+(?=[a-z])/g, '$1') // "500 ml" → "500ml"
    .trim().replace(/\s+/g, ' ');
}
const tokens = (n: string) => (n ? n.split(' ') : []);
const isVariant = (t: string) => /\d/.test(t) || VARIANT_WORDS.has(t);

function bigrams(s: string): Map<string, number> {
  const m = new Map<string, number>();
  for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) ?? 0) + 1); }
  return m;
}
function dice(a: Map<string, number>, al: number, b: Map<string, number>, bl: number): number {
  if (al < 1 || bl < 1) return 0;
  let inter = 0;
  for (const [g, n] of a) inter += Math.min(n, b.get(g) ?? 0);
  return (2 * inter) / (al + bl);
}

interface Prepared { item: DedupeItem; norm: string; compact: string; toks: string[]; sorted: string; grams: Map<string, number>; sku: string }
function prepare(item: DedupeItem): Prepared {
  const norm = normName(item.name);
  const toks = tokens(norm);
  const compact = norm.replace(/ /g, '');
  return { item, norm, compact, toks, sorted: [...toks].sort().join(' '), grams: bigrams(compact), sku: (item.sku ?? '').trim().toLowerCase() };
}

/** Name similarity 0–1 of two prepared names (1 = the same product name). */
function nameScore(a: Prepared, b: Prepared): number {
  if (!a.compact || !b.compact) return 0;
  if (a.compact === b.compact || a.sorted === b.sorted) return 1;
  const as = new Set(a.toks), bs = new Set(b.toks);
  const onlyA = a.toks.filter((t) => !bs.has(t)), onlyB = b.toks.filter((t) => !as.has(t));
  // A different colour / size / number on BOTH sides → another variant.
  if (onlyA.some(isVariant) && onlyB.some(isVariant)) return 0;
  // One side only adds a variant word ("Kaos Polos" vs "Kaos Polos Hitam") → a variant too.
  if ((!onlyA.length && onlyB.length && onlyB.every(isVariant)) || (!onlyB.length && onlyA.length && onlyA.every(isVariant))) return 0;
  const shared = a.toks.filter((t) => bs.has(t)).length;
  const tokenDice = (2 * shared) / (a.toks.length + b.toks.length);
  const charDice = dice(a.grams, a.compact.length - 1, b.grams, b.compact.length - 1);
  return Math.max(tokenDice, charDice);
}

/** An index over existing products; `find` returns the look-alikes of one candidate (best first, max 3). */
export function dedupeIndex(pool: DedupeItem[]) {
  const prepared = pool.map(prepare);
  const bySku = new Map<string, Prepared[]>();
  const byToken = new Map<string, Set<number>>();
  const byPrefix = new Map<string, Set<number>>();
  const addTo = (m: Map<string, Set<number>>, k: string, i: number) => { if (!m.has(k)) m.set(k, new Set()); m.get(k)!.add(i); };
  prepared.forEach((p, i) => {
    if (p.sku) { if (!bySku.has(p.sku)) bySku.set(p.sku, []); bySku.get(p.sku)!.push(p); }
    for (const t of new Set(p.toks)) if (t.length > 1 && !isVariant(t)) addTo(byToken, t, i);
    if (p.compact.length >= 3) addTo(byPrefix, p.compact.slice(0, 3), i);
  });
  return {
    add(item: DedupeItem) {
      const p = prepare(item); const i = prepared.push(p) - 1;
      if (p.sku) { if (!bySku.has(p.sku)) bySku.set(p.sku, []); bySku.get(p.sku)!.push(p); }
      for (const t of new Set(p.toks)) if (t.length > 1 && !isVariant(t)) addTo(byToken, t, i);
      if (p.compact.length >= 3) addTo(byPrefix, p.compact.slice(0, 3), i);
    },
    find(candidate: { name: string; sku?: string | null }, excludeId?: number | null): DedupeMatch[] {
      const c = prepare({ id: -1, name: candidate.name, sku: candidate.sku ?? null });
      const out = new Map<number, DedupeMatch>();
      const put = (p: Prepared, m: Omit<DedupeMatch, 'id' | 'name' | 'sku' | 'price'>) => {
        if (p.item.id === excludeId) return;
        const prev = out.get(p.item.id);
        if (!prev || m.score > prev.score || (m.kind === 'same' && prev.kind !== 'same')) out.set(p.item.id, { id: p.item.id, name: p.item.name, sku: p.item.sku, price: p.item.price, ...m });
      };
      if (c.sku) for (const p of bySku.get(c.sku) ?? []) put(p, { kind: 'same', score: 1, by: 'sku' });
      // Candidates sharing a meaningful word or the first letters (keeps a 2000×2000 import fast).
      // A look-alike shares at least half of the candidate's meaningful words
      // (≥ SIMILAR_MIN can't be reached with fewer); short names (≤ 2 words,
      // e.g. a typo in the only word) also check names with the same first letters.
      // Words in over a quarter of a big catalog ("kaos" in a T-shirt shop) say
      // little — gather by the rarer words; if a name has only common words,
      // compare with the 80 products sharing the most of them.
      const allWords = [...new Set(c.toks)].filter((t) => t.length > 1 && !isVariant(t));
      const common = Math.max(40, prepared.length * 0.25);
      const rare = allWords.filter((t) => (byToken.get(t)?.size ?? 0) <= common);
      const words = rare.length ? rare : allWords;
      const need = Math.max(1, Math.ceil(words.length / 2));
      const hits = new Map<number, number>();
      for (const t of words) for (const i of byToken.get(t) ?? []) hits.set(i, (hits.get(i) ?? 0) + 1);
      const cand = new Set<number>();
      if (rare.length) { for (const [i, n] of hits) if (n >= need) cand.add(i); }
      else for (const [i] of [...hits].sort((a, b) => b[1] - a[1]).slice(0, 80)) cand.add(i);
      if (c.toks.length <= 2 && c.compact.length >= 3) for (const i of byPrefix.get(c.compact.slice(0, 3)) ?? []) cand.add(i);
      for (const i of cand) {
        const p = prepared[i]!;
        const s = nameScore(c, p);
        if (s < SIMILAR_MIN) continue;
        // Same name but each has its own, different SKU → probably a variant: ask, don't merge silently.
        const skuClash = !!c.sku && !!p.sku && c.sku !== p.sku;
        put(p, { kind: s === 1 && !skuClash ? 'same' : 'similar', score: Math.round(s * 100) / 100, by: 'name' });
      }
      return [...out.values()].sort((a, b) => (a.kind === b.kind ? b.score - a.score : a.kind === 'same' ? -1 : 1)).slice(0, 3);
    },
  };
}

export function findSimilarProducts(candidate: { name: string; sku?: string | null }, pool: DedupeItem[], excludeId?: number | null): DedupeMatch[] {
  return dedupeIndex(pool).find(candidate, excludeId);
}

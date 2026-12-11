// "#holding" typed in the reply box → matching canned responses (owner request
// 2026-10-15). Pure helpers, kept out of the .tsx so tests and the root
// typecheck can import them.
// Structural types (not imported from ./api, which needs browser types).
type CannedLang = 'en' | 'tl';
interface CannedLike { id: number; title: string; body: string; company: string | null; variants: Array<{ lang: CannedLang; text: string }> }

export interface HashSuggestion { key: string; title: string; lang: CannedLang; company: string | null; text: string }
export function hashSuggestions(list: CannedLike[]): HashSuggestion[] {
  return list.flatMap((r) => (r.variants.length ? r.variants : [{ lang: 'en' as CannedLang, text: r.body }])
    .map((v) => ({ key: `${r.id}-${v.lang}`, title: r.title, lang: v.lang, company: r.company, text: v.text })));
}
/** The "#word" right before the caret ("" for a bare "#"), or null. */
export function hashTokenAt(text: string, caret: number): { start: number; query: string } | null {
  const m = /(^|\s)#([^\s#]{0,40})$/.exec(text.slice(0, caret));
  return m ? { start: caret - m[2]!.length - 1, query: m[2]! } : null;
}

// Pure helpers for the Codary side panel (ReqAI TKT-0490).

// 'tl' = the market's OWN language — Tagalog in PH, Bangla / Urdu / Spanish
// in the markets borrowing this AI (owner 2026-11-03: never Tagalog there).
export type CodaryLang = 'en' | 'tl' | 'all';
export type MarketLocal = { code: 'tl' | 'bn' | 'ur' | 'es' | 'th' | 'ms' | 'id' | 'en'; name: string };
export const PH_LOCAL: MarketLocal = { code: 'tl', name: 'Tagalog' };
/** Default market language (owner 2026-11-17): Indonesian. */
export const DEFAULT_LOCAL: MarketLocal = { code: 'id', name: 'Indonesian' };

/** The market's own language from its name/code (names are currency codes;
 *  staging's Mexico has code "MY"). Same table as src/pipeline/stages/market-lang.ts. */
const BY_CODE: Record<string, MarketLocal> = { tl: PH_LOCAL, id: DEFAULT_LOCAL, en: { code: 'en', name: 'English' }, ms: { code: 'ms', name: 'Malay' }, th: { code: 'th', name: 'Thai' }, es: { code: 'es', name: 'Spanish' }, bn: { code: 'bn', name: 'Bangla' }, ur: { code: 'ur', name: 'Urdu' } };
export function marketLocalLang(code: string | null | undefined, name?: string | null, defaultLang?: string | null): MarketLocal {
  const dl = (defaultLang ?? '').trim().toLowerCase();
  if (BY_CODE[dl]) return BY_CODE[dl]!;
  const pick = (k: string): MarketLocal | null =>
    /^(BDT|BD|BANGLADESH)$/.test(k) ? { code: 'bn', name: 'Bangla' } : /^(PKR|PK|PAKISTAN)$/.test(k) ? { code: 'ur', name: 'Urdu' }
    : /^(MXN|MX|MEXICO)$/.test(k) ? { code: 'es', name: 'Spanish' } : /^(THB|TH|THAILAND)$/.test(k) ? { code: 'th', name: 'Thai' } : /^(MYR|MALAYSIA)$/.test(k) ? { code: 'ms', name: 'Malay' } : /^(IDR|ID|INDONESIA)$/.test(k) ? { code: 'id', name: 'Indonesian' } : /^(PHP|PH|PHILIPPINES)$/.test(k) ? PH_LOCAL : null;
  // Tagalog from the NAME only ("PHP"): code "PH" also hosts RRFX (Indonesian).
  const byName = pick((name ?? '').trim().toUpperCase());
  const byCode = pick((code ?? '').trim().toUpperCase());
  return byName ?? (byCode && byCode.code !== 'tl' ? byCode : DEFAULT_LOCAL);
}

// Codary's `language` isn't a clean enum ("English", "Tagalog", "URDU Roman-2",
// "spansih", "EXTRA MILES"…): match loosely, and "All" shows whatever doesn't fit.
const LOCAL_LABEL: Record<MarketLocal['code'], RegExp> = { tl: /^ta/i, bn: /beng|bangla/i, ur: /urdu|^udu/i, es: /spa?nsih|spanish|espa/i, th: /^th|thai/i, ms: /malay|melayu|^bm$|^ms$/i, id: /indo|^id$/i, en: /engl/i };
export const codaryLangMatches = (lang: CodaryLang, v: string, local: MarketLocal = PH_LOCAL): boolean => {
  if (lang === 'all') return true;
  if (local.code === 'tl') return lang === 'en' ? /^en/i.test(v) : /^ta/i.test(v); // PH: as before
  return lang === 'en' ? /engl/i.test(v) : LOCAL_LABEL[local.code].test(v);
};

/** The chat's brand (e.g. "WINMAYA") → its Codary brand id; null = all brands. */
export const codaryBrandFor = (brand: string | null | undefined, brands: Array<{ id: number; name: string }>): number | null => {
  const b = (brand ?? '').trim().toUpperCase();
  return b ? brands.find((x) => x.name.trim().toUpperCase() === b)?.id ?? null : null;
};

/** Appends inserted text to the agent's draft (same as a canned response). */
export const appendToDraft = (draft: string, text: string): string =>
  draft.trim() ? `${draft.replace(/\s+$/, '')}\n${text}` : text;

/** A Codary image as a File for the reply box (ReqAI TKT-0490 follow-up:
 *  "Insert into reply" put the text in but not the picture). Fetched through
 *  our server (/admin/api/codary/image): the browser's own CORS fetch fails
 *  once the panel's <img> has cached the image. null on any failure (the
 *  agent can still use "Copy image"). */
export const codaryImageProxyPath = (url: string): string => `/admin/api/codary/image?url=${encodeURIComponent(url)}`;
export async function codaryImageFile(url: string, fetchFn: typeof fetch = fetch): Promise<File | null> {
  try {
    const res = await fetchFn(codaryImageProxyPath(url), { credentials: 'same-origin' });
    if (!res.ok) return null;
    const blob = await res.blob();
    const type = blob.type || (/\.png$/i.test(url) ? 'image/png' : /\.webp$/i.test(url) ? 'image/webp' : /\.gif$/i.test(url) ? 'image/gif' : 'image/jpeg');
    if (!/^image\//.test(type)) return null;
    const name = decodeURIComponent(url.split('?')[0]!.split('/').pop() || 'codary-image') || 'codary-image';
    return new File([blob], name, { type });
  } catch {
    return null;
  }
}

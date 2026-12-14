// A customer on one brand's chat asks about ANOTHER brand — a sister brand of
// this operator ("can I use my Winmaya account here?" on SpinHQ) or a
// competitor site ("how to deposit in Phlwin?", "is bet88 legit?"). The bot
// only speaks for the brand the chat came from (owner 2026-09-29), so it says
// it has no information about that and offers help with something else.
// Protects against: SpinHQ's bot saying "Yes, you can use your Winmaya account
// here", calling Bet88 "fully licensed", and giving our own deposit/withdraw
// steps as if they were Phlwin's / 747Live's (all seen in the sandbox
// 2026-09-29).
// False triggers: a brand name that is also an everyday word would fire on
// ordinary text, so the competitor list (config/markets.json other_brands)
// holds whole site names only ("Stake.com", not "stake") and never a game
// provider ("Jili" is a provider our sites carry; "Jilibet" is a site).
// Bypass: remove the name from other_brands (competitors) or rename the
// brand row (sister brands); with no company on the chat, sister brands are
// not checked at all, since there is no "own" brand to compare against.
import { db } from '../../db/pool.js';
import { getMarketOtherBrands } from '../../config/markets.js';

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export function brandPattern(name: string): RegExp | null {
  const n = name.trim();
  // Skip placeholder rows ("PH Brand (placeholder)") and anything too short to be a name.
  if (/[()]/.test(n) || norm(n).length < 2) return null;
  const body = n.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(String.raw`[\s._-]?`);
  // "LuckyPH" / "Lucky PH" for LuckPH (owner 2026-10-30, #88291): a brand
  // ending in PH also matches with a "y" and/or a space before the PH.
  const bodyY = /[a-z]ph$/i.test(n) && !/\s/.test(n) ? `${body.slice(0, -2)}y?[\\s._-]?${body.slice(-2)}` : body;
  return new RegExp(String.raw`(?<![a-z0-9])${bodyY}(?![a-z0-9])`, 'i');
}

// Spellings members use that the pattern can't derive (ReqAI TKT-0837 / #118120:
// "Buyph po hindi yes ph" on YESPH got the YESPH link four times).
const BRAND_ALIASES: Record<string, RegExp> = {
  bayph: /(?<![a-z0-9])(?:buy|bey|bai)[\s._-]?ph(?![a-z0-9])/i,
};
/** The first brand in `candidates` the text names, other than `ownCompany`; null when none. */
export function namesOtherBrand(text: string | null | undefined, ownCompany: string | null | undefined, candidates: string[]): string | null {
  const t = (text || '').trim();
  if (!t) return null;
  const own = ownCompany ? norm(ownCompany) : '';
  // The production RRFX widget uses RRFX1 as its internal company name.
  const publicBrand = own === 'rrfx1' ? 'rrfx' : own;
  for (const c of candidates) {
    if (own && (norm(c) === own || norm(c) === publicBrand)) continue;
    const re = brandPattern(c);
    if (re && re.test(t)) return c.trim();
    if (BRAND_ALIASES[norm(c)]?.test(t)) return c.trim();
  }
  return null;
}

let sisterCache: { at: number; byMarket: Map<number, string[]> } | null = null;
async function sisterBrands(marketId: number): Promise<string[]> {
  if (!sisterCache || Date.now() - sisterCache.at > 5 * 60_000) {
    const conn = await db();
    const rows = (await conn.query<{ market_id: number; name: string }>(
      `SELECT market_id, name FROM brands UNION SELECT market_id, name FROM companies`,
    )).rows;
    const byMarket = new Map<number, string[]>();
    for (const r of rows) byMarket.set(r.market_id, [...(byMarket.get(r.market_id) ?? []), r.name]);
    sisterCache = { at: Date.now(), byMarket };
  }
  return sisterCache.byMarket.get(marketId) ?? [];
}

/** Brand (sister or competitor) the customer asked about that isn't this chat's own; null when none. */
export async function otherBrandAsked(
  marketId: number, marketCode: string, company: string | null | undefined, texts: string[],
): Promise<string | null> {
  const candidates = [...getMarketOtherBrands(marketCode), ...(company ? await sisterBrands(marketId) : [])];
  for (const t of texts) {
    const hit = namesOtherBrand(t, company, candidates);
    if (hit) return hit;
  }
  return null;
}

// Owner wording (2026-10-30, #88291).
export const OTHER_BRAND_REPLY: Record<string, string> = {
  en: 'We are sorry, but we cannot assist you with concerns related to other websites. We strongly recommend that you contact the customer support of the said website to provide you with proper assistance. Thank you very much for your understanding.',
  tl: 'Paumanhin po, ngunit hindi po namin kayo matutulungan sa mga concern na may kinalaman sa ibang website. Lubos po naming inirerekomenda na makipag-ugnayan kayo sa customer support ng nasabing website para mabigyan kayo ng tamang tulong. Maraming salamat po sa inyong pag-unawa.',
};

// A money issue after a screenshot from another of our brands (ReqAI TKT-0512 /
// #91421: a YESPH history in a WINMAYA chat, then the WINMAYA check found no
// withdrawal) → which platform first (requester's wording).
export function platformConfirmAsk(lang: string, kind: 'withdraw' | 'deposit', other: string, own: string): string {
  const o = other.toUpperCase(), w = own.toUpperCase();
  return lang === 'tl'
    ? `Maaari ko po bang makumpirma kung ang ${kind === 'withdraw' ? 'withdrawal' : 'deposit'} concern at ang screenshot na ibinigay ninyo ay para sa ${o} o sa ${w}? Makakatulong po ito para ma-verify namin ang inyong concern sa tamang platform at mabigyan kayo ng angkop na tulong. 😊`
    : `May I kindly confirm if the ${kind === 'withdraw' ? 'withdrawal' : 'deposit'} concern and the screenshot you provided are related to ${o} or ${w}? This will help us verify your concern under the correct platform and provide you with the appropriate assistance.`;
}
export const isPlatformConfirmAsk = (t: string | null | undefined): boolean =>
  /the screenshot you provided are related to|ang screenshot na ibinigay ninyo ay para sa/i.test(t || '');

// "May ibang link ba kayu maliban sa winmaya?" / "other platform besides
// WINMAYA" (ReqAI TKT-0677 / #88636: got another WINMAYA link) — a site OTHER
// than ours: reconfirm which platform, and explain the Alliance feature (the
// trusted partner platforms; Codary "What is Alliance Feature?" wording).
// Guard context: protects against handing our own link to a member asking for
// a different site. False trigger: "may iba pa bang link ng winmaya" (another
// link TO our site) — needs an "other than / besides / maliban sa <our brand>"
// phrase or an "other platform / casino" word, so that keeps our link.
const LINK_WORD = /\b(?:links?|sites?|websites?|platforms?|flatforms?|plataporma|apps?|casinos?|brands?)\b/i;
const OTHER_PLATFORM = /\b(?:ibang|iba\s+pang|other|another|different)\s+(?:platforms?|flatforms?|plataporma|casinos?|brands?)\b/i;
export function asksOtherPlatform(text: string | null | undefined, ownCompany: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 160 || !LINK_WORD.test(t)) return false;
  // "other platform" alone is often a complaint ("other brand better than
  // yours", "moving to a different platform") — also needs a link word or a
  // have / where question.
  if (OTHER_PLATFORM.test(t)) return /\b(?:links?|url|sites?|websites?|apps?)\b/i.test(t) || (/\?/.test(t) && /\b(?:may|meron|mayroon|ano|saan|where|do\s+you\s+have|recommend|suggest)\b/i.test(t));
  const own = ownCompany ? brandPattern(ownCompany) : null;
  const target = own ? `(?:${own.source.replace(/^\(\?<!\[a-z0-9\]\)|\(\?!\[a-z0-9\]\)$/g, '')}|site\\s+(?:nyo|niyo|ninyo|na\\s+ito)|this\\s+(?:site|platform|app))` : String.raw`(?:site\s+(?:nyo|niyo|ninyo|na\s+ito)|this\s+(?:site|platform|app))`;
  return new RegExp(String.raw`\b(?:maliban|bukod|other\s+than|besides|aside\s+from|apart\s+from|except)\s+(?:po\s+)?(?:sa\s+|to\s+|from\s+)?(?:the\s+)?${target}`, 'i').test(t);
}
export function otherPlatformReply(lang: string, own: string): string {
  const w = own.toUpperCase();
  return lang === 'tl'
    ? `Para po makasiguro, ibang platform po ba maliban sa ${w} ang hinahanap ninyo? 😊 Kung ang tinutukoy po ninyo ay ang aming Alliance feature, ito po ay nagre-recommend ng aming mga trusted partner platform kung saan puwede kayong mag-explore ng mga bagong laro, exclusive na promotion, at iba't ibang gameplay experience. Paki-sabi lang po kung aling platform ang hinahanap ninyo para matulungan namin kayo.`
    : `Just to confirm, are you looking for a different platform other than ${w}? 😊 If you mean our Alliance feature, it recommends our trusted partner platforms where you can explore exciting new games, exclusive promotions and different gameplay experiences. Kindly let us know which platform you are looking for so we can assist you.`;
}

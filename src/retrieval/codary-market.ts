// Per-market Codary knowledge (owner request 2026-11-03, staging): Codary keeps
// one "team" per market (PHP, BDT, PKR, MXN), each with its own categories →
// pages → sections → variants. scripts/codary-import-market.ts imports a
// borrowing market's team into that market's sop_chunks, and searchSop
// (pgvector.ts) answers a chat from its company's market's knowledge.
//
// A variant's `language` is a free-text label typed by Codary editors
// ("Bengali", "URDU Roman-2", "spansih", "Extra miles", "PK JEET", "DO NOT
// SEND"…), so it is classified here rather than trusted.

export type MarketLang = 'en' | 'bn' | 'ur' | 'es' | 'th';

const TAGALOG_RE = /\b(?:po|ng|ang|mga|iyong|ninyo|lamang|salamat|paki|mag|kayo)\b/i;
const BENGALI_RE = /[ঀ-৿]/;
const ARABIC_RE = /[؀-ۿ]/;
const THAI_RE = /[\u0E00-\u0E7F]/;

// Codary market team name for each of our market names (staging: PHP, MXN, PKR, BDT).
export function codaryTeamFor(marketName: string, teams: Array<{ id: number; name: string }>): number | null {
  const want = marketName.trim().toUpperCase();
  return teams.find((t) => t.name.trim().toUpperCase() === want)?.id ?? null;
}

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Which language/brand a variant label stands for, or null when the variant
 * must not be imported:
 *  - Tagalog copies (left over from the PH template the team was cloned from),
 *  - "Extra miles" closers (the pipeline has its own closing line),
 *  - agent notes ("DO NOT SEND", "NOTE", "IF HAVE DUPLICATE", "Formula", …).
 * A label naming one of the market's companies ("PK JEET") is that brand's copy;
 * its language comes from the text.
 */
export function classifyVariant(label: string | null | undefined, body: string, companies: string[]): { lang: MarketLang; company: string | null } | null {
  const l = (label ?? '').trim();
  if (/tagalog|extra\s*mile|do\s*not\s*send|^note|duplicate|example|formula|fomula|template|after\s/i.test(l)) return null;
  const brand = companies.find((c) => norm(c) === norm(l));
  let lang: MarketLang | null =
    /beng|bangla/i.test(l) ? 'bn'
    : /urdu|^udu/i.test(l) ? 'ur'
    : /spa?nsih|spanish|espa/i.test(l) ? 'es'
    : /engl|^eng\b/i.test(l) ? 'en'
    : null;
  if (!lang && brand) lang = BENGALI_RE.test(body) ? 'bn' : ARABIC_RE.test(body) ? 'ur' : 'en';
  if (!lang) return null;
  // An "English" label on a Tagalog body is a stale PH copy too.
  if (lang === 'en' && TAGALOG_RE.test(body) && !/\b(?:the|you|your|please)\b/i.test(body)) return null;
  return { lang, company: brand ?? null };
}

// An agent fill-in ("[PLACEHOLDER]", "₱[XXX]", "[AMOUNT]") means the text is a
// teammate's reply, not something the AI can send as is (L-109).
// THB's Thai templates (2026-11-11) add more forms: dot blanks "(.........)",
// "[Insert link]" / "(Insert Link)" / "(Admin Name)" / "[Order ID]", any Thai
// word in square brackets ("[จำนวนเงิน]" amount, "[ชื่อเกม]" game name), and
// "(ใส่ลิงก์)" insert link / "(กรอก…)" fill in / "(ชื่อแอดมิน)" admin name.
// The bot sent "คลิกลิงก์ 👉 (ใส่ลิงก์)" before this. Kept as text: wording in
// brackets that is not a blank — "(ขั้นต่ำ 300 บาท)", "(ชื่อ–เลขบัญชีชัดเจน)".
export function isAgentFillIn(body: string): boolean {
  return /\[[^\]\n]*(?:X{2,}|PLACEHOLDER|AMOUNT|USERNAME|DATE|TIME|NAME|NUMBER)[^\]\n]*\]/i.test(body)
    || /[[(]\s*\.{3,}\s*[\])]/.test(body)
    || /[[(]\s*(?:insert\b|admin\s*name|order\s*id)[^\])\n]*[\])]/i.test(body)
    || /\[[^\]\n]*[\u0E00-\u0E7F][^\]\n]*\]/.test(body)
    || /\(\s*(?:ใส่|กรอก|ระบุ|ชื่อ(?:แอดมิน|โปรโมชั่น|โปรโมชัน|เกม|ค่าย|กิจกรรม))[^)\n]{0,40}\)/.test(body);
}

export const LANG_TAG: Record<MarketLang, string> = { en: 'ENG', bn: 'BN', ur: 'UR', es: 'ES', th: 'TH' };

/**
 * Thailand's Codary team (THB, owner 2026-11-11) labels variants freely: most
 * have NO label (935 of ~1,400), the rest "Thai", "Thai 2", "ไทย", "( THAI )",
 * "ENG", "EN", "Eng2", or a Thai case description ("กรณี…", "สำหรับผู้รับ").
 * So the language comes from the TEXT (Thai script → th, else en), and the
 * label only decides what is skipped:
 *  - the agent-note / template labels skipped for every market;
 *  - a label that is another brand's code ("YUM66", "BKK67", "BK678") — those
 *    variants name that brand — unless it is one of this market's companies.
 */
export function classifyThaiVariant(label: string | null | undefined, body: string, companies: string[]): { lang: MarketLang; company: string | null } | null {
  const l = (label ?? '').trim();
  if (!body.trim()) return null;
  if (/extra\s*mile|do\s*not\s*send|^note\b|duplicate|formula|fomula/i.test(l)) return null;
  const brand = companies.find((c) => norm(c) === norm(l)) ?? null;
  if (!brand && /^[A-Za-z]{1,6}\d{2,4}$/.test(l)) return null;
  return { lang: THAI_RE.test(body) ? 'th' : 'en', company: brand };
}

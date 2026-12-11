// No Tagalog to customers of a non-Tagalog market (owner 2026-12-10: "tolong
// hapus semua bahasa tagalog"). Many fixed replies still exist only as en/tl
// templates from the platform's first (Philippine) markets; on an Indonesian
// market the tl text is machine-translated on the way out, and that pass left
// Tagalog words behind: RRFX conv 2853 got "Sige Bapak/Ibu … Alin yang Anda
// butuhkan" for "tolong buka account saya".
//
// This is the last check before a bot message leaves: words that exist only in
// Tagalog (not Indonesian / Malay) → the whole message is translated again,
// strictly, into the conversation's reply language; if Tagalog is still there
// it goes through English first.
//
// Guard context (CLAUDE.md 4c). Protects against: Tagalog fragments in a reply
// to a customer of a non-Tagalog market. False trigger: a customer-supplied
// name or username that is one of these words ("Ang", "Sila") quoted in the
// reply — the reply is re-translated and should keep names verbatim (the prompt
// says so); cost is one extra LLM call. Bypass: a market whose language is
// Tagalog (default_lang / name "Philippines") is never touched.
import { db } from '../../db/pool.js';
import { llm } from '../../llm/index.js';
import { logger } from '../../lib/logger.js';
import { conversationLocalLang } from './market-lang.js';

// Only words that are Tagalog and NOT ordinary Indonesian / Malay. Deliberately
// excludes shared or ambiguous short words (di, sa, na, pa, ka, ko, mo, ada,
// lagi, bukas, pera, siya-like names) that TL_MARKERS in detect.ts accepts.
export const TAGALOG_ONLY_RE = /\b(?:po|opo|sige|alin|aling|ninyo|ninyong|niyo|nyo|kayo|namin|natin|tayo|sila|nila|siya|niya|yung|iyong|inyong|inyo|mga|ng|nang|ang|bakit|paano|saan|kailan|sino|naman|lang|lamang|kung|hindi|huwag|wala|walang|meron|mayroon|pwede|puwede|maaari|salamat|talaga|ngayon|kailangan|ulit|nga|ito|iyan|yan|tutulungan|tulungan|pakibigay|pakisend|paki|sandali|naiintindihan|hihintayin|makapasok|gumawa|bagong|halimbawa|maka-login|iko-connect|teammate\s+na)\b/i;

/** Distinct Tagalog words in the text (two or more = Tagalog, one = only if "po"/"sige"/"alin"). */
export function tagalogWords(text: string): string[] {
  const found = new Set<string>();
  const re = new RegExp(TAGALOG_ONLY_RE.source, 'gi');
  for (const m of (text || '').matchAll(re)) found.add(m[0].toLowerCase());
  return [...found];
}
export function looksTagalog(text: string): boolean {
  const w = tagalogWords(text);
  return w.length >= 2 || w.some((x) => x === 'po' || x === 'sige' || x === 'alin' || x === 'opo');
}

const NAMES: Record<string, string> = { id: 'Indonesian (Bahasa Indonesia)', en: 'English', ms: 'Malay', es: 'Spanish', th: 'Thai', ur: 'Urdu', bn: 'Bangla' };

async function translate(text: string, lang: string): Promise<string> {
  const target = NAMES[lang] ?? `the language with ISO code "${lang}"`;
  const r = await llm().generate({
    system: `Translate this customer-support message, written BY the support agent TO the customer, fully into ${target}. ` +
      'It may contain Tagalog/Filipino words (e.g. "Sige", "Alin", "po", "ninyo", "kayo", "tutulungan"): translate every one of them — no Tagalog word may remain. ' +
      'Keep every number, amount, account number, code, username, name, link and emoji exactly. Keep numbered lists as lists. Do not answer or comment on the message. Output ONLY the translated message.',
    user: text,
  });
  return (r.text || '').trim().replace(/^["“](.*)["”]$/s, '$1') || text;
}

export async function withoutTagalog(convId: number, text: string): Promise<string> {
  if (!text.trim() || !looksTagalog(text)) return text;
  const local = (await conversationLocalLang(convId).catch(() => null))?.code ?? 'tl';
  if (local === 'tl') return text;
  const want = (await (await db()).query<{ l: string | null }>('SELECT reply_lang l FROM conversations WHERE id = $1', [convId])).rows[0]?.l === 'en' ? 'en' : local;
  try {
    let out = await translate(text, want);
    if (looksTagalog(out) && want !== 'en') out = await translate(await translate(text, 'en'), want);
    logger.info({ convId, want, words: tagalogWords(text).slice(0, 6), clean: !looksTagalog(out) }, 'tagalog removed from outgoing reply');
    return out;
  } catch (err) {
    logger.warn({ err: String(err), convId }, 'no-tagalog translate failed; sending as is');
    return text;
  }
}

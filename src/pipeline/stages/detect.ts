import { llm } from '../../llm/index.js';
import { recordLlmCall } from '../../llm/budget.js';

export interface LangDetect {
  lang: string; // ISO-639-1-ish: 'en', 'tl', 'bn', ...
  confidence: number;
}

const SCHEMA = {
  type: 'object',
  properties: {
    lang: { type: 'string', description: "ISO 639-1 code, e.g. 'en', 'tl' (Tagalog)" },
    confidence: { type: 'number' },
  },
  required: ['lang', 'confidence'],
};

const SYSTEM =
  'You detect the language of a customer chat message for a Philippines iGaming support desk. ' +
  "Common languages: English (en), Tagalog/Filipino (tl), and Taglish (code-switched — classify as 'tl'). " +
  'Return the dominant language.';

export async function detectLanguage(conversationId: number, text: string): Promise<LangDetect> {
  // Deterministic fast-path: skip the LLM for the ~majority of messages that are
  // unambiguous. An explicit request wins; then obvious English; then any Tagalog
  // marker. Only genuinely ambiguous input (emoji-only, very short, mixed) pays
  // for an LLM call. Saves one round-trip per message on the hot path with no
  // accuracy loss (same helpers the reply-language resolver already trusts).
  const req = explicitLangRequest(text);
  if (req) return { lang: req, confidence: 0.99 };
  if (looksClearlyEnglish(text)) return { lang: 'en', confidence: 0.95 };
  if (hasTagalogMarkers(text)) return { lang: 'tl', confidence: 0.9 };

  const r = await llm().classify<LangDetect>({
    system: SYSTEM,
    user: text,
    schemaName: 'lang_detect',
    schema: SCHEMA,
    cacheSystem: true,
  });
  await recordLlmCall({ conversationId, stage: 'detect', model: r.model, usage: r.usage });
  return r.data;
}

// ── Deterministic language helpers (no LLM) ──────────────────────────────────
// The LLM detector is biased to read short PH messages as Tagalog, so plain
// English lines ("speak english", "are you girl?") get misclassified and the
// reply bounces back to Taglish. These cheap, explicit checks fix that and let
// us honour an explicit "speak english" request as a sticky preference.

// Common Tagalog/Taglish function words. If ANY appears, the message is Filipino.
// Deliberately excludes "to" (colloquial short form of "ito") even though it's a
// real Tagalog word — as a standalone token it collides with the English
// preposition/infinitive marker ("how TO reset", "want TO withdraw") far too
// often for this Philippines support desk to treat it as a Tagalog signal.
// gaano/katagal/bago/pumasok… added 2026-09-28: "Gaano katagal bago
// pumasok?" (all Tagalog) had none of the older markers, so looksClearlyEnglish
// returned true and the reply went out in English.
const TL_MARKERS =
  /\b(po|opo|ako|akin|sakin|ko|mo|mong|ka|ikaw|kayo|niyo|nyo|iyo|inyo|natin|atin|namin|amin|tayo|siya|niya|sila|nila|yung|yun|iyon|ang|ng|nang|mga|sa|bakit|paano|pano|saan|nasaan|diyan|dyan|doon|dito|kailan|sino|ano|anong|naman|na|pa|din|rin|lang|nalang|kung|pero|hindi|di|huwag|wag|ayaw|alam|wala|meron|mayroon|pwede|puwede|salamat|kuya|ate|ba|kasi|talaga|ganito|ganyan|ganoon|ngayon|kanina|araw|bukas|oras|pera|laro|panalo|deposito|sana|magkano|ilan|gusto|tulong|paki|maganda|oo|gaano|gaanong|katagal|tagal|bago|pumasok|pasok|dumating|natanggap|kailangan|ulit|nga|ito|iyan|yan|sige|mag|nag|lagi|palagi|parin|padin|agad|pag|kapag|kpag|talo|natalo|nung|noong|dapat|daw|sya|nya|ung|lng|nmn|bkt|pno|hnd|kc|kse|dpt|sna|tlga|tsaka|saka|mali|pala|ay|tama|yata|siguro|muna|lahat|sabi|totoo|pangit|ayos|maayos|patunay|patunayan|katibayan|nako|naku|nakoo|poba|pobang|puba|pba|tig|kada|bawat|buwan|katapusan|kayu|kau|kyo|sayu|sayo|syo|nyu|naren|nanaman)\b/i;

// kayu/sayu/nyu/naren… added 2026-11-01 (TKT-0578, #86568): "Scom den kayu"
// (all Tagalog, misspelled) read as English and the chat flipped to English.

// poba/tig/kada/buwan… added 2026-10-28 (#85352): "if end of the month may tig
// 100 bunos poba" read as English and the promo list came back in English.
// patunay/nako… added 2026-10-28 (#80876): "may patunay nako" (all Tagalog)
// read as English and the chat flipped to English for good.
// mali…maayos added 2026-10-24: "ay mali pala, juan_123 pala" (all Tagalog)
// matched none and the username-correction reply went out in English.
// pag…tlga added 2026-10-03 (#31211): "10,000po deposit pag VIP" read as
// English — "po" glued to a number has no \b before it, and "pag" was missing.
export function hasTagalogMarkers(text: string): boolean {
  // "10,000po" / "500pesos" → split letters off digits so a glued "po" counts.
  return TL_MARKERS.test((text || '').replace(/(\d)(\p{L})/gu, '$1 $2').replace(/(\p{L})(\d)/gu, '$1 $2'));
}

// A message we can confidently treat as English: has real words, no Tagalog
// markers. (Bare "ok"/emoji stay ambiguous → handled by the sticky lock.)
export function looksClearlyEnglish(text: string): boolean {
  const s = (text || '').trim();
  if (!s) return false;
  if (hasTagalogMarkers(s)) return false;
  // Guard against non-Latin scripts that happen to contain a couple of Latin
  // tokens (e.g. brand names like "GCash"): if Latin letters are not the bulk of
  // all letters, this is NOT clearly English — let the LLM detector decide.
  const latin = (s.match(/[A-Za-z]/g) || []).length;
  const allLetters = (s.match(/\p{L}/gu) || []).length;
  if (allLetters > 0 && latin / allLetters < 0.6) return false;
  const words = s.match(/[A-Za-z]{2,}/g) || [];
  return words.length >= 1 || /\benglish\b/i.test(s); // single marker-free Latin word (e.g. "gcash") => English, not an LLM guess
}

// STRICT English check for non-Philippine markets (owner 2026-12-04: "jika
// pertanyaan dalam bahasa indonesia, maka reply juga dalam bahasa indonesia,
// jika dalam bahasa inggris baru ke bahasa inggris"). looksClearlyEnglish()
// means "Latin letters and no Tagalog marker" — fine for PH, but on an
// Indonesian market it read "kacau sekali", "barangnya rusak", "paket hilang"
// and the button reply "Ya, Live Agent" as English (live: conversations 1707,
// 1737 got English replies). Here a message is English only when MORE THAN
// HALF of its words are known English words (a one-word message: that word).
// False trigger: an all-loanword Indonesian line ("Live Agent", "withdrawal
// status") reads as English. A mix like "deposit gagal" is not English
// (1 of 2). Bypass: an explicit "english please" / Indonesian words always win
// (checked before this).
const EN_WORDS = new Set(('a about above account after again agent all already also am an and any anyone anything are as ask at available back balance bank be because been before being bonus but by can cancel cannot cant card cash change check code could credited customer day days deposit deposited did didnt do does doesnt done dont down email english error even every fee for forgot from get getting give go going good got had has have having he hello help her here hey hi him his how i id if im in into is isnt it its just know last let like live login long make many may me message minimum money more morning my need never new no not now of off ok okay on one only or order other our out over password pay payment people phone please pls plz problem process processed promo put question reach received refund reset same see send sent service should since so some someone something still such support sure take talk than thank thanks that the their them then there these they thing this time to today too transaction transfer trying up us use user username verify very via wait want was way we week what whats when where which who why will with withdraw withdrawal withdrawn without wont work working would wrong yes yet you your yours yesterday hours minutes still status agent human person real speak connect').split(' '));
export function readsAsEnglish(text: string): boolean {
  const words = (text || '').toLowerCase().match(/[a-z']{1,}/g)?.map((w) => w.replace(/'/g, '')).filter(Boolean) ?? [];
  if (!words.length) return false;
  const en = words.filter((w) => EN_WORDS.has(w)).length;
  return words.length === 1 ? en === 1 : en / words.length > 0.5;
}

// A short line (≤ 3 words) with no English grammar word in it — "Sorry God bay",
// "Scam den" — is an interjection, not the customer switching language: a
// Tagalog chat keeps Tagalog (TKT-0578, #86568). A real English request has a
// question/function word ("how to wd", "I need help", "where is it") and
// still follows the customer. False trigger: a 2-3 word English request made only
// of content words ("withdrawal status pls" has pls → English; "withdrawal
// status" stays Tagalog). Bypass: an explicit "english please" always wins.
const EN_GRAMMAR_RE = /\b(u|ur|r|how|what|whats|where|when|why|who|which|can|could|would|will|should|please|pls|plz|i|im|i'm|my|me|you|your|is|are|was|were|am|do|does|did|dont|don't|not|want|need|help|the|to|a|an|it|this|that|of|for|with|and|or|but|have|has|get|got|still|yet|any|no)\b/i;
export function shortWithoutEnglishGrammar(text: string): boolean {
  const words = (text || '').match(/[A-Za-z']+/g) || [];
  return words.length > 0 && words.length <= 3 && !EN_GRAMMAR_RE.test(text);
}

// A message that is ONLY an affirmation / thanks / closer (in EN or TL). These
// must NOT flip an explicitly-locked reply language (e.g. a bare "ok thanks"
// should not switch a "tagalog please" conversation to English).
const AFFIRM_WORDS = new Set([
  'ok', 'okay', 'okey', 'k', 'kk', 'sige', 'yes', 'yep', 'yeah', 'yup', 'sure', 'alright', 'cool',
  'thanks', 'thank', 'you', 'thankyou', 'ty', 'tnx', 'salamat', 'maraming', 'noted', 'got', 'it',
  'po', 'na', 'lang', 'oo', 'opo', 'okie',
]);
export function isOnlyAffirmation(text: string): boolean {
  const words = (text || '').toLowerCase().match(/[a-z]+/g) || [];
  return words.length > 0 && words.length <= 4 && words.every((w) => AFFIRM_WORDS.has(w));
}

// A bare username/member-ID/account-code the customer is REPORTING, not
// speaking in — e.g. answering the bot's own "may I have your username?".
// Single whitespace-free token containing a digit, underscore, or dot
// alongside letters (so "sonjay007", "juan_dela", "abc.123" all match, but a
// plain English word like "gcash" does not — that stays the documented,
// deliberate exception in resolveReplyLang/docs/language-detection-and-reply.md).
// Carries no language content of its own, same rationale as isOnlyAffirmation
// above, so it must not flip the reply language. Confirmed live 2026-09-21
// (conversations 9801/9795/9695/8727): a Tagalog chat flipped to a full
// English reply the instant the customer sent a bare username.
export function looksLikeIdentifierToken(text: string): boolean {
  const s = (text || '').trim();
  if (!s || /\s/.test(s)) return false;
  if (!/[A-Za-z]/.test(s)) return false;
  return /[0-9_.]/.test(s);
}

// Yes/No answer to a bot's factual confirmation question (e.g. "is this
// detail correct?"). Deliberately a SEPARATE word set from AFFIRM_WORDS
// above — that one includes "thanks"/"noted" for a different purpose
// (language-lock closers) and would wrongly read "thanks" as "yes, correct".
const CONFIRM_YES_WORDS = new Set([
  'yes', 'yep', 'yeah', 'yup', 'correct', 'right', 'tama', 'oo', 'opo', 'confirmed',
]);
const CONFIRM_NO_WORDS = new Set([
  'no', 'nope', 'wrong', 'incorrect', 'mali', 'hindi', 'di',
]);
// Filler that rides along with a real yes/no ("Yes, that's correct", "tama
// po") without changing the answer. Split out from CONFIRM_YES/NO_WORDS so
// those sets stay exact-match — this list is just noise to ignore, not
// itself an answer either way.
const CONFIRM_FILLER_WORDS = new Set([
  'that', 'this', 'it', 'is', 'are', 's', 'the', 'a', 'an', 'po', 'na',
]);
export function isAffirmativeReply(text: string): boolean {
  const words = ((text || '').toLowerCase().match(/[a-z]+/g) || []).filter((w) => !CONFIRM_FILLER_WORDS.has(w));
  return words.length > 0 && words.length <= 4 && words.every((w) => CONFIRM_YES_WORDS.has(w));
}
export function isNegativeReply(text: string): boolean {
  const words = ((text || '').toLowerCase().match(/[a-z]+/g) || []).filter((w) => !CONFIRM_FILLER_WORDS.has(w));
  return words.length > 0 && words.length <= 4 && words.every((w) => CONFIRM_NO_WORDS.has(w));
}

// Detect an EXPLICIT request to switch language. Returns 'en' | 'tl' | null.
export function explicitLangRequest(text: string): 'en' | 'tl' | null {
  const s = (text || '').toLowerCase();
  if (
    /\b(speak|reply|respond|talk|answer|type|write|say|in|use)\s+(in\s+)?english\b/.test(s) ||
    /\benglish\s+(please|pls|po|na\s?lang|nalang|only|lang|version)\b/.test(s) ||
    /\bno\s+tagalog\b/.test(s) ||
    /^\s*english\s*[!.?]*\s*$/.test(s)
  ) {
    return 'en';
  }
  if (
    /\b(speak|reply|respond|talk|answer|type|write|mag|in|use)\s*(in\s+)?(tagalog|filipino)\b/.test(s) ||
    /\b(tagalog|filipino)\s+(please|pls|po|na\s?lang|nalang|lang)\b/.test(s) ||
    /\bmagtagalog\b/.test(s) ||
    /^\s*(tagalog|filipino)\s*[!.?]*\s*$/.test(s)
  ) {
    return 'tl';
  }
  return null;
}

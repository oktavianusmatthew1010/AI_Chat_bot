// Active CSAT: when a customer is wrapping up the chat, the AI offers a 1–5 star
// rating (comment optional). The next message is parsed for the score + remark.

// "Closing" intent — the customer signals they're done. Kept tight to avoid
// firing on a mid-chat "thanks": explicit closers always count; a bare
// thanks/farewell counts only when the message is short (mostly just that).
const CLOSERS = /\b(bye+|goodbye|good\s*night|that'?s\s*all|tapos\s*na|done\s*na|that is all)\b/i;
// "ok na po" ("it's fine now") is a goodbye only when it is not a question and
// reports no open issue — "Ok na Po ba Yung pa access ko na panalo ko de ko na
// receive" ("is my prize access done yet? I haven't received it") got the
// rating card (ReqAI TKT-1076 / #154444). False trigger: "ok na po ba" asked
// rhetorically as a goodbye — rare; the member can still say "salamat/bye".
const OK_NA_PO = /\b(ok|okay)\s*na\s*po\b/i;
const OPEN_ISSUE_RE = /\b(?:hindi|hndi|hinde|di|de|wala\s*pa|not|never)\b[^.!?]{0,40}?\b(?:receive\w*|na-?receive|natanggap|matanggap|pumasok|pumapasok|dumating|credit\w*|nakuha|makuha)\b|\b(?:panalo|winnings?|prize|premyo)\b/i;
function okNaPoClosing(t: string): boolean {
  return OK_NA_PO.test(t) && !/\b(ok|okay)\s*na\s*po\s+ba\b|\?/i.test(t) && !OPEN_ISSUE_RE.test(t);
}
// "wala na (po)" / "no more questions" is a goodbye only when that is (nearly)
// the whole message — "Wala na sa gcash yon pera KO" ("the money is gone from
// my GCash") got the rating card (owner 2026-10-26, #67593).
export function bareNothingElse(text: string): boolean {
  const t = (text || '').trim();
  // Only fillers / thanks may follow — "Wala na ako turn over" (no turnover left) is a statement,
  // not a goodbye (ReqAI TKT-0761 / #94429: got the rating card mid-issue).
  return t.split(/\s+/).length <= 6 && /^\s*(wala\s*na|no\s*more|nothing\s*(else|more))(?:\s+(?:po|ho|maam|ma'?am|mam|sir|boss|salamat|thanks?|thank\s+you|ty|questions?|tanong|concerns?|else|naman|nmn|ako|lang|ok|okay|na|po\s+salamat))*\s*[.!]*\s*$/i.test(t)
    && !/\b(pera|money|funds?|deposit\w*|cash\s*-?\s*in|g-?cash|maya|balance|withdraw\w*|wd|bonus|pumasok|dumating|lumabas|account|load|piso|php|\d+)\b/i.test(t);
}
const THANKS = /\b(thank you|thank u|thanks|thankyou|maraming salamat|salamat( po| na po| sa tulong)?|ty po|tysm)\b/i;
// Indonesian goodbyes (JavaFX QA ADM-047, 2026-12-08: "sudah cukup, terima kasih"
// got only a closing line — no close, no rating form). Only a SHORT message that
// is not a question and reports nothing still open counts: "deposit saya belum
// selesai" / "kok tidak masuk, terima kasih" are NOT goodbyes.
const ID_CLOSERS = /\b(selesai|sudah\s*cukup|udah\s*cukup|cukup\s*(sekian|segitu|itu|ya)?|itu\s*(saja|aja)|sekian|sampai\s*jumpa|dadah|tidak\s*ada\s*lagi|gak\s*ada\s*lagi|nggak\s*ada\s*lagi|terima\s*kasih|makasih|trims|thx)\b/i;
const ID_OPEN = /\?|\b(belum|blm|tidak\s+(masuk|bisa|ada\s+saldo)|gak\s+(masuk|bisa)|nggak\s+(masuk|bisa)|kenapa|kapan|bagaimana|gimana|berapa|apakah|tolong|mohon\s+(bantu|cek)|masalah|error|gagal)\b/i;
export function idClosing(rawText: string): boolean {
  const t = (rawText || '').trim();
  return !!t && t.split(/\s+/).length <= 8 && ID_CLOSERS.test(t) && !ID_OPEN.test(t);
}
export function detectClosing(englishText: string, rawText: string): boolean {
  const et = (englishText || '').trim();
  const rt = (rawText || '').trim();
  if (CLOSERS.test(et) || CLOSERS.test(rt) || okNaPoClosing(rt) || bareNothingElse(rt) || bareNothingElse(et) || idClosing(rt)) return true;
  // A short message that is essentially a thank-you / farewell.
  if ((THANKS.test(et) || THANKS.test(rt)) && et.length <= 30) return true;
  return false;
}

// Parse a rating reply: a clear 1–5 (number, "5 stars", "5/5", or ⭐ emojis).
// Only treats SHORT/clear messages as a rating so a normal question that happens
// to contain a digit ("how to make 1 deposit?") is NOT misread as a score.
export function parseRating(text: string): { score: number; comment: string | null } | null {
  const t = (text || '').trim();
  if (!t) return null;
  // ⭐ emojis.
  const starEmojis = (t.match(/⭐|★/g) || []).length;
  if (starEmojis >= 1 && starEmojis <= 5) {
    const comment = t.replace(/⭐|★/g, '').trim();
    return { score: starEmojis, comment: comment || null };
  }
  // Explicit rating phrasing anywhere: "5/5", "5 stars", "rate 5", "5 out of 5".
  const phrase =
    t.match(/\b([1-5])\s*(?:\/\s*5|stars?|out of 5)\b/i) || t.match(/\b(?:rate|rating)\b[^0-9]{0,6}([1-5])\b/i);
  if (phrase) {
    const score = Number(phrase[1]);
    const comment = t.replace(phrase[0], '').replace(/\b(stars?|rate|rating)\b/gi, '').replace(/[—–\-:/]/g, ' ').trim();
    return { score, comment: comment || null };
  }
  // A reply that STARTS with a 1–5 and is NOT a question → rating (+ optional
  // comment). This is the key guard: a real question that merely contains a digit
  // ("option 3 po?", "pwede 2 accounts?", "how to make 1 deposit?") is NOT a
  // rating, so it flows on to normal handling instead of ending the turn.
  const lead = t.match(/^([1-5])\b\s*([\s\S]*)$/);
  const looksLikeQuestion =
    /[?]/.test(t) ||
    /\b(paano|pano|how|bakit|why|pwede|puwede|can|could|ano|anong|what|saan|where|kailan|when|magkano|ilan|deposit|withdraw|otp|account|option|bonus|promo)\b/i.test(t);
  if (lead && !looksLikeQuestion) {
    let comment = (lead[2] || '').trim();
    // A politeness-only tail ("po", "na po", "opo") isn't real feedback → drop it.
    if (/^(po|opo|na po|na|lang|po lang)$/i.test(comment)) comment = '';
    return { score: Number(lead[1]), comment: comment || null };
  }
  return null;
}

// "Ok na po pla salamat po" / "nareceive ko na" / "pumasok na po" — the member
// says the issue sorted itself out (ReqAI TKT-1083 / #155274: the deposit came
// in, but the AI kept asking for the username). Closes any open ask. Not a
// question ("pumasok na po ba?") and no negation ("hindi pa pumasok").
export function resolvedNow(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.split(/\s+/).length > 14 || /\?|\bba\b/i.test(t)) return false;
  if (/\b(?:w+a?l+a+\w*|wlang|wapa|hindi|hndi|hinde|di|de|not|didn'?t|haven'?t|hasn'?t|still|pa\s+rin|parin)\b/i.test(t)) return false;
  // Hopes, checks, conditions and narratives ("sana pumasok na", "check ko kung pumasok na", "nag lagay ulit pumasok na").
  if (/\b(?:sana|kung|kong|pag|kapag|check|tingnan|tignan|wait|hintay|antay|vah|pero|tapos|talos|ulit|so|nag|kasunod|pangalawa|rw|daw|raw)\b/i.test(t)) return false;
  return /\b(?:ok(?:ay)?|oks)\s*na\s*(?:po\s*)?(?:pala|pla)\b/i.test(t)
    || /\b(?:na-?\s*receive[d]?|nareceive[d]?|na-?recieve[d]?|natanggap|nakuha|pumasok|dumating|na-?credit|nacredit|nag-?reflect)\s+(?:ko\s+|q\s+|ko\s+po\s+|po\s+)?na\b/i.test(t)
    || /\b(?:received|got)\s+(?:it|my\s+\w+)\s+(?:already|now)\b|\bit'?s\s+(?:in|credited)\s+now\b|\balready\s+(?:received|credited)\b/i.test(t);
}

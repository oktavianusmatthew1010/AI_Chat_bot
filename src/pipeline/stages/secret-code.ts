// Secret Code (Free Code) promotion — the member's own situation, answered
// with fixed wording (ReqAI TKT-0683/0685/0686/0687/0688/0692/0697, 2026-11-03).
//
// "Bakit di ko ma-redeem kahit nag-deposit na ako?" kept getting the KB's
// "get the code from a friend" answer (or the deposit / Timeout flow, or the
// Refer & Earn steps), never the eligibility rule the screen itself states
// ("Deposit to unlock prize!"). And a sharer's "Share Free Code" screen got
// the receiver's answer.

// "freee code" too (ReqAI TKT-0726 / #94280).
const CODE_RE = /\b(?:se?c?re?c?t\s*code|sicret\s*code|fre+\s*(?:redeem\s*)?code|redeem\s*code|share\s*code|redeem\w*|ma-?redeem|i-?redeem)\b|\bcode\b[^.?!]{0,40}\b(?:kaibigan|friends?|shared?\s+to\s+me|binigay|bigay)\b|\b(?:kaibigan|friends?)\b[^.?!]{0,30}\bcode\b/i;
const DEPOSIT_RE = /\b(?:deposit\w*|deposito|nag-?\s*deposit\w*|nakapag-?\s*deposit\w*|napag-?\s*deposit\w*|cash\s*-?\s*in(?:\s*na)?|nag-?\s*cash\s*-?\s*in|top\s*-?\s*up)\b/i;
const NOT_CODE_RE = /\b(?:otp|0tp|verification\s+code|sms|password|referr?al\s+link|refer\s*(?:&|and)\s*earn)\b/i;
const CANT_RE = /\b(?:di|hindi|hnd|hinde|ayaw|wala|can'?t|cannot|can\s+not|unable|not\s+able|still|parin|pa\s*rin|bakit|why|paano|pano|how)\b/i;

/** "Bakit di ko ma-redeem kahit nag-deposit na ako", "I deposited 50 so I can
 *  claim the code shared to me", "Pwede na ba ang 50 para ma-claim sa redeem
 *  code?" — a code AND a deposit in one message. Guard context: protects
 *  against the receiver / deposit / Refer & Earn answers to a Secret Code
 *  eligibility question. False trigger: "how do I redeem after I deposit?"
 *  (pure how-to) also gets the eligibility rule, which names the redeem path.
 *  Bypass: an OTP / password / referral-link word. */
export function codeDepositConcern(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  // A pasted share message ("Get ₱58 when you redeem this secret code! … Go to https://…") is not a question.
  if (!t || t.length > 260 || NOT_CODE_RE.test(t) || /\bhttps?:\/\/|redeem-secret-code\?/i.test(t)) return false;
  if (/\b(?:with\s*d?raw\w*|widraw\w*|wd|cash\s*-?\s*out)\b/i.test(t) && !/\b(?:se?c?ret|free|redeem)\s*code\b/i.test(t)) return false;
  // A "referral code" alone could be Refer & Earn or the Secret Code — asked first (TKT-0692 reopened).
  if (/\breferr?al\s*code\b/i.test(t) && !/\b(?:se?c?ret|sicret|fre+|redeem)\s*code\b/i.test(t)) return false;
  // "Pwide naba ang 50 lang para ma claim sa redeem code?" — an amount, no deposit word (TKT-0692).
  return CODE_RE.test(t) && (DEPOSIT_RE.test(t) || (statedDepositBelowMin(t) != null && /\b(?:claim\w*|ma-?claim|redeem\w*|ma-?redeem)\b/i.test(t)));
}

/** "Nag-deposit naman ako" / "napag deposit na po ako" / "bakit nga hindi
 *  pwede?" right after our Secret Code answer — the same eligibility question.
 *  Guard context: only when one of our last two bot messages was about the
 *  Secret / Free Code. False trigger: a member switching to a real deposit
 *  problem in a short message ("nag deposit ako di pumasok") — excluded by the
 *  not-credited words. Bypass: any amount-not-credited / receipt wording. */
export function codeFollowUpAfterAnswer(text: string | null | undefined, recentBot: string): boolean {
  const t = (text || '').trim();
  // Longer when the message itself names the code (ReqAI TKT-0868 / #109626: 22 words).
  if (!t || t.split(/\s+/).length > (/\bcode\b/i.test(t) ? 30 : 14) || NOT_CODE_RE.test(t)) return false;
  if (!/\b(?:secret\s*code|free\s*code|redeem\s+free\s+code)\b/i.test(recentBot)) return false;
  if (/\b(?:pumasok|papasok|nag-?\s*reflect|reflect\w*|credited|dumating|natanggap|receipt|resibo|deducted|nabawas|wala\s+pa\s+(?:sa|ang)\s+(?:balance|account)|cash\s*-?\s*out|with\s*d?raw\w*|wd|i'?ll|will|(?:how\s+(?:can|do)\s+i|paano|pano)\s+(?:mag-?\s*)?(?:deposit|cash\s*-?\s*in))\b/i.test(t)) return false;
  // Said they DID deposit ("napag deposit na po ako", "I already deposited"), or how much is needed.
  return (DEPOSIT_RE.test(t) && /\b(?:nag-?\s*deposit\w*|naka-?\s*(?:pag-?\s*)?deposit\w*|napag-?\s*deposit\w*|nakapag-?\s*deposit\w*|already\s+(?:made\s+a\s+)?deposit\w*|done\s+deposit|deposited|i\s+deposit|(?:naka|nag)-?\s*cash\s*-?\s*in|how\s+much|magkano|kano|ilan|deposit\s+to\s+(?:unlock|redeem))\b/i.test(t))
    || /^(?:bakit|bkt|why)\s+(?:nga|po|ba)?\s*(?:hindi|di|not)\s+(?:pwede|puwede|possible)\b/i.test(t);
}

/** The redeem screen itself says a deposit unlocks the prize, and the member
 *  says it won't apply ("Yan po di ko ma apply need daw deposit"). */
export function depositToUnlockScreen(vision: string | null | undefined, typed: string | null | undefined): boolean {
  return /\bdeposit\s+to\s+unlock\b/i.test(vision || '') && CANT_RE.test(typed || '') && !NOT_CODE_RE.test(typed || '');
}

/** The SHARER's own page — "Share Free Code", the code, "Redeemed 0/3". */
export function isShareCodeScreen(vision: string | null | undefined): boolean {
  const v = vision || '';
  return /\bshare\s+(?:free|secret)\s+code\b/i.test(v) && /\bredeemed\s*\**\s*\d+\s*\/\s*\d+/i.test(v)
    && !/\b(?:free\s+balls?|daily\s+free|cash\s*back|free\s+spins?)\b[\s\S]*\b(?:free\s+balls?|daily\s+free|cash\s*back|free\s+spins?)\b/i.test(v);
}
/** How many friends must redeem it, read from "Redeemed 0/3". */
export function shareTarget(vision: string | null | undefined): number | null {
  const m = /\bredeemed\s*\**\s*\d+\s*\/\s*(\d+)/i.exec(vision || '');
  return m ? Number(m[1]) : null;
}

/** A stated deposit below the ₱100 minimum ("i deposited 50.00", "50 lang"). */
export function statedDepositBelowMin(text: string | null | undefined): number | null {
  const m = /(?:₱|php|p)?\s*\b(\d{1,3}(?:\.\d{1,2})?)\b(?!\s*(?:\/|friends?|kaibigan|beses|times|x\b|days?|araw|minutes?|mins?|hours?|oras))/i.exec(text || '');
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n < 100 ? n : null;
}

// Requester wording, verbatim (TKT-0686).
const ELIGIBILITY: Record<string, string> = {
  en: 'We would like to inform you that to become eligible for the Secret Code promotion, you must belong to an eligible player group and complete a minimum first deposit of ₱100 to qualify as an eligible member.\n\n'
    + 'Once you have met these requirements, you may proceed with claiming the Secret Code promotion. You may also obtain a Secret Code from your friends who are eligible to share their codes.',
  tl: 'Nais po naming ipaalam na para maging eligible sa Secret Code promotion, kailangan po ninyong mapabilang sa eligible na player group at makumpleto ang minimum na first deposit na ₱100 para maging qualified na member.\n\n'
    + 'Kapag natugunan na po ninyo ang mga requirements na ito, maaari na po ninyong i-claim ang Secret Code promotion. Maaari rin po kayong kumuha ng Secret Code mula sa inyong mga kaibigan na eligible mag-share ng kanilang code.',
};
export const CODE_ELIGIBILITY_USERNAME_ASK: Record<string, string> = {
  en: "If you have already deposited ₱100 or more and still can't claim it, please send your username and a screenshot of your Promotion page (so we can see whether you are redeeming or sharing the code), and I'll have a teammate check your deposit and eligibility. 😊",
  tl: 'Kung nakapag-deposit na po kayo ng ₱100 o higit pa at hindi pa rin ma-claim, pakibigay po ang inyong username at screenshot ng inyong Promotion page (para makita namin kung nagre-redeem o nagsha-share kayo ng code), para ma-check ng isang teammate ang inyong deposit at eligibility. 😊',
};

/** The eligibility rule, then: a stated deposit under ₱100 → what's missing;
 *  a known username → a teammate checks (handoff by the caller); otherwise
 *  the username ask (TKT-0688). */
export function codeEligibilityReply(lang: string, opts: { below?: number | null; username?: string | null }): string {
  const lk = lang === 'en' ? 'en' : 'tl';
  const head = ELIGIBILITY[lk]!;
  if (opts.below != null) {
    const amt = Number.isInteger(opts.below) ? String(opts.below) : opts.below.toFixed(2);
    return head + '\n\n' + (lk === 'en'
      ? `The ₱${amt} you mentioned is below the ₱100 minimum, so the code can't be claimed yet. Once your deposit reaches ₱100, please try redeeming it again. 😊`
      : `Ang ₱${amt} na nabanggit ninyo ay mas mababa po sa ₱100 na minimum, kaya hindi pa po ma-claim ang code. Kapag umabot na po sa ₱100 ang inyong deposit, pakisubukan po ulit i-redeem. 😊`);
  }
  if (opts.username) {
    return head + '\n\n' + (lk === 'en'
      ? `Since you've already deposited, I'm connecting you with a teammate who will check the deposits and eligibility of ${opts.username} — one moment please. 🙏`
      : `Dahil nakapag-deposit na po kayo, iko-connect ko na po kayo sa isang teammate na magche-check ng deposit at eligibility ng ${opts.username}. Sandali lang po. 🙏`);
  }
  return head + '\n\n' + CODE_ELIGIBILITY_USERNAME_ASK[lk]!;
}

/** The sharer's steps (Codary "How to Share the Code (Sharer)") with the
 *  friend count the member's own screen shows, and the once-per-account rule
 *  (TKT-0697). */
export function shareCodeReply(lang: string, target: number | null): string {
  const n = target ?? null;
  return lang === 'en'
    ? `To share your Secret Code and earn rewards, you may refer to the steps below:\n1. Click "Prize"\n2. Go to "Share Secret Code"\n3. Copy your code and share it with your friends\n\n`
      + `${n ? `Once ${n} friends` : 'Once the required number of friends'} successfully redeem your code, your reward will be credited within 24 hours. You may check your progress and remaining time on the Prize page anytime.\n\n`
      + 'Please note that this promotion can be claimed only once per account, and a Free Code cannot be reused or claimed again by the same account.'
    : `Para ma-share po ang inyong Secret Code at makakuha ng rewards, sundan lang po ang mga steps:\n1. I-click ang "Prize"\n2. Pumunta sa "Share Secret Code"\n3. I-copy ang inyong code at i-share sa inyong mga kaibigan\n\n`
      + `Kapag ${n ? `${n} kaibigan` : 'sapat na bilang ng kaibigan'} na ang matagumpay na naka-redeem ng inyong code, maike-credit po ang inyong reward sa loob ng 24 oras. Maaari po ninyong i-check ang progress at natitirang oras sa Prize page anumang oras.\n\n`
      + 'Paalala po: isang beses lang po ma-claim ang promotion na ito bawat account, at hindi na po magagamit ulit ang Free Code sa parehong account.';
}

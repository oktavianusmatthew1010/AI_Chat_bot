import { llm } from '../../llm/index.js';
import { recordLlmCall } from '../../llm/budget.js';

export interface IntentResult {
  intent: string;
  confidence: number;
  accountSpecific: boolean; // needs member/account data → Phase 3 / human handoff
}

// Intents the pipeline understands. Keep in sync with config/sop/ph SOP intents.
export const KNOWN_INTENTS = [
  'greeting',
  'balance_inquiry',
  'transaction_inquiry',
  'deposit_not_credited',
  'withdrawal_delayed',
  'bonus_not_credited',
  'free_spins_not_credited',
  'prize_claim_general',
  'spin_wheel_pending',
  'secret_code_redemption',
  'promotion_claim_specific',
  'password_reset',
  'kyc_verification',
  'otp_not_received',
  'account_locked',
  'balance_discrepancy',
  'promo_tnc',
  'bet_not_settled',
  'change_contact',
  'faq_how_to',
  'bonus_rollover',
  'game_access_issue',
  'account_deletion',
  'complaint',
  'conversation_recall',
  'other',
] as const;

const SCHEMA = {
  type: 'object',
  properties: {
    intent: { type: 'string', enum: KNOWN_INTENTS },
    confidence: { type: 'number' },
    accountSpecific: {
      type: 'boolean',
      description: 'true if answering requires looking up THIS customer\'s account/member data',
    },
  },
  required: ['intent', 'confidence', 'accountSpecific'],
};

const SYSTEM =
  'You classify the intent of a customer support message for a Philippines iGaming brand. ' +
  'Pick the single best intent from the allowed list. ' +
  "Use 'greeting' for greetings, small talk, thanks, or presence checks (e.g. \"hi\", \"hello po\", " +
  '"are you there?", "kumusta", "salamat"). ' +
  'IMPORTANT — read the message IN CONTEXT of the recent conversation. A follow-up that ' +
  'continues a general topic already being discussed (e.g. how a promo/bonus/payout is ' +
  'calculated, terms & conditions, "why so little?", "how to claim?") is a general ' +
  'how-to/promo question, NOT account-specific. ' +
  "Set accountSpecific=true ONLY when the customer is asking about their OWN specific account " +
  'data or a specific transaction of theirs (their balance, their deposit/withdrawal status, ' +
  'their KYC status, their OTP). ' +
  "Use 'transaction_inquiry' when the customer just wants to see/confirm their last or most " +
  'recent transaction, deposit, or withdrawal (e.g. "what was my last transaction", "anong huli ' +
  'kong transaction") with no complaint that it is missing, delayed, or not credited — a complaint ' +
  'is deposit_not_credited / withdrawal_delayed / bonus_not_credited instead. ' +
  "Use 'kyc_verification' also for a question asking to see/confirm a detail already registered " +
  'on their account — a name, number, or email tied to their account or a linked payment method ' +
  '(e.g. "can I see the name registered to my number", "what name is naka-bind sa akin", "pwede ' +
  'ko bang malaman kung anong naka pangalan sa number ko") — this is a registered-detail lookup, ' +
  'not a transaction, contact-change request, or delay complaint. ' +
  'Set accountSpecific=false for general how-to / policy / promotion-terms questions, ' +
  'follow-ups continuing such a topic, and greetings. ' +
  "For anything about claiming a prize/reward, use one of four intents: 'spin_wheel_pending' " +
  '(Spin Wheel / VIP Spin Wheel), \'secret_code_redemption\' (Secret Code / Free Code), ' +
  "'promotion_claim_specific' (a NAMED specific promotion — Referral Bonus, Cashback, Free Ball, " +
  "Daily Free, Mega Share Day, First Deposit Bonus, etc.), or 'prize_claim_general' (a vague " +
  '"how do I claim my prize/reward" with no specific promo named and not enough context to tell ' +
  'which of the other three it is). For ALL FOUR of these, set accountSpecific=false — and answer ' +
  'with the general claim steps — UNLESS the customer says they already did the spin/entered the ' +
  'code/completed the promo and the reward is missing, not credited, the code is invalid, or it ' +
  "says already redeemed/used — THAT case is accountSpecific=true (needs a human to verify their " +
  'account before crediting anything). ' +
  "Use 'game_access_issue' when the customer reports being UNABLE TO PLAY, OPEN, LOAD, or ACCESS " +
  'a specific named game — regardless of which game it is (e.g. "I can\'t play Slothack", "the ' +
  'game won\'t load", "stuck loading", an error on opening a game) — as opposed to a how-to/rules ' +
  "question about a game. Set accountSpecific=false for this intent — a screenshot of the problem " +
  'is needed before any account/identity data comes into play. ' +
  "Use 'account_deletion' when the customer wants to DELETE, CLOSE, UNREGISTER, or DEACTIVATE " +
  'their OWN account (e.g. "delete this account", "pakidelete ng account ko", "how to unregister ' +
  'account", "i want to close my account", "paano i-deactivate ang account ko") — this is always ' +
  'accountSpecific=true, never a general how-to question. ' +
  "Use 'complaint' when the customer is venting dissatisfaction/frustration WITHOUT a specific, " +
  'answerable question attached — the site/service is bad, unfair, a waste of time, or a vague ' +
  '"I want to complain" with no concrete issue named yet (e.g. "unacceptable service", "walang ' +
  'kwenta ang site niyo", "I want to file a complaint", "nakakainis kayo"). If they DO name a ' +
  'specific issue (a deposit/withdrawal/bonus problem, a game not working, RTP/winning-rate ' +
  'sarcasm), use that issue\'s own intent instead — \'complaint\' is only for dissatisfaction with ' +
  'nothing concrete to route to yet. Always accountSpecific=false. ' +
  "Use 'conversation_recall' when the customer asks you to repeat or confirm something THEY THEMSELVES said " +
  'earlier in THIS chat — their name, an amount, a payment method, the username they typed (e.g. "what\'s my ' +
  'name?" after introducing themselves, "how much did I say I deposited?", "which username did I give you?"). ' +
  'Always accountSpecific=false. If they want a detail from their account records that they have NOT said in ' +
  "this chat, use 'kyc_verification' instead. " +
  'When the customer returns to an issue raised earlier ("back to my issue", "about my deposit again", "so ' +
  'what about my withdrawal?"), use THAT earlier issue\'s intent, not a new one. A frustrated repeat of the same ' +
  'problem ("I already told you, it\'s not credited!!", "still nothing") keeps the intent of the problem being ' +
  "repeated — it is not 'complaint' and not a different product. " +
  'A GENERAL question about normal processing time ("how long does a withdrawal take?", "how long does it ' +
  'take?" while discussing withdrawals, "gaano katagal bago pumasok?") is faq_how_to with accountSpecific=false. ' +
  "Use 'withdrawal_delayed' / 'deposit_not_credited' ONLY when the customer says THEIR OWN transaction is " +
  'already late, pending, or missing ("my withdrawal has been pending for 3 hours", "hindi pa pumasok yung ' +
  'withdraw ko"). ' +
  '"Cash in" / "cashin" / "top up" (GCash/Maya into the site) is ALWAYS a DEPOSIT, never a withdrawal — also ' +
  'when they say it was not "returned"/"given back" ("di niyo binalik ang cash in ko", "my cash in didn\'t show ' +
  'on my dashboard"): that is deposit_not_credited. Only cash OUT / withdraw / payout is a withdrawal.';

// "Cash in" is the PH word for a deposit (owner 2026-10-23, #57835: "di niyo na
// talaga binalik ang cash in ko kahapon na 500 … di naman nag appear sa dash
// board ko" was classified withdrawal_delayed and answered "Sorry for the delay
// in your withdrawal"). A message that names a cash-in / top-up and no
// withdrawal word is never a withdrawal.
// Falsely triggers on: a message about BOTH ("cash in ok pero yung withdraw ko
// wala pa") — not touched, because it names a withdrawal word too.
const CASH_IN_RE = /\b(cash(?:ed|ing)?\s*-?\s*ins?|cashins?|top\s*-?\s*ups?|topups?)\b/i;
const WITHDRAW_WORD_RE = /\b(withdr\w*|wedr[oa]\w*|widr[oa]\w*|wd|w\/d|cash\s*-?\s*outs?|cashouts?|pay\s*-?\s*outs?|payouts?|winnings?|panalo|napanalunan)\b/i;
// "may deniposet ako na 50 … nd pumasok sa account ko" (owner 2026-10-23,
// #57452): the member's own words name a deposit (misspellings included) and
// say it did NOT go in — the translation read "nd pumasok" as "it entered my
// account" and the AI answered the how-to-deposit guide. Read on the
// ORIGINAL text. Falsely triggers on: a how-to question that also says "di
// pumasok" about something else — rare; the deposit flow then asks for the
// receipt. Never on a message that also names a withdrawal.
const DEPOSIT_WORD_RE = /\b(dep\w{0,3}s\w{0,3}t\w*|deniposet|depo|deposito|cash(?:ed|ing)?\s*-?\s*ins?|cashins?|top\s*-?\s*ups?|topups?|nag-?deposit|nagdeposit)\b/i;
// "wala lumabas / pumasok" and the lomabas / pomasok typos (2026-10-24,
// #62377: "Ng cashin ako wala lomabas" got the Cashback promo). "wala pa" alone
// counts, but not "wala pa (akong) account / username" — that's a how-to.
const NOT_IN_RE = /\b(?:nd|nde|ndi|di|hindi|hnd|hndi|d)\s+(?:pa\s+|po\s+|pa\s+po\s+)?(?:pumasok|pomasok|pumapasok|nakapasok|nag-?reflect|nagre-?reflect|lumabas|lomabas|lumalabas|na-?credit|dumating|dumatng|dumting|dumateng|dumarating|nadagdag)\b|\bwala\s+(?:pa\s+)?(?:pong\s+|po\s+|ng\s+|naman\s+)?(?:lumabas|lomabas|lumalabas|pumasok|pomasok|pumapasok|dumating|dumatng|dumting|dumateng|dumarating|nag-?reflect|nadagdag|na-?credit)\b|\bwala\s+pa\b(?!\s+(?:po\s+)?(?:akong\s+|ako\s+|ng\s+)?(?:account|acc|username|user))|\bnot\s+(?:yet\s+)?(?:credited|received|reflect\w*|in|showing|arrived)\b|\b(?:didn'?t|did\s+not|hasn'?t|has\s+not|haven'?t|still\s+not)\s+(?:been\s+)?(?:come|go|gone|went|arrive|arrived|credit\w*|reflect\w*|show\w*|enter\w*)\b/i;
// "Tangina wala talaga kayo balak ibalik deposit ko no?" (owner 2026-10-27,
// #79779): an angry "give my deposit back" / "where is my deposit" / "my
// deposit is taking so long" is the same missing deposit. The model filed it as
// a complaint and asked what the problem was. Needs the member's own deposit
// ("deposit ko", "my deposit"). Falsely triggers on: none known. How-to wording
// ("how long does a deposit take") has no own-deposit marker, and a withdrawal
// is excluded below.
// "Pakipasok po ng deposit ko 100" (owner 2026-10-29, #82288 WINMAYA): asking
// us to put the deposit in / credit it is the same missing deposit — the prod
// model filed it as "other" and it went straight to a human.
const OWN_DEPOSIT_MISSING_RE = /\b(?:paki-?\s*pasok\w*|ipasok|ipapasok|ipinasok|pasukin|paki-?\s*credit\w*|i-?credit|ma-?credit|please\s+credit|credit\s+(?:my|ko)|i?balik|ibabalik|ibinalik|binalik|binabalik|ibalik|return|give\s+back|nasaan|nasan|nasa\s+an|asan|san\s+na|where(?:'s|\s+is)?|tagal|delay\w*|stuck|pending)\b/i;
const OWN_DEPOSIT_RE = /\b(?:dep\w{0,3}s\w{0,3}t\w*|depo|cash\s*-?\s*in|cashin|top\s*-?\s*up)\s+(?:ko|namin|nmin|q|ku)\b|\b(?:my|aking|ung|yung)\s+(?:dep\w{0,3}s\w{0,3}t\w*|depo|cash\s*-?\s*in|cashin|top\s*-?\s*up)\b/i;
// The member's bonus is what hasn't come: a bonus word with a not-received
// verb, the bonus after it ("wala pa po akong natatanggap na bunos", "hindi
// pumasok yung bonus ko"). A deposit can be in the sentence too.
const BONUS_MISSING_RE = /\b(?:wala|walang|hindi|di|nd|hnd|hndi|not|didn'?t|haven'?t|hasn'?t)\b[^.?!]{0,40}\b(?:natanggap|natatanggap|nakuha|pumasok|pumapasok|dumating|received?|got|get|credited)\b[^.?!]{0,30}\b(?:bonus|bunos|bonos|bonuz|bounus)\b|\b(?:bonus|bunos|bonos|bonuz|bounus)\b[^.?!]{0,30}\b(?:wala|hindi|di|nd|not|didn'?t|hasn'?t)\b[^.?!]{0,20}\b(?:natanggap|nakuha|pumasok|pumapasok|dumating|received?|credited|in)\b/i;
export function bonusNotReceived(original: string): boolean {
  const t = original || '';
  // "Can I contact you again IF my bonus is not credited UNTIL 6 pm?" is a
  // question about the timing, not a missing bonus.
  if (/\b(if|kung|until|untill|hanggang)\b/i.test(t)) return false;
  return BONUS_MISSING_RE.test(t);
}
// "my win in baccarat is not come yet … I won but my money not increasing",
// "nanalo ako pero hindi pumasok sa balance": a won bet / winnings that the
// balance doesn't show. Not a loss vent, not a deposit / withdrawal / bonus.
const WON_RE = /\b(won|win|wins|winnings?|panalo|nanalo|napanalunan|tumama)\b/i;
// "panalo ko de ko na receive" (ReqAI TKT-1076 / #154444: got the rating card,
// then "which game or promo?") — de / wla / hndi spellings and receive verbs.
const NOT_SHOWN_RE = /\b(not|no|hindi|hndi|hinde|di|de|wala|wla|nd|hnd)\b[^.?!]{0,30}\b(come|came|coming|credited|reflect\w*|increas\w*|added|showing|shown|in|pumasok|pumapasok|dumating|nadagdag|nag-?reflect|lumabas|receive[d]?|recieve[d]?|na-?receive[d]?|na-?recieve[d]?|natanggap|natatanggap|nakuha)\b|\bstill\s+(?:not|the\s+same)\b/i;
export function winningsNotCredited(original: string): boolean {
  const t = original || '';
  if (!WON_RE.test(t) || !NOT_SHOWN_RE.test(t)) return false;
  if (/\b(never|di\s+(?:pa\s+)?(?:ako\s+)?(?:nanalo|manalo)|walang\s+panalo|wala\s+(?:akong\s+)?panalo|always\s+lose|puro\s+talo)\b/i.test(t)) return false; // no-win vents
  // Spin-the-wheel / Pumpkin Patch prizes and free play keep their own flows.
  if (/\b(spin\w*|wheel|pumpkin|free|libre|libring|no\s+win|there'?s\s+no\s+win)\b/i.test(t)) return false;
  return !/\b(deposit\w*|cash\s*-?\s*in|withdr\w*|withraw\w*|widraw\w*|bonus\w*|promo\w*|code)\b/i.test(t);
}
export function depositNotInMeansNotCredited(original: string): boolean {
  const t = original || '';
  if (WITHDRAW_WORD_RE.test(t)) return false;
  return DEPOSIT_WORD_RE.test(t) && NOT_IN_RE.test(t)
    || OWN_DEPOSIT_RE.test(t) && OWN_DEPOSIT_MISSING_RE.test(t) && !/\b(?:how|paano|pano|gaano)\b/i.test(t);
}
// "Bakit di pumasok yung share and earn … eh na-claim naman" — the Share &
// Earn reward, not a deposit (owner 2026-10-26, #70910: read as a deposit and
// got the deposit receipt ask).
export const SHARE_EARN_RE = /\bshare\s*(?:and|&|n|'n|an)?\s*earn\b|\bshare\s*&\s*earn\b/i;
export function shareEarnNotCredited(text: string): boolean {
  const t = text || '';
  return SHARE_EARN_RE.test(t) && (NOT_IN_RE.test(t)
    || /\b(di|hindi|hnd|ndi|d)\s+(pa\s+)?(po\s+)?(pumasok|pumapasok|nakapasok|dumating|na-?credit|nadagdag|natanggap|nakuha)\b|\b(not|n['’]t)\s+(been\s+)?(credited|received|reflected|added)\b|(n['’]t|not)\s+(been\s+)?(credited|received|reflected|added)\b|\bdid\s*n['o]?t\s+(get|receive|come)|\b(nawala|missing|wala\s+pa)\b|\bna-?\s*claim\s*(naman|na|ko)\b|\bclaimed\b/i.test(t));
}
export function cashInMeansDeposit(text: string): boolean {
  return CASH_IN_RE.test(text || '') && !WITHDRAW_WORD_RE.test(text || '');
}

function isBareGreeting(text: string): boolean {
  return /^\s*(hi+|hello+|helo+|halo+|hallo+|hey+|good\s*(morning|afternoon|evening|day)|kumusta|kamusta|musta)\s*[!.?]*\s*$/i.test(text || '');
}

function isGeneralOtpQuestion(text: string): boolean {
  const t = (text || '').toLowerCase();
  if (!/\b(otp|one[- ]?time|verification code)\b/.test(t)) return false;
  // didn(?:'?t)? / haven(?:'?t)? / can(?:'?t)? each match the full word
  // ("didn't"/"didnt"), the apostrophe-dropped typo ("didnt"), AND a typo
  // that drops the trailing letter too ("didn receive") — all three still
  // unambiguously read as a negation. Confirmed live 2026-09-12: the
  // dropped-letter form ("i didn receive otp when register") made a genuine
  // "didn't receive my OTP" complaint fall through to the general how-to
  // path (faq_how_to), which then answered from a stale pre-AI human-agent
  // SOP macro asking for a screenshot instead of routing to the
  // deterministic identity-verified OTP flow (runOtpProvision, which asks
  // for name + phone).
  if (/\b(my|mine|ko|akin|didn(?:'?t)?|did not|not receive|not received|haven(?:'?t)? received|can(?:'?t)? receive|can(?:'?t)? get|send me|give me|what is my|where is my|resend|re-send|hindi dumating|wala akong|di ko|hindi ko|code ko)\b/.test(t)) {
    return false;
  }
  return /\b(how|paano|pano|what is|ano ang|ano yung|where|saan|guide|steps?|instruction|need to do|get|receive)\b/.test(t);
}

export async function classifyIntent(conversationId: number, englishText: string, context?: string, originalText?: string): Promise<IntentResult> {
  if (isBareGreeting(englishText)) {
    return { intent: 'greeting', confidence: 0.98, accountSpecific: false };
  }
  const user = context && context.trim()
    ? `RECENT CONVERSATION:\n${context}\n\nCURRENT MESSAGE TO CLASSIFY:\n${englishText}`
    : englishText;
  const r = await llm().classify<IntentResult>({
    system: SYSTEM,
    user,
    schemaName: 'intent',
    schema: SCHEMA,
    cacheSystem: true,
  });
  await recordLlmCall({ conversationId, stage: 'intent', model: r.model, usage: r.usage });
  if (shareEarnNotCredited(originalText ?? '') || shareEarnNotCredited(englishText)) {
    return { ...r.data, intent: 'promotion_claim_specific', accountSpecific: true };
  }
  // "nag deposit tapos register bakit wala pa po akong natatanggap na bunos"
  // (ReqAI TKT-0479 / #87589): the missing thing is the BONUS → bonus_not_credited
  // (username only, a teammate checks), never the deposit receipt ask.
  // Winnings that didn't reach the balance ("I won but my money not increasing
  // yet", ReqAI TKT-0491 / #90617: a generated turnover explanation, no
  // username) → bet_not_settled, an account issue: the username, then a
  // teammate checks the game record (no BO bet-history endpoint).
  if (originalText && winningsNotCredited(originalText)) {
    return { ...r.data, intent: 'bet_not_settled', accountSpecific: true };
  }
  if (r.data.intent === 'bet_not_settled' && !r.data.accountSpecific) {
    return { ...r.data, accountSpecific: true };
  }
  if (originalText && bonusNotReceived(originalText)) {
    return { ...r.data, intent: 'bonus_not_credited', accountSpecific: true };
  }
  if (originalText && depositNotInMeansNotCredited(originalText)) {
    return { ...r.data, intent: 'deposit_not_credited', accountSpecific: true };
  }
  // A deposit-not-credited complaint is about the member's own deposit by
  // definition — same guardrail as otp_not_received below. Confirmed live
  // 2026-10-24 (#62807): the model said deposit_not_credited with
  // accountSpecific=false, the turn went down the knowledge path and was handed
  // off as intent-not-allowlisted instead of the username + receipt ask.
  if (r.data.intent === 'deposit_not_credited' && !r.data.accountSpecific) {
    return { ...r.data, accountSpecific: true };
  }
  if ((r.data.intent === 'withdrawal_delayed' || r.data.intent === 'withdrawal_rejected') && cashInMeansDeposit(englishText)) {
    return { ...r.data, intent: 'deposit_not_credited', accountSpecific: true };
  }
  if (r.data.intent === 'otp_not_received' && isGeneralOtpQuestion(englishText)) {
    return { intent: 'faq_how_to', confidence: r.data.confidence, accountSpecific: false };
  }
  // Deterministic guardrail: a genuine (non-general, see above) otp_not_received
  // complaint is ALWAYS account-specific by definition — there is no legitimate
  // case where the pipeline should answer it from general SOP/RAG content
  // instead of the identity-verified OTP flow (runOtpProvision). Don't trust the
  // model's own accountSpecific flag here: confirmed live 2026-09-12, a message
  // classified intent='otp_not_received' still came back accountSpecific=false,
  // which sent it down the general RAG path and surfaced a stale pre-AI
  // human-agent SOP macro asking for a screenshot instead of the correct
  // name+phone identity check.
  if (r.data.intent === 'otp_not_received' && !r.data.accountSpecific) {
    return { ...r.data, accountSpecific: true };
  }
  // Deterministic guardrail, same rationale as otp_not_received above: closing
  // an account is a security/compliance action, never something the pipeline
  // should treat as a general how-to question regardless of what the model's
  // own accountSpecific flag says.
  if (r.data.intent === 'account_deletion' && !r.data.accountSpecific) {
    return { ...r.data, accountSpecific: true };
  }
  // Restating the customer's own words discloses no account data, so recall is
  // never account-specific regardless of the model's flag.
  if (r.data.intent === 'conversation_recall' && r.data.accountSpecific) {
    return { ...r.data, accountSpecific: false };
  }
  return r.data;
}

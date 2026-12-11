// Ask before answering (ReqAI TKT-0682 / 0690 / 0694 / 0695 / 0702,
// 2026-11-03). Each of these openers got a guessed topic: a game-odds speech
// for "Animal race", the deposit username ask for "wala pa ako pang deposit",
// Secret Code steps for "Tagal po pumasok", GCash receipt steps for "pano ko
// send s inyo", and the deposit username ask for "maibalik yung 100?". All are
// openers whose topic is missing, so the fixed probe asks for it.

const GREETING_OR_ACK = /^(?:hi|hello|helo|hey|good|morning|afternoon|evening|gabi|umaga|hapon|magandang|po|ok|okay|okey|oks|sige|salamat|thanks?|thank|you|ty|yes|yep|oo|opo|no|hindi|wala|hm+|ah+|eh+|uy|admin|maam|ma'?am|sir|miss|mam|boss|idol|lods|test|testing|kumusta|kamusta|musta|bye|na|nga|naman|lang|ba|pa)$/i;
// Words that belong to a flow of their own (money, account, promos, the site).
const FLOW_WORD = /\b(?:deposit\w*|depo|withdr\w*|wd|cash\s*-?\s*(?:in|out)|gcash|g-?cash|maya|paymaya|bank|balance|bal|username|user|password|pass|otp|code|login|log\s*in|register\w*|account|acc|bonus|promo\w*|cashback|rebate|referr?al|refer|daily|free|spin|vip|ticket|receipt|resibo|link|site|app|apk|download|agent|human|live|chat|help|tulong|scam|refund|withdraw|pera|money|load|game\s*over|error|bug)\b/i;

// Game-category words (arcade, fishing, slots, "game") have the recommendation flow, not this.
const GAME_NOUN = /\b(?:race|racing|ace|sabong|poker|baccarat|roulette|blackjack|crash|mines|plinko|bingo|keno|jackpot|fortune|gems?|tongits|pusoy|mahjong|dragon|tiger|sic\s*bo|pinata|piñata|boxing|chicken|arcade|derby|horse|dice|wheel|crazy\s+time|super\s+ace|golden)\b/i;
/** "Animal race", "Fortune gems", "Sabong live" — a 2-3 word name and nothing
 *  else, as the chat's first message. Guard context: protects against a
 *  guessed answer about a game or feature we know nothing about. False
 *  trigger: a member opening with their full name → they get the probe and
 *  say what they need. Bypass: any flow word (deposit, OTP, bonus, …), a
 *  digit, punctuation of a question, or the brand name. */
export function bareTopicOpener(text: string | null | undefined, company?: string | null): string | null {
  const t = (text || '').trim().replace(/[.!]+$/, '');
  if (!t || /[\d?@/:]/.test(t) || FLOW_WORD.test(t)) return null;
  const words = t.split(/\s+/);
  if (words.length < 2 || words.length > 3 || !words.every((w) => /^[\p{L}&'-]{2,}$/u.test(w))) return null;
  // A name has no function words — "Tagal po pumasok", "ayaw na ko" are sentences.
  if (words.some((w) => /^(?:po|ang|ng|ko|mo|na|sa|ba|yung|ung|nyo|niyo|ako|ka|kayo|di|hindi|wala|ayaw|bakit|pano|paano|the|my|is|are|i|me|you|it|not|no|why|how|what|can|pls|please)$/i.test(w))) return null;
  if (words.every((w) => GREETING_OR_ACK.test(w)) || words.some((w) => GREETING_OR_ACK.test(w) && /^(?:hi|hello|good|magandang|salamat|thanks?|ok|okay|sige|oo|opo)$/i.test(w))) return null;
  if (company && t.replace(/\s+/g, '').toLowerCase().includes(company.toLowerCase().replace(/ph$/, ''))) return null;
  // Only a game name: names, insults, typos of other topics ("Elow poh",
  // "Walang bunos") are not this (60-day replay: 266 two-word openers, the
  // game-like ones are the only ones a game guess answered).
  if (!GAME_NOUN.test(t) || /\b(?:puta\w*|tang\s*ina|tangina|gago|bobo|yawa|scam\w*|kunat|daya|talo|lose|lost|panalo|win|bonus|bunos|banus|fuck\w*|arcade|fishing|slots?|games?|any)\b/i.test(t)) return null;
  return words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ');
}
export function topicProbe(lang: string, topic: string): string {
  return lang === 'en'
    ? `In order to provide you with better assistance, may I know what you need help with regarding ${topic}? 😊`
    : `Upang mas matulungan po namin kayo, maaari ko po bang malaman kung ano ang kailangan ninyo tungkol sa ${topic}? 😊`;
}

/** "Tagal po pumasok", "ang tagal dumating" — slow, with nothing named. */
export function bareSlowArrival(text: string | null | undefined): boolean {
  const t = (text || '').toLowerCase().replace(/[?.!,]+/g, ' ').replace(/\s+/g, ' ').trim();
  return /^(?:(?:hi|hello|po|admin|maam|mam|sir)\s+)*(?:bakit\s+|bkt\s+|ang\s+|an\s+|sobrang\s+|napaka\s*)?(?:tagal|tgal|tagl|antagal|matagal|bagal|tagal\s+na)(?:\s+(?:po|naman|nmn|nman|na|talaga|ah|eh))*\s+(?:pumasok|pomasok|pumapasok|dumating|dumarating|mag-?\s*reflect|ma-?\s*credit|lumabas|ma-?\s*receive)(?:\s+(?:po|naman|nmn|ah|eh|ha))*$/.test(t)
    || /^(?:it'?s\s+)?(?:taking\s+(?:too\s+|so\s+)?long|so\s+slow)(?:\s+to\s+(?:arrive|come\s+in|reflect))?$/.test(t);
}
export const SLOW_ARRIVAL_ASK: Record<string, string> = {
  en: "I'm sorry for the wait. 🙏 So we can check the right one, what hasn't come in yet — a deposit, a withdrawal, or a bonus / reward? 😊",
  tl: 'Pasensya na po sa paghihintay. 🙏 Para po ma-check namin ang tama, ano po ang hindi pa pumapasok — deposit, withdrawal, o bonus / reward? 😊',
};

/** "Mam na pic ko na po pano ko send s inyo" — how to send a picture here. */
export function asksHowToSendScreenshot(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 160) return false;
  return /\b(?:paano|pano|panu|pa'?no|how|saan|san|where)\s+(?:(?:ko|po|ba|do|i|to|will|can|ma|e|ito|yung|ung|na)\s+){0,3}(?:i-?|mag-?|ma-?)?(?:send|isend|upload|ipadala|ipapadala|padala|attach)\b/i.test(t)
    && /\b(?:pic\w*|picture|photo|litrato|larawan|screenshot|screen\s*shot|ss|image|imahe|kuha|nakuhanan|resibo|receipt)\b|\bpic\.?\s*(?:ko|nya)\b/i.test(t)
    && !/\b(?:gcash|maya|paymaya|bank)\s+(?:app\s+)?(?:receipt|resibo)\s+(?:makikita|saan|where)\b/i.test(t);
}
export function sendScreenshotHowTo(lang: string, channel: string | null | undefined, askConcern: boolean): string {
  const tg = channel === 'telegram';
  const en = (tg
    ? 'To send a screenshot here, tap the 📎 (paperclip) icon beside the message box, choose "Photo" or "Gallery", pick the picture and tap Send.'
    : 'To send a screenshot here, tap the 📎 (attachment) or image icon beside the message box, choose the picture from your gallery and send it.')
    + (askConcern ? ' And so we can help you right away, may I know what your concern is about? 😊' : ' 😊');
  const tl = (tg
    ? 'Para mag-send po ng screenshot dito, i-tap lang po ang 📎 (paperclip) icon sa tabi ng message box, piliin ang "Photo" o "Gallery", piliin ang larawan at i-tap ang Send.'
    : 'Para mag-send po ng screenshot dito, i-tap lang po ang 📎 (attachment) o image icon sa tabi ng message box, piliin ang larawan sa inyong gallery at i-send.')
    + (askConcern ? ' At para po matulungan namin kayo agad, maaari ko po bang malaman kung tungkol saan ang inyong concern? 😊' : ' 😊');
  return lang === 'en' ? en : tl;
}

/** "Akala ko wala pa ako pang deposit, try nyo ako para makalaro" — no money
 *  to deposit / asking to be let play, not a deposit problem (TKT-0690). */
export function noMoneyToDeposit(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return t.length <= 200 && /\b(?:wala|wla|walang)\s+(?:pa\s+|pang?\s+)?(?:ako\s+|akong\s+)?(?:pera\s+)?(?:pang|pam|pan)\s*-?\s*(?:deposit\w*|depo|cash\s*-?\s*in|laro|taya)\b/i.test(t)
    && !/\b(?:pumasok|dumating|credited|reflect\w*|nabawas|deducted|resibo|receipt)\b/i.test(t);
}
export const NO_DEPOSIT_PROBE: Record<string, string> = {
  en: "In order to provide you with better assistance, may I know more about your concern? Are you having trouble with a deposit, or are you looking for a promotion you can join? 😊",
  tl: 'Upang mas matulungan po namin kayo, maaari ko po bang malaman ang mas detalyadong impormasyon tungkol sa inyong concern? May problema po ba sa deposit, o naghahanap po kayo ng promotion na puwedeng salihan? 😊',
};

/** "Pwede pa ba maibalik yung 100?" — money back, kind not named (TKT-0702). */
export function asksAmountBackNoKind(text: string | null | undefined): string | null {
  const t = (text || '').trim();
  if (!t || t.split(/\s+/).length > 16) return null;
  // "pkibalik" / "pakibalik" too (ReqAI TKT-0810 / #104136).
  if (!/\b(?:ma-?|i-?|mai-?|p(?:a)?ki-?\s*)?bal[ie]k\w*|\breturn\w*|\brefund\w*|\bmabawi\w*|\bbawiin\b/i.test(t)) return null;
  if (/\b(?:deposit\w*|depo|cash\s*-?\s*in|withdr\w*|widraw\w*|wd|cash\s*-?\s*out|bonus|cashback|rebate|promo\w*|code|reward|ipinasok|pinasok|ipanasok|nilagay|natalo|talo|lost|laro|salaro|games?|taya|bet|buy|pumasok|pomasok|gcash|maya|kridito|credits?|\w*d?r[oa]w\w*)\b/i.test(t)) return null;
  const m = /(?:₱|php\s*|p\s?)?(?<![\d.,])(\d{2,6}(?:\.\d{2})?)(?![\d])/i.exec(t);
  return m ? m[1]! : null;
}
export function amountBackKindAsk(lang: string, amount: string): string {
  return lang === 'en'
    ? `I understand, and I'd be glad to check this. 🙏 To help you properly, may I know if the ₱${amount} is about a deposit or a withdrawal (or a promo credit / bonus)?`
    : `Naiintindihan ko po, at masaya po kaming i-check ito. 🙏 Para po matulungan namin kayo nang tama, maaari ko po bang malaman kung ang ₱${amount} ay tungkol sa deposit o withdrawal (o promo credit / bonus)?`;
}

/** "I forgot my password", "nakalimutan ko password ko", "how to reset my
 *  password" — the member knows what's wrong, so the username comes first
 *  (ReqAI TKT-0689 / #93556: got "send a screenshot of the issue"). An error
 *  on screen ("wrong password", "sign in failed") still gets the screenshot. */
export function forgotPassword(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return /\b(?:forgot|forget|forgotten|nakalimutan|nalimutan|limot|nakalimot|lost)\s+(?:ko\s+)?(?:na\s+)?(?:my\s+|ang\s+|yung\s+|ung\s+|ko\s+)?(?:pass\s*word|password|pw|pass)\b|\b(?:pass\s*word|password)\s+(?:ko\s+)?(?:nakalimutan|nalimutan|limot)\b|\breset\w*\s+(?:my\s+|ang\s+|yung\s+)?(?:pass\s*word|password)\b/i.test(t)
    && !/\b(?:wrong|incorrect|mali|error|sign\s*in\s+failed|invalid)\b/i.test(t);
}

// "Saan napasok ang wdrawal ko na naka bind na # sa account ko?" — WHERE a
// withdrawal went (ReqAI TKT-0691 / #102143: "wdrawal" wasn't read as a
// withdrawal and the transaction receipt was asked for). The destination is
// a teammate's check (no BO endpoint for it), so: the username, then a teammate.
const WD_ANY_RE = /\b(?:with\s*d?raw\w*|withraw\w*|widraw\w*|wdraw\w*|wdrawal|wdrwl|wd|w\/d|winifraw\w*|wedr[oa]\w*|widr[oa]\w*|cash\s*-?\s*out\w*|payout)\b/i;
export function asksWhereWithdrawalWent(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  // "bakit hindi pumasok yung withdrawal ko" is not-received (the missing-WD flow).
  return t.length <= 220 && WD_ANY_RE.test(t) && !/\b(?:hindi|hnd|di|wala|wla|not|never)\s+(?:pa\s+|po\s+)*(?:pumasok|dumating|natanggap|received|arrived)\b/i.test(t)
    && /\b(?:saan|san|where|which|anong|ano\s*ng|kaninong|kanino|whose)\b[^.?!]{0,40}\b(?:napasok|pumasok|pinasok|napunta|pumunta|ipinadala|pinadala|sinend|nisend|went|go|sent|account|number|numero|#|gcash|maya|wallet)\b|\b(?:napasok|napunta|pumasok)\s+(?:sa\s+)?(?:ibang|other|wrong|maling)\b/i.test(t);
}
export const WD_DESTINATION_USERNAME_ASK: Record<string, string> = {
  en: "I'd be glad to check where your withdrawal was sent. 😊 May I kindly have your username so a teammate can verify the withdrawal record and the account it went to?",
  tl: 'Masaya po kaming i-check kung saan naipadala ang inyong withdrawal. 😊 Maaari ko po bang hingin ang inyong username para ma-verify ng isang teammate ang withdrawal record at kung saang account ito pumasok?',
};

// Our OTP / code question is open and the member writes about something else
// (ReqAI TKT-0700 / #98619: "yung sa code po" → which code? → login or
// register? → "nag-deposit ako 50, makukuha ko na ba yung free?" got the Daily
// Free answer, the code concern dropped) → reconfirm the first concern once.
export const OPEN_CODE_RECONFIRM: Record<string, string> = {
  en: "Before we continue — do you still need help with the code you mentioned earlier (the OTP for logging in or registering)? If you mean the Secret Code / Free Code promotion instead, just let me know and I'll help you with that. 😊",
  tl: 'Bago po tayo magpatuloy — kailangan pa po ba ninyo ng tulong sa code na nabanggit ninyo kanina (ang OTP para sa pag-login o pag-register)? Kung ang tinutukoy po ninyo ay ang Secret Code / Free Code promotion, sabihin lang po at tutulungan ko kayo diyan. 😊',
};

// "Wala pang pumapasok sa gcash ko" — money not in the wallet, kind not named
// (ReqAI TKT-0705 / #113256: got "send a screenshot of the error"). The
// owner's deposit-or-withdrawal question answers it (its replies are handled).
export function walletMoneyNotInNoKind(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  // Not an ack ("ok wait ko po pumasok…"), a negation present, and not "deducted from GCash, not in the game" (a deposit).
  if (/\b(?:wait|antay|hintay|salamat|thanks?|noted)\b/i.test(t) || !/\b(?:hindi|hndi|hnd|hinde|hinde|di|d|dipa|dpa|nd|wala|wla|walang|ayaw|not|never|no)\b/i.test(t)
    || /\b(?:nabawas\w*|bawas\w*|deducted|kinaltas)\b|\b(?:sa|into?)\s+(?:laro|game|site|account|acc|acct)\b/i.test(t)) return false;
  // "Wala pa po sa gcash ko" — nothing in the wallet yet, no verb (ReqAI TKT-0754 / #103610).
  if (t.length <= 80 && /^\s*(?:wala|wla)\s+(?:pa\s+|parin\s+|pa\s+rin\s+|padin\s+)?(?:po\s+)?(?:sa|s)\s+(?:g-?cash|maya|paymaya|e-?wallet)\b/i.test(t)) return true;
  return t.length <= 160 && /\b(?:g-?cash|gcash|maya|paymaya|e-?wallet|wallet|bank)\b/i.test(t)
    && /\b(?:pumasok|pomasok|pumapasok|pomapasok|pomadok|pumadok|dumating|dumarating|nag-?\s*reflect|reflect\w*|received|natanggap|arrived|credited|pasok)\b/i.test(t);
}
// "It's still locked" alone (ReqAI TKT-0707 / #93769: read as a login lock and
// got the username ask; the member meant a prize) → what is locked?
export function bareStillLocked(text: string | null | undefined): boolean {
  const t = (text || '').toLowerCase().replace(/[?.!,]+/g, ' ').replace(/\s+/g, ' ').trim();
  return /^(?:(?:it['’]?s|its|it\s+is|still|pa\s*rin|parin|padin|naka|is|po|ay)\s+)*(?:lock|locked|naka-?lock|nakalock|lock\s+pa)(?:\s+(?:pa\s*rin|parin|padin|pdin|pa|po|still|again|ulit|na\s+naman))*$/.test(t);
}
export const LOCKED_WHAT_ASK: Record<string, string> = {
  en: "I'm sorry for the trouble. 🙏 So we can check the right thing, what is locked — your account (you can't log in), or a prize / promotion on your account? 😊",
  tl: 'Pasensya na po sa abala. 🙏 Para po ma-check namin ang tama, ano po ang naka-lock — ang inyong account (hindi makapag-login), o isang prize / promotion sa inyong account? 😊',
};
// "Wow mag papasok na nlang" — an opener saying they'll just put money in, no
// concern (ReqAI TKT-0704 / #93755: got the deposit username ask) → the
// requester's probe.
export function bareWillDeposit(text: string | null | undefined): boolean {
  const t = (text || '').toLowerCase().replace(/[?.!,]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.split(' ').length <= 8 && /^(?:(?:wow|sige|cge|ok|okay|eh|ah|so|edi|e\s*di|po)\s+)*(?:mag\s*-?\s*papasok|magpapasok|maglalagay|mag\s*-?\s*lalagay|mag\s*-?\s*cash\s*-?\s*in|magca?sh\s*in|magdedeposit|mag\s*-?\s*dedeposit|magdeposit|mag\s*-?\s*deposit)(?:\s+(?:na|po|ako|nalang|nlang|na\s+lang|lang|lng|ulit|muna))*$/.test(t);
}
/** "Ng deposit ako ngayon", "nag deposit ako sa gcash" — a bare statement that
 *  they deposited, no problem named (ReqAI TKT-0797 / #98440: got the Maya
 *  deposit steps, then a receipt ask). The requester's question first. */
export function bareDidDeposit(text: string | null | undefined): boolean {
  const t = (text || '').toLowerCase().replace(/[?.!,]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.split(' ').length <= 8
    && /^(?:(?:ah|eh|sir|maam|ma'am|po|ok|okay)\s+)*(?:ng|nag|naka|nakapag)\s*-?\s*(?:deposit|depo|cash\s*-?\s*in|top\s*-?\s*up)\s+(?:na\s+)?(?:po\s+)?(?:ako|aq|me)(?:\s+(?:po|ngayon|kanina|today|na|sa\s+(?:gcash|g-cash|maya|paymaya)|gamit\s+(?:ang\s+)?(?:gcash|maya)|\d[\d,.]*|php|pesos?))*$/.test(t);
}
/** "Hi, i deposit 1k pesos in my account" — the English statement, no
 *  problem named (ReqAI TKT-0852 / #119498, TKT-0882 / #130610: got the
 *  PayMaya minimum deposit line). Same question as bareDidDeposit. */
export function bareDidDepositEn(text: string | null | undefined): boolean {
  const t = (text || '').toLowerCase().replace(/[?.!,]+/g, ' ').replace(/\s+/g, ' ').trim();
  const amt = String.raw`(?:(?:php|p|₱)\s*)?\d[\d,.]*\s*k?(?:\s*(?:pesos?|php))?`;
  return t.split(' ').length <= 12 && new RegExp(String.raw`^(?:(?:hi|hello|hey|good\s+(?:morning|afternoon|evening|day)|sir|maam|ma'am|po)\s+)*i\s+(?:just\s+|already\s+|have\s+)?(?:deposit(?:ed)?|made\s+a\s+deposit(?:\s+of)?|top\s*-?\s*up(?:ped)?|cash\s*-?\s*in(?:ned)?)(?:\s+${amt})?(?:\s+(?:in(?:to)?|to|on)\s+(?:my\s+)?(?:account|acc|wallet|balance))?(?:\s+(?:via|thru|through|using|from)\s+(?:gcash|g-cash|maya|paymaya))?(?:\s+(?:today|earlier|now|po|already))*$`).test(t);
}
export const DEPOSIT_ISSUE_CONFIRM: Record<string, string> = {
  en: 'May I kindly confirm if you are experiencing any issues with your deposit, or is there anything else you would like us to assist you with?',
  tl: 'Maaari ko po bang makumpirma kung may problema po ba kayo sa inyong deposit, o may iba pa po ba kayong nais na ipatulong sa amin?',
};
export const CONCERN_PROBE_REQUESTER: Record<string, string> = {
  en: 'In order to provide you with better assistance, can I know more detailed information about your concern? 😊',
  tl: 'Upang mas matulungan po namin kayo, maaari ko po bang malaman ang mas detalyadong impormasyon tungkol sa inyong concern? 😊',
};

// A personal name sent for the username (ReqAI TKT-0710 / #93914: "Willito
// Francisco" after the username ask was taken as an answer and the model
// wrote about changing bank details). Every word capitalised, 2-5 words, no
// function / promo / insult words — 60-day replay: 32 hits, all names but two
// gibberish strings. → the owner's USERNAME_NAME_HINT (TKT-0548 wording).
export function nameNotUsername(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  const words = t.split(/\s+/);
  return words.length >= 2 && words.length <= 5 && words.every((w) => /^[A-ZÑ][A-Za-zÑñ.'-]+$/.test(w))
    && !/\b(?:po|ko|na|ang|ng|sa|yes|no|ok|okay|hello|hi|good|thanks?|salamat|username|user|name|deposit|withdraw\w*|gcash|maya|account|password|otp|live|agent|spin|wheel|free|daily|cash\w*|bonus|promo\w*|scam\w*|puta\w*|tang\w*|bobo|gago|life|kindly|check|yesterday|today|parang|paulit|ganon|hay|naku|isa)\b/i.test(t);
}

// "Asan na po yong ref number?" / "Pwede makuha ref number" — the reference
// number with no transaction named (ReqAI TKT-0712 / #93932: got the GCash
// Inbox steps, a guess) → which transaction it is for.
export function asksRefNumberNoKind(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  // The bare words too: "Ref number poo" (TKT-0718).
  const bare = /^(?:yung\s+|ung\s+|the\s+|my\s+)?ref(?:erence)?\.?\s*(?:no\.?|num(?:ber)?|#|code)?(?:\s+(?:po+|pls|please|nyo|niyo|ko))*\s*[?.!]*$/i.test(t);
  return t.length <= 120 && /\b(?:ref(?:erence)?\.?\s*(?:no\.?|num(?:ber)?|#)|ref\s*number|reference)\b/i.test(t)
    && (bare || /\b(?:asan|nasaan|saan|san|where|pwede|puwede|pede|makuha|kunin|pahingi|penge|give|send|ano|what|can\s+i|paki)\b/i.test(t))
    && !/\b(?:deposit\w*|depo|cash\s*-?\s*in|withdr\w*|qithdr\w*|widraw\w*|wd|cash\s*-?\s*out|ticket|tk\d|bonus|promo\w*|otp|gcash\s+app|maya\s+app)\b/i.test(t)
    // Not "I already sent the reference" / a number given / "where do I use it".
    && !/\b(?:na\s*-?\s*send|nag\s*-?\s*send|nagbigay|binigay|sinend|pag\s+send|send\s+na|gamitin|use)\b|\d{6,}/i.test(t);
}
export const REF_WHICH_ASK: Record<string, string> = {
  en: "Sure, I can help with that. 😊 Which transaction is the reference number for — a deposit or a withdrawal? If you have a screenshot of that transaction from our site's history, please send it too.",
  tl: 'Sige po, tutulungan ko po kayo. 😊 Para saang transaksyon po ang reference number na hinahanap ninyo — deposit o withdrawal? Kung may screenshot po kayo ng transaksyong iyon mula sa history ng site, pakisend na rin po.',
};

// "Sa gcash po ako nag withdrew hndi sa pay maya" — the member says they
// already withdrew, no amount, no question (ReqAI TKT-0715 / #113294: got the
// how-to-withdraw steps). The no-amount sibling of statesWithdrawalAmount →
// the same concern question.
export function statesWithdrewNoAmount(text: string | null | undefined): boolean {
  // "hndi sa pay maya" negates the wallet, not the withdrawal — dropped first.
  const t = (text || '').trim().replace(/\b(?:hindi|hndi|hnd|di|not)\s+(?:sa\s+|on\s+|via\s+)?(?:pay\s*maya|maya|g-?cash|bank)\b/gi, ' ');
  if (!t || t.length > 90 || t.split(/\s+/).length > 10 || /\?|\d/.test(t)) return false;
  // A plain statement only: any negation / problem / condition word is a concern of its own.
  if (/\b(?:hindi|hndi|hnd|di|dipa|d|wala|wla|walang|not|never|diko|dko|tanggap|nakuha|process\w*|tagal|katagal|kapag|pag|ngayon|ngaun|nangyayari|binabalik|balik|wait|antay|sana|gusto|dati|hack\w*|where|saan|san|wrong|mali|cannot|can'?t|dadating|darating|minutes?|kagabi|kagabe|kahapon|wd\s+ko)\b/i.test(t)) return false;
  return /\b(?:nag-?\s*withdr\w*|nakapag-?\s*withdr\w*|nag-?\s*wd|withdrew|winithdr\w*|winidraw\w*|nag-?\s*widraw\w*|i\s+(?:already\s+)?withdr\w*|i\s+made\s+a\s+withdrawal)\b/i.test(t)
    && !/\b(?:how|paano|pano|panu|pwede|puwede|pede|can|minimum|magkano|ilan|why|bakit|pending|processing|cancel\w*|refund\w*|pumasok|pomasok|dumating|received?|natanggap|reflect\w*|ref|reference|error|failed|ayaw)\b/i.test(t);
}
export function wdDoneConcernAsk(lang: string): string {
  return lang === 'en'
    ? "Thank you for letting me know! 😊 May I confirm if you have a concern with this withdrawal — for example, it hasn't arrived in your GCash or PayMaya yet? If so, please share your username so I can check its status for you."
    : 'Salamat po sa pagpapaalam! 😊 May concern po ba kayo sa withdrawal na ito — halimbawa, hindi pa po ito dumarating sa inyong GCash o PayMaya? Kung ganoon po, pakibigay po ang inyong username para ma-check ko ang status nito.';
}

// "Yung withdraw ko cancel pero hindi na refund" (ReqAI TKT-0716 / #93946: the
// model said "no reimbursement for losses") → the username, then a teammate
// checks the cancelled withdrawal and its refund (requester's flow).
export function wdCancelledNotRefunded(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return t.length <= 220 && /\b(?:withdr\w*|withraw\w*|widraw\w*|wi?n?i?th?d?r[eoa]w\w*|wedr[oa]\w*|widr[oa]\w*|wdraw\w*|wd|cash\s*-?\s*out)\b/i.test(t)
    && /\bcancel\w*|\bna-?\s*cancel\w*|\bkinansel\w*/i.test(t)
    && /\b(?:hindi|hndi|hnd|di|wala|wla|not|no|never|yet)\b[^.?!]{0,40}\b(?:refund\w*|na-?\s*refund\w*|bumalik|ibinalik|binalik|balik|returned|back|account)\b|\b(?:refund\w*|bumalik|balik)\b[^.?!]{0,20}\b(?:wala|hindi|not)\b/i.test(t);
}
export const WD_CANCEL_USERNAME_ASK: Record<string, string> = {
  en: "I'm sorry the cancelled withdrawal hasn't been returned to your account yet. 🙏 May I kindly have your username so we can check this withdrawal in our system? A teammate will take it from there.",
  tl: 'Paumanhin po at hindi pa naibabalik sa inyong account ang na-cancel na withdrawal. 🙏 Maaari ko po bang hingin ang inyong username para ma-check namin ang withdrawal na ito sa aming system? Ang isang teammate po ang susunod na tutulong sa inyo.',
};

// The site's withdrawal screen with "Insufficient balance" (ReqAI TKT-0717 /
// #113304: got "how can I help with the picture", then the website link). The
// amount asked is more than the available credit the same screen shows; the
// minimum withdrawal is ₱100 (Codary withdrawal rules).
export function insufficientBalanceWdScreen(vision: string | null | undefined): { amount: string | null; available: string | null } | null {
  const v = (vision || '').replace(/\*\*/g, '');
  if (!/\binsufficient\s+(?:balance|credit|funds?)\b/i.test(v) || !/\bwithdraw\w*|payout\b/i.test(v)) return null;
  const amount = /\bwithdraw\w*\s+amount\W{0,6}(?:₱|php|p)?\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/i.exec(v)?.[1] ?? null;
  const available = /\bavailable\s+(?:credit|balance)\W{0,6}(?:₱|php|p)?\s*(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/i.exec(v)?.[1] ?? null;
  return { amount, available };
}
export function insufficientBalanceReply(lang: string, x: { amount: string | null; available: string | null }): string {
  const nums = x.amount && x.available;
  return lang === 'en'
    ? `Thank you for the screenshot! 🙏 The "Insufficient balance" message means the withdrawal amount${nums ? ` (₱${x.amount})` : ''} is higher than the credit available in your account${nums ? ` (₱${x.available})` : ''}. Please enter an amount that is not more than your available balance — the minimum withdrawal is ₱100. If you believe your balance should be higher, please send your username and a teammate will check it for you. 😊`
    : `Salamat po sa screenshot! 🙏 Ang "Insufficient balance" ay ibig sabihin po na mas mataas ang withdrawal amount${nums ? ` (₱${x.amount})` : ''} kaysa sa available na credit sa inyong account${nums ? ` (₱${x.available})` : ''}. Pakilagay po ang halagang hindi lalampas sa inyong available balance — ₱100 po ang minimum withdrawal. Kung sa tingin po ninyo ay dapat mas mataas ang inyong balance, pakibigay po ang inyong username at iche-check ito ng isang teammate. 😊`;
}

// The site's withdrawal screen with an amount BELOW the ₱100 minimum (ReqAI
// TKT-1008 / #145962: sent right after our "₱379 Completed" answer, it raised a
// Missing WD ticket for the ₱379). It is a new withdrawal attempt, not proof
// that the completed one never arrived → the minimum-withdrawal answer.
export function belowMinWdScreen(vision: string | null | undefined): { amount: string | null } | null {
  const v = (vision || '').replace(/\*\*/g, '');
  if (!/\bwithdraw\w*|\bpayout\b/i.test(v)) return null;
  if (/\binsufficient\s+(?:balance|credit|funds?)\b/i.test(v)) return null; // insufficientBalanceWdScreen's
  const amount = /\bamount\b[^.]{0,30}?(?:₱|php|p)\s*(\d{1,3}(?:\.\d{1,2})?)\b/i.exec(v)?.[1] ?? null;
  const saysBelow = /\b(?:below|less\s+than|under|lower\s+than)\s+(?:the\s+)?minimum\b|\bdoes\s+not\s+meet\s+the\s+minimum\b/i.test(v);
  // "Minimum P 100", "minimum withdrawal is P100", "min. amount: ₱100" (ReqAI
  // TKT-1008 re-test #148668: "an amount of P85 entered; minimum withdrawal is
  // P100" was missed and a Missing WD ticket was raised again).
  const minShown = /\bmin(?:imum|\.)?(?:\s+(?:withdraw\w*|amount|payout|limit))?(?:\s+(?:is|of|amount))?\W{0,4}(?:₱|php|p)\s*100\b/i.test(v);
  if (saysBelow || (minShown && amount != null && Number(amount) < 100)) return { amount };
  return null;
}
export function belowMinWdReply(lang: string, x: { amount: string | null }): string {
  return lang === 'en'
    ? `Thank you for the screenshot! 🙏 The amount on your withdrawal screen${x.amount ? ` (₱${x.amount})` : ''} is below the minimum withdrawal of ₱100, so it can't be submitted. Please enter an amount of at least ₱100 that is not more than your available balance — withdrawals go to your GCash or PayMaya account. 😊`
    : `Salamat po sa screenshot! 🙏 Ang halaga sa inyong withdrawal screen${x.amount ? ` (₱${x.amount})` : ''} ay mas mababa sa minimum withdrawal na ₱100, kaya hindi po ito maipapasa. Pakilagay po ang halagang hindi bababa sa ₱100 at hindi lalampas sa inyong available balance — ang withdrawal po ay papasok sa inyong GCash o PayMaya account. 😊`;
}

// "Wala po talaga ee" as the first message (ReqAI TKT-0719 / #113322: got a
// generic "share your difficulties") → what is missing?
export function bareNothingOpener(text: string | null | undefined): boolean {
  const t = (text || '').toLowerCase().replace(/[?.!,]+/g, ' ').replace(/\s+/g, ' ').trim();
  return /^(?:(?:hi|hello|po|admin|maam|mam|sir)\s+)*(?:wala|wla|wl|walang)(?:\s+(?:po|pa|parin|pa\s+rin|padin|talaga|tlga|tlaga|nga|naman|nmn|na|e+|eh+|ah+|ho))*$/.test(t);
}

// A complaint about a promo we just explained, or a promo + something that
// stopped / skipped ("Humito na, bigla nlng dumeritsu" → "Ang free spin nyo",
// "Anu yan scam", ReqAI TKT-0722 / #94193: the Play & Spin rules three times)
// → a screenshot of the issue for a teammate (requester's flow).
const PROMO_RE = /\b(?:free\s*spins?|play\s*&?\s*spin|spin\s*wheel|daily\s*free|cash\s*back|free\s*balls?|lucky\s*drop|bonus|promo\w*)\b/i;
export function promoIssueComplaint(text: string | null | undefined, recentCustomer: string[], lastBot: string): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 160) return false;
  const glitchBefore = recentCustomer.some((c) => /\b(?:humito|huminto|tumigil|stuck|na-?stuck|bigla\w*|dumiretso|dumeritsu|dumi?ret?s[ou]|nag-?hang|nawala|error|glitch|nag-?skip|skip)\b/i.test(c));
  const complaint = /\b(?:scam\w*|daya|madaya|ano\s*(?:yan|ba\s*yan)|anu\s*yan|bakit\s+ganyan|ayaw|hindi\s+gumana|not\s+working|di\s+gumagana)\b/i.test(t);
  return (PROMO_RE.test(t) && glitchBefore) || (complaint && PROMO_RE.test(lastBot));
}

// "Yan boss" right after our "Completed" answer (ReqAI TKT-0725 / #113360: got
// the how-to-withdraw steps) — pointing at that withdrawal, not a new question.
export function barePointer(text: string | null | undefined): boolean {
  return /^(?:a?yan|eto|ito|yun|ayun|that|this)(?:\s+(?:na|nga|po|boss|bos|maam|mam|sir|idol|lods|oh|o|yung|un))*\s*[.!]*$/i.test((text || '').trim());
}
export const WD_COMPLETED_ARRIVED_ASK: Record<string, string> = {
  en: "Thank you! 😊 Has this withdrawal arrived in your GCash / PayMaya? If it still hasn't come in, just let me know and I'll connect you with a teammate who will check it.",
  tl: 'Salamat po! 😊 Pumasok na po ba ang withdrawal na ito sa inyong GCash / PayMaya? Kung hindi pa rin po, sabihin lang po at iko-connect ko kayo sa isang teammate na magche-check nito.',
};

// "K", "J" — a single letter that answers nothing (ReqAI TKT-0730 / #102559:
// "J" got the find-your-Login-ID steps). Not y / n / o (yes, no, oo).
export function meaninglessLetter(text: string | null | undefined): boolean {
  // "k" (ok) and "uu" (yes) are answers — excluded with y / n / o.
  return /^\s*([a-jlmp-tv-xz])\1{0,2}\s*[.!?]*\s*$/i.test(text || '');
}
export const HOW_CAN_I_HELP_AGAIN: Record<string, string> = {
  en: "Sorry, I didn't quite get that. 😊 How can I help you today?",
  tl: 'Pasensya na po, hindi ko po masyadong naintindihan. 😊 Ano po ang maitutulong ko sa inyo ngayon?',
};

// "Ok Hanggang u. Lng kyo" as the FIRST message (ReqAI TKT-1087 / #156079:
// got "Sige po, nandito lang ako 😊…") — an "ok / sige" that answers nothing
// and names no concern → ask what they mean (HOW_CAN_I_HELP_AGAIN).
// GUARD (rule 4c): protects against agreeing with / chatting about a message
// we did not understand. False trigger: a short opener in words this list
// does not know as a concern ("ok lang kung ayw") → one polite clarify ask.
// Not: thanks / goodbyes / waiting / received / a "…ba" question, or any
// concern word (60-day replay: 3 openers, all unclear). Bypass: none needed.
const UNCLEAR_TOPIC_RE = /\b(?:depo\w*|dep|withdr\w*|widraw\w*|wd|cash\w*|g-?cash|maya|paymaya|bonus\w*|promo\w*|acc(?:ount|t)?s?|login|log\s*in|pass\w*|otp|user\w*|games?|laro|spins?|codes?|refer\w*|bal(?:ance)?|panalo|nanalo|win\w*|regis\w*|verif\w*|kyc|bank|wallet|load|pera|money|amount|piso|pesos?|php|link|app|site|website|scam|block\w*|ban\w*|lock\w*|human|agent|live|tao|cs|admin|reward\w*|claim\w*|free|vip|turnover|rebate|cashback|payout|bayad|nag|hindi|di|wala|wla|ayaw|bakit|bkit|paano|pano|ano|anu|saan|san|kailan|help|tulong|concern|problem\w*|issue)\b|\d/i;
const UNCLEAR_CLOSE_RE = /\b(?:salam\w*|slamat|thanks?|thank\w*|tenk\w*|tnk\w*|tank\s*u|ty|tnx|bye|ingat|goodbye|noted|got\s*it|see\s*(?:u|you|ya)|tom+or+ow|bukas|ba|hihintay|hintay|antay|wait\w*|sana|nakuha|natanggap|na-?receive|received|ok\s*na|gud|good)\b/i;
/** "BAKA GUSTO NYO SUBUKAN" as the FIRST message — words with no concern,
 *  no greeting, no question (ReqAI TKT-1103 / #159505: the model asked for the
 *  username and listed topics) → ask what the concern is first. */
// Every word from this list: function words + "try / want / maybe" — nothing
// that names a concern (60-day replay of first messages; the earlier
// "no concern word" rule caught 700+ real complaints, so it is a word list).
const PLAIN_OPENER_WORDS = new Set(('baka bka gusto gsto gusto2 nyo niyo ninyo nio mo ko ako kayo kami tayo ka natin namin nila sila siya sya ' +
  'subukan subukin subok try itry i-try ba po naman nman nmn lang lng na pa din rin muna sana nga ' +
  'ito eto yan iyan yun iyon dito diyan dyan ngayon ngayun ulit uli talaga tlga pala ha hah haha hahaha hehe ' +
  'want you wanna maybe to me us it this that').split(/\s+/));
export function unclearPlainOpener(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 50 || /[?@\d]/.test(t)) return false;
  const words = t.toLowerCase().replace(/[^\p{L}\s-]/gu, ' ').split(/\s+/).filter(Boolean);
  if (words.length < 3) return false;
  return words.every((w) => PLAIN_OPENER_WORDS.has(w)) && words.some((w) => /^(?:subuk\w*|try|i-?try|gusto|gsto|want|wanna)$/.test(w));
}
export function unclearAckOpener(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 50 || /\?/.test(t)) return false;
  const m = /^(?:ok(?:ay|ey|i|s)?|k+|sige|sge|cge|oks)\b[\s.,!]*(.*)$/i.exec(t);
  if (!m) return false;
  const rest = m[1]!.replace(/[^\p{L}\s]/gu, ' ').trim();
  const words = rest.split(/\s+/).filter((w) => w && !/^(?:po|p|na|naman|nmn|lang|lng|ha|ah|eh|e|oh|o|ma'?am|maam|mam|sir|boss|idol|hi|hello|admin)$/i.test(w));
  return words.length >= 2 && !UNCLEAR_TOPIC_RE.test(rest) && !UNCLEAR_CLOSE_RE.test(rest);
}

// "What month it should be" / "Launching of bank deposit or withdrawal" — when
// bank deposits / withdrawals come (ReqAI TKT-1089/1090 / #156361: got "Which
// month are you asking about?" and "they will be introduced soon"). Asked
// with the bank named, or right after our "not available yet" answer about
// banks → the requester's wording: no date, e-wallet only for now.
// GUARD (rule 4c): protects against promising a launch month. False trigger:
// "when" about something else right after our bank answer → this reply once.
// Not: the member's own transaction ("when will my bank withdrawal arrive",
// a floating / waiting one) or a complaint ("why … issue when deposit").
// 60-day replay: 2 hits, both #156361.
const BANK_WHEN_RE = /\b(?:what\s+month|which\s+month|anong\s+(?:buwan|month)|what\s+date|when|kailan|kelan|kylan|launch\w*|lsunch\w*|lunch\w*|release\w*|magkakaroon|meron\s+na\s+ba|soon)\b/i;
const BANK_OWN_RE = /\b(?:why|bakit|bkit|issues?|problems?|floating|nakafloating|hintay|maghintay|maghhntay|antay|aq|ako|my|ko|akin|aking|arrive\w*|dumating|darating|pumasok|papasok|received|natanggap|credited|withdrew|nag\s*-?\s*withdraw|nagwithdraw|nagdeposit|nag\s*-?\s*deposit|transferred|sent)\b|\d/i;
export function asksBankLaunchTiming(text: string | null | undefined, lastBot: string): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 120 || BANK_OWN_RE.test(t) || !BANK_WHEN_RE.test(t)) return false;
  if (/\bbanks?\b/i.test(t)) return true;
  return /\bbanks?\b/i.test(lastBot) && /\b(?:not\s+(?:yet\s+)?available|hindi\s+pa|wala\s+pa|introduced|isn'?t\s+available|not\s+support\w*)\b/i.test(lastBot);
}
export const BANK_LAUNCH_UNKNOWN: Record<string, string> = {
  en: 'We sincerely apologize, but at this time, we are unable to determine when bank deposit and withdrawal services will become available. Currently, only e-wallet methods are available on our website. Thank you very much for your understanding.',
  tl: 'Taos-puso po kaming humihingi ng paumanhin, ngunit sa ngayon ay hindi pa po namin matukoy kung kailan magiging available ang bank deposit at withdrawal. Sa kasalukuyan, e-wallet methods lamang po ang available sa aming website. Maraming salamat po sa inyong pag-unawa.',
};

// "What games are possible to win?" / "which games have the highest winnings"
// (ReqAI TKT-0736 / #102868: the Popular-page recommendation again and again)
// → the requester's template: luck and strategy, no guarantee, Slothack.
export function asksWhichGamesWin(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (/\b(?:manipulat\w*|rigged|scam\w*|daya|madaya|no\s+chance|cheat\w*)\b/i.test(t)) return false; // a complaint, not a question
  return t.length <= 160 && /\b(?:games?|laro|laruin|slots?)\b/i.test(t)
    && /\b(?:win|wins|winning|winnings|manalo|panalo|mananalo|highest|pinaka\s*-?\s*mataas|malaki\s+ang\s+panalo|mataas\s+(?:ang\s+)?(?:win|panalo))\b/i.test(t)
    && /\b(?:what|which|anong|ano\s*ng|saan|specific|best|give\s+me|recommend\w*|possible|maganda)\b/i.test(t);
}
export function whichGamesWinReply(lang: string, slothack: boolean): string {
  if (lang === 'en') {
    return 'I completely understand your concern. I would also like you to understand that winning in our games depends on luck and strategy, so we cannot guarantee any results.'
      + (slothack ? " However, I'm happy to share that our site offers a Slothack feature that you can use as a guide while playing.\n\nWould you like me to share more details about how Slothack works?" : '');
  }
  return 'Lubos ko pong naiintindihan ang inyong concern. Nais ko rin pong ipaalam na ang pagkapanalo sa aming mga laro ay nakadepende sa swerte at diskarte, kaya hindi po namin magagarantiya ang anumang resulta.'
    + (slothack ? ' Gayunpaman, masaya po akong ibahagi na may Slothack feature ang aming site na maaari ninyong gamitin bilang gabay habang naglalaro.\n\nGusto po ba ninyong malaman ang higit pang detalye tungkol sa Slothack?' : '');
}

// "Pare mkuwa 58" — wants a specific amount, no promo named (ReqAI TKT-0738 /
// #102931: got the Secret Code receiver text) → a screenshot of that bonus.
export function wantsBonusAmountUnnamed(text: string | null | undefined): string | null {
  const t = (text || '').trim();
  if (t.length > 80 || /\b(?:deposit\w*|depo|cash\s*-?\s*in|withdr\w*|wd|cash\s*-?\s*out|otp|code|secret|free|daily|cashback|referr?al|refer|spin|vip|ball)\b/i.test(t)) return null;
  if (!/\b(?:makuha|mkuha|mkuwa|makuwa|kunin|ma-?claim|claim|get|para\s+sa)\b/i.test(t)) return null;
  // Balance / timing / turnover / level / lost money are their own questions.
  if (/\b(?:balance|nawala|level|turnover|oras|kailan|when|interes\w*|bogos|bulshit|bullshit|win|panalo)\b/i.test(t)) return null;
  // A date-named promotion ("11.11 mystery reward", ReqAI TKT-1081 / #154825) is no amount.
  if (/\b\d{1,2}\.\d{1,2}\b|\bmystery\b|\banimal\s*race\b|\bkarera\b/i.test(t)) return null;
  const m = /(?:₱|php\s*|p\s?)?\b(\d{2,4})\b/i.exec(t);
  return m ? m[1]! : null;
}

// "VIP", then a screenshot of the Promotion page (ReqAI TKT-0729 / #102541:
// the screenshot got the Refer Ball answer) — the promotion they just named.
const PROMO_NAMES: Array<[RegExp, string]> = [
  [/\bvip\b/i, 'VIP'], [/\bcash\s*back\b/i, 'Cashback'], [/\bdaily\s*free\b/i, 'Daily Free'], [/\bfree\s*spins?|play\s*&?\s*spin\b/i, 'Free Spin'],
  [/\brefer\s*(?:&|and)?\s*earn|referr?al\b/i, 'Refer & Earn'], [/\bfree\s*balls?|refer\s*ball\b/i, 'Free Balls'], [/\bsecret\s*code|free\s*code\b/i, 'Secret Code'],
];
export function namedPromoOnly(text: string | null | undefined): string | null {
  const t = (text || '').trim();
  if (!t || t.split(/\s+/).length > 4) return null;
  for (const [re, name] of PROMO_NAMES) if (re.test(t)) return name;
  return null;
}
export function promoTopicConfirm(lang: string, promo: string): string {
  return lang === 'en'
    ? `Thank you for the screenshot! 😊 About ${promo} — what would you like to know: how to get or claim it, or is there a problem with it on your account?`
    : `Salamat po sa screenshot! 😊 Tungkol po sa ${promo} — ano po ang gusto ninyong malaman: paano ito makuha o ma-claim, o may problema po ba rito sa inyong account?`;
}

// "…okey lang kng hindi mabigay, delate ko nlang itong games na to" — giving
// up on the site after a frustration (ReqAI TKT-0751 / #113551: offered to
// delete the chat) → the owner's leaving-empathy reply, which asks what happened.
export function deleteGameVent(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return t.length <= 220 && /\b(?:dele?te|delate|i-?delete|burahin|bura|uninstall|unistall|i-?uninstall|tanggalin)\b[^.?!]{0,30}\b(?:games?|laro|app|site)\b/i.test(t)
    && !/\b(?:account|acc|acct)\b/i.test(t) // account deletion has its own handling
    && !/\b(?:paano|pano|panu|how|pwede|puwede|pwedi|can\s+you|could\s+you|paki\w*|pa-?delete|request)\b/i.test(t);
}

// "Bakit hindi ko na receive" — not received, nothing named (ReqAI TKT-0760 /
// #94409: got an OTP guess) → the requester's probe.
export function bareNotReceived(text: string | null | undefined): boolean {
  const t = (text || '').toLowerCase().replace(/[?.!,]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.split(' ').length <= 7
    && /^(?:(?:bakit|bkt|bat|why|hello|hi|po|maam|sir)\s+)*(?:hindi|hndi|di|d|ndi|not)\s+(?:ko\s+|po\s+|pa\s+|parin\s+|pa\s+rin\s+)*(?:na\s*-?\s*)?(?:rec[ie]{1,2}v\w*|receiv\w*|natanggap|natatanggap|nakuha|nakukuha|dumating|dumarating|received)(?:\s+(?:po|ko|pa|parin|yet|nga|naman))*$/.test(t);
}

// "May referral code ako galing sa kaibigan ko" — Refer & Earn or the Secret
// Code? Both exist, and members call either a "referral code" (ReqAI TKT-0692
// reopened 2026-11-04: the reviewer wants the question before any guidelines).
export function ambiguousReferralCode(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return t.length <= 200 && /\breferr?al\s*code\b/i.test(t)
    && !/\b(?:se?c?ret|sicret|fre+|redeem)\s*code\b|\b(?:refer\s*(?:&|and)\s*earn|link|bonus\s+ng\s+referral)\b/i.test(t);
}
export const REFERRAL_OR_SECRET_ASK: Record<string, string> = {
  en: "Just to make sure I give you the right information 😊 — is this about the Refer & Earn promotion (your referral link / inviting friends), or the Secret Code / Free Code promotion (a code from a friend that you redeem)?",
  tl: 'Para po matiyak na tama ang maibibigay kong impormasyon 😊 — tungkol po ba ito sa Refer & Earn promotion (ang inyong referral link / pag-imbita ng kaibigan), o sa Secret Code / Free Code promotion (code mula sa kaibigan na ire-redeem ninyo)?',
};

// After our "can't withdraw → username" ask, "Wala na ako turn over" / "tapos na
// turnover ko" — the turnover isn't the reason (ReqAI TKT-0761 / #94429: got the
// turnover rules again) → the username and a screenshot of the error.
export function turnoverNotTheReason(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return t.length <= 160 && /\bturn\s*-?\s*over\b|\brollover\b/i.test(t)
    && /\b(?:wala\s+na|tapos\s+na|done|completed?|na-?\s*meet|naabot|meet\s+na|no\s+more|cleared|zero|0)\b/i.test(t);
}
/** "Di ko po ma cash out Pera ko", "hindi ako makapag withdraw", "can't withdraw
 *  my money" — the member can't withdraw, no reason given (ReqAI TKT-0774 /
 *  #95722: a generated 1x-turnover explanation was the reply). Username + a
 *  screenshot of the error first, before any guess at the cause. Guard
 *  context: protects against assuming turnover. False trigger: a turnover /
 *  bonus / minimum question (excluded — those have answers), a delay ("hindi
 *  pa pumapasok", excluded by arrival / pending words) and how-to questions. */
export function reportsCantWithdraw(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 120) return false;
  // "bakit / why" already goes to the can't-withdraw username ask; linked / another account has its own reply.
  if (/\b(bakit|bkit|baket|bat|why|another|linked|link|same|iba|ibang|isa\s+lang|cousin|kaibigan|friend|code|deposit\w*|depo)\b/i.test(t)) return false;
  if (/\b(how|paano|pano|panu|turn\s*-?\s*over|rollover|bonus|minim\w*|min|pumasok|pumapasok|dumating|natanggap|received|pending|processing|delay\w*|matagal|tagal|kailan|when)\b/i.test(t)) return false;
  return /\b(?:hindi|hinde|di|d|can'?t|cannot|unable|ayaw|not\s+able\s+to)\b(?:\s+(?:ko|ako|po|na|pa|ma|maka|makapag|ka))*\s+(?:ma-?|maka-?|makapag-?|mag-?)?\s?(?:withdr\w*|widraw\w*|wd|cash\s*-?\s*out|cashout)\b/i.test(t);
}
export const WD_CANT_USERNAME_SCREENSHOT_ASK: Record<string, string> = {
  en: "I understand. 🙏 So we can check why you still can't withdraw, please send your username and, if you can, a screenshot of the error or message you see when you try to withdraw. 😊",
  tl: 'Naiintindihan ko po. 🙏 Para ma-check po namin kung bakit hindi pa rin kayo makapag-withdraw, pakibigay po ang inyong username at, kung meron, ang screenshot ng error o mensaheng lumalabas kapag nagwi-withdraw kayo. 😊',
};

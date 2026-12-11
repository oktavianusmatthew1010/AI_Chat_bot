import { screenWallet, gcashHistoryLayout } from './wallet.js';
// Delayed deposit — already approved (owner flow 2026-10-07). The member says
// a deposit isn't credited and gives their username + deposit receipt. The AI
// verifies, in code:
//   1. the username is traceable in the BO (member/search, exact accessKey);
//   2. the receipt is a valid deposit receipt (a payment receipt with an
//      amount, money SENT — not a "received" screen);
//   3. the BO has a deposit of that amount, recent, with status completed
//      (= approved).
// All three → tell the member the deposit is approved (Codary "Asking
// Username & Receipt — ALREADY APPROVED"). Anything else → the existing
// teammate handoff, with what the AI compared as the agent note.
import type { Withdrawal } from '../../adapters/bo/types.js';
import type { ReceiptDetails } from './receipt.js';
import { parseWdAmount, ticketGateway } from './withdrawal-check.js';

/** How far back a BO deposit can match the receipt. */
export const DEPOSIT_MATCH_DAYS = 3;

/** The receipt's amount if it is a usable deposit receipt, else why not. */
export function depositReceiptAmount(r: ReceiptDetails | null | undefined, opts: { allowHistory?: boolean } = {}): { amount: number } | { invalid: string } {
  if (!r || !r.isReceipt) return { invalid: 'the image is not a payment receipt' };
  if (r.direction === 'received') return { invalid: 'the receipt shows money RECEIVED, not a deposit payment' };
  // Guard (owner 2026-10-13): GCash's "Transaction Details" history view
  // ("Payment to Bancnet P2M Send", amount, date, ref) is not the receipt PH CS
  // accepts — it has no confirmation and no recipient. Protects against
  // crediting/ticketing on a screen payment can't verify. False trigger: the
  // AI misreads a full receipt as the history view — the member gets the
  // guides once and a second one goes to a teammate. Bypass: market config
  // deposit_reject_history_screen=false (opts.allowHistory).
  if (r.historyScreen && !opts.allowHistory) return { invalid: 'the image is the app\'s Transaction Details (history) screen, not the full receipt' };
  const amount = r.amount ? parseWdAmount(r.amount) : null;
  if (amount == null) return { invalid: 'no readable amount on the receipt' };
  return { amount };
}

const APPROVED = /^(completed|success|successful|approved)$/i;

/** The BO deposit for this receipt amount (last DEPOSIT_MATCH_DAYS days):
 *  an approved one first, else the latest one of that amount (to say why). */
// With the receipt's payment time known (receiptPaidAt), only a deposit
// REQUESTED from 2 h before to 1 h after it is that receipt's (ReqAI TKT-0643 /
// #86823: a 6:04 AM receipt was "credited" by the previous night's 9:57 PM ₱100
// deposit). Nothing in the window → no match (the open / no-request path).
const PAID_BEFORE_MS = 2 * 3_600_000, PAID_AFTER_MS = 3_600_000;
export function matchDeposit(list: Withdrawal[], amount: number, now = Date.now(), paidAt?: string | null): { approved: boolean; d: Withdrawal } | null {
  const paid = paidAt ? Date.parse(paidAt) : NaN;
  const same = list
    .filter((d) => d.amount != null && Math.abs(Number(d.amount) - amount) < 0.01)
    .filter((d) => { const t = Date.parse(d.requestedAt); return Number.isNaN(t) || now - t <= DEPOSIT_MATCH_DAYS * 86_400_000; })
    .filter((d) => { const t = Date.parse(d.requestedAt); return Number.isNaN(paid) || Number.isNaN(t) || (t >= paid - PAID_BEFORE_MS && t <= paid + PAID_AFTER_MS); })
    .sort((a, b) => Number.isNaN(paid) ? Date.parse(b.requestedAt) - Date.parse(a.requestedAt) : Math.abs(Date.parse(a.requestedAt) - paid) - Math.abs(Date.parse(b.requestedAt) - paid));
  const ok = same.find((d) => APPROVED.test(d.status));
  if (ok) return { approved: true, d: ok };
  return same[0] ? { approved: false, d: same[0] } : null;
}

/** This chat already told the member a DIFFERENT receipt of the same amount
 *  was credited (read-back "Transaction No: X / Amount: P700.00", then our
 *  "credited to your account as of …"). The BO match is by amount only, so a
 *  second ₱700 receipt would be "credited" by the same BO deposit (ReqAI
 *  TKT-0611 / #107716: 6:11 and 6:17 receipts both "credited as of 6:09PM").
 *  → a teammate checks both receipts instead. `botTexts` oldest first. */
export function creditedOtherReceipt(botTexts: string[], amount: number, ref: string | null | undefined): boolean {
  let last: { ref: string; amount: number } | null = null;
  for (const t of botTexts) {
    const r = t.match(/Transaction No:\s*(\S+)[\s\S]*?Amount:\s*[^\d\n]*([\d,]+(?:\.\d+)?)/);
    if (r) { last = { ref: r[1]!, amount: Number(r[2]!.replace(/,/g, '')) }; continue; }
    if (last && /credited to your account as of|na-credit sa inyong account noong/i.test(t)
      && Math.abs(last.amount - amount) < 0.01 && (!ref || last.ref !== ref)) return true;
  }
  return false;
}

/** "But I'll deposit twice 700", "how about the other one", "6:11 and 6:17" —
 *  the member made more than one deposit and only one shows (TKT-0611). Used
 *  only after our "credited to your account" reply. → a teammate, no ticket. */
export function reportsMultipleDeposits(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200) return false;
  return /\b(?:deposit\w*|depo|dp)\s+(?:twice|2x|two\s+times|2\s+times)\b|\b(?:twice|two|2|dalawang?)\s+(?:deposits?|depo|beses|times)\b|\b(?:the\s+|about\s+)?other\s+(?:one|1|deposit|receipt)\b|\b(?:yung|ung|yong)\s+isa(?:\s+pa)?\b|\bisa\s+pa(?:ng)?\s+(?:deposit|depo)\b|\bonly\s+(?:one|1)\s+(?:was\s+|is\s+|has\s+been\s+)?(?:credited|received|pumasok|entered|reflected)\b|\b\d{1,2}:\d{2}\s*(?:and|at|&|,)\s*\d{1,2}:\d{2}\b/i.test(t);
}

// "QR ko po hindi dumating" — the deposit QR code never came up (ReqAI
// TKT-0618 / #81402: read as an OTP issue → registered name + phone ask).
// Reviewer: teach the member to repeat the deposit to get a new QR. Not here:
// a QR that was PAID but not credited (pumasok / credited / nabawas / bayad /
// paid / balance / an amount) — the deposit flow. Falsely triggers on: none in
// 60 days of prod.
export function qrNotShowing(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 140 || !/\bqr\b/i.test(t)) return false;
  if (/\b(?:pina|nag|nagpa|ni|i)\s*-?\s*qr\b/i.test(t)) return false; // "yung pina QR ko" = paid by QR (#80963)
  if (/\b(?:pumasok|pumapasok|credit\w*|reflect\w*|nabawas|bawas|deduct\w*|bayad|binayaran|nagbayad|paid|pay(?:ment)?|balance|bal|receipt|resibo|scan(?:ned)?|na-?scan)\b|\d{2,}/i.test(t)) return false;
  return /\b(?:hindi|hinde|di|wala|walang|ayaw|not|didn'?t|did\s+not|doesn'?t|won'?t|no)\s+(?:pa\s+|po\s+|naman\s+)*(?:dumating|dumarating|lumabas|lumalabas|nag-?load|nagloload|lumitaw|makita|nakita|appear\w*|show\w*|load\w*|arriv\w*|come|came|com(?:e|ing)\s+out)\b/i.test(t);
}
export const QR_NOT_SHOWING_REPLY: Record<string, string> = {
  en: "Sorry about that! 🙏 If the QR code didn't come out, please just repeat the deposit process to get a new QR code:\n1. Go to Deposit and choose GCash or PayMaya.\n2. Enter the amount and tap Submit.\n3. A new QR code will appear — scan it with your e-wallet app to pay.\n\nIf you already paid and the amount hasn't reached your account, just let me know so I can check it. 😊",
  tl: 'Pasensya na po! 🙏 Kung hindi po lumabas ang QR code, ulitin lang po ang deposit process para makakuha ng bagong QR code:\n1. Pumunta sa Deposit at piliin ang GCash o PayMaya.\n2. Ilagay ang amount at i-tap ang Submit.\n3. Lalabas po ang bagong QR code — i-scan ito gamit ang inyong e-wallet app para magbayad.\n\nKung nakapagbayad na po kayo at hindi pa pumapasok ang amount sa account ninyo, sabihin lang po para ma-check ko. 😊',
};

// "ilang beses ng nag cash in" — the member has deposited many times (a
// complaint lead-in, ReqAI TKT-0621 / #81740: got the deposit how-to steps,
// then "wla nman lang bunos" was treated as a promo name). → a short probe:
// deposit not credited, or a bonus? Not here: a how-to / count question
// ("ilang beses pwede mag cash in?", "how many times can I deposit?").
export function statesManyDeposits(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 120) return false;
  if (/\b(?:pwede|puwede|pwd|can|could|how|paano|pano|limit|max\w*|allowed|per\s+day|araw-?araw)\b|\?/i.test(t)) return false;
  const m = t.match(/\b(?:ilang|ilan|maraming|madaming|many|several|paulit-?\s?ulit)\s+(?:beses|times?)\s+(?:na\s+|ng\s+|nang\s+|na\s+po\s+|po\s+|na\s+akong\s+|ako\s+)*(?:nag-?|mag-?)?\s*(?:cash\s*-?\s*in|deposit\w*|depo|top\s*-?\s*up)\b|\b(?:nag-?)?(?:cash\s*-?\s*in|deposit\w*|depo)\s+(?:na\s+)?(?:ako\s+)?(?:ng\s+)?(?:ilang|maraming|madaming|many|several)\s+(?:beses|times?)\b/i);
  if (!m) return false;
  // Bare only — a stated concern ("…wala parin pumasok", "…di man tumama",
  // "…no free code") keeps its own flow.
  return !t.replace(m[0], '').replace(/\b(?:po|na|nag|ako|ko|lang|naman|eh|e|talaga|sa\s+(?:site|laro|game)\s+(?:nyo|niyo|nato|na\s+to|ninyo))\b/gi, '').replace(/[\s.!,…]+/g, '');
}
export const MANY_DEPOSITS_PROBE: Record<string, string> = {
  en: "I understand you've made several deposits. 🙏 So I can help you properly, what is your concern — a deposit that hasn't been credited, or a bonus you were expecting?",
  tl: 'Naiintindihan ko po na ilang beses na kayong nag-deposit. 🙏 Para po matulungan ko kayo nang maayos, ano po ang concern ninyo — may deposit po bang hindi pumasok, o tungkol po ba ito sa bonus na inaasahan ninyo?',
};

export const MULTI_DEPOSIT_HANDOFF: Record<string, string> = {
  en: "Thank you for letting me know that you made more than one deposit. 🙏 I'm connecting you with a teammate who will check each of your deposits — one moment please.",
  tl: 'Salamat po sa pagsabi na higit sa isa ang inyong deposit. 🙏 Iko-connect ko na po kayo sa isang teammate na magche-check ng bawat deposit ninyo — sandali lang po.',
};

/** Codary's ALREADY APPROVED script is two paragraphs; the second blames
 *  "unexpected system issues", which the AI can't know — send the first. */
export function approvedScript(text: string): string {
  return (text ?? '').split(/\n\s*\n/)[0]?.trim() ?? '';
}

export const DEP_APPROVED_FALLBACK: Record<string, string> = {
  en: 'Thank you for your kind patience. Your deposit transaction has now been successfully credited to your account. We hope you enjoy your gaming experience and wish you the best of luck with your bets.',
  tl: 'Salamat po sa inyong pasensya. Ang inyong deposit transaction ay matagumpay nang na-credit sa inyong account. Sana po ay ma-enjoy ninyo ang inyong paglalaro at good luck po sa inyong mga taya.',
};

/** "October 16, 2026 at 10:29AM" in the market's time zone; null if unparsable. */
export function creditedAtLabel(iso: string, tz: string): string | null {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const day = new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'long', day: 'numeric', year: 'numeric' }).format(t);
  const time = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).format(t).replace(/\s+/g, '');
  return `${day} at ${time}`;
}

const CREDITED_TO = { en: /(credited to your account)/i, tl: /(na-credit sa inyong account)/i } as const;

/** The ALREADY APPROVED reply with when it was credited (owner 2026-10-16:
 *  "…credited to your account as of October 16, 2026 at 10:29AM."). The time
 *  is the BO deposit's requestedAt — the only timestamp the captured deposit
 *  list gives (docs/bo-capabilities.md); an approved deposit credits within
 *  minutes of it. A Codary script without the "credited to your account"
 *  phrase falls back to our own text so the date is never dropped; an
 *  unparsable time leaves the text as it is. */
export function withCreditedAt(text: string, lang: string, requestedAt: string, tz: string): string {
  const at = creditedAtLabel(requestedAt, tz);
  if (!at) return text;
  const isTl = lang === 'tl';
  const re = isTl ? CREDITED_TO.tl : CREDITED_TO.en;
  const base = re.test(text) ? text : (DEP_APPROVED_FALLBACK[isTl ? 'tl' : 'en']!);
  const out = base.replace(re, isTl ? `$1 noong ${at.replace(' at ', ', ')}` : `$1 as of ${at}`);
  return /[.!?]$/.test(out.trim()) ? out.trim() : `${out.trim()}.`;
}

// ── Deposit not credited: pending / no request → DP NOT CREDITED ticket ──────
// Owner flows 2026-10-07:
//   • BO deposit of the receipt amount PROCESSING (pending) → ticket with the
//     receipt attached → ticket number to the member.
//   • No pending/open deposit request (none of that amount, or it TIMED OUT)
//     → ask for the QR code screenshot → ticket with receipt + QR → number.
//   • Receipt not correct/valid → send the GCash / PayMaya "how to get
//     receipt" guides (Codary text + screenshot) and wait for a new one.

/** BO deposit statuses: processing (pending) / completed / timeout. */
export const isPendingDeposit = (status: string): boolean => /^(processing|pending|open)$/i.test(status);
export const isTimeoutDeposit = (status: string): boolean => /^(time\s*-?\s*out|timed\s*out|expired)$/i.test((status ?? '').trim());

/** No request of the receipt's exact amount (owner 2026-10-21, #52160: GCash
 *  receipt ₱49.99, the BO request ₱50 "Timeout" — "get it from the latest
 *  Requested On"): the member's LATEST request, within 24 h, when it timed
 *  out (any amount — the reply names its amount); a still-processing one only
 *  within ₱1 of the receipt (else a ₱149.99 receipt would ride on a ₱300
 *  request's ticket). A completed latest request is never taken (its money
 *  already arrived — a different amount means a different payment). */
export function latestOpenDeposit(list: Withdrawal[], receiptAmount: number, now = Date.now()): Withdrawal | null {
  const recent = list
    .filter((d) => { const t = Date.parse(d.requestedAt); return !Number.isNaN(t) && t <= now + 60_000 && now - t <= 24 * 3_600_000; })
    .sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt));
  const latest = recent[0];
  if (!latest) return null;
  if (isTimeoutDeposit(latest.status)) return latest;
  return isPendingDeposit(latest.status) && latest.amount != null && Math.abs(Number(latest.amount) - receiptAmount) <= 1 ? latest : null;
}

/** The member's request in the BO shows "Timeout" (owner 2026-10-21): say so,
 *  with its amount and time, then the next step (the QR code, for the ticket). */
export function depBoTimeoutReply(lang: string, amount: number | null | undefined, requestedAt: string, tz: string): string {
  const t = Date.parse(requestedAt);
  const when = Number.isNaN(t) ? null : new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(t);
  const amt = amount != null && Number.isFinite(Number(amount)) ? `₱${Number(amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : null;
  const what = [amt, when ? (lang === 'tl' ? `noong ${when}` : `on ${when}`) : null].filter(Boolean).join(' ');
  return lang === 'tl'
    ? `Salamat po sa paghihintay. 🙏 Na-check ko po ang inyong account: ang inyong deposit request${what ? ` na ${what}` : ''} ay naka-"Timeout" — ibig sabihin po, nag-expire ang request bago natanggap ang inyong bayad, kaya hindi po ito awtomatikong na-credit.\n\nUpang mas matulungan po kayo, maaari po bang magpadala ng screenshot ng QR code na ginamit ninyo sa pagbabayad?`
    : `Thank you for waiting. 🙏 I checked your account: your deposit request${what ? ` of ${what}` : ''} shows "Timeout" — the request expired before your payment was received, so it was not credited automatically.\n\nTo help you further, could you please send a screenshot of the QR code you used to pay?`;
}

export const DEP_PENDING_FALLBACK: Record<string, string> = {
  en: 'Thank you for waiting. After checking, your deposit is still being processed and may take approximately 5–30 minutes to be credited.\n\nIf you have not received your deposit within the next 30 minutes, please feel free to contact us again and we will be happy to recheck it for you. Thank you for your understanding.',
  tl: 'Salamat po sa paghihintay. Matapos po naming i-check, ang inyong deposit ay kasalukuyan pang pinoproseso at maaaring tumagal ng humigit-kumulang 5–30 minuto bago ma-credit.\n\nKung hindi pa po ninyo natatanggap ang inyong deposit sa loob ng susunod na 30 minuto, huwag po kayong mag-atubiling makipag-ugnayan muli sa amin at ikalulugod naming i-recheck ito para sa inyo. Salamat po sa inyong pang-unawa.',
};

export const DEP_NO_REQUEST_FALLBACK: Record<string, string> = {
  en: 'We apologize, but upon checking, we found that no deposit request was made at the time shown on the receipt you provided.\n\nTo assist you better, could you please provide a screenshot of the QR code you used to make the deposit payment?',
  tl: 'Paumanhin po, ngunit matapos naming i-check, wala po kaming nakitang deposit request sa oras na nakasaad sa resibong ibinigay ninyo.\n\nPara po matulungan namin kayo nang mas maayos, maaari po ba kayong magpadala ng screenshot ng QR code na ginamit ninyo sa pagbabayad ng deposit?',
};

/** "…here is the ticket number" lines appended to a deposit reply. */
export function ticketLines(lang: string, ref: string): string {
  return lang === 'tl'
    ? `Narito po ang ticket number para sa inyong concern: ${ref}\nMagagamit po ninyo ito bilang reference kung kailangan ninyong mag-follow up sa amin.`
    : `Here is the ticket number for your concern: ${ref}\nYou can use it as a reference if you need to follow up with us.`;
}

/** The reply minus any paragraph asking for the QR code. */
export function withoutQrAsk(text: string): string {
  const paras = text.trim().split(/\n\s*\n/);
  const kept = paras.filter((p) => !/\bQR\b/i.test(p));
  return (kept.length ? kept : paras.slice(0, 1)).join('\n\n').trim();
}

/** "No deposit request" + the ticket raised straight away. No QR ask (owner
 *  2026-10-27, #73146): Payment handles the ticket from the receipt and did
 *  not ask for the QR — asking the member for it only confused them. */
export function depNoRequestTicketReply(lang: string, noRequestText: string, ref: string): string {
  const fwd = lang === 'tl'
    ? 'Naipasa na po namin ang inyong deposit sa aming payment team para ma-check. 🙏'
    : 'We have forwarded your deposit to our payment team for checking. 🙏';
  return `${withoutQrAsk(noRequestText)}\n\n${fwd}\n\n${ticketLines(lang, ref)}`;
}

/** The QR code arrived after the ticket was raised → added to that ticket. */
export function depQrAddedReply(lang: string, ref: string): string {
  return lang === 'tl'
    ? `Salamat po sa QR code. Naidagdag na po namin ito sa inyong ticket ${ref}, at chine-check na po ito ng aming payment team.`
    : `Thank you for the QR code. We have added it to your ticket ${ref}, and our payment team is checking it.`;
}

/** Re-ask for the QR when the ticket is already raised. */
export function depQrReaskWithTicket(lang: string, ref: string): string {
  return lang === 'tl'
    ? `Naipasa na po namin ang inyong deposit sa aming payment team (ticket ${ref}). Kung mayroon po kayong screenshot ng QR code na ginamit ninyo sa pagbabayad, pakisend lang po para maidagdag namin sa inyong ticket. 🙏`
    : `Your deposit is already with our payment team (ticket ${ref}). If you have a screenshot of the QR code you used to pay, please send it so we can add it to your ticket. 🙏`;
}

/** At the QR step the member sent another screenshot of the SAME payment —
 *  the e-wallet's "Transaction Details" page or the receipt again — instead of
 *  the QR code (owner 2026-10-23, #57446: GCash "Transaction Details" of Ref.
 *  063925817 was added to the ticket as its "QR code"). Says what it is, that
 *  the receipt is already in, and asks for the QR again. */
/** Does the image description show a QR code (the deposit QR the member
 *  scanned)? Owner 2026-10-24, #61969: the BAYPH home screen ("game tiles…
 *  balance 0.65") was added to the ticket as "the QR code". */
export function showsQrCode(vision: string | null | undefined): boolean {
  return /\b(qr\s*-?\s*codes?|qrph(\s+code)?|qr\s+ph|scan\s+(to\s+pay|the\s+(qr|code)|this\s+(qr|code))|scannable|qr\s+image)\b/i.test(vision || '');
}
/** What the non-QR image is, in the member's words — for the re-ask. */
export function depQrWrongImageReply(lang: string, vision: string | null | undefined, ticketRef?: string | null): string {
  const v = vision || '';
  const home = /\b(home\s*(screen|page)|game\s+tiles|lobby|casino\s+(home|app)|main\s+menu)\b/i.test(v);
  const what = lang === 'tl'
    ? (home ? 'ang home page ng inyong account' : 'hindi po ang QR code')
    : (home ? 'your account home page' : 'not the QR code');
  const keep = ticketRef
    ? (lang === 'tl' ? ` Nasa ticket ${ticketRef} na po ang inyong resibo.` : ` Your receipt is already on ticket ${ticketRef}.`)
    : '';
  return lang === 'tl'
    ? `Salamat po. Ang screenshot na ipinadala ninyo ay ${what}${home ? ', hindi po ang QR code' : ''}.${keep} Pakisend lang po ang screenshot ng QR code na in-scan ninyo sa pagbabayad (ang QR na lumabas pagkatapos ninyong i-tap ang Deposit). 🙏`
    : `Thank you. The screenshot you sent shows ${what}${home ? ', not the QR code' : ''}.${keep} Please send a screenshot of the QR code you scanned to pay (the QR that appeared after you tapped Deposit). 🙏`;
}

export function depQrNotAQrReply(lang: string, o: { ref?: string | null; historyScreen: boolean; ticketRef?: string | null }): string {
  const refEn = o.ref ? ` (Ref. No. ${o.ref})` : '';
  const refTl = o.ref ? ` (Ref. No. ${o.ref})` : '';
  if (lang === 'tl') {
    const what = o.historyScreen
      ? `ang "Transaction Details" page ng parehong bayad${refTl} — hindi po ito ang QR code, at hindi rin po ito ang tamang resibo`
      : `ang parehong resibo na naipadala na ninyo${refTl} — hindi po ito ang QR code`;
    const have = o.ticketRef ? `Nasa amin na po ang tamang resibo ninyo at nasa ticket ${o.ticketRef} na ito.` : 'Nasa amin na po ang tamang resibo ninyo.';
    return `Salamat po. Ang screenshot na ipinadala ninyo ay ${what}. ${have} Pakisend lang po ang screenshot ng QR code na ginamit ninyo sa pagbabayad ng deposit. 🙏`;
  }
  const what = o.historyScreen
    ? `the "Transaction Details" page of the same payment${refEn} — it is not the QR code, and it is not the correct receipt either`
    : `the same receipt you already sent${refEn} — it is not the QR code`;
  const have = o.ticketRef ? `We already have your correct receipt on ticket ${o.ticketRef}.` : 'We already have your correct receipt.';
  return `Thank you. The screenshot you just sent is ${what}. ${have} Please send a screenshot of the QR code you used to pay for the deposit. 🙏`;
}

/** No QR after the ticket was raised — the ticket stands, no teammate needed. */
export function depQrSkippedReply(lang: string, ref: string): string {
  return lang === 'tl'
    ? `Walang problema po. Chine-check na po ng aming payment team ang inyong deposit sa ilalim ng ticket ${ref}. Magagamit po ninyo ito bilang reference kung kailangan ninyong mag-follow up sa amin.`
    : `No problem. Our payment team is already checking your deposit under ticket ${ref}. You can use it as a reference if you need to follow up with us.`;
}

/** After the QR code arrives and the ticket is raised. */
export function depQrTicketReply(lang: string, ref: string): string {
  return lang === 'tl'
    ? `Salamat po sa QR code. Naipasa na po namin ang inyong deposit, kasama ang inyong resibo at QR code, sa aming payment team para ma-check.\n\n${ticketLines(lang, ref)}`
    : `Thank you for the QR code. We have forwarded your deposit, together with your receipt and QR code, to our payment team for checking.\n\n${ticketLines(lang, ref)}`;
}

/** The member sent the CASINO SITE's own Transaction History with the deposit
 *  marked "Timeout" (owner 2026-10-15): the deposit request, and the QR code
 *  made for it, expired before the payment came in, so it was never processed.
 *  Both have to agree: the extractor's siteDepositStatus says timeout AND the
 *  vision description itself says so — a game's "Connection Timeout" banner or
 *  a GCash screen never counts. */
export function siteDepositTimedOut(r: ReceiptDetails | null | undefined, description: string | null | undefined): boolean {
  const TIMEOUT = /\btime\s*-?\s*out\b|\btimed\s*out\b|\bexpired\b/i;
  return !!r?.siteDepositStatus && TIMEOUT.test(r.siteDepositStatus) && TIMEOUT.test(description ?? '') && /\bdeposit/i.test(description ?? '');
}
/** The casino site's history lists a deposit row marked "Timeout", even when a
 *  newer row is Completed (ReqAI TKT-0563 / #78372 and the requester's retest:
 *  ₱50 Completed + two ₱50 Timeout — the newest row decided, so nothing fired
 *  and "will my ₱50 still come in?" got the withdrawal turnover rule).
 *  Guard context: a game "Connection Timeout" banner or a payment-app screen
 *  never matches — it needs a site history (transaction/history) with a
 *  Deposit row and a Timeout status in the vision text. */
export function historyShowsTimeoutDeposit(description: string | null | undefined): boolean {
  const d = description ?? '';
  return /\b(transaction|history)\b/i.test(d) && /\bdeposits?\b/i.test(d) && /\btime\s*-?\s*out\b|\btimed\s*out\b/i.test(d)
    && !/\bconnection\s+time\s*-?\s*out\b/i.test(d);
}
/** A payment-app screen whose payment failed AND says nothing was taken
 *  (ReqAI TKT-0588 / #101728: GCash "Transaction Failed — No amount was
 *  deducted from your GCash wallet" got the receipt read-back and a DP NOT
 *  CREDITED ticket). Both have to be on screen: a "failed" status alone may
 *  still have taken the money, so it keeps the normal deposit flow. */
export function receiptShowsFailedNoDeduction(description: string | null | undefined): boolean {
  const d = description ?? '';
  return receiptShowsFailedPayment(d) && /\bno\s+(amount|money|funds?)\s+(was\s+|were\s+|has\s+been\s+|have\s+been\s+)?(deducted|debited|taken)\b|\b(was|were|has|have)\s+not\s+(been\s+)?(deducted|debited)\b|\bwalang\s+(halagang\s+|perang\s+)?(nabawas|na-?deduct|nakaltas)|\bhindi\s+(po\s+)?(nabawas|na-?deduct|nakaltas)/i.test(d);
}
/** A payment-app screen whose payment failed — the trigger for a closer read
 *  of its message (readPaymentScreenMessage) when the description drops it.
 *  A refund notice ("funds will be returned") is money that left: never. */
export function receiptShowsFailedPayment(description: string | null | undefined): boolean {
  const d = description ?? '';
  if (/\b(refund\w*|returned|credited\s+back|ibabalik)\b/i.test(d) || /\bsign\s*-?\s*in\s+failed|request\s+failed/i.test(d)) return false;
  return /\b(transaction|payment|transfer|cash\s*-?\s*in|deposit)\s+(failed|unsuccessful|declined)\b|\bfailed\s+(transaction|payment|transfer)\b|\b(status|error)\W{0,3}\s*"?(failed|unsuccessful|declined)\b/i.test(d);
}
/** The member says money did leave their wallet ("nabawas na", "deducted") — a
 *  failed screen then still goes through the deposit check and ticket. */
export function saysMoneyDeducted(text: string | null | undefined): boolean {
  return /\b(nabawas|bawas|binawas|kinaltas|nakaltas|kaltas|naltas|deducted|na-?deduct|debited|charged|nawala\s+(ang\s+|yung\s+)?pera)\b/i.test(text || '');
}
/** Reply to a failed, nothing-deducted payment: no ticket — try again; money
 *  really gone → the e-wallet's transaction history. */
export function depFailedNoDeductionReply(lang: string, method: string): string {
  return lang === 'en'
    ? `Thank you for the screenshot. 🙏 It shows that your ${method} payment did not go through (Transaction Failed) and no amount was deducted from your ${method} wallet, so there is no deposit to credit and no ticket is needed.\n\nYou may simply try the deposit again: create a new deposit request on our site and pay it right away. If an amount was actually deducted from your ${method} wallet, please send a screenshot of your ${method} transaction history and we will check it for you.`
    : `Salamat po sa screenshot. 🙏 Makikita po rito na hindi natuloy ang inyong ${method} payment (Transaction Failed) at walang halagang nabawas sa inyong ${method} wallet, kaya wala pong deposit na kailangang i-credit at hindi na po kailangan ng ticket.\n\nMaaari po ninyong subukan ulit ang deposit: gumawa lang po ng bagong deposit request sa aming site at bayaran ito agad. Kung may nabawas po talaga sa inyong ${method} wallet, pakisend po ang screenshot ng inyong ${method} transaction history at iche-check po namin ito.`;
}
/** "50 lng na deposit ko mglabas pba?" — will my deposit still come in? Never a withdrawal word. */
export function asksIfDepositComesIn(text: string | null | undefined): boolean {
  const t = text || '';
  return /\b(deposit\w*|diposit\w*|depo|dep|cash\s*-?\s*in|nag\s*cash\s*in)\b/i.test(t)
    && /\b(ma?g?labas|lalabas|lumabas|papasok|pumasok|mapapasok|babalik|maibabalik|makukuha|ma-?credit|macredit|come\s+in|arrive|credited|reflect\w*)\b/i.test(t)
    && !/\b(withdraw\w*|wd|cash\s*-?\s*out|turnover|rollover)\b/i.test(t);
}
/** While the receipt ask is open: the receipt is how we know whether it comes in. */
export const DEP_COMES_IN_RECEIPT_ASK: Record<string, string> = {
  en: 'To check whether your deposit will still come in, we first need to verify your payment. 🙏 Please send the FULL receipt of your deposit from your GCash or PayMaya app (not the history page on our site), and we will check it for you.',
  tl: 'Para po malaman kung papasok pa ang inyong deposit, kailangan po muna naming i-check ang inyong bayad. 🙏 Pakisend po ang BUONG resibo ng inyong deposit mula sa inyong GCash o PayMaya app (hindi po ang history page sa site), at iche-check po namin ito.',
};
/** Reply to a timed-out site deposit: why it wasn't processed, then the next
 *  step either way — paid with that QR → the full e-wallet receipt (the normal
 *  deposit flow takes it from there: BO check → QR code → ticket); not paid →
 *  a new deposit, paid right away. */
export const DEP_SITE_TIMEOUT: Record<string, string> = {
  en: 'Thank you for the screenshot. 🙏 The deposit in your screenshot shows "Timeout" — this means the deposit request expired before the payment came in, so the QR code for it is no longer valid and that deposit was not processed.\n\n'
    + '• If you already paid using that QR code, please send the FULL receipt of your payment from your GCash or PayMaya app, and we will check it for you (we may also ask for a screenshot of the QR code you scanned).\n'
    + '• If you have not paid yet, please make a new deposit and pay right away using the new QR code.',
  tl: 'Salamat po sa screenshot. 🙏 Ang deposit sa inyong screenshot ay naka-"Timeout" — ibig sabihin po, nag-expire na ang deposit request bago pumasok ang bayad, kaya hindi na po valid ang QR code nito at hindi po na-process ang deposit na iyon.\n\n'
    + '• Kung nakapagbayad na po kayo gamit ang QR code na iyon, pakisend po ang BUONG resibo ng inyong bayad mula sa inyong GCash o PayMaya app, at iche-check po namin ito (maaari rin po naming hingin ang screenshot ng QR code na inyong ginamit).\n'
    + '• Kung hindi pa po kayo nakapagbayad, mag-deposit na lang po ulit at magbayad agad gamit ang bagong QR code.',
};
export const DEP_RECEIPT_INVALID_INTRO: Record<string, string> = {
  en: 'Sorry, I could not verify the receipt you sent. Please send the FULL receipt of your deposit from your GCash or PayMaya app — here is how to get it:',
  tl: 'Paumanhin po, hindi ko po ma-verify ang resibong ipinadala ninyo. Pakisend po ang BUONG resibo ng inyong deposit mula sa inyong GCash o PayMaya app — narito po kung paano ito makuha:',
};
/** The member sent the e-wallet's "Transaction Details" history screen —
 *  say it is the wrong screen, not just "could not verify" (owner 2026-10-13). */
/** The site's transaction history sent right after our receipt guide (ReqAI
 *  TKT-0639 / #86763: got "a deposit delay? + username" instead of a
 *  reminder) → a short reminder to follow the guide above. */
export const RECEIPT_GUIDE_REMINDER: Record<string, string> = {
  en: 'Thank you! 🙏 This screenshot shows your transaction history on our site, not the deposit receipt. Please follow the guide above to get the FULL receipt from your GCash Inbox (or your PayMaya receipt) and send it here.',
  tl: 'Salamat po! 🙏 Ang screenshot na ito ay ang transaction history sa aming site, hindi po ang resibo ng deposit. Pakisunod po ang guide sa itaas para makuha ang BUONG resibo mula sa inyong GCash Inbox (o ang inyong PayMaya receipt) at ipadala po rito.',
};
/** Our receipt-guide messages (a wrong / invalid receipt + "here is how to get it"). */
export const RECEIPT_GUIDE_SENT_RE = /here is how to get it|narito po kung paano (?:ito )?(?:makuha|kunin)|not the correct deposit receipt|hindi po ang tamang resibo|not your deposit receipt|hindi po ang resibo ng inyong deposit/i;
export const DEP_RECEIPT_WRONG_SCREEN_INTRO: Record<string, string> = {
  en: 'Thank you for sending this. However, the screenshot you sent is the "Transaction Details" page, which is not the correct deposit receipt. Please send the FULL receipt from your GCash Inbox (or your PayMaya receipt) — here is how to get it:',
  tl: 'Salamat po sa pagpapadala. Gayunpaman, ang screenshot na ipinadala ninyo ay ang "Transaction Details" page, na hindi po ang tamang resibo ng deposit. Pakisend po ang BUONG resibo mula sa inyong GCash Inbox (o ang inyong PayMaya receipt) — narito po kung paano ito makuha:',
};
/** Which e-wallet the member's receipt is from, so they get only that app's
 *  "how to get receipt" guide (QA 2026-10-14: a GCash receipt also got the
 *  PayMaya guide). The extracted `method` decides; when it names neither app,
 *  the image description does. Both or neither named → null (both guides) —
 *  except the "Transaction Details" history screen (`historyScreen`), which is
 *  GCash's view (receipt.ts), so it defaults to GCash unless Maya is named. */
export type ReceiptWallet = 'GCASH' | 'PAYMAYA';
export function receiptWallet(method?: string | null, description?: string | null, opts: { historyScreen?: boolean; memberText?: string | null } = {}): ReceiptWallet | null {
  // The member naming their wallet wins; then GCash's history layout read in
  // code, which beats the model's guess (#87666); "Cashin from Maya Bank" in a
  // description is not the Maya app (screenWallet).
  const said = memberWallet(opts.memberText);
  if (said) return said;
  // The app named outright ("Site/App: PayMaya", "the Maya app") beats the
  // GCash layout guess (ReqAI TKT-0728 / #98875: a PayMaya history read as
  // GCash's layout, then "GCash or PayMaya?" for a screenshot that says which).
  const named = /\b(?:site\s*\/\s*app|app|application)\s*[:=]?\s*\**\s*(g-?\s?cash|(?:pay\s?)?maya)\b|\b(g-?\s?cash|(?:pay\s?)?maya)\s+(?:app|application)\b/i.exec(description || '');
  // Only without an extracted method — the receipt's own method still wins.
  if (named && !method) return /cash/i.test(named[1] ?? named[2] ?? '') ? 'GCASH' : 'PAYMAYA';
  if (gcashHistoryLayout(description)) return 'GCASH';
  if (method) {
    const g = /\bg-?\s?cash\b/i.test(method), m = /\b(pay\s?)?maya\b/i.test(method);
    if (g !== m) return g ? 'GCASH' : 'PAYMAYA';
    if (g && m) return null;
  }
  const onScreen = screenWallet(description);
  if (onScreen) return onScreen === 'GCash' ? 'GCASH' : 'PAYMAYA';
  if (/\bg-?\s?cash\b/i.test(description || '') && /\b(pay\s?)?maya\b/i.test(description || '')) return null;
  return opts.historyScreen ? 'GCASH' : null;
}
/** "gcash po gamit ko" — the member's own words naming one wallet. */
export function memberWallet(text: string | null | undefined): ReceiptWallet | null {
  const t = text || '';
  if (!t) return null;
  const g = /\bg-?\s?cash\b/i.test(t), m = /\b(pay\s?)?maya\b(?!\s+bank)/i.test(t);
  return g !== m ? (g ? 'GCASH' : 'PAYMAYA') : null;
}
/** The wallet is unknown → ask which, instead of sending both receipt guides
 *  (ReqAI TKT-0482 / #87503: the GCash AND PayMaya guides, twice). The answer
 *  gets only that wallet's guide (the pipeline's wallet-answer step). */
export const WALLET_WHICH_ASK: Record<string, string> = {
  en: 'Which e-wallet did you use for this deposit — GCash or PayMaya? I\'ll show you how to get the receipt from it. 😊',
  tl: 'Aling e-wallet po ang ginamit ninyo sa deposit na ito — GCash o PayMaya? Ipapakita ko po kung paano kunin ang resibo mula rito. 😊',
};
export function isWalletWhichAsk(botText: string | null | undefined): boolean {
  return Object.values(WALLET_WHICH_ASK).some((t) => (botText || '').includes(t));
}
const WALLET_NAME: Record<ReceiptWallet, string> = { GCASH: 'GCash', PAYMAYA: 'PayMaya' };
/** The intro line before the guides, naming only the member's wallet when known. */
/** What a non-receipt screenshot shows, from the vision description — so the
 *  member is told WHY it isn't the receipt (owner 2026-10-26, #71348: the app's
 *  home screen got "I don't see a receipt — what can I help you with?"). */
// A BANK app screen sent as the deposit proof (ReqAI TKT-0515 / #91696: a bank
// "Deposit accounts" history got the GCash Inbox guide) → not a GCash / PayMaya
// receipt: acknowledged, and a teammate verifies it.
export function bankAppScreen(desc: string | null | undefined): boolean {
  const d = desc || '';
  if (/\bg-?\s?cash\b|\b(?:pay\s?)?maya\b(?!\s+bank)|\bnot\s+(?:an?\s+)?(?:[\w-]+\s+){0,4}bank\b|\bcasino\b/i.test(d)) return false;
  return /\bbank\s+app\b|\bbank(?:ing)?\s+(?:app|application|transaction|statement|transfer)\b|\bdeposit\s+accounts?\b|\b(?:BDO|BPI|Metrobank|UnionBank|Landbank|LANDBANK|RCBC|Security\s*Bank|PNB|China\s*bank|Chinabank|EastWest|PSBank|AUB|GoTyme|SeaBank|CIMB|Tonik|Maya\s+Bank)\b|\baccount\s+number\s+\d{6,}|\bsavings\s+account\b/i.test(d);
}
export const BANK_RECEIPT_HANDOFF: Record<string, string> = {
  en: "Thank you for the screenshot! 🙏 I can see this is from a bank app, not a GCash or PayMaya receipt, so I'm connecting you with a teammate who will verify your deposit — one moment please.",
  tl: 'Salamat po sa screenshot! 🙏 Nakikita ko po na galing ito sa isang bank app at hindi resibo mula sa GCash o PayMaya, kaya iko-connect ko na po kayo sa isang teammate na magve-verify ng inyong deposit. Sandali lang po.',
};
export function nonReceiptScreen(desc: string | null | undefined): { en: string; tl: string } {
  const d = desc || '';
  if (/pay\s+this\s+invoice|to\s+scan\s+qr|qr\s*\/\s*invoice|payment\s+qr\b/i.test(d)) return { en: 'the QR payment page (before paying)', tl: 'ang QR payment page (bago magbayad)' }; // TKT-0637
  if (/\b(home\s*(screen|page)|lobby|main\s+(screen|page)|game\s+list|tabs?\s+like\s+\**popular)/i.test(d)) return { en: 'your account home page', tl: 'ang home page ng inyong account' };
  if (/\bprofile\b/i.test(d)) return { en: 'your profile page', tl: 'ang profile page ng inyong account' };
  if (/\b(slot|game\s+screen|spin|win\s+screen|bet\b)/i.test(d)) return { en: 'a game screen', tl: 'isang game screen' };
  if (/\b(transaction|history|records?)\b/i.test(d)) return { en: 'the transaction history in the app', tl: 'ang transaction history sa app' };
  return { en: 'something other than a deposit receipt', tl: 'ibang screen, hindi resibo ng deposit' };
}
export function notReceiptIntro(lang: string, desc: string | null | undefined): string {
  const s = nonReceiptScreen(desc);
  return lang === 'tl'
    ? `Salamat po sa pagpapadala. Gayunpaman, ang screenshot na ipinadala ninyo ay ${s.tl}, hindi po ang resibo ng inyong deposit. Pakisend po ang BUONG resibo ng deposit mula sa inyong GCash o PayMaya app — narito po kung paano ito makuha:`
    : `Thank you for sending this. However, this screenshot shows ${s.en}, not your deposit receipt. Please send the FULL receipt of your deposit from your GCash or PayMaya app — here is how to get it:`;
}
export function receiptGuideIntro(kind: 'invalid' | 'wrong_screen', lang: string, wallet: ReceiptWallet | null): string {
  const tl = lang === 'tl';
  // Wallet unknown: the intro stops before "here is how to get it" — the
  // "GCash or PayMaya?" question follows (TKT-0482).
  if (!wallet) { const r = kind === 'invalid' ? DEP_RECEIPT_INVALID_INTRO : DEP_RECEIPT_WRONG_SCREEN_INTRO; return (r[lang] ?? r.en!).replace(/\s*[—-]\s*(here is how to get it|narito po kung paano (?:ito )?(?:makuha|kunin))\s*:?\s*$/i, '.'); }
  const w = WALLET_NAME[wallet];
  if (kind === 'invalid') {
    return tl
      ? `Paumanhin po, hindi ko po ma-verify ang resibong ipinadala ninyo. Pakisend po ang BUONG resibo ng inyong deposit mula sa inyong ${w} app — narito po kung paano ito makuha:`
      : `Sorry, I could not verify the receipt you sent. Please send the FULL receipt of your deposit from your ${w} app — here is how to get it:`;
  }
  const where = wallet === 'GCASH' ? 'GCash Inbox' : 'PayMaya app';
  return tl
    ? `Salamat po sa pagpapadala. Gayunpaman, ang screenshot na ipinadala ninyo ay ang "Transaction Details" page, na hindi po ang tamang resibo ng deposit. Pakisend po ang BUONG resibo mula sa inyong ${where} — narito po kung paano ito makuha:`
    : `Thank you for sending this. However, the screenshot you sent is the "Transaction Details" page, which is not the correct deposit receipt. Please send the FULL receipt from your ${where} — here is how to get it:`;
}
/** pending_deposit stage 'username': the reply had no username in it. */
/** The username sent while we wait for a corrected receipt IS in the BO. */
export function depUsernameFoundSendReceipt(lang: string, username: string): string {
  return lang === 'tl'
    ? `Salamat po, nakita ko na po ang account na ${username}. 😊 Pakisend na lang po ang screenshot ng BUONG resibo ng inyong deposit mula sa inyong GCash o PayMaya app para ma-check ko po.`
    : `Thank you, I found the account ${username}. 😊 Please send a screenshot of the FULL receipt of your deposit from your GCash or PayMaya app so I can check it.`;
}

export const DEP_USERNAME_REASK: Record<string, string> = {
  en: 'Please send your Username/Login ID here so I can check your deposit. 🙏',
  tl: 'Pakisend lang po dito ang inyong Username/Login ID para ma-check ko po ang inyong deposit. 🙏',
};
export const DEP_RECEIPT_REASK: Record<string, string> = {
  en: 'Please send a screenshot of the full deposit receipt from your GCash or PayMaya app so I can check it. 🙏',
  tl: 'Pakisend lang po ang screenshot ng buong resibo ng deposit mula sa inyong GCash o PayMaya app para ma-check ko po. 🙏',
};
export const DEP_QR_REASK: Record<string, string> = {
  en: 'Please send a screenshot of the QR code you used to make the deposit payment. 🙏',
  tl: 'Pakisend lang po ang screenshot ng QR code na ginamit ninyo sa pagbabayad ng deposit. 🙏',
};

/** The DP NOT CREDITED ticket, filled the way PH CS raises it (Remarks
 *  wording from real PHPCS tickets). The receipt (and QR) go as files. */
export function dpNotCreditedFields(p: {
  username: string; systemUsername?: string | null; brand: string; d: Withdrawal | null; amount: number; level: string | null; group?: string | null;
  conversationId: number; channel?: string | null; reason: 'pending' | 'no_request'; receiptLine: string;
  /** no_request only: false = raised before the QR code (it is asked for and added as a comment if sent). */
  qrAttached?: boolean;
}): Record<string, string | number | null> {
  const attached = p.qrAttached === false ? 'Receipt attached.' : 'Receipt and QR code attached.';
  const d = p.d;
  const at = d?.requestedAt ? new Date(Date.parse(d.requestedAt) + 8 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ') : null;
  const gw = d?.provider ? ticketGateway(d.provider) : null;
  const remarks = [
    'Kindly assist in checking, as this deposit hasn\'t been credited to member.',
    '',
    p.reason === 'pending'
      ? 'BO: the deposit request is still PROCESSING. Receipt attached.'
      : d ? (d.amount != null && Math.abs(Number(d.amount) - p.amount) >= 0.01
        ? `BO: no pending/open deposit request of ${p.amount}. Transaction ID = the member's nearest deposit request in the BO (${d.amount}, ${d.status.toUpperCase()}) — the amount differs from the receipt. ${attached}`
        : `BO: no pending/open deposit request — the request of this amount is ${d.status.toUpperCase()}. ${attached}`)
        : `BO: no deposit request in the last 24 hours (Transaction ID empty). ${attached}`,
    '',
    (p.systemUsername && p.systemUsername.toLowerCase() !== p.username.toLowerCase() ? `Username: ${p.systemUsername} (login: ${p.username})` : `Username: ${p.username}`),
    `Brand: ${p.brand.toUpperCase()}`,
    `Amount (receipt): ${p.amount}`,
    `Receipt: ${p.receiptLine}`,
    ...(d ? [`Transaction ID: ${d.orderRef ?? '—'}`, `Requested: ${at ?? '—'} (Manila)`, `Gateway: ${d.provider ?? '—'}`] : []),
    `Level: ${p.group ?? '—'}`,
    '',
    `Raised automatically by AI CS from live chat #${p.conversationId}. The member was given this ticket number.`,
  ].join('\n');
  return {
    toDepartment: 'PYM_MYR',
    'Market': 'PHP',
    'Query type': 'dp_not_credited',
    'Member / User ID': p.systemUsername || p.username,
    'Brand': p.brand,
    'Transaction ID': d?.orderRef ?? null,
    'Payment Gateway': gw,
    'Amount': p.amount,
    'member_level': p.level,
    'Remarks': remarks,
    'Bot Notes': `AI CS · chat #${p.conversationId}${p.channel ? ` · ${p.channel}` : ''} · deposit ${p.reason === 'pending' ? 'pending' : 'no request'}`,
  };
}

// ── "I can't deposit" → ask for a screenshot first (owner 2026-10-19) ───────
// Sandbox #45973: "I can't deposit" matched the owner's crypto training
// answer ("we do not accept any cryptocurrency…") on the word "deposit". A
// member who cannot MAKE a deposit has an error on screen; the owner's
// GENERAL TEMPLATE → ASKING CLARIFICATION / PROBING asks for it first.
// Guard context: protects against a guessed answer (crypto, methods, limits)
// to a deposit that fails. Not a deposit that went through but isn't credited
// (that is the DP NOT CREDITED flow: "not credited", "hindi pumasok", …).
// False trigger: "I can't deposit with crypto?" → excluded by the question
// words / crypto below; anything else just gets one screenshot ask. Bypass:
// an image this turn (the screenshot is already here), a longer message, a
// risk word, or an open step skips it (caller).
const CANT_DEPOSIT = [
  /\b(?:can['’]?t|cant|cannot|can\s+not|could(?:n['’]?t|\s+not)|unable\s+to|not\s+able\s+to|won['’]?t\s+(?:it\s+)?let\s+me|having\s+(?:trouble|problems?|issues?)\s+(?:to\s+|with\s+)?)\s*(?:make\s+an?\s+|do\s+an?\s+|to\s+)?deposit/i,
  /\bdeposit(?:ing)?\s+(?:is\s+|keeps\s+)?(?:not\s+working|failed|failing|fail|error|doesn['’]?t\s+work|won['’]?t\s+go\s+through|not\s+going\s+through)\b/i,
  /\b(?:failed|unsuccessful|error\s+(?:on|in|when)\s+(?:my\s+)?)\s*deposit/i,
  /\b(?:hindi|hnd|hndi|hinde|di|d)\s+(?:po\s+)?(?:ako\s+)?(?:po\s+)?(?:ma?ka-?\s*(?:ka-?\s*)?(?:pa?g-?\s*)?depos[ie]t|mkpa?g-?\s*depos[ie]t|ma-?\s*depos[ie]t|makapag-?\s*depos[ie]t)/i,
  // "Bakit hndi ako mkapag deposit" — mka / mkapg / mkpg shorthand (ReqAI TKT-1065 / #152335: got "being checked", then the username + receipt ask).
  // "pinindot ko yung paymaya para mag deposit may lumalabas na wait a few minutes",
  // "pinipigilan ako ng system", "the system is blocking me" (ReqAI TKT-0793 / #98042).
  /\b(?:pinindot|pindot|tap\w*|click\w*|pinili)\b.{0,40}\bdeposit\w*.{0,60}\b(?:lumalabas|lumabas|error|wait\s+a\s+few\s+minutes|try\s+again|blocked?)\b/i,
  /\bdepos[ie]t\w*\b.{0,40}\b(?:pinipigilan|pinipigil\w*|bina-?block|blocked|blocking)\b|\b(?:pinipigilan|pinipigil\w*|bina-?block|blocking)\b.{0,40}\bdepos[ie]t/i,
  // "bkt ayaw mag padeposit" (causative pa-, ReqAI TKT-0445 / #88257).
  /\bayaw\s+(?:po\s+)?(?:mag-?\s*(?:pa-?\s*)?deposit|ma-?\s*(?:pa-?\s*)?deposit|gumana\s+(?:ng\s+)?(?:ang\s+)?deposit)/i,
  // The site's error while depositing, named by its words (owner 2026-10-29,
  // #87700 "Why deposit is try again" got the username ask): "…try again",
  // "nag error", "invalid" around "deposit". "Too many pending deposits…
  // try again" has its own reply (tooManyPendingDeposits): NOT_CANT_DEPOSIT.
  /\bdeposit\w*\b.{0,30}\b(?:try\s+(?:again|agian|ulit)|nag-?\s*error|error|invalid|unavailable|declined)\b/i,
  /\b(?:try\s+(?:again|agian|ulit)|nag-?\s*error|error)\b.{0,30}\bdeposit/i,
];
// "Paano to hnd ako makaka deposet" is not a how-to (TKT-0793): only "paano mag-deposit" is.
const NOT_CANT_DEPOSIT = /\b(too\s+many|credit(?:ed)?|na-?credit|pumasok|pasok|received|natanggap|balance|missing|nawala|refund|withdraw\w*|crypto\w*|bitcoin|usdt|eth|minimum|maximum|limit|how\s+(?:to|do|can))\b|\b(?:paano|pano)\s+(?:po\s+)?(?:ba\s+)?(?:mag-?\s*|magpa-?\s*|maka-?\s*)?depos[ie]t/i;
export function isCantDeposit(text: string | null | undefined): boolean {
  const t = (text ?? '').trim();
  return t.length > 0 && t.length <= 160 && CANT_DEPOSIT.some((re) => re.test(t)) && !NOT_CANT_DEPOSIT.test(t);
}
/** The owner's GENERAL TEMPLATE — ASKING CLARIFICATION / PROBING, word for word. */
export const CANT_DEPOSIT_SCREENSHOT_ASK: Record<string, string> = {
  en: 'In order to assist you more effectively, may I kindly request that you provide a screenshot of the issue you are encountering?',
  tl: 'Upang matulungan ka nang mas epektibo, maaari ko bang hilingin na magbigay ka ng screenshot ng isyu na iyong nararanasan?',
};

// The method question already asked (owner 2026-10-19, staging #1416): "I
// can't deposit" → "which Deposit method…? GCash or Paymaya?" (the Codary
// RE-CONFIRM METHOD FIRST template, reached when the message didn't match
// isCantDeposit) → "GCASH" got "What error message…?". A bare method answer
// after that question, in a chat whose issue is a failing deposit, gets the
// screenshot ask too.
const METHOD_QUESTION = /which\s+deposit\s+method\s+you\s+would\s+like|aling\s+deposit\s+method\s+ang\s+nais/i;
const BARE_METHOD = /^\s*(?:g-?\s*cash|pay\s*maya|maya|gcash\s+po|paymaya\s+po|maya\s+po)\s*(?:po)?[\s.!]*$/i;
/** Loose "a deposit is failing" for the earlier customer turn (no length cap). */
export function soundsLikeCantDeposit(text: string | null | undefined): boolean {
  const t = text ?? '';
  return CANT_DEPOSIT.some((re) => re.test(t)) && !NOT_CANT_DEPOSIT.test(t);
}
export function isMethodQuestion(botText: string | null | undefined): boolean { return METHOD_QUESTION.test(botText ?? ''); }
export function isBareMethodAnswer(text: string | null | undefined): boolean { return BARE_METHOD.test(text ?? ''); }

// ── Site Transaction History showing "Completed" (owner 2026-10-20) ──────────
// The member sends the casino site's own history and the deposit/withdrawal
// there is already Completed → answer that from the screenshot. No ticket, no
// teammate. A follow-up "but I didn't receive it" goes through the normal
// withdrawal / deposit checks.
export const isCompletedStatus = (s: string): boolean => /^\s*(completed?|success(ful)?|approved|done|credited|paid)\s*$/i.test(s);
/** The row the member means: the type they named / we asked about (none of
 *  that type on screen → null), else the newest (top) Deposit or Withdraw row. */
export function pickSiteHistoryRow<T extends { type: 'deposit' | 'withdraw' }>(rows: T[], prefer?: 'deposit' | 'withdraw' | null): T | null {
  if (!rows.length) return null;
  // Named / asked type with no row of that type on screen → no answer from it.
  return prefer ? rows.find((r) => r.type === prefer) ?? null : rows[0]!;
}
export function siteHistoryCompletedReply(lang: string, row: { type: 'deposit' | 'withdraw'; amount: number | null; datetime: string | null }): string {
  const amt = row.amount != null ? `₱${row.amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '';
  const when = row.datetime ? (lang === 'tl' ? ` noong ${row.datetime}` : ` on ${row.datetime}`) : '';
  if (row.type === 'deposit') {
    return lang === 'tl'
      ? `Salamat po sa screenshot! 😊 Ang inyong deposit${amt ? ` na ${amt}` : ''}${when} ay naka-"Completed" na — ibig sabihin po, matagumpay na itong na-credit sa inyong account. Maaari na po ninyo itong gamitin sa paglalaro. May iba pa po ba akong maitutulong?`
      : `Thank you for the screenshot! 😊 Your deposit${amt ? ` of ${amt}` : ''}${when} shows "Completed" — it has already been successfully credited to your account, so you can use it to play. Is there anything else I can help you with?`;
  }
  return lang === 'tl'
    ? `Salamat po sa screenshot! 😊 Ang inyong withdrawal${amt ? ` na ${amt}` : ''}${when} ay naka-"Completed" na — ibig sabihin po, matagumpay na itong na-process at naipadala na sa inyong e-wallet account. Pakicheck lang po ang inyong GCash/PayMaya. May iba pa po ba akong maitutulong?`
    : `Thank you for the screenshot! 😊 Your withdrawal${amt ? ` of ${amt}` : ''}${when} shows "Completed" — it has already been successfully processed and sent to your e-wallet account. Please check your GCash/PayMaya. Is there anything else I can help you with?`;
}

// The site's history shows the deposit "Completed" but the member says it isn't
// in the balance (ReqAI TKT-0508 / #86456: "Di lumabas deposit ko" + the
// history) — a contradiction only a teammate can check (never confirmed from
// the screenshot, owner #77902).
export const DEP_HISTORY_COMPLETED_NOT_CREDITED_RE = /\b(hindi|hinde|hnd|di|dipa|wala|wla|not|no|never|didn'?t|did\s+not|ayaw)\b[^.?!]{0,25}\b(lumabas|lumalabas|pumasok|pomasok|nag-?\s*reflect|reflect\w*|credit\w*|dumating|nakita|makita|show\w*|appear\w*|in\s+my\s+balance)\b/i;
export function depHistoryCompletedHandoffReply(lang: string, row: { amount: number | null }): string {
  const amt = row.amount != null ? `₱${row.amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '';
  return lang === 'tl'
    ? `Salamat po sa screenshot! 🙏 Nakikita ko po na naka-"Completed" ang inyong deposit${amt ? ` na ${amt}` : ''} sa site, pero dahil hindi pa po ito lumalabas sa inyong balance, iko-connect ko na po kayo sa isang teammate na magche-check nito. Sandali lang po.`
    : `Thank you for the screenshot! 🙏 I can see your deposit${amt ? ` of ${amt}` : ''} shows "Completed" on the site, but since it isn't showing in your balance yet, I'm connecting you with a teammate who will check it — one moment please.`;
}

// Our withdrawal "Completed" answer above, then "not in my GCash" → a teammate (TKT-0570).
export const WD_COMPLETED_SAID_RE = /withdrawal[^"]{0,70}(?:ay naka-"Completed" na|shows "Completed" — it has already been successfully processed)/;

// ── Several deposit receipts in one chat (owner 2026-10-20, case #48590) ─────
// The member sends 2+ different receipts: say so and offer one ticket per
// receipt; on "yes" each receipt is checked in the BO on its own and gets its
// own answer / ticket, all summed up in one message.
export interface BatchReceipt { amount?: string; transactionRef?: string; method?: string }
const peso2 = (v: string | number | undefined | null): string => {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) && n > 0 ? `₱${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : 'amount not read';
};
const receiptLabel = (r: BatchReceipt): string => `${peso2(r.amount)}${r.transactionRef ? ` · ref ${r.transactionRef}` : ''}`;
/** Same receipt sent twice (same reference, or same amount when neither has one). */
export function sameReceipt(a: BatchReceipt, b: BatchReceipt): boolean {
  const ra = (a.transactionRef ?? '').replace(/\s+/g, '').toLowerCase();
  const rb = (b.transactionRef ?? '').replace(/\s+/g, '').toLowerCase();
  const amountsDiffer = peso2(a.amount) !== 'amount not read' && peso2(b.amount) !== 'amount not read' && peso2(a.amount) !== peso2(b.amount);
  if (amountsDiffer) return false;
  if (ra && rb) return ra === rb;
  return !ra && !rb;
}
export function multiReceiptQuestion(lang: string, receipts: BatchReceipt[]): string {
  const list = receipts.map((r, i) => `${i + 1}. ${receiptLabel(r)}`).join('\n');
  return lang === 'tl'
    ? `Napansin ko po na nagpadala kayo ng ${receipts.length} magkakaibang deposit receipt:\n${list}\n\nGusto n'yo po bang i-create ko ang ticket at i-follow up sa kinauukulang department isa-isa? Sagutin lang po ng YES o NO.`
    : `I notice you gave us ${receipts.length} different deposit receipts:\n${list}\n\nMay I help you create the ticket and follow up with the relevant department one by one? Please reply YES or NO.`;
}
export const MULTI_RECEIPT_ONE_ONLY: Record<string, string> = {
  en: 'Okay! Please send just the ONE receipt you want me to check, and I will check it for you. 🙏',
  tl: 'Sige po! Pakisend lang po ang ISANG resibo na gusto ninyong i-check ko, at iche-check ko po ito. 🙏',
};
export const MULTI_RECEIPT_ASK_USERNAME: Record<string, string> = {
  en: 'Sure! To check each receipt, may I kindly have your Username for verification? 😊',
  tl: 'Sige po! Para ma-check ang bawat resibo, maaari ko po bang hingin ang inyong Username para sa verification? 😊',
};
export type BatchOutcome =
  | { kind: 'approved' } | { kind: 'pending'; ref: string | null } | { kind: 'no_request'; ref: string | null } | { kind: 'invalid'; why: string };
/** One message: every receipt with what the BO showed and its ticket number. */
export function multiReceiptSummary(lang: string, items: Array<{ receipt: BatchReceipt; out: BatchOutcome }>): string {
  const tl = lang === 'tl';
  const line = (it: { receipt: BatchReceipt; out: BatchOutcome }, i: number): string => {
    const head = `${i + 1}. ${receiptLabel(it.receipt)} — `;
    const o = it.out;
    if (o.kind === 'approved') return head + (tl ? 'matagumpay na pong na-credit sa inyong account.' : 'already successfully credited to your account.');
    if (o.kind === 'invalid') return head + (tl ? 'hindi ko po ma-verify ang resibong ito; pakisend po ang BUONG resibo mula sa inyong GCash o PayMaya app.' : 'I could not verify this receipt; please send the FULL receipt from your GCash or PayMaya app.');
    const tk = o.ref ? (tl ? ` Ticket: ${o.ref}` : ` Ticket: ${o.ref}`) : (tl ? ' (isang teammate po ang magre-raise ng ticket)' : ' (a teammate will raise the ticket)');
    if (o.kind === 'pending') return head + (tl ? 'kasalukuyan pang pinoproseso; naipasa na po sa aming payment team.' : 'still being processed; forwarded to our payment team.') + tk;
    return head + (tl ? 'walang deposit request na nakita sa oras na iyon; naipasa na po sa aming payment team para ma-check.' : 'no deposit request was found at that time; forwarded to our payment team for checking.') + tk;
  };
  const anyTicket = items.some((it) => (it.out.kind === 'pending' || it.out.kind === 'no_request') && it.out.ref);
  return (tl ? 'Salamat po! Narito po ang resulta para sa bawat resibo:\n\n' : 'Thank you! Here is what I found for each receipt:\n\n')
    + items.map(line).join('\n')
    + (anyTicket ? (tl ? '\n\nMagagamit po ninyo ang mga ticket number bilang reference kung kailangan ninyong mag-follow up sa amin. 🙏' : '\n\nYou can use the ticket numbers as a reference if you need to follow up with us. 🙏') : '');
}

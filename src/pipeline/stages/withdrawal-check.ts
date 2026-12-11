// Withdrawal-delay check (owner request 2026-10-06): after the member's
// username is confirmed in the BO, read their latest withdrawal and pick the
// Codary CHECKING WITHDRAWAL script CS would send:
//   delay       — pending, no internal note           → "WD DELAY NO INTERNAL NOTE"
//   bank_limit  — cancelled, note "Member bank limit"  → "WD DELAYED - BANK LIMIT"
//   invalid     — cancelled, note "Invalid Bank …"     → "WD DELAYED - INVALID BANK DETAILS"
// Anything else goes to a human with what the AI saw (completed, gateway
// timeout / maintenance asking to resubmit, unknown notes, old or no withdrawal).
// The note patterns are the real BO texts — counted across all 13 PH brands'
// cancelled withdrawals on 2026-10-06: "Member bank limit" ×1150, "Invalid Bank
// account detail" ×1015, memo "Limitasyon ng miyembrong bangko" / "Mali ang bank
// account info ni member", provider retries "Rejected in X resubmit to Y".
import type { Withdrawal } from '../../adapters/bo/types.js';

export type WithdrawalOutcome = 'delay' | 'bank_limit' | 'invalid' | 'completed' | 'resubmit' | 'other' | 'none';

const BANK_LIMIT_RE = /\b(member|account)\s+(bank\s+)?(limit|exceed(?:ed|s)?\s+limit)\b|\bbank\s+limit\b|\bexceed(?:ed|s)?\s+(the\s+)?limit\b|limitasyon/i;
// "Withdrawal failed, update bank required" / "Failed ang withdrawal, i-update ang bank" (ReqAI TKT-0550 / #93106: became a ticket).
const INVALID_RE = /\bupdate\s+(?:your\s+|the\s+)?(?:bank|e-?\s?wallet|account|gcash|maya)\w*\s+(?:required|needed|details?)|\bi-?\s?update\s+(?:ang\s+|yung\s+)?(?:bank|e-?\s?wallet|account|gcash|maya)|\binvalid\s+(?:e-?\s?wallet|gcash|maya|account|acct)|\binvalid\s+bank|\bbank\s+(account\s+)?detail[s]?\s+invalid|\bmali\s+ang\s+bank|hindi\s+wastong\s+detalye|\bwrong\s+bank\s+(account\s+)?(info|detail)/i;
// The payment-gateway retry: the BO cancels this request and creates a new one
// itself ("New withdrawal … is generated to retry") — still being processed.
const PROVIDER_RETRY_RE = /\bresubmit\s+to\b|generated\s+to\s+retry/i;
// The member has to submit again (gateway timeout / maintenance) — not one of
// the three scripts; a human explains.
const MEMBER_RESUBMIT_RE = /kindly\s+(re)?submit|please\s+resubmit|pakisumite|maintenance|timeout|unavailable/i;

function isProviderRetry(w: Withdrawal): boolean {
  return /^(cancelled|canceled)$/i.test(w.status) && /generated\s+to\s+retry/i.test(w.remark ?? '');
}

/** A pending withdrawal older than this is no longer "a normal delay". */
export const PENDING_MAX_MIN = 24 * 60;
/** The latest withdrawal must be at most this old to be the one asked about. */
export const RECENT_MAX_MIN = 3 * 24 * 60;

export interface WithdrawalVerdict { outcome: WithdrawalOutcome; latest: Withdrawal | null; noteText: string; ageMin: number | null }

export function classifyWithdrawal(list: Withdrawal[], now = Date.now()): WithdrawalVerdict {
  const sorted = [...list].sort((a, b) => (Date.parse(b.requestedAt) || 0) - (Date.parse(a.requestedAt) || 0));
  // A provider retry is cancelled and replaced by a NEW withdrawal that keeps
  // the original request time (seen live 2026-10-06), so "newest first" can
  // put the cancelled copy on top. Follow it to the generated request.
  let latest = sorted[0] ?? null;
  for (let hop = 0; latest && isProviderRetry(latest) && hop < 5; hop++) {
    const t0 = Date.parse(latest.requestedAt) || 0;
    const cur: Withdrawal = latest;
    const next = sorted.find((x) => x !== cur && !isProviderRetry(x) && Math.abs((Date.parse(x.requestedAt) || 0) - t0) <= 10 * 60_000);
    if (!next) break;
    latest = next;
  }
  if (!latest) return { outcome: 'none', latest: null, noteText: '', ageMin: null };
  const ageMin = latest.requestedAt ? Math.round((now - Date.parse(latest.requestedAt)) / 60_000) : null;
  const noteText = [latest.note, latest.memo, latest.rejectReason, latest.remark].filter(Boolean).join(' | ');
  if (ageMin != null && ageMin > RECENT_MAX_MIN) return { outcome: 'none', latest, noteText, ageMin };
  const status = latest.status.toLowerCase();
  if (status === 'pending' || status === 'processing' || status === 'pending-audit') {
    // Pending with no note = still in the normal processing window.
    const hasNote = !!(latest.note || latest.memo || latest.rejectReason);
    return { outcome: !hasNote && (ageMin == null || ageMin <= PENDING_MAX_MIN) ? 'delay' : 'other', latest, noteText, ageMin };
  }
  if (status === 'completed' || status === 'success' || status === 'approved') return { outcome: 'completed', latest, noteText, ageMin };
  if (status === 'cancelled' || status === 'canceled' || status === 'rejected' || status === 'failed') {
    const why = [latest.note, latest.memo, latest.rejectReason].filter(Boolean).join(' | ');
    // Bank limit / invalid details win even when the note also names a
    // provider retry ("Rejected in Apollo resubmit to RM pay / Member bank limit").
    if (BANK_LIMIT_RE.test(why)) return { outcome: 'bank_limit', latest, noteText, ageMin };
    if (INVALID_RE.test(why)) return { outcome: 'invalid', latest, noteText, ageMin };
    if (MEMBER_RESUBMIT_RE.test(why)) return { outcome: 'resubmit', latest, noteText, ageMin };
    if (PROVIDER_RETRY_RE.test(`${why} | ${latest.remark ?? ''}`)) {
      // The retry should be the newer request; if it isn't listed yet the
      // withdrawal is still being processed.
      return { outcome: ageMin == null || ageMin <= PENDING_MAX_MIN ? 'delay' : 'other', latest, noteText, ageMin };
    }
    return { outcome: 'other', latest, noteText, ageMin };
  }
  return { outcome: 'other', latest, noteText, ageMin };
}

/** Codary heading (between "CHECKING WITHDRAWAL — " and " — ENG/TAG") per scripted outcome. */
export const WD_SCRIPT_HEADING: Partial<Record<WithdrawalOutcome, string>> = {
  delay: 'WD DELAY NO INTERNAL NOTE',
  bank_limit: 'WD DELAYED - BANK LIMIT',
  invalid: 'WD DELAYED - INVALID BANK DETAILS',
};

/**
 * Codary's "WD DELAY NO INTERNAL NOTE" carries an editor leftover
 * ("number extra miles") and a ticket-number blank ("[XXXXXXXX]") after the
 * answer. Keep the answer only: cut at the leftover, then drop any paragraph
 * that still has a blank.
 */
export function cleanWdScript(text: string): string {
  const cut = text.split(/\n\s*number extra miles\s*\n/i)[0] ?? text;
  return cut.split(/\n\s*\n/).filter((p) => !/\[\s*X{3,}\s*\]|X{5,}/.test(p)).join('\n\n').trim();
}

// Fallback copies of the Codary scripts (2026-10-06) — used only if the
// knowledge rows are missing; the live text comes from codary:checking-withdrawal.
export const WD_SCRIPT_FALLBACK: Record<'delay' | 'bank_limit' | 'invalid', { en: string; tl: string }> = {
  delay: {
    en: 'Thank you for your kind patience. Your withdrawal transaction is currently being processed and normally requires up to 10 minutes to complete. We kindly ask that you wait within the stated timeframe.',
    tl: 'Salamat sa iyong mabait na pasensya. Ang iyong transaksyon sa pag-withdraw ay kasalukuyang pinoproseso at karaniwang nangangailangan ng hanggang 10 minuto upang makumpleto. Hinihiling namin na maghintay ka sa loob ng nakasaad na takdang panahon.',
  },
  bank_limit: {
    en: 'Thank you for your kind patience in waiting. After checking, your withdrawal is currently still pending because the GCash/PayMaya you used has reached its daily/monthly limit.\n\nThis is because when we attempted to send the funds to your GCash/PayMaya, we received a rejection back to our account.\n\nFor now, may I kindly ask if you have another GCash/PayMaya account?',
    tl: 'Salamat sa iyong pasensya sa paghihintay. Pagkatapos kong i-check, ang iyong withdrawal ay pending pa rin dahil ang GCash/PayMaya na ginamit mo ay naabot na ang daily/monthly limit nito.\n\nNangyari ito dahil noong sinubukan naming ipadala ang pera sa iyong GCash/PayMaya, na-reject ito at ibinalik sa aming account.\n\nPwede bang magtanong kung meron ka bang ibang GCash/PayMaya account?',
  },
  invalid: {
    en: 'Thank you for waiting. Regarding your withdrawal, it still pending because the GCash/PayMaya number you selected during the withdrawal appears to be invalid or incorrect.\n\nFor now, may I know your correct GCash/PayMaya number?',
    tl: 'Salamat sa paghihintay. Tungkol sa iyong pagwi-withdraw, nakabinbin pa rin ito dahil ang numero ng GCash/PayMaya na iyong pinili noong nagwi-withdraw ay tila hindi wasto o mali.\n\nSa ngayon, maaari ko bang malaman ang tamang numero ng GCash/PayMaya mo?',
  },
};

// Username not in the BO — four steps (owner flow 2026-10-15, step 3 added
// 2026-10-19), used by the withdrawal AND the deposit check:
//   1st miss → WD_USERNAME_NOT_FOUND ("double-check and resend")
//   2nd miss → USERNAME_CHECK_GUIDE (Profile → Personal Information; the
//              owner's screenshot first when one exists for the brand)
//   3rd miss → Codary "Holding First — LOG IN FOR PHONE NUMBER" (log in with
//              the phone number + SMS OTP; the brand's step image first)
//   4th miss, or the member can't follow step 3 → USERNAME_NOT_FOUND_HANDOFF + a teammate
export const WD_USERNAME_NOT_FOUND: Record<string, string> = {
  en: 'I can’t find an account with this username. Could you please double-check and resend your username? 😊',
  tl: 'Hindi ko po mahanap ang account na may ganitong username. Maaari po bang i-double-check at ipadala ulit ang inyong username? 😊',
};
/** Before 2026-10-15 — still recognised so a chat in flight keeps its count. */
export const WD_USERNAME_NOT_FOUND_OLD: Record<string, string> = {
  en: "I couldn't find an account with that username. Could you please double-check it and send your username again? 😊",
};
/** With the guide image (sent first — the text says "the image above"). */
export const USERNAME_CHECK_GUIDE: Record<string, string> = {
  en: 'To check your Login Username or Login ID, you may go to the “Profile” page and select “Personal Information”.\n\nPlease refer to the image above. Your Login ID is the same as your Username. Kindly check the photo above to view your Username/Login ID.',
  tl: 'Para makita po ang inyong Login Username o Login ID, pumunta po sa “Profile” page at piliin ang “Personal Information”.\n\nPakitingnan po ang larawan sa itaas. Ang inyong Login ID ay pareho po sa inyong Username. Pakisuri po ang larawan sa itaas para makita ang inyong Username/Login ID.',
};
/** No guide image uploaded for the brand yet — the same steps, no "image above". */
export const USERNAME_CHECK_GUIDE_NO_IMAGE: Record<string, string> = {
  en: 'To check your Login Username or Login ID, you may go to the “Profile” page and select “Personal Information”.\n\nYour Login ID is the same as your Username. Kindly check it there and send your Username/Login ID here.',
  tl: 'Para makita po ang inyong Login Username o Login ID, pumunta po sa “Profile” page at piliin ang “Personal Information”.\n\nAng inyong Login ID ay pareho po sa inyong Username. Pakisuri po ito doon at ipadala dito ang inyong Username/Login ID.',
};
/** Step 3 when Codary's "Holding First — LOG IN FOR PHONE NUMBER" isn't in
 *  the knowledge base (the live text comes from there — codaryText). */
export const USERNAME_PHONE_LOGIN: Record<string, string> = {
  en: 'Thank you for waiting. In that case, I recommend that you log in to your account using your phone number. After that, please enter the OTP code sent to your phone via SMS to continue logging in.\n\nFor your convenience, please refer to the image above for the steps on how to log in using your phone number.',
  tl: 'Salamat po sa paghihintay. Sa ganitong kaso, inirerekomenda ko po na mag-login kayo gamit ang inyong numero ng telepono. Pagkatapos niyon, ilagay po ang OTP code na ipinadala sa inyo sa pamamagitan ng SMS upang magpatuloy sa pag-login.\n\nPara po sa inyong gabay, pakitingnan ang larawan sa itaas kung paano mag-login gamit ang numero ng telepono.',
};
/** Recognises step 3 in our last reply — Codary's wording or the fallback,
 *  any brand's version (the knowledge text may be edited, so not an exact match). */
const PHONE_LOGIN_RE = /log in to your account using your phone number|mag-login kayo gamit ang inyong numero ng telepono/i;
export const USERNAME_NOT_FOUND_HANDOFF: Record<string, string> = {
  en: 'I’ll connect you now with a teammate who will do further verification. Please wait a moment. 🙏',
  tl: 'Iko-connect ko na po kayo sa isang teammate na magve-verify pa nito. Sandali lang po. 🙏',
};
/** Which not-found step this miss is, from our last reply: 1, 2, 3 or 4. */
// Step 3 of the username miss (owner 2026-10-31, ReqAI TKT-0548 / #85515: no
// more phone-login steps): a full name instead of a username → this hint;
// anything else → straight to a teammate.
export const USERNAME_NAME_HINT: Record<string, string> = {
  en: 'It looks like you sent your name rather than your username. 😊 Your username (Login ID) is shown on the "Profile" page under "Personal Information" — kindly send it here.',
  tl: 'Mukhang pangalan po ang naipadala ninyo at hindi ang username. 😊 Makikita po ang inyong username (Login ID) sa "Profile" page sa ilalim ng "Personal Information" — pakisend lang po dito.',
};
export const looksLikeFullName = (v: string): boolean => /^[A-Za-zÑñ.'-]{2,}(?:\s+[A-Za-zÑñ.'-]{2,}){1,4}$/.test(v.trim());
export function usernameMissStep(lastBotText: string): 1 | 2 | 3 | 4 {
  const t = lastBotText.trim();
  if (PHONE_LOGIN_RE.test(t) || Object.values(USERNAME_NAME_HINT).includes(t) || /couldn't find an account with the username|wala po kaming nakitang account na may username/i.test(t)) return 4;
  if ([...Object.values(USERNAME_CHECK_GUIDE), ...Object.values(USERNAME_CHECK_GUIDE_NO_IMAGE)].includes(t)) return 3;
  if ([...Object.values(WD_USERNAME_NOT_FOUND), ...Object.values(WD_USERNAME_NOT_FOUND_OLD)].includes(t)) return 2;
  return 1;
}

/** Short note for the human agent on a handoff, so they don't re-check from zero. */
export function wdAgentNote(v: WithdrawalVerdict, username: string): string {
  const w = v.latest;
  if (!w) return `AI BO check for "${username}": no withdrawal on record.`;
  const age = v.ageMin == null ? '' : v.ageMin < 120 ? ` ${v.ageMin} min ago` : ` ${Math.round(v.ageMin / 60)} h ago`;
  return `AI BO check for "${username}": latest withdrawal ${w.status}${age}${w.method ? ` via ${w.method}` : ''}${v.noteText ? ` — note: ${v.noteText}` : ''}. Outcome: ${v.outcome}.`;
}

// ── Owner update 2026-10-06 ──────────────────────────────────────────────────
// #1 delay: wait 10–30 minutes + a ticket is raised to Payment and its number
//           given to the member.
// #2 invalid: the withdrawal was delayed due to invalid details → ask for the
//           correct details (Codary's INVALID BANK DETAILS script already does).
// #3 bank limit: delayed due to the bank / e-wallet limit → ask for another
//           e-wallet account AND reconfirm it is the member's own.
// mode 'processing' — the BO shows the withdrawal pending (it IS being processed).
// mode 'forwarded'  — verified member, but no pending withdrawal (completed,
//   none on record, gateway issue…): never claim "being processed"; say it was
//   forwarded to Payment for checking (owner 2026-10-06: every verified WD-delay
//   gets 10–30 min + a ticket number, except bank limit / invalid details).
/** Pending withdrawal + WD DELAY ticket raised → the owner's wording with the
 *  ticket number (2026-10-15). Without a ticket the "being processed" text
 *  stays: "escalated" would not be true. WD_PENDING_TICKET_HEAD is also how a
 *  repeat ask is recognised (runWithdrawalDelayCheck's 6-hour check). */
export const WD_PENDING_TICKET_HEAD: Record<string, string> = {
  en: 'Thank you for your patience. I sincerely apologize for the inconvenience regarding your withdrawal process. I have escalated your request to our relevant team to expedite the processing.',
  tl: 'Salamat po sa inyong pasensya. Taos-puso po akong humihingi ng paumanhin sa abala sa proseso ng inyong withdrawal. Na-escalate ko na po ang inyong request sa aming kinauukulang team para mapabilis ang pagproseso.',
};
export function wdPendingTicketReply(lang: string, ticketRef: string): string {
  return lang === 'tl'
    ? `${WD_PENDING_TICKET_HEAD.tl}\n\nAt narito po ang ticket number para sa inyong concern: ${ticketRef}\n\nMagagamit po ninyo ito bilang reference para madali kayong makapag-follow up sa amin tungkol sa inyong issue. Salamat po sa inyong pag-unawa.`
    : `${WD_PENDING_TICKET_HEAD.en}\n\nAnd here is the ticket number related to your concern: ${ticketRef}\n\nThis serves as a reference to help you easily follow up with us regarding your issue. Thank you for your understanding.`;
}
export function wdDelayReply(lang: string, ticketRef: string | null, mode: 'processing' | 'forwarded' = 'processing'): string {
  if (mode === 'processing' && ticketRef) return wdPendingTicketReply(lang, ticketRef);
  if (lang === 'tl') {
    const head = mode === 'processing'
      ? 'Salamat po sa inyong pasensya. Ang inyong withdrawal ay kasalukuyan pang pinoproseso at maaaring tumagal ng 10–30 minuto bago pumasok sa inyong account. Hinihiling po namin na maghintay lamang sa loob ng panahong ito.'
      : 'Salamat po sa inyong pasensya. Naipasa na po namin ang inyong concern tungkol sa withdrawal sa aming payment team para ma-check. Maaari po itong tumagal ng 10–30 minuto — hinihiling po namin na maghintay lamang sa loob ng panahong ito.';
    return head + (ticketRef ? `\n\nNarito po ang ticket number para sa inyong concern: ${ticketRef}\nMagagamit po ninyo ito bilang reference kung kailangan ninyong mag-follow up sa amin.` : '');
  }
  const head = mode === 'processing'
    ? 'Thank you for your kind patience. Your withdrawal is currently being processed and may take 10–30 minutes to be credited to your account. We kindly ask you to wait within this timeframe.'
    : 'Thank you for your kind patience. We have forwarded your withdrawal concern to our payment team for checking. This may take 10–30 minutes — we kindly ask you to wait within this timeframe.';
  return head + (ticketRef ? `\n\nHere is the ticket number for your concern: ${ticketRef}\nYou can use it as a reference if you need to follow up with us.` : '');
}

export const WD_OWNERSHIP_RECONFIRM: Record<string, string> = {
  en: 'Kindly also confirm that this other e-wallet account is registered under your own name.',
  tl: 'Pakikumpirma rin po na ang ibang e-wallet account na ito ay nakarehistro sa inyong sariling pangalan.',
};

// BO providerKey → the ticketing system's Payment Gateway value. Only values
// confirmed against the ticketing API (2026-10-06, a no-create probe); any
// other provider goes into the remarks instead (an unknown SELECT value
// would refuse the whole ticket).
const PG_MAP: Record<string, string> = {
  apollopay: 'apollo_pay', 'paygrid-ph': 'paygrid', paygrid: 'paygrid', 'jayapay-ph': 'jayapay', jayapay: 'jayapay',
  mmpay: 'mm_pay', rmpay: 'rm_pay', sgpay: 'sg_pay',
};
export const ticketGateway = (provider?: string | null): string | null => (provider ? PG_MAP[provider.toLowerCase()] ?? null : null);

// Ticketing Brand values for the PH companies (all confirmed 2026-10-06;
// C9 has no Brand in the ticketing system → no ticket, a teammate raises it).
export const TICKET_BRANDS = new Set(['bayph', 'winmaya', 'luckph', 'luckon', 'bigph', 'yesph', 'rollph', 'spinhq', 'proph', 'acemaya', 'rollmaya', 'funhq', 'wowhq']);
export const ticketBrand = (company?: string | null): string | null => {
  const b = (company ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return TICKET_BRANDS.has(b) ? b : null;
};

/** The WD-delay ticket, filled the way PH CS raises it (to PAYMENT MYR/PHP/PKR).
 *  `w` = the member's latest withdrawal (null when none on record); `boNote`
 *  = what the AI saw in the BO, so Payment doesn't start from zero. */
export function wdTicketFields(p: { username: string; systemUsername?: string | null; brand: string; w: Withdrawal | null; conversationId: number; channel?: string | null; boNote?: string }): Record<string, string | number | null> {
  const w = p.w;
  const gw = ticketGateway(w?.provider);
  const at = w?.requestedAt ? new Date(Date.parse(w.requestedAt) + 8 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ') : '—';
  const remarks = [
    'Hi PYM Team,',
    '',
    w ? 'Kindly assist to check this withdrawal — the member reported it as delayed.' : 'Kindly assist to check — the member reported a delayed withdrawal, but no withdrawal of theirs is on record in the BO in the last 3 days.',
    p.boNote ? `BO check: ${p.boNote}` : '',
    '',
    (p.systemUsername && p.systemUsername.toLowerCase() !== p.username.toLowerCase() ? `Username: ${p.systemUsername} (login: ${p.username})` : `Username: ${p.username}`),
    `Brand: ${p.brand.toUpperCase()}`,
    ...(w ? [`Transaction ID: ${w.orderRef ?? '—'}`, `Status: ${w.status}`, `Requested: ${at} (Manila)`, `Gateway: ${w.provider ?? '—'}${w.method ? ` (${w.method})` : ''}`] : []),
    '',
    `Raised automatically by AI CS from live chat #${p.conversationId}. The member was told to wait 10–30 minutes and given this ticket number.`,
  ].filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');
  return {
    // Department by its key + code (owner 2026-10-07): toDepartment = PYM_MYR
    // (PAYMENT MYR/PHP/PKR). Sent ONCE — the API refuses a repeated field.
    toDepartment: 'PYM_MYR',
    'Market': 'PHP',
    'Query type': 'wd_delay',
    'Member / User ID': p.systemUsername || p.username,
    'Brand': p.brand,
    'Transaction ID': w?.orderRef ?? null,
    'Payment Gateway': gw,
    'Amount': w?.amount ?? null,
    'Remarks': remarks,
    'Bot Notes': `AI CS · chat #${p.conversationId}${p.channel ? ` · ${p.channel}` : ''}`,
  };
}

// ── Transaction summary for the agent (owner request 2026-10-06) ─────────────
// "Detect the withdraw and deposit" for a member: their latest deposits and
// withdrawals from the BO, as ONE agent-only line set on the handoff — never
// shown to the customer (amounts/refs are internal).
export function txAgentSummary(p: { username: string; brand: string | null; deposits: Withdrawal[]; withdrawals: Withdrawal[]; now?: number }): string {
  const now = p.now ?? Date.now();
  const ago = (iso: string): string => {
    const m = Math.round((now - Date.parse(iso)) / 60_000);
    return !Number.isFinite(m) ? '?' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
  };
  const line = (w: Withdrawal) => {
    const why = [w.note, w.memo, w.rejectReason].filter(Boolean)[0];
    return `${w.status} ${ago(w.requestedAt)}${w.method ? ` · ${w.method}` : ''}${w.amount != null ? ` · ₱${w.amount}` : ''}${w.orderRef ? ` · ${w.orderRef}` : ''}${why ? ` · note: ${why}` : ''}`;
  };
  const block = (title: string, xs: Withdrawal[]) => (xs.length ? `${title}:\n${xs.slice(0, 3).map((w) => `  - ${line(w)}`).join('\n')}` : `${title}: none on record`);
  return [
    `AI BO check for "${p.username}"${p.brand ? ` (${p.brand.toUpperCase()})` : ''}: member found.`,
    block('Latest deposits', p.deposits),
    block('Latest withdrawals', p.withdrawals),
    'Deposit statuses: processing = in progress (normally < 15 min) · completed = credited · timeout = payment not completed in time (order expired).',
  ].join('\n');
}

// ── Username claim sanity (2026-10-06, conversation #33548) ──────────────────
// The identity extractor treats "a standalone word/phrase" as a name, so a
// bare "wd delay" sometimes came back as fullName "wd delay" / username "wd".
// That was taken as "username given" → no username ask, straight to a
// teammate with "Thanks! I've noted your username". A claim made ONLY of
// topic / filler words is not a username. False trigger: a member whose real
// username is a topic word (e.g. literally "withdraw") — they're asked again,
// then a teammate; reply with the username in a sentence ("my username is …").
const TOPIC_WORDS = new Set(('wd wds withdraw withdrawal withdrawals withdrawing withdrew cashout cash out in delay delayed delays late pending deposit deposits depo dp topup top up ' +
  'not yet still received receive credited credit arrived money fund funds payment status check problem issue concern help please pls po pls. ' +
  'hello hi hey my the a an is it was of for to me i am ' +
  'gcash maya paymaya bank bonus promo account ' +
  'hindi pa pumasok pumapasok dumating natanggap ang ko yung ung ng sa na wala bakit naman lang po ba').split(/\s+/));
/** Misspelt "withdraw" words — "Wedraw" was looked up as a username (ReqAI
 *  TKT-1101 / #159295). Letters only, so a handle with digits never matches. */
export const WD_MISSPELL_RE = /^(?:w[ei]d+raw[a-z]*|wi?th?d?raw[a-z]*|wi?d+r[ao]w[a-z]*|withdr[a-z]*|wdraw[a-z]*|wedrow[a-z]*|widro[a-z]*|withraw[a-z]*)$/i;
export function isTopicPhrase(s: string): boolean {
  const words = s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every((w) => TOPIC_WORDS.has(w) || WD_MISSPELL_RE.test(w));
}
// "Robilyn withdraw" answering the username ask is the handle plus the topic
// (ReqAI TKT-0575 / #86504: looked up as "Robilyn withdraw" → not found). A
// money-kind word before/after a one-word handle is dropped. False trigger: a
// two-word username ending in one of these words — rare; the member is told it
// isn't found and resends it. Bypass: "my username is …".
const EDGE_TOPIC_RE = /^(?:(?:wd|withdraw\w*|deposit\w*|depo|dp|cash\s*out|cash\s*in|cashin|cashout|topup)\s+)?([\p{L}\p{N}@._-]+)(?:\s+(?:wd|withdraw\w*|deposit\w*|depo|dp|cashout|cashin|topup))?$/iu;
export function stripTopicEdge(t: string): string {
  const m = EDGE_TOPIC_RE.exec(t.trim());
  return m && m[1] && m[1].length >= 2 && !isTopicPhrase(m[1]) ? m[1] : t;
}
/** The username's money-kind word, when the claim carried one ("Robilyn withdraw" → 'withdraw'). */
export function topicEdgeKind(t: string | null | undefined): 'withdraw' | 'deposit' | null {
  const s = (t || '').trim();
  if (stripTopicEdge(s) === s) return null;
  return /\b(wd|withdraw\w*|cash\s*out|cashout)\b/i.test(s) ? 'withdraw' : 'deposit';
}
/** The first claimed identifier that can be a username: 2–40 chars, at most
 *  one inner space, not only topic/filler words. */
export function pickUsernameClaim(c: { username?: string; fullName?: string; email?: string }): string | undefined {
  for (const v of [c.username, c.email, c.fullName]) {
    // "Winnyv po" — a trailing "po" / "sir" is politeness, never part of the username (ReqAI TKT-0723 / #94211).
    const t = (v ?? '').trim().replace(/^@/, '').replace(/(?:\s+(?:po+|ho|sir|ma'?am|maam|mam|boss|idol))+\s*$/i, '');
    if (!t || t.length < 2 || t.length > 40) continue;
    if (!/^[\p{L}\p{N}@._-]+( [\p{L}\p{N}@._-]+)?$/u.test(t)) continue;
    if (isTopicPhrase(t)) continue;
    return stripTopicEdge(t);
  }
  return undefined;
}

/** Phone-number USERNAME candidates ("Number po username ko 09368440227" —
 *  the identity extractor files that under `phone`). The number exactly as the
 *  customer typed it comes first (that is what they registered), then the
 *  extractor's digits. Empty when the claim isn't phone-shaped. Max 3. */
export function phoneUsernameCandidates(phone: string | undefined, text: string): string[] {
  const d = (phone ?? '').replace(/\D/g, '');
  if (d.length < 7 || d.length > 15) return [];
  const tail = d.slice(-9);
  const typed = (text.match(/\d[\d -]{5,20}\d/g) ?? []).map((t) => t.replace(/[ -]/g, '')).filter((t) => t.length <= 15 && t.endsWith(tail));
  return [...new Set([...typed, d])].slice(0, 3);
}

// ── Missing WD (owner flow 2026-10-07) ───────────────────────────────────────
// The member says a withdrawal never arrived and the BO shows it COMPLETED:
// collect the amount, match it to the BO withdrawal, raise a MISSING WD ticket
// to Payment (PYM_MYR), give the number, hold 5 minutes for Payment's receipt.
// Receipt in time and its amount matches → "successfully released" + the
// receipt; otherwise a teammate takes over.

/** Days back a completed withdrawal can be matched by amount. */
export const MISSING_WD_MATCH_DAYS = 7;
/** How long the member is asked to hold for Payment's receipt. */
export const MISSING_WD_HOLD_MIN = 5;

/** The amount the member typed: "500", "₱1,000", "php 1500.50", "1k", "500 pesos".
 *  Null when there is none, or two different amounts (ambiguous). A 9+ digit
 *  run is a phone / reference number, not an amount. A "P" / "PHP" glued to
 *  the number ("P100.00", "PHP1,500" — how receipts read, 2026-10-16: a GCash
 *  "paid P100.00" receipt was rejected as unreadable) is split off first; a
 *  single digit after "p" ("p2p") is left alone. */
export function parseWdAmount(text: string): number | null {
  const t = (text ?? '').toLowerCase().replace(/[₱]/g, ' php ')
    .replace(/(?<![a-z])(php|p)(?=\d{1,3},\d{3}|\d{2,}|\d\.\d)/g, ' php ');
  const found = new Set<number>();
  const re = /(?<![\w.])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(\s*k\b)?/g;
  for (const m of t.matchAll(re)) {
    const digits = m[1]!.replace(/,/g, '');
    if (digits.length >= 9) continue;
    // A number glued to letters ("cairn123", "2nd") is not an amount.
    const after = t.slice((m.index ?? 0) + m[0].length);
    if (!m[3] && /^[a-z]/.test(after) && !/^(php|pesos?|p)\b/.test(after)) continue;
    let v = Number(digits) + (m[2] ? Number(`0.${m[2]}`) : 0);
    if (m[3]) v *= 1000;
    if (v >= 1) found.add(Math.round(v * 100) / 100);
  }
  return found.size === 1 ? [...found][0]! : null;
}

/** The withdrawal amount the member already stated in this issue (owner
 *  2026-10-29, #87895 "Yung widraw ko na 1700 dipa po dumadating", #87942
 *  "pag withraw ko ng balance ko 2000 last oct 24, 2026"): asked again after
 *  the username, the member had to repeat it. Reads the member's own messages
 *  (newest first) that name a withdrawal, with dates and times taken out
 *  first ("oct 24, 2026", "24-10-2026", "7:39"), and needs exactly one amount
 *  of at least ₱100 (the minimum withdrawal) in that message.
 *  False trigger: a withdrawal message naming a non-amount number ("2 days")
 *  — under 100, ignored. Bypass: none needed; no amount → the usual ask. */
const WD_WORD = /\b(withdr\w*|wedr[oa]\w*|widr[oa]\w*|wi?thr?aw\w*|widraw\w*|wd|w\/d|cash\s*-?\s*out\w*|payout\w*)\b/i;
const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|enero|pebrero|marso|abril|mayo|hunyo|hulyo|agosto|setyembre|oktubre|nobyembre|disyembre)`;
export function statedWdAmount(customerTexts: string[]): number | null {
  for (const raw of [...customerTexts].reverse()) {
    const t = (raw || '');
    if (!WD_WORD.test(t)) continue;
    const noDates = t
      .replace(new RegExp(String.raw`\b${MONTH}\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:\s*,?\s*\d{4})?\b`, 'gi'), ' ')
      .replace(new RegExp(String.raw`\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH}\b(?:\s*,?\s*\d{4})?`, 'gi'), ' ')
      .replace(/\b\d{1,4}[-/]\d{1,2}[-/]\d{1,4}\b/g, ' ')
      .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm)?\b/gi, ' ')
      .replace(/\b20[2-3]\d\b/g, ' ');
    const a = parseWdAmount(noDates);
    if (a != null && a >= 100) return a;
  }
  return null;
}

/** The withdrawal date the member wrote, as a Manila day YYYY-MM-DD ("last oct
 *  24, 2026", "Oct 24", "24-10-2026", "10/24") — TKT-0454 / #87942: the date
 *  decides which of two same-amount withdrawals is meant. Newest message
 *  first; only messages that name a withdrawal; a year left out = this year
 *  (last year when that day is still ahead). */
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12, ene: 1, peb: 2, abr: 4, hun: 6, hul: 7, ago: 8, set: 9, okt: 10, nob: 11, dis: 12 };
export function statedWdDate(customerTexts: string[], now = new Date()): string | null {
  const thisYear = new Date(now.getTime() + 8 * 3_600_000).getUTCFullYear();
  const fmt = (y: number | null, mo: number, d: number): string | null => {
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    let yr = y ?? thisYear;
    const iso = (yy: number) => `${yy}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (y == null && Date.parse(`${iso(yr)}T00:00:00+08:00`) > now.getTime() + 86_400_000) yr -= 1;
    return iso(yr);
  };
  for (const raw of [...customerTexts].reverse()) {
    const t = raw || '';
    if (!WD_WORD.test(t)) continue;
    let m = t.match(new RegExp(String.raw`\b(${MONTH})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(20\d{2}))?\b`, 'i'));
    if (m) { const r = fmt(m[3] ? Number(m[3]) : null, MONTHS[m[1]!.slice(0, 3).toLowerCase()] ?? 0, Number(m[2])); if (r) return r; }
    m = t.match(new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(${MONTH})\b(?:\s*,?\s*(20\d{2}))?`, 'i'));
    if (m) { const r = fmt(m[3] ? Number(m[3]) : null, MONTHS[m[2]!.slice(0, 3).toLowerCase()] ?? 0, Number(m[1])); if (r) return r; }
    m = t.match(/\b(\d{1,2})-(\d{1,2})-(20\d{2})\b/); // the site's 24-10-2026 (day-month-year)
    if (m) { const r = fmt(Number(m[3]), Number(m[2]), Number(m[1])); if (r) return r; }
  }
  return null;
}

/** The BO member group → the ticketing system's Level (member_level) value.
 *  Values confirmed on real PH tickets 2026-10-07. Unknown → null (left out). */
const LEVEL_MAP: Record<string, string> = {
  ftd: 'ftd', std: 'std', '6td': 'f_6td', '10td': 'f_10td', vip: 'vip', 'sapphire vip': 'sapphire', sapphire: 'sapphire', nar: 'nar',
};
export const ticketLevel = (group?: string | null): string | null => (group ? LEVEL_MAP[group.trim().toLowerCase()] ?? null : null);

/** The member writes again after the WD ticket ("kakabahan", "ilang oras pa?";
 *  ReqAI TKT-0620 / #81475: got the minimum / methods / turnover rules). →
 *  acknowledge the worry, point to the ticket already given, then a teammate.
 *  `ref` = the TK number from this chat (null → no ticket line). */
export function wdFollowUpTicketAck(lang: string, ref: string | null): string {
  if (lang === 'tl') {
    return `Naiintindihan ko po ang pag-aalala ninyo, at pasensya na po sa tagal. 🙏 ${ref ? `Naka-escalate na po ang inyong withdrawal sa ticket ${ref} at mino-monitor ito ng aming payment team. ` : ''}Iko-connect ko na po kayo sa isang teammate na magche-check nito ngayon — sandali lang po.`;
  }
  return `I understand your worry, and I'm sorry for the wait. 🙏 ${ref ? `Your withdrawal is already escalated under ticket ${ref} and our payment team is monitoring it. ` : ''}I'm connecting you with a teammate who will check it now — one moment please.`;
}

/** Test / marketing / influencer / live-streamer / blacklisted accounts are
 *  handled by a designated team (Codary "INFLUENCERS, TEST, MARKETING, LIVE
 *  STREAMERS"; ReqAI TKT-0612 / #108815, group "PH INFLUENCER SALARY" got an
 *  automatic WD ticket). → a teammate, never an auto ticket. The group is the
 *  BO member's group.group.name (Member.brand). Falsely triggers on: a regular
 *  group whose name contains one of these words (none known). A blacklisted
 *  member in a normally-named group is NOT caught (blacklist endpoint not
 *  captured — docs/bo-capabilities.md). */
export const SPECIAL_GROUP_RE = /\b(?:influencers?|test(?:ing)?|marketing|mkt|live\s*stream(?:er|ers|ing)?|streamers?|black\s*-?\s*list(?:ed)?)\b/i;
export const isSpecialAccountGroup = (group?: string | null): boolean => !!group && SPECIAL_GROUP_RE.test(group);

/** The member's withdrawal of this amount: the latest completed one in the last
 *  MISSING_WD_MATCH_DAYS days, else a pending one (→ WD delay instead). */
export function matchWithdrawal(list: Withdrawal[], amount: number, now = Date.now()): { kind: 'completed' | 'pending'; w: Withdrawal } | null {
  const same = list
    .filter((w) => w.amount != null && Math.abs(Number(w.amount) - amount) < 0.01)
    .filter((w) => { const t = Date.parse(w.requestedAt); return Number.isNaN(t) || now - t <= MISSING_WD_MATCH_DAYS * 86_400_000; })
    .sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt));
  const done = same.find((w) => /^(completed|success|approved)$/i.test(w.status));
  if (done) return { kind: 'completed', w: done };
  const pend = same.find((w) => /^(pending|processing)$/i.test(w.status));
  return pend ? { kind: 'pending', w: pend } : null;
}

/** A receipt amount Payment sent matches the withdrawal (to the centavo). */
export const receiptAmountMatches = (receipt: number | null, amount: number | null): boolean =>
  receipt != null && amount != null && Math.abs(receipt - amount) < 0.01;

const peso = (n: number): string => `₱${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

export const MWD_ASK_AMOUNT: Record<string, string> = {
  en: 'Thank you! I can see your account. To check your withdrawal, may I know the amount of the withdrawal you have not received?',
  tl: 'Salamat po! Nakita ko na po ang inyong account. Para ma-check ang inyong withdrawal, maaari ko po bang malaman ang halaga ng withdrawal na hindi pa ninyo natatanggap?',
};
export const MWD_REASK_AMOUNT: Record<string, string> = {
  en: 'Sorry, I didn\'t catch the amount. Please send just the withdrawal amount, for example: 500',
  tl: 'Pasensya na po, hindi ko po nakuha ang halaga. Pakisend lang po ang halaga ng withdrawal, halimbawa: 500',
};

/** A COMPLETED withdrawal (owner 2026-10-30, #87895 / TK2610291342): the AI
 *  never raises a Missing WD ticket itself — it tells the member the
 *  withdrawal was processed and sent to their e-wallet and asks them to check
 *  it; a member who still hasn't received it goes to a teammate, who raises
 *  any ticket. Starts with WD_COMPLETED_HEAD (the gate finds it by that). */
export const WD_COMPLETED_HEAD: Record<string, string> = {
  en: 'Thank you for waiting! I have checked your account:',
  tl: 'Salamat po sa paghihintay! Na-check ko na po ang inyong account:',
};
const manila = (iso: string | null | undefined): string | null => {
  const t = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(t)) return null;
  return new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Manila', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(t));
};
export function wdCompletedReply(lang: string, amount: number | null, requestedAt: string | null): string {
  const amt = amount != null ? peso(amount) : null;
  const when = manila(requestedAt);
  if (lang === 'tl') {
    return `${WD_COMPLETED_HEAD.tl} ang inyong withdrawal${amt ? ` na ${amt}` : ''}${when ? ` (${when})` : ''} ay naka-"Completed" na — ibig sabihin po, matagumpay na itong na-process at naipadala sa inyong e-wallet. 😊 Pakicheck lang po ang inyong GCash/PayMaya account. Kung hindi pa rin po ninyo natatanggap, ipaalam lang po sa akin at ipapa-check ko po ito sa aming payment team.`;
  }
  return `${WD_COMPLETED_HEAD.en} your withdrawal${amt ? ` of ${amt}` : ''}${when ? ` (${when})` : ''} shows "Completed" — it has been successfully processed and sent to your e-wallet. 😊 Please check your GCash/PayMaya account. If you still haven't received it, just let me know and I'll ask our payment team to check it.`;
}
/** After our "Completed" answer: does the member accept it ("ok", "yes", "salamat",
 *  "received na") or not? Accepting → a polite closing, no transfer (ReqAI
 *  TKT-0815 / #105198: "Thanks....." was handed off); anything else → the
 *  promised teammate (TKT-0806 / TKT-0812 / TKT-0816 "Wala sya"). */
export function acceptsCompletedStatus(text: string | null | undefined): boolean {
  const t = (text || '').trim().toLowerCase();
  if (!t) return false;
  if (/\b(?:wala|wla|hindi|hinde|di|d|not|still|pa\s+rin|padin|parin|pa\s+din|nothing|none|scam)\b/i.test(t)) return false;
  return t.length <= 60 && /^(?:ok(?:ay)?|okey|k|sige|cge|yes|yup|yep|opo|oo|noted|got\s+it|alright)\b|\b(?:salamat|slamat|thanks?|thank\s+you|ty|tnx|god\s+bl\w*|gbu|received|natanggap\s+(?:ko\s+)?na|pumasok\s+na|nareceive\s+(?:ko\s+)?na|nakuha\s+(?:ko\s+)?na)\b/i.test(t);
}
export const WD_COMPLETED_CLOSING: Record<string, string> = {
  en: "You're welcome! 😊 I'm glad I could help. If you need anything else, just message us anytime.",
  tl: 'Walang anuman po! 😊 Masaya po kaming nakatulong. Kung may kailangan pa po kayo, mag-message lang po anytime.',
};
/** Requester wording (ReqAI TKT-0812), with the amount from our Completed answer. */
export function wdStillMissingReply(lang: string, amount: string | null): string {
  return lang === 'tl'
    ? `Naiintindihan ko po na ang inyong ${amount ? `${amount} ` : ''}withdrawal ay naka-successful, pero hindi pa po ninyo ito natatanggap sa inyong GCash account. Paumanhin po sa abala. Tutulungan po kayo ng aming senior teammate na i-check ang kasong ito.`
    : `I understand that your ${amount ? `${amount} ` : ''}withdrawal shows as successful, but you have not received it in your GCash account. I am sorry for the inconvenience. Our senior teammate will help you to check on this case.`;
}
export const WD_COMPLETED_STILL_MISSING: Record<string, string> = {
  en: "I'm sorry you still haven't received it. 🙏 I'm connecting you with a teammate who will check your withdrawal further — one moment please.",
  tl: 'Paumanhin po at hindi pa rin ninyo ito natatanggap. 🙏 Iko-connect ko na po kayo sa isang teammate na magche-check pa ng inyong withdrawal. Sandali lang po.',
};

/** Ticket raised: the number + "please hold up to 5 minutes". */
export function missingWdHoldReply(lang: string, ref: string, amount: number): string {
  if (lang === 'tl') {
    return `Salamat po sa paghihintay. Na-check ko na po ang inyong withdrawal na ${peso(amount)} at naipasa na po namin ito sa aming payment team para makuha ang patunay ng transaksyon.\n\nNarito po ang ticket number para sa inyong concern: ${ref}\nMagagamit po ninyo ito bilang reference kung kailangan ninyong mag-follow up sa amin.\n\nMaaari po bang maghintay muna ng hanggang ${MISSING_WD_HOLD_MIN} minuto habang kinukuha namin ito? 🙏`;
  }
  return `Thank you for your patience. I have checked your withdrawal of ${peso(amount)} and forwarded it to our payment team to get the proof of transaction.\n\nHere is the ticket number for your concern: ${ref}\nYou can use it as a reference if you need to follow up with us.\n\nMay I kindly ask you to hold on for up to ${MISSING_WD_HOLD_MIN} minutes while we get it for you? 🙏`;
}

/** The member writes again during the hold. A screenshot sent then is
 *  thanked first (#87942: a history screenshot during the hold got "your
 *  withdrawal of ₱1,000 is Completed" from another row). */
export function missingWdStillHolding(lang: string, ref: string, gotImage = false): string {
  const thanks = gotImage ? (lang === 'tl' ? 'Salamat po sa screenshot! 😊 ' : 'Thank you for the screenshot! 😊 ') : '';
  return thanks + (lang === 'tl'
    ? `Kasalukuyan pa pong kinukuha ng aming payment team ang patunay ng inyong withdrawal (ticket ${ref}). Ia-update ko po kayo dito sa loob ng ilang minuto. Salamat po sa inyong pasensya! 🙏`
    : `Our payment team is still getting the proof of your withdrawal (ticket ${ref}). I will update you here within a few minutes. Thank you for your patience! 🙏`);
}
/** During the hold: is this message about the withdrawal (so the holding
 *  reply answers it)? A withdrawal word, an amount, "screenshot", "still not
 *  received", or a bare "yan po / ito po". Anything else (a new question)
 *  goes through the normal pipeline. */
export function aboutHeldWithdrawal(text: string): boolean {
  const t = (text ?? '').trim();
  if (!t) return true;
  return WD_WORD.test(t) || fundsStillNotReceived(t) || /\b(wala\s+pa(?:\s+(?:rin|din|po))*|still\s+(?:nothing|not|none))\b/i.test(t) || /\b(screenshot|ss|resibo|receipt|proof|patunay|ticket|update|status)\b/i.test(t)
    || /^\s*(?:ayan|yan|ito|eto|here)(?:\s+(?:po|na|ang|yung))*\b/i.test(t) || parseWdAmount(t) != null && t.length <= 40;
}

/** No receipt within the hold → a teammate takes over. */
export function missingWdTimeoutReply(lang: string, ref: string): string {
  return lang === 'tl'
    ? `Salamat po sa paghihintay. Kasalukuyan pa pong chine-check ng aming payment team ang inyong withdrawal (ticket ${ref}). Iko-connect ko na po kayo sa isang teammate na magfo-follow up sa inyo. Sandali lang po. 🙏`
    : `Thank you for waiting. Our payment team is still checking your withdrawal (ticket ${ref}). I'm connecting you with a teammate who will follow up with you — one moment please. 🙏`;
}

/** Fallback copy of Codary "MISSING WITHDRAW — AFTER PYM PROVIDE FULL RECEIPT ALREADY". */
export const MWD_RECEIPT_FALLBACK: Record<string, string> = {
  en: 'Thank you for your kind patience. I wish to inform you that your withdrawal has been successfully credited to your GCash/PayMaya account. Please kindly refer to the image below for your reference.\n\nIn the meantime, would you mind checking your GCash/PayMaya account again and confirming to us if you have already received the fund?',
  tl: 'Salamat sa iyong mabait na pasensya. Nais naming ipaalam sa iyo na ang iyong withdrawal ay matagumpay ng na-credit sa iyong GCash/PayMaya account. Mangyaring sumangguni ang larawan sa ibaba para sa iyong reference.\n\nSa ngayon, maaari mo bang i-check ang iyong GCash/PayMaya account muli at kumpirmahin sa amin kung natanggap mo na ang pondo?',
};

/** After the Missing WD receipt: the member says the funds still haven't
 *  arrived (#79308 "wla paring akong na tanggap na pondo"). A negation plus a
 *  received/funds word; short, so a long new story isn't swallowed. */
const MWD_NEG_RE = /\b(wala|wla|walang|wlang|wal{1,2}a|hindi|hnd|hndi|di|not|no|never|haven'?t|hasn'?t|didn'?t|still)\b/i;
const MWD_GOT_RE = /\b(na\s*tanggap|natanggap|tanggap|natatanggap|tumatanggap|received?|receiving|dumating|dumadating|ndating|ndarating|nkarating|nakarating|pumasok|pumapasok|pasok|tumatama|tumama|tumatimg|credited|arrived?|pondo|funds?|pera|money)\b/i;
/** "no one enter in my acc" / "my gcash is zero balance" / "walang pumasok"
 *  right after our "withdrawal Completed — please check your e-wallet" reply
 *  (ReqAI TKT-0615 / #110130: read as a hacked account, then got the withdraw
 *  steps). Only used with that reply among the last bot messages, so "zero
 *  balance" alone never means a missing withdrawal elsewhere. */
export function wdNothingArrived(text: string): boolean {
  const t = (text ?? '').trim();
  if (!t || t.length > 160) return false;
  return /\b(?:no\s*one|nothing|no\s+money|no\s+funds?|wala(?:ng)?|walang)\s+(?:has\s+|po\s+|pang?\s+)?(?:enter\w*|came|come|pumasok|pumapasok|dumating|natanggap|in)\b|\b(?:zero|0)\s+(?:balance|bal)\b|\bbalance\s+(?:is\s+)?(?:still\s+)?(?:zero|0)\b|\bwala\s+(?:pa\s+)?(?:po\s+)?(?:sa|ang|yung)\s+(?:gcash|maya|paymaya)\b/i.test(t);
}
/** A bare "still nothing" — "Mam wapo po tlga" (Cebuano "wa po" = wala po),
 *  "wala pa po talaga", "wa gyud" (ReqAI TKT-1099 / #159256: read as "gwapo",
 *  got "ang sweet naman ninyo"). Only used with our Completed reply among the
 *  last bot messages. */
export function bareStillNothingAfterCompleted(text: string): boolean {
  return /^\s*(?:(?:ma'?am|mam|maam|sir|boss|idol|ate|kuya|miss)\s+)?(?:wa|wapo|wapa|wala|wla|waley)(?:\s*(?:pa|po|pu|gyud|jud|gud|tlga|tlaga|talaga|talga|tlg|rin|din|parin|padin|pdn|prin|man|gihapon|ghapon))*\s*[.!?]*\s*$/i.test(text || '');
}
/** The member already said a withdrawal never arrived, in any of these
 *  messages (ReqAI TKT-0679) — then a site history showing it "Completed" is
 *  never answered with "it was already sent". */
export function saidWdMissing(texts: string[], reportsWdNotReceived: (t: string) => boolean): boolean {
  return texts.some((t) => reportsWdNotReceived(t) || fundsStillNotReceived(t) || wdNothingArrived(t));
}
export function fundsStillNotReceived(text: string): boolean {
  const t = (text ?? '').trim();
  if (!t || t.length > 200) return false;
  return MWD_NEG_RE.test(t) && MWD_GOT_RE.test(t);
}

/** Receipt sent, member insists → ask for the e-wallet transaction history
 *  (owner QA #79308), not a deposit receipt. Contains "transaction history" —
 *  the gate uses it to see the ask was already made. */
export function mwdAskHistoryReply(lang: string, amount: number | null): string {
  const amt = amount != null ? ` (${peso(amount)})` : '';
  return lang === 'tl'
    ? `Naiintindihan ko po, at pasensya na po na hindi pa ninyo natatanggap ang pondo. 🙏 Para ma-verify po ang status ng inyong withdrawal${amt}, maaari po bang magpadala kayo ng:\n1. Screenshot ng inyong GCash/PayMaya profile na makikita ang inyong buong pangalan at account number\n2. Screenshot o video ng inyong GCash/PayMaya inbox o transaction history na makikita ang petsa ng withdrawal\n\nMakakatulong po ito para makumpirma ng aming team kung pumasok na ang pondo sa inyong account.`
    : `I understand, and I'm sorry the funds haven't reached you yet. 🙏 To verify the status of your withdrawal${amt}, may I kindly ask for:\n1. A screenshot of your GCash/PayMaya profile showing your full name and account number\n2. A screenshot or video of your GCash/PayMaya inbox or transaction history showing the date of the withdrawal\n\nThis helps our team confirm whether the funds were received in your account.`;
}

/** The transaction history arrived (or the member insists without it) → a teammate. */
export function mwdHistoryHandoffReply(lang: string, gotImage: boolean): string {
  if (lang === 'tl') {
    return gotImage
      ? 'Salamat po sa pagpapadala ng inyong transaction history! 😊 Ipapasa ko na po ito sa isang teammate para ma-verify ang inyong withdrawal. Sandali lang po. 🙏'
      : 'Naiintindihan ko po. Iko-connect ko na po kayo sa isang teammate para ma-verify pa ang inyong withdrawal. Sandali lang po. 🙏';
  }
  return gotImage
    ? "Thank you for sending your transaction history! 😊 I'm passing it to a teammate to verify your withdrawal. One moment please. 🙏"
    : "I understand. I'm connecting you with a teammate to check your withdrawal further. One moment please. 🙏";
}

/** Codary's receipt script carries editor leftovers: a stray step number on
 *  its own line ("2") and the agent cue "[sent full receipt to member]". */
export function cleanReceiptScript(text: string): string {
  return (text ?? '')
    .split('\n')
    .filter((l) => !/^\s*\d{1,2}\s*$/.test(l) && !/^\s*\[[^\]]*receipt[^\]]*\]\s*$/i.test(l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** The MISSING WD ticket, filled the way PH CS (PHPCS) raises it to PAYMENT
 *  MYR/PHP/PKR. No attachment at creation — Payment attaches the receipt. */
export function missingWdTicketFields(p: { username: string; systemUsername?: string | null; brand: string; w: Withdrawal; level: string | null; group?: string | null; conversationId: number; channel?: string | null; claimedAmount: number }): Record<string, string | number | null> {
  const w = p.w;
  const gw = ticketGateway(w.provider);
  const at = w.requestedAt ? new Date(Date.parse(w.requestedAt) + 8 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ') : '—';
  const remarks = [
    'Dear PYM,',
    '',
    'Kindly assist in providing the receipt or proof of transaction for this withdrawal — the member reported it as not received. It shows COMPLETED in the BO.',
    '',
    (p.systemUsername && p.systemUsername.toLowerCase() !== p.username.toLowerCase() ? `Username: ${p.systemUsername} (login: ${p.username})` : `Username: ${p.username}`),
    `Brand: ${p.brand.toUpperCase()}`,
    `Transaction ID: ${w.orderRef ?? '—'}`,
    `Amount: ${w.amount ?? p.claimedAmount}`,
    `Level: ${p.group ?? '—'}`,
    `Requested: ${at} (Manila)`,
    `Gateway: ${w.provider ?? '—'}${w.method ? ` (${w.method})` : ''}`,
    '',
    `Raised automatically by AI CS from live chat #${p.conversationId}. The member was given this ticket number and asked to hold for ${MISSING_WD_HOLD_MIN} minutes — please attach the full receipt as a comment; the AI sends it to the member.`,
  ].join('\n');
  return {
    toDepartment: 'PYM_MYR',
    'Market': 'PHP',
    'Query type': 'missing_wd',
    'Member / User ID': p.systemUsername || p.username,
    'Brand': p.brand,
    'Transaction ID': w.orderRef ?? null,
    'Payment Gateway': gw,
    'Amount': w.amount ?? p.claimedAmount,
    'member_level': p.level,
    'Remarks': remarks,
    'Bot Notes': `AI CS · chat #${p.conversationId}${p.channel ? ` · ${p.channel}` : ''} · missing WD`,
  };
}

// ── Missing WD: no withdrawal of that amount in the BO (owner flow 2026-10-20) ──
// username + amount, no match → step 1 (double-check the username); member
// insists → step 2 (no deposit or withdrawal requests found, confirm the
// username); member insists again or gives a username → a teammate.
export function mwdNoMatchReply(lang: string, amount: number | null, username: string): string {
  // No amount: the BO has no withdrawal request at all for this username
  // (owner 2026-10-20 — no ticket then, same steps).
  if (amount == null) {
    return lang === 'tl'
      ? `Salamat po sa mga detalye. Matapos po naming i-review, wala po kaming nakitang withdrawal record para sa username na ${username}. Maaari po bang pakicheck muli ang inyong username at ipaalam sa amin?`
      : `Thank you for the details. Upon review, we couldn't find any withdrawal records matching that username, ${username}. Could you please double-check your username and let us know?`;
  }
  const amt = `₱${amount.toLocaleString('en-US', { minimumFractionDigits: amount % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
  return lang === 'tl'
    ? `Salamat po sa mga detalye. Matapos po naming i-review, wala po kaming nakitang withdrawal record na may halagang ${amt} para sa username na ${username}. Maaari po bang pakicheck muli ang inyong username at ipaalam sa amin?`
    : `Thank you for the details. Upon review, we couldn't find any withdrawal records with the amount of ${amt} matching that username, ${username}. Could you please double-check your username and let us know?`;
}
export const MWD_NO_RECORD_CONFIRM: Record<string, string> = {
  en: 'We are sorry, but after double-checking, we were unable to find any deposit or withdrawal requests on your account. To assist you further, could you kindly confirm your correct username?',
  tl: 'Paumanhin po, ngunit matapos naming i-double-check, wala po kaming nakitang anumang deposit o withdrawal request sa inyong account. Para po matulungan namin kayo, maaari po bang pakikumpirma ang tamang username ninyo?',
};

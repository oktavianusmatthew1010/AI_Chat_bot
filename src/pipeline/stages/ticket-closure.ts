// Ticket closed → member notice (owner request 2026-10-12). Pure helpers for
// sweepTicketClosures (pipeline/index.ts). Status values: the ticketing
// system's Status field (admin/components/tickets.tsx TICKET_STATUS).

/** Solved/closed → the member is told the ticket is resolved and closed. */
export const TICKET_RESOLVED = new Set(['SOLVED', 'PYM_SOLVED', 'COMP_TEAM_SOLVED', 'ONSITE_TEAM_DONE', 'CLOSED']);
/** Closed without a fix → ops alert only. Telling a member a VOID or UNSOLVED
 *  ticket is "resolved" would be false, so a teammate decides what to say. */
export const TICKET_CLOSED_UNRESOLVED = new Set(['X_VOID_TICKET', 'UNSOLVED_TICKET']);

export type TicketCloseKind = 'resolved' | 'unresolved' | 'open';
export function ticketCloseKind(status: string | null | undefined): TicketCloseKind {
  if (!status) return 'open';
  if (TICKET_RESOLVED.has(status)) return 'resolved';
  if (TICKET_CLOSED_UNRESOLVED.has(status)) return 'unresolved';
  return 'open';
}

const TOPIC: Record<string, { en: string; tl: string }> = {
  wd_delay: { en: 'withdrawal', tl: 'withdrawal' },
  missing_wd: { en: 'withdrawal', tl: 'withdrawal' },
  dp_not_credited: { en: 'deposit', tl: 'deposit' },
};

/** English text (other languages: renderInLang) — Tagalog has its own template.
 *  With `outcome` (Payment's answer, ticket-outcome.ts) it's English only: the
 *  caller translates it with renderInLang. */
export function ticketClosedReply(lang: string, ref: string, queryType: string | null, outcome?: string | null, completedAt?: string | null): string {
  const t = (queryType && TOPIC[queryType]) || null;
  const done = completedSentence(outcome ? 'en' : lang, completedAt);
  if (outcome) return `Update on your ${t ? `${t.en} ` : ''}ticket ${ref}: ${outcome} The ticket is now closed.${done} If you have any other questions, just reply here and we'll help you right away. 🙏`;
  if (lang === 'tl') {
    return `Update po sa inyong ${t ? `${t.tl} ` : ''}ticket ${ref}: na-resolve na po ito ng aming team at closed na ang ticket. ✅${done} Kung may concern pa po, mag-reply lang po kayo dito at tutulungan namin kayo agad. 🙏`;
  }
  return `Update on your ${t ? `${t.en} ` : ''}ticket ${ref}: our team has resolved it and the ticket is now closed. ✅${done} If anything still isn't right, just reply here and we'll help you right away. 🙏`;
}

// ── Deposit Completed time (owner 2026-10-16/17) ─────────────────────────────
// "For date time when following up the ticket, use Completion Time on
// ticketing": the ticket's Deposit Completed field (key deposit_completed),
// never a comment time (UTC, staff chatter) or our own poll time. Absent /
// unparsable → the reply has no time, as before.

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "October 17, 2026 at 1:57PM" (or "October 17, 2026" for a date-only value)
 *  in the market's time zone. A value with Z / an offset is converted; a value
 *  without one is the dashboard's wall time and is shown as it is. */
export function completedAtLabel(raw: string | null | undefined, tz: string): string | null {
  const v = (raw ?? '').trim();
  const naive = v.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/);
  let y: number, mo: number, d: number, h: number | null, mi: number;
  if (naive) {
    [y, mo, d] = [+naive[1]!, +naive[2]!, +naive[3]!];
    h = naive[4] != null ? +naive[4] : null; mi = naive[5] != null ? +naive[5] : 0;
  } else {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(Z|[+-]\d{2}:?\d{2})$/i.test(v)) return null;
    const ms = Date.parse(v);
    if (Number.isNaN(ms)) return null;
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(ms).map((x) => [x.type, x.value]));
    [y, mo, d, h, mi] = [+p.year!, +p.month!, +p.day!, +p.hour! % 24, +p.minute!];
  }
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || (h != null && (h > 23 || mi > 59))) return null;
  const day = `${MONTHS[mo - 1]} ${d}, ${y}`;
  if (h == null) return day;
  return `${day} at ${h % 12 || 12}:${String(mi).padStart(2, '0')}${h < 12 ? 'AM' : 'PM'}`;
}

/** " Your deposit was completed on …." (leading space), or '' without a time. */
export function completedSentence(lang: string, completedAt: string | null | undefined): string {
  if (!completedAt) return '';
  return lang === 'tl'
    ? ` Na-complete po ang inyong deposit noong ${completedAt.replace(' at ', ', ')}.`
    : ` Your deposit was completed on ${completedAt}.`;
}

// ── "What is the status of ticket TK…?" (owner request 2026-10-13) ──────────
// A member gives a ticket number the AI raised → its status, from the
// ticketing system. Only tickets in wd_tickets (raised from our chats, this
// market) are answered, and only the outcome is said — never the internal
// department / assignee / remarks.

/** Ticket numbers in a message (TK + letters/digits, at least one digit), uppercased, unique. */
export function extractTicketRefs(text: string | null | undefined): string[] {
  const out = new Set<string>();
  for (const m of (text ?? '').matchAll(/\b(TK(?=[A-Z]*\d)[A-Z0-9]{4,24})\b/gi)) out.add(m[1]!.toUpperCase());
  return [...out];
}

export type TicketStatusAnswer = 'resolved' | 'open' | 'unresolved' | 'unknown' | 'not_found';

/** English / Tagalog text for each answer (other languages: renderInLang). */
export function ticketStatusReply(lang: string, ref: string, queryType: string | null, a: TicketStatusAnswer, outcome?: string | null, completedAt?: string | null): string {
  const t = (queryType && TOPIC[queryType]) || null;
  const what = t ? `${t.en} ticket` : 'ticket';
  const done = a === 'resolved' ? completedSentence(outcome ? 'en' : lang, completedAt) : '';
  // English only with an outcome — the caller translates (see ticketClosedReply).
  if (a === 'resolved' && outcome) return `I've checked your ${what} ${ref}: ${outcome} The ticket is now closed.${done} If you have any other questions, just reply here and we'll help you right away. 🙏`;
  const whatTl = t ? `${t.tl} ticket` : 'ticket';
  if (lang === 'tl') {
    switch (a) {
      case 'resolved': return `Na-check ko na po ang inyong ${whatTl} ${ref}: na-resolve na po ito ng aming team at closed na ang ticket. ✅${done} Kung may concern pa po, mag-reply lang po kayo dito at tutulungan namin kayo agad. 🙏`;
      case 'open': return `Na-check ko na po ang inyong ${whatTl} ${ref}: kasalukuyan pa po itong chine-check ng aming team. Magme-message po kami dito kapag na-resolve na ito. Salamat po sa inyong pasensya! 🙏`;
      case 'unresolved': return `Na-check ko na po ang inyong ${whatTl} ${ref}. Iko-connect ko na po kayo sa isang teammate na magfo-follow up sa inyo tungkol dito. Sandali lang po. 🙏`;
      case 'unknown': return `Hindi ko po makuha ang status ng ticket ${ref} sa ngayon. Iko-connect ko na po kayo sa isang teammate na magche-check nito. Sandali lang po. 🙏`;
      default: return `Hindi ko po mahanap ang ticket ${ref} sa aming records. Iko-connect ko na po kayo sa isang teammate na magche-check nito. Sandali lang po. 🙏`;
    }
  }
  switch (a) {
    case 'resolved': return `I've checked your ${what} ${ref}: our team has resolved it and the ticket is now closed. ✅${done} If anything still isn't right, just reply here and we'll help you right away. 🙏`;
    case 'open': return `I've checked your ${what} ${ref}: our team is still working on it. We'll message you here once it's resolved. Thank you for your patience! 🙏`;
    case 'unresolved': return `I've checked your ${what} ${ref}. I'm connecting you with a teammate who will follow up with you on it — one moment please. 🙏`;
    case 'unknown': return `I can't get the status of ticket ${ref} right now. I'm connecting you with a teammate who will check it — one moment please. 🙏`;
    default: return `I couldn't find ticket ${ref} in our records. I'm connecting you with a teammate who will check it — one moment please. 🙏`;
  }
}

// ── "Follow up my ticket" without a number (owner request 2026-10-14) ────────
// The member asks about / follows up a ticket but gives no TK… number → ask
// for the username, then answer from the tickets raised under it (wd_tickets).

const TICKET_WORD = /\b(ticket|tiket|tix)s?\b/i;
const FOLLOW_UP_WORD = /\b(status|update[sd]?|follow[\s-]?up|f\/u|kamusta|kumusta|musta|ano na|asan na|nasaan|nasan na|resolved?|na-?resolve|closed?|pending|progress|check|i-?check|tagal|wala pa|still|yet|when|kailan|nangyari|reply)\b/i;
// "Raise a ticket for me" is a request for a NEW ticket, not a follow-up.
const NEW_TICKET = /\b(create|raise|open|file|make|gawa|gawan|pa-?ticket)\b/i;

// "Any update?" in the chat the ticket was raised in (owner 2026-10-16, chat
// #42063): no "ticket" word, so asksTicketFollowUp misses it and the member
// was handed off. Urging counts too ("Asap pls", "atagal" — #57446, owner
// 2026-10-23: it got the receipt ask again after the ticket was raised). Short status questions only — a longer message is a new
// question and goes through the normal pipeline.
const UPDATE_ASK = /\b(any\s+(update|news|feedback|result)s?|update[sd]?|status|ano\s+na|anu\s+na|asan\s+na|nasaan\s+na|nasan\s+na|kamusta\s+na|kumusta\s+na|musta\s+na|wala\s+pa|still\s+(waiting|nothing|not)|how\s+long|gaano\s+(pa\s+)?katagal|kailan|follow[\s-]?up|na-?process\s+na|okay\s+na\s+ba|ok\s+na\s+ba|done\s+na|asap+|a\.s\.a\.p|urgent|bilis(?:an)?|pabilis|hurry|faster|a?tagal|antagal|ang\s+tagal)\b/i;
/** A short "any update?" — the caller only asks it in a chat with an AI ticket. */
export function asksForUpdate(text: string | null | undefined): boolean {
  const t = (text ?? '').trim();
  return t.length > 0 && t.length <= 80 && UPDATE_ASK.test(t);
}

// "Thanks, I'll wait" right after the AI gave a ticket number (owner
// 2026-10-16, chat #43093): "Ok ill wait after 5-30minutes" was classified as
// a new deposit_not_credited turn and got the receipt ask again, so the member
// had to repeat the concern. An acknowledgement only — anything that still
// reports a problem, asks something, or wants a human is not one.
const WAIT_ACK = /\b(thanks?|thank\s*(you|u)|ty|tnx|thx|tysm|salamat|slmt|ok(ay|ey)?|okie|oks|k|sige|noted|got\s+it|alright|all\s+right|copy|understood|cool|great|nice|sure|wait|waiting|i['’]?ll\s+wait|will\s+wait|hintay(in)?|antay(in)?|maghihintay|mag-?antay|hihintayin|aantayin)\b/i;
const NOT_ACK = /\?|\b(not|no|nope|never|but|pero|why|bakit|how|paano|when|kailan|where|saan|hindi|di\s+pa|wala|still|pa\s+rin|yet|agent|human|tao|cancel|refund|scam|again|ulit|another|other|also|din|rin)\b/i;
/** A short "thanks / ok, I'll wait" — the caller only asks it right after a ticket number. */
export function isWaitAck(text: string | null | undefined): boolean {
  const t = (text ?? '').trim();
  return t.length > 0 && t.length <= 80 && WAIT_ACK.test(t) && !NOT_ACK.test(t) && !asksForUpdate(t);
}
export const TICKET_WAIT_ACK_REPLY: Record<string, string> = {
  en: 'Thank you for waiting! 😊 Is there anything else I can help you with?',
  tl: 'Salamat po sa inyong paghihintay! 😊 May iba pa po ba akong maitutulong sa inyo?',
};

/** Asks about / follows up an existing ticket, without giving its number. */
export function asksTicketFollowUp(text: string | null | undefined): boolean {
  const t = text ?? '';
  if (!TICKET_WORD.test(t) || extractTicketRefs(t).length) return false;
  if (NEW_TICKET.test(t) && !FOLLOW_UP_WORD.test(t.replace(NEW_TICKET, ' '))) return false;
  return FOLLOW_UP_WORD.test(t) || /\bmy\s+tickets?\b|\bticket\s+ko\b/i.test(t);
}

export const TICKET_ASK_USERNAME: Record<string, string> = {
  en: "Sure, I'll check your ticket for you. 😊 May I have your username, please?",
  tl: 'Sige po, iche-check ko po ang inyong ticket. 😊 Pakibigay lang po ang inyong username.',
};

/** No ticket under that username → a teammate checks (it may have been raised outside AICS). */
export function ticketNoneForUserReply(lang: string, username: string): string {
  return lang === 'tl'
    ? `Wala po akong makitang ticket sa username na ${username}. Iko-connect ko na po kayo sa isang teammate na magche-check nito. Sandali lang po. 🙏`
    : `I couldn't find a ticket under the username ${username}. I'm connecting you with a teammate who will check it — one moment please. 🙏`;
}

/** Several tickets under one username → one line each, outcome only. */
export function ticketListReply(lang: string, items: Array<{ ref: string; queryType: string | null; answer: TicketStatusAnswer }>): string {
  const tl = lang === 'tl';
  const line = (i: { ref: string; queryType: string | null; answer: TicketStatusAnswer }) => {
    const t = (i.queryType && TOPIC[i.queryType]) || null;
    const what = t ? ` (${tl ? t.tl : t.en})` : '';
    const s = i.answer === 'resolved' ? (tl ? 'na-resolve na po at closed ✅' : 'resolved and closed ✅')
      : i.answer === 'open' ? (tl ? 'chine-check pa po ng aming team' : 'our team is still working on it')
      : (tl ? 'iche-check po ng isang teammate' : 'a teammate will check this one');
    return `• ${i.ref}${what}: ${s}`;
  };
  const needsTeammate = items.some((i) => i.answer !== 'resolved' && i.answer !== 'open');
  const anyOpen = items.some((i) => i.answer === 'open');
  const head = tl ? 'Na-check ko na po ang mga ticket ninyo:' : "I've checked your tickets:";
  const tail = needsTeammate
    ? (tl ? 'Iko-connect ko na po kayo sa isang teammate para sa iba pa. Sandali lang po. 🙏' : "I'm connecting you with a teammate for the rest — one moment please. 🙏")
    : anyOpen
      ? (tl ? 'Magme-message po kami dito kapag na-resolve na. Salamat po sa inyong pasensya! 🙏' : "We'll message you here once it's resolved. Thank you for your patience! 🙏")
      : (tl ? 'Kung may concern pa po, mag-reply lang po kayo dito. 🙏' : "If anything still isn't right, just reply here. 🙏");
  return `${head}\n${items.map(line).join('\n')}\n\n${tail}`;
}

// Polite filler around a bare answer ("cairn po", "username ko: cairn", "it's cairn").
// + honorifics and "nga" / "ay" ("Amaycaliso po ma'am", "Amaycaliso nga po",
// "Username ay vita27" — ReqAI TKT-0979 / #141849: the username was missed and
// the deposit ask started over).
const ANSWER_FILLER = /\b(po|opo|username|user\s*name|user|ko|ito|eto|yung|ang|my|is|it['’]?s|its|here|heto|si|ni|pls|please|thanks?|salamat|ma['’]?am|mam|sir|ser|boss|nga|ay)\b|[:=,!]|\.(?=\s|$)/gi;
// Receipt / screenshot words: "eto po resibo" read "resibo" as a username (#71348).
const NOT_A_NAME = /^(yes|yeah|yep|no|nope|ok|okay|sure|hi|hello|hey|thanks|thank|wait|sige|oo|hindi|wala|meron|ano|bakit|teka|sandali|ticket|deposit|withdraw|withdrawal|w[ei]d+raw[a-z]*|withraw[a-z]*|widraw[a-z]*|wedrow[a-z]*|resibo|resib|receipt|reciept|screenshot|ss|proof|picture|pic|image|larawan|litrato|gcash|maya|paymaya|qr|done|tapos|sent|send|cge+|sge+|sige+|sigi|segi|yan|ayan|iyan|yun|ayun|paano|pano|panu|nano|good\s*morning|goodmorning|goodeve|ayaw|you|nako|helo+|hellow?|wla|waiting|tnx|ty|talaga|subra|sobra|sos|sana|pl+s+|plz|pa-?picture|pangalan|pakiss|maraming|matigas|lumalabas|idol|hndi|hinde|help|code|bunos|bonus|balato|alat|ako|qithdrawal|ma['’]?am|maam|mam|sir|boss|nga|grabe|hala|naman)$/i;

/** The username in a reply to TICKET_ASK_USERNAME, when the reply is just the
 *  username ("cairn", "cairn po", "username: cairn"). The identity extractor
 *  reads a lone word without the question, so it misses these. */
export function bareUsernameAnswer(text: string | null | undefined): string | null {
  const rest = (text ?? '').replace(ANSWER_FILLER, ' ').trim();
  if (!/^[A-Za-z0-9._@-]{3,40}$/.test(rest) || NOT_A_NAME.test(rest)) return null;
  return rest;
}

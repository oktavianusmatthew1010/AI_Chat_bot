// Conversation-state helpers: deterministic reads of what a customer turn IS
// (a bare self-introduction, a question about something they said earlier, a
// new question asked while we're waiting on a pending ask, a compound
// multi-part question) so the pipeline can keep the thread instead of
// re-sending a stuck slot reply or handing off on a message that asked for
// nothing. All pure functions — no LLM, no DB — so each one is unit-tested
// directly (tests/unit/conversation-state.test.ts).
//
// None of these judge safety: the RISK GATE runs independently and every
// caller checks it first (CLAUDE.md: risk gate before everything else).

// ---------------------------------------------------------------------------
// Bare self-introduction ("My username is johnny123", "Hi, I'm Budi",
// "Sorry typo, it's actually johnny321").
//
// Protects against: the account branch treating a username with NO stated
// problem as "details received" and handing the chat to a human on the very
// first message (QA 2026-09-28, conversations 15626/15693/15717 — "My
// username is johnny123" alone ended the AI for the session).
// False triggers: a message that states the username AND the problem in one
// breath ("my username is x, my deposit is missing") — that is NOT bare, so
// anything left over after stripping the intro/filler disqualifies it.
// Bypass: when an identity ask is already outstanding (awaiting_id), the caller
// must skip this entirely so the KYC handler receives the answer.
// ---------------------------------------------------------------------------
export interface SelfIntro {
  kind: 'username' | 'name';
  value: string;
  correction: boolean;
}

const FILLER_RE = /\b(hi+|hello+|hey+|good\s*(morning|afternoon|evening|day)|po|please|pls|ok(ay)?|thanks?|thank\s*you|salamat|i\s*need\s*(some\s*)?help|need\s*help|help\s*me|can\s*you\s*help(\s*me)?|sorry|typo|my\s*bad|oops|correction|wrong\s*spelling)\b/gi;
const CORRECTION_RE = /\b(typo|sorry|correction|actually|i\s*mean[t]?|wrong|mali|pala)\b/i;
// Misspelled labels too ("My Usename: …", ReqAI TKT-0608 / #80497: read as a
// forgotten username → the reset steps).
const USERNAME_INTRO_RE = /\b(?:my\s+)?(?:user\s*name|username|usename|usernme|usernam|user\s*id|login\s*id|account\s*name)\s*(?:is|:|=|ay|ko\s+ay|ko\s+is)?\s*[:=]?\s*([A-Za-z0-9._@-]{3,40})\b/i;
// Words that follow "my username is …" as a COMPLAINT, not a value
// ("my username is wrong", "…is locked") — never treat them as the username.
const NOT_A_USERNAME = /^(shown|showing|visible|displayed|blank|none|empty|hidden|unknown|unclear|present|written|provided|available|not|wrong|locked|blocked|incorrect|invalid|missing|forgotten|lost|hacked|same|correct|right|the|a|an|mali|nawala|banned|suspended|disabled|different)$/i;
// Handle FIRST, the keyword after — "Tuyo username", "tuyo123 yung username
// ko", "Tuyo po username ko" (owner 2026-10-21, #52622: not recognised, so
// the AI asked again). The whole message must be just that.
const HANDLE_FIRST_RE = /^\s*([A-Za-z0-9._@-]{3,40})\s+(?:po\s+)?(?:ang\s+|yung\s+|ung\s+|is\s+(?:my\s+)?|my\s+)?(?:user\s*name|username|user\s*id|login\s*id)(?:\s+(?:ko|nya|niya|po))*\s*[.!]*\s*$/i;
const NOT_A_HANDLE = /^(my|your|ang|yung|ung|the|new|old|what|whats|change|reset|forgot|forget|wrong|correct|same|that|this|no|walang|ano|anong|give|send|need|ito|eto|heto|here|yan|iyan|ung|invalid|nasaan|saan|where)$/i;
const CORRECTED_VALUE_RE = /\b(?:it['’]?s|its|it\s+is|should\s+be|dapat)\s+(?:actually\s+)?([A-Za-z0-9._@-]{3,40})\b/i;
// Keyword part is case-insensitive by hand (the name itself must be
// Capitalized, which is what keeps "I'm fine" / "i am waiting" out).
const NAME_INTRO_RE = /\b(?:[Ii]['’]?m|[Ii]\s+am|[Mm]y\s+name\s+is|[Tt]his\s+is|[Aa]ko\s+si|[Nn]ame\s*:)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})\b/;

export function parseSelfIntro(text: string | null | undefined): SelfIntro | null {
  const t = (text || '').trim();
  if (!t || t.length > 120 || t.includes('?')) return null;
  const correction = CORRECTION_RE.test(t);
  let kind: SelfIntro['kind'] | null = null;
  let value = '';
  let matched = '';
  const u = t.match(USERNAME_INTRO_RE);
  const hf = u ? null : t.match(HANDLE_FIRST_RE);
  if (u && u[1] && !/^(is|ay|ko)$/i.test(u[1]) && !NOT_A_USERNAME.test(u[1])) {
    kind = 'username'; value = u[1].replace(/^\.+/, ''); matched = u[0];
  } else if (hf && hf[1] && !NOT_A_HANDLE.test(hf[1]) && !NOT_A_USERNAME.test(hf[1])) {
    kind = 'username'; value = hf[1]; matched = hf[0];
  } else if (correction) {
    const c = t.match(CORRECTED_VALUE_RE);
    // A correction must carry something identifier-shaped (a digit, dot,
    // underscore or @) — "it's actually fine" is not a username.
    if (c && c[1] && /[0-9._@]/.test(c[1]) && !NOT_A_USERNAME.test(c[1])) { kind = 'username'; value = c[1]; matched = c[0]; }
  }
  if (!kind) {
    const n = t.match(NAME_INTRO_RE);
    if (n && n[1]) { kind = 'name'; value = n[1]; matched = n[0]; }
  }
  if (!kind || !value) return null;
  // Whatever is left after removing the intro itself and polite filler must be
  // (near) empty — otherwise the customer said something more than their name.
  const rest = t.replace(matched, ' ').replace(FILLER_RE, ' ').replace(/\b(it['’]?s|actually|i\s*mean)\b/gi, ' ')
    .replace(/[\s.,!:;—–-]+/g, ' ').trim();
  if (rest.length > 3) return null;
  return { kind, value: value.replace(/[.,!]+$/, ''), correction };
}

export function selfIntroAckReply(intro: SelfIntro, lang: string): string {
  const tl = lang === 'tl';
  if (intro.kind === 'name') {
    return tl
      ? `Salamat, ${intro.value}! 😊 Ano po ang maitutulong ko sa inyo ngayon?`
      : `Thanks, ${intro.value}! 😊 What can I help you with today?`;
  }
  if (intro.correction) {
    return tl
      ? `Noted po — ${intro.value} na po ang username na gagamitin ko. 😊 Ano po ang maitutulong ko sa inyo?`
      : `Got it — I'll use ${intro.value} as your username. 😊 What can I help you with?`;
  }
  return tl
    ? `Salamat po, noted ang username ninyo (${intro.value}). 😊 Ano po ang maitutulong ko sa inyo ngayon?`
    : `Thanks, I've noted your username (${intro.value}). 😊 What can I help you with today?`;
}

// ---------------------------------------------------------------------------
// Stated-username state: what to do when a bare "my username is X" arrives,
// given the username this session already has on record.
//
//   'save'     — none on record (or an explicit typo correction) → store it.
//   'same'     — the same one again (case-insensitive) → just acknowledge.
//   'conflict' — a DIFFERENT one, no correction wording → do NOT overwrite;
//                ask which of the two is the account.
//
// Protects against: a second, different username silently replacing the first
// ("my username is bea_21" … "my username is bea_17" → "Thanks, I've noted
// your username (bea_17)") so the human later verifies the wrong account
// (owner report 2026-09-30).
// False triggers: a customer who genuinely has two accounts and names both —
// the question is still right; they pick one. A customer fixing a typo
// without correction wording ("bea_12" → "bea_21") also gets the question
// instead of a silent overwrite, which costs one extra turn.
// Bypass: correction wording ("sorry typo, it's actually X") is an explicit
// replacement and overwrites directly.
// ---------------------------------------------------------------------------
export type UsernameIntroAction = 'save' | 'same' | 'conflict';

export function sameUsername(a: string | null | undefined, b: string | null | undefined): boolean {
  return !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
}

export function decideUsernameIntro(stored: string | null | undefined, incoming: string, correction: boolean): UsernameIntroAction {
  if (!stored) return 'save';
  if (sameUsername(stored, incoming)) return 'same';
  return correction ? 'save' : 'conflict';
}

export function usernameAlreadyNotedReply(value: string, lang: string): string {
  return lang === 'tl'
    ? `Noted na po ang username ninyo (${value}). 😊 Ano po ang maitutulong ko sa inyo ngayon?`
    : `Got it, I already have your username noted (${value}). 😊 What can I help you with today?`;
}

export function usernameConflictQuestion(stored: string, candidate: string, lang: string): string {
  return lang === 'tl'
    ? `Nabanggit po ninyo kanina ang ${stored}. Alin po ang username ng account ninyo: ${stored} o ${candidate}?`
    : `You mentioned ${stored} earlier. Which username is your account: ${stored} or ${candidate}?`;
}

// The customer's answer to usernameConflictQuestion → the chosen username, or
// null when the answer doesn't pick exactly one (then the caller drops the
// question and handles the turn normally, keeping the original username).
const FIRST_PICK_RE = /\b(first|1st|earlier|old(er)?|original|previous|una|nauna|kanina)\b/i;
const SECOND_PICK_RE = /\b(second|2nd|latest|last|new(er)?|recent|pangalawa|huli|bago)\b/i;
export function resolveUsernameChoice(text: string | null | undefined, stored: string, candidate: string): string | null {
  const t = (text || '').trim();
  if (!t || t.length > 80) return null;
  const tokens = t.match(/[A-Za-z0-9._@-]+/g) ?? [];
  const has = (u: string) => tokens.some((x) => sameUsername(x.replace(/[.]+$/, ''), u));
  const hasS = has(stored);
  const hasC = has(candidate);
  if (hasS !== hasC) return hasS ? stored : candidate;
  if (hasS && hasC) {
    // "bea_17 not bea_21" / "hindi bea_21, bea_17" — the negated one loses.
    const neg = (u: string) => new RegExp(`\\b(not|hindi|di)\\s+(po\\s+)?${u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(t);
    if (neg(stored) !== neg(candidate)) return neg(stored) ? candidate : stored;
    return null;
  }
  const first = FIRST_PICK_RE.test(t);
  const second = SECOND_PICK_RE.test(t);
  if (first !== second) return first ? stored : candidate;
  return null;
}

// ---------------------------------------------------------------------------
// A reply whose whole content is an identity request ("may I kindly request
// your username for verification?").
//
// Protects against: an owner correction or template that exists for an
// ACCOUNT problem ("Bakit hindi ako maka withdraw gamit gcash?" → username
// ask) winning retrieval for a GENERAL how-to question ("paano mag withdraw?")
// and answering it with a verification request (QA 2026-09-28, 15631/15733).
// False triggers: a real how-to answer that merely mentions the word
// "username" in its steps — so the reply must be SHORT and dominated by the
// ask, not just contain the word.
// Bypass: callers only apply this on non-account-specific turns; the account
// branch sends its own asks and never passes through this check.
// ---------------------------------------------------------------------------
const IDENTITY_ASK_RE = /\b(request|hingin|hilingin|provide|share|send|ibigay|pakibigay)\b[^.?!]{0,60}\b(user\s*name|username)\b|\b(user\s*name|username)\b[^.?!]{0,40}\b(for|para sa)\s+(verification|pag-?verify|beripikasyon)/i;
// The customer's own message reports something missing/not arrived/stuck —
// then an identity ask IS the right answer even if the classifier called the
// turn general (regression promo-bonus-not-credited-tl: "nanalo ako sa spin
// wheel pero hindi pa pumasok yung bonus ko" was classified non-account, and
// the username-ask correction was the only correct reply in the hits). Only a
// how-to / information question should have identity asks filtered out.
const PROBLEM_REPORT_RE = /\b(not|never|hasn'?t|haven'?t|didn'?t|isn'?t|wasn'?t|still\s+no|hindi|di|wala|walang)\b[^.?!]{0,30}\b(credit(ed)?|receiv(e|ed)|arriv(e|ed)|reflect(ed)?|came|come|work(ing)?|dumating|pumasok|natanggap|nareflect|nag-?reflect|lumabas|gumana)\b|\b(missing|stuck|pending|delayed|nawala|kulang|not\s+yet)\b/i;
export function reportsAccountProblem(text: string | null | undefined): boolean {
  return PROBLEM_REPORT_RE.test((text || '').trim());
}

export function isIdentityOnlyAsk(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 320) return false;
  if (!IDENTITY_ASK_RE.test(t)) return false;
  // A numbered how-to list is a real answer even if one step says "username".
  return !/(?:^|\n)\s*[1-9][).．、]\s+/.test(t);
}

// ---------------------------------------------------------------------------
// A customer turn that arrives while we're waiting on a pending slot (e.g.
// "we have your username, now just send the receipt screenshot").
//
//   'meta'     — a question ABOUT the pending ask ("do you still need my
//                username?", "what else do you need?") → answer it directly.
//   'question' — a new, different question ("separately, how do I withdraw?")
//                → answer it through the full pipeline; keep the slot open.
//   'reply'    — anything else (an attempt to answer, "ok", a complaint) →
//                handled by the slot's own re-ask / two-strikes logic.
//
// Protects against: the slot gate swallowing every non-image message and
// re-sending the identical "Thanks, got your username!" text, even when the
// customer asked something new (QA 2026-09-28, 15694/15721), then handing off
// on the second question.
// False triggers: an answer phrased as a question ("is this the receipt?")
// reads as 'question' — harmless, because the slot stays open and the next
// image still resolves it.
// ---------------------------------------------------------------------------
const META_ASK_RE = /\b(do|did|does)\s+(you|u)\s+(still\s+)?(need|want|require)\b|\bwhat\s+(else\s+)?(do|did)\s+(you|u)\s+need\b|\bstill\s+need\s+(my|the)\b|\bwhy\s+do\s+(you|u)\s+need\b|\bkailangan\s+(pa\s+)?(ba|pa)\b|\bano\s+pa\s+(ang\s+)?kailangan\b/i;
// The negative lookahead keeps "can't find it" / "don't have it" / "isn't
// there" as statements (answers to the ask), not new questions.
const QUESTION_START_RE = /^(how|what|when|where|why|which|who|can|could|is|are|do|does|did|will|would|should|may|paano|pano|ano|anong|saan|kailan|bakit|magkano|gaano|ilan|pwede|puwede)(?!n?'t|not)\b/i;
const NEW_TOPIC_RE = /\b(separately|also|another\s+(thing|question)|by\s+the\s+way|btw|one\s+more\s+(thing|question)|aside\s+from|besides|isa\s+pa|tsaka|at\s+saka)\b/i;

export type PendingTurnKind = 'meta' | 'question' | 'reply';
export function classifyPendingTurn(text: string | null | undefined): PendingTurnKind {
  const t = (text || '').trim();
  if (!t) return 'reply';
  // "ok also I want to withdraw — what do you need from me?" is a NEW request
  // that happens to use meta wording; the new-topic marker wins.
  if (META_ASK_RE.test(t) && !NEW_TOPIC_RE.test(t)) return 'meta';
  const stripped = t.replace(/^(ok(ay)?|sige|yes|yeah|thanks|salamat|and|so|but)[\s,.!]+/i, '');
  if (t.includes('?') || QUESTION_START_RE.test(stripped) || NEW_TOPIC_RE.test(t)) return 'question';
  return 'reply';
}

// ---------------------------------------------------------------------------
// A question about something the customer THEMSELVES said earlier in this chat
// ("what's my name?", "how much did I say I deposited?", "which username did
// I give you?").
//
// Protects against: the classifier reading these as account-data requests
// (kyc_verification / transaction_inquiry) and asking for verification, or
// retrieval matching them to a how-to template (QA 2026-09-28, 15617/15629).
// False triggers: "what's my name on the account?" is a real registered-detail
// lookup — the recall handler answers ONLY from the transcript and, when the
// customer never stated it, falls back to the normal account flow.
// ---------------------------------------------------------------------------
const RECALL_RE = /\b(what('?s| is| was)\s+my\s+(name|username|user\s*name)\b(?!\s+(on|in|registered|naka))|what\s+did\s+i\s+(just\s+)?(say|tell|type|write|mention)|how\s+much\s+did\s+i\s+(say|tell|mention)|which\s+(method|username|user\s*name|amount)\s+did\s+i\s+(say|use|mention|give|tell)|(which|what)\s+(username|user\s*name|name)\s+do\s+you\s+have\s+(on\s+file\s+)?for\s+me|did\s+i\s+(already\s+)?(say|tell|mention|give)|do\s+you\s+remember\s+(my|what)|ano\s+(ulit\s+)?(ang\s+)?(pangalan|username)\s+ko|ano\s+(ang\s+)?sinabi\s+ko|magkano\s+(ang\s+)?sinabi\s+ko)\b/i;
export function isRecallQuestion(text: string | null | undefined): boolean {
  return RECALL_RE.test((text || '').trim());
}

// ---------------------------------------------------------------------------
// A compound question asking two different things at once ("How do I
// register, and is there a welcome bonus?").
//
// Protects against: a single-topic deterministic route (the promo-list fast
// path, a one-scenario template) answering only ONE half (QA 2026-09-28,
// 15623/15723 — registration was ignored entirely).
// False triggers: "how do I deposit and withdraw?" is compound too — splitting
// it is still correct (each half gets its own retrieval). A single question
// with an incidental "and" ("GCash and Maya minimum?") has only one question
// cue, so it is not split.
// ---------------------------------------------------------------------------
const Q_CUE = /\b(how|what|when|where|why|which|is there|are there|do you|does|can i|can you|paano|pano|ano|saan|kailan|bakit|magkano|gaano|may\s+(ba|po))\b/gi;
export function looksCompoundQuestion(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (t.length < 20) return false;
  if ((t.match(/\?/g) || []).length >= 2) return true;
  const joiner = /(,\s*(and|also|plus)\b|\band\s+(also\s+)?(is|are|do|does|can|how|what|when|where|which)\b|\bat\s+(saka\s+)?(may|paano|ano|saan))/i;
  if (!joiner.test(t)) return false;
  return (t.match(Q_CUE) || []).length >= 2;
}

// ---------------------------------------------------------------------------
// Payment method named in the question that this market does NOT support
// ("minimum withdrawal via BCA?"). Market-agnostic: the supported list comes
// from config/markets.json (payment_methods); the recognizer list below is
// just "names of payment methods that exist in the world", never a statement
// about any one market.
//
// Protects against: answering "PHP 100 via GCash/PayMaya" to a BCA question
// without ever saying BCA isn't offered (QA 2026-09-28, 15635/15735).
// False triggers: a customer comparing ("is GCash faster than BCA?") also
// gets the note — accurate, just slightly redundant.
// Bypass: a market with no payment_methods configured gets no note at all.
// ---------------------------------------------------------------------------
const KNOWN_METHODS: Array<{ name: string; re: RegExp }> = [
  { name: 'BCA', re: /\bbca\b/i },
  { name: 'BNI', re: /\bbni\b/i },
  { name: 'BRI', re: /\bbri\b/i },
  { name: 'Mandiri', re: /\bmandiri\b/i },
  { name: 'OVO', re: /\bovo\b/i },
  { name: 'DANA', re: /\bdana\b/i },
  { name: 'GoPay', re: /\bgo-?pay\b/i },
  { name: 'ShopeePay', re: /\bshopee\s*pay\b/i },
  { name: 'GrabPay', re: /\bgrab\s*pay\b/i },
  { name: 'Coins.ph', re: /\bcoins\.?\s?ph\b/i },
  { name: 'PayPal', re: /\bpay\s*pal\b/i },
  { name: 'credit card', re: /\b(credit|debit)\s*card\b|\bvisa\b|\bmaster\s*card\b/i },
  { name: 'crypto', re: /\b(crypto|usdt|bitcoin|btc|ethereum|eth)\b/i },
  { name: 'BDO', re: /\bbdo\b/i },
  { name: 'BPI', re: /\bbpi\b/i },
  { name: 'UnionBank', re: /\bunion\s*bank\b/i },
  { name: 'bank transfer', re: /\bbank\s*transfer\b|\bbank\s*deposit\b/i },
  { name: 'GCash', re: /\bg-?\s?cash\b/i },
  { name: 'PayMaya', re: /\b(pay\s*)?maya\b/i },
];

export interface PaymentMethodCfg { name: string; aliases?: string[] }

export function unsupportedMethodsNamed(text: string | null | undefined, supported: PaymentMethodCfg[] | null | undefined): string[] {
  const t = text || '';
  if (!t || !supported?.length) return [];
  if (!/\b(deposit|withdraw(al)?|cash\s*(in|out)|top\s*up|pay(ment)?|fee|minimum|maximum|limit|method|via|using|through|gamit|mag-?deposit|mag-?withdraw)\b/i.test(t)) return [];
  const supportedNames = supported.flatMap((m) => [m.name, ...(m.aliases ?? [])].map((s) => s.toLowerCase().replace(/\s+/g, '')));
  const out: string[] = [];
  for (const k of KNOWN_METHODS) {
    if (!k.re.test(t)) continue;
    if (supportedNames.includes(k.name.toLowerCase().replace(/\s+/g, ''))) continue;
    // "bank transfer" alongside a specific bank is the same method — report the bank.
    if (k.name === 'bank transfer' && out.length) continue;
    out.push(k.name);
  }
  return out;
}

export function unsupportedMethodNote(names: string[], supported: PaymentMethodCfg[], lang: string): string {
  if (!names.length || !supported.length) return '';
  const list = supported.map((m) => m.name);
  const ok = list.length > 1 ? `${list.slice(0, -1).join(', ')} ${lang === 'tl' ? 'at' : 'and'} ${list[list.length - 1]}` : list[0]!;
  const bad = names.join(lang === 'tl' ? ' at ' : ' and ');
  return lang === 'tl'
    ? `Paalala lang po: hindi available ang ${bad} sa aming site — ang supported payment methods po namin ay ${ok}.`
    : `Just to note: ${bad} isn't available on our site — the payment methods we support are ${ok}.`;
}

// The message asks only whether a payment method works ("can i deposit using
// BDO?", "paano mag deposit gamit ang BDO?", "BPI withdrawal pwede?") — no
// amount, limit, fee or timing sub-question that still needs a real answer.
const METHOD_DETAIL_RE = /\b(min(imum)?|max(imum)?|limit|fee|charge|how\s+long|how\s+much|magkano|gaano|katagal|minutes?|hours?|pending|not\s+(yet\s+)?(received|credited)|pumasok|\d+)\b/i;
export function methodOnlyQuestion(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return !!t && t.length <= 90 && !METHOD_DETAIL_RE.test(t);
}

export function unsupportedMethodReply(names: string[], supported: PaymentMethodCfg[], lang: string, act: 'deposit' | 'withdraw'): string {
  const list = supported.map((m) => m.name);
  const ok = list.length > 1 ? `${list.slice(0, -1).join(', ')} ${lang === 'tl' ? 'o' : 'or'} ${list[list.length - 1]}` : list[0] ?? '';
  const bad = names.join(lang === 'tl' ? ' at ' : ' and ');
  if (lang === 'tl') {
    const verb = act === 'withdraw' ? 'mag-withdraw' : 'mag-deposit';
    // Lead with what DOES work (owner request 2026-10-03), then the gap.
    return `Puwede po kayong ${verb} nang mabilis at madali gamit ang ${ok} 😊 Sa ngayon po, hindi pa available ang ${bad} sa aming site. Gusto n'yo po bang ibigay ko ang step-by-step guide?`;
  }
  return `You can ${act} quickly and easily using ${ok} 😊 ${bad} isn't available on our site yet. Would you like the step-by-step guide?`;
}

// Deterministic fallback for looksCompoundQuestion: split at the joiner that
// starts the second question ("…register, and is there a welcome bonus?" →
// ["How do I register?", "Is there a welcome bonus?"]). Returns [] when no
// clean split point exists, so the caller simply keeps the single-question path.
const SPLIT_RE = /\s*(?:,\s*|\s)(?:and|also|plus|at\s+saka|at)\s+(?=(?:also\s+)?(?:is|are|do|does|can|how|what|when|where|which|may|paano|ano|saan|magkano)\b)/i;
export function splitCompoundQuestion(text: string | null | undefined): string[] {
  const t = (text || '').trim();
  if (!looksCompoundQuestion(t)) return [];
  const byMark = t.split(/\?\s+/).map((p) => p.trim()).filter(Boolean);
  const parts = byMark.length >= 2 ? byMark : t.split(SPLIT_RE).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return [];
  return parts.slice(0, 3).map((p) => {
    const q = p.replace(/^(also\s+)/i, '').replace(/[?.!\s]+$/, '');
    return `${q.charAt(0).toUpperCase()}${q.slice(1)}?`;
  });
}

// A question (as opposed to a statement/correction): a question mark or a
// leading question word. Same negation guard as classifyPendingTurn.
export function looksLikeQuestion(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t) return false;
  const stripped = t.replace(/^(ok(ay)?|so|and|but|wait|by\s+the\s+way|btw)[\s,.!]+/i, '');
  return t.includes('?') || QUESTION_START_RE.test(stripped);
}

// ---------------------------------------------------------------------------
// Promotion scope: when the customer's (context-resolved) question names ONE
// promotion family, a chunk whose heading names a DIFFERENT family is not
// grounding for it.
//
// Protects against: "Does my friend need to deposit first?" (about the
// Referral bonus) being answered "No, your friend doesn't need to deposit —
// claim within 48 hours" from MEGA SHARE DAY's "CLAIM BONUS - FOR FRIEND"
// chunk, which ranked close because it also talks about friends and claiming
// (live 2026-09-28, docs/chat_issue.md re-validation). Codary's own referral
// chunk says the friend must register, deposit and bet.
// False triggers: a question comparing two promos names both → both kept.
// Chunks naming no family (promo list, general deposit pages) are always kept.
// Bypass: if the filter would leave no hits at all, the caller keeps them all.
// ---------------------------------------------------------------------------
const PROMO_FAMILIES: Array<{ id: string; ask: RegExp; head: RegExp }> = [
  { id: 'referral', ask: /\b(refer(ral)?s?|refer\s*(&|and)\s*earn|invit(e|es|ing)\s+(a\s+|my\s+)?friends?)\b/i, head: /\breferr(al|ing)\b|\brefer\s*(&|and)\s*earn\b|\brefer\s+friend|\binvite\b/i },
  { id: 'mega_share', ask: /\bmega\s*share\b/i, head: /\bmega\s*share\b/i },
  { id: 'free_ball', ask: /\b(free\s*balls?|refer\s*ball)\b/i, head: /\bfree\s*balls?\b|\brefer\s*ball\b/i },
  { id: 'daily_free', ask: /\bdaily\s*free\b/i, head: /\bdaily\s*free\b/i },
  { id: 'cashback', ask: /\bcash\s*back\b/i, head: /\bcash\s*back\b/i },
  { id: 'free_spin', ask: /\bfree\s*spins?\b/i, head: /\bfree\s*spins?\b/i },
  { id: 'secret_code', ask: /\bsecret\s*code\b/i, head: /\bsecret\s*code\b/i },
  { id: 'first_deposit', ask: /\b(first\s*deposit|welcome\s*bonus|50\s*%)/i, head: /\bfirst\s*deposit\b/i },
  { id: 'spin_wheel', ask: /\bspin\s*wheel\b/i, head: /\bspin\s*wheel\b/i },
];
export function promoFamiliesAsked(...texts: Array<string | null | undefined>): Set<string> {
  const t = texts.filter(Boolean).join('\n');
  return new Set(PROMO_FAMILIES.filter((f) => f.ask.test(t)).map((f) => f.id));
}
export function headingOutOfPromoScope(heading: string | null | undefined, asked: Set<string>): boolean {
  if (!asked.size) return false;
  const h = heading || '';
  const fams = PROMO_FAMILIES.filter((f) => f.head.test(h)).map((f) => f.id);
  return fams.length > 0 && !fams.some((f) => asked.has(f));
}

// A reply that is itself a question to the customer ("which method, GCash or
// PayMaya?") — the "Is there anything else…?" card must not follow it, and a
// how-to screenshot must not ride along with it. A trailing courtesy closer
// after the question ("…what issue you're experiencing? I'll be happy to
// help.") still counts as asking — the complaint probe ends that way.
const COURTESY_CLOSER_RE = /\s*(I['’]ll be (happy|glad) to (help|assist)( you)?|Thank you( po)?|Salamat( po)?)[.!]*$/i;
// Thai (THB, 2026-11-11) asks without "?": a question ends with the particle
// คะ (a statement ends with ค่ะ — another tone mark) or ไหม / มั้ย / หรือเปล่า /
// หรือไม่ (+ คะ / ครับ). "…นะคะ" softens a statement ("กรุณารอสักครู่นะคะ" =
// please wait a moment) and is not a question. False trigger: a writer who
// types คะ for ค่ะ — the "anything else?" card is then left off that reply.
const THAI_QUESTION_END_RE = /(?:(?<!นะ)คะ|(?:ไหม|มั้ย|หรือเปล่า|หรือไม่|เหรอ)(?:คะ|ครับ|คับ)?)[\s.!…]*$/u;
export function replyAsksQuestion(text: string | null | undefined): boolean {
  const trim = (s: string) => s.replace(/[\s\p{Extended_Pictographic}‍️]+$/u, '');
  const t = trim(text || '');
  const asks = (x: string) => x.endsWith('?') || THAI_QUESTION_END_RE.test(x);
  return asks(t) || asks(trim(t.replace(COURTESY_CLOSER_RE, '')));
}

// ---------------------------------------------------------------------------
// The customer is venting or accusing ("this is a scam", "worst app ever",
// "ang pangit ng serbisyo nyo", "bakit ang bagal ninyo") rather than asking or
// answering something. 'scam' when the vent is a scam/fraud accusation.
//
// Protects against: a slot re-ask ("Whenever you're ready, please send the
// screenshot") or "Sorry, I didn't receive a screenshot" sent in reply to an
// accusation, and "scam" matching a fixed KB article (RTP / "Tiyak 😊 licensed")
// that drops the open withdrawal/deposit (docs/issue_29_09_2026.md ISSUE-12/14/16).
// False triggers: "is this a scam?" is a question, and the callers only use
// this while an account ask is still open, where apologizing and restating
// the next step is right for both. A message that also carries a username is
// excluded by the caller.
// ---------------------------------------------------------------------------
// "fake"/"peke"/"hindi totoo" too: "your bonus is fake" got a made-up "limited to
// the first 100 customers" story from generation (QA 2026-09-30).
const SCAM_ACCUSE_RE = /\b(scam|scammer|scammers|scamer|fraud|fake|peke|manloloko|mandaraya|budol|nanloloko|niloloko|magnanakaw|rip[\s-]?off)\b|\bhindi\s+totoo\b|\bnot\s+real\b/i;
const VENT_RE = /\b(worst|terrible|horrible|useless|pathetic|disappointed|disappointing|frustrat\w*|annoy\w*|ridiculous|so\s+slow|too\s+slow|very\s+slow|bad\s+service|poor\s+service|pangit|walang\s+kwenta|walang\s+kuwenta|nakakainis|nakakabwisit|bwisit|ang\s+bagal|bagal\s+ninyo|bagal\s+nyo|ang\s+tagal\s+(naman|na)|sobrang\s+tagal|third\s+time|already\s+told\s+you|ilang\s+beses)\b|!{2,}/i;
export function ventKind(text: string | null | undefined): 'scam' | 'vent' | null {
  const t = (text || '').trim();
  if (!t) return null;
  if (SCAM_ACCUSE_RE.test(t)) return 'scam';
  return VENT_RE.test(t) ? 'vent' : null;
}

// The member switches money kind while our ask for the other one is open
// (owner 2026-10-29, #82222 PROPH: a withdrawal username ask was open, the
// member wrote "I made a deposit but it has not been credited to my account",
// got "no status update for your withdrawal yet", and the username was then
// looked up as a withdrawal). Names the other kind and not the open one.
// False trigger: "I deposited, then tried to withdraw" names both → not a
// switch. Bypass: none needed — the new issue's own flow asks what it needs.
const SWITCH_DEP = /\b(dep\w{0,3}s\w{0,3}t\w*|depo|deposito|nag-?depo\w*|cash\s*-?\s*in\w*|top\s*-?\s*up\w*)\b/i;
const SWITCH_WD = /\b(withdr\w*|wi?thr?aw\w*|widraw\w*|wd|w\/d|cash\s*-?\s*out\w*|payout\w*)\b/i;
// "Hindi yong deposito ..Yung withdrwal" — both named, one rejected (ReqAI
// TKT-0507 / #86446: the deposit receipt was asked for again).
const NEG_BEFORE = String.raw`\b(?:hindi|hinde|hnd|di|not|no|nope)\s+(?:(?:po|naman|yong|yung|ung|un|ang|ito|yan|iyan|that|the|a|my|sa|ng)\s+){0,3}`;
const negatedKind = (t: string, kind: RegExp): boolean => new RegExp(NEG_BEFORE + kind.source, 'i').test(t);
export function switchesMoneyKind(text: string | null | undefined, openIntent: string | null | undefined): 'deposit' | 'withdraw' | null {
  const t = text || '';
  const dep = SWITCH_DEP.test(t), wd = SWITCH_WD.test(t);
  if (openIntent === 'withdrawal_delayed' || openIntent === 'withdrawal_rejected') return dep && (!wd || (negatedKind(t, SWITCH_WD) && !negatedKind(t, SWITCH_DEP))) ? 'deposit' : null;
  if (openIntent === 'deposit_not_credited') return wd && (!dep || (negatedKind(t, SWITCH_DEP) && !negatedKind(t, SWITCH_WD))) ? 'withdraw' : null;
  return null;
}

// A status question about the request we are still collecting details for
// ("what is the ticket number?", "is my deposit already processed?", "any
// update?"). Nothing has been opened yet, so the honest answer is fixed:
// there is no ticket or status until a teammate has what they need.
// Protects against: the slot re-ask answering it (ISSUE-16 #16/#17), and the
// model inventing "already processed, you have a ticket number" (ISSUE-11).
const PENDING_STATUS_RE = /\b(ticket|reference|ref)\s*(no\.?|number|#)|\b(already|been)\s+(processed|credited|approved|done|checked)\b|\b(is|was|has)\s+(it|my\s+\w+)\s+(already\s+)?(processed|credited|approved|done)\b|\b(any|an)\s+update\b|\bstatus\s+of\s+my\b|\bwhat('?s| is)\s+the\s+status\b|\bnaproseso\s+na\b|\bna-?process\s+na\b|\bpumasok\s+na\s+ba\b|\bmay\s+update\s+na\b/i;
// "Pending" / "pending pa po" right after a deposit or withdrawal turn is the
// member's own transaction stuck (ReqAI TKT-0604 / #80374: after the GCash
// deposit guide, "Pending" got "which deposit method?") → username + check.
// The caller requires the money kind in the member's recent turns.
// Falsely triggers on: nothing seen in 60 days of prod. Not here: "what does
// pending mean", a pending bonus / promo / KYC (their own flows).
export function reportsPendingOnly(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return t.split(/\s+/).length <= 10 && /\bpending\b/i.test(t)
    && !/\b(?:how|paano|pano|what|ano|meaning|mean|ibig|bonus|promo|kyc|verification|verify)\b/i.test(t);
}
// "Ano na." / "asan na po" alone while our username ask is open (ReqAI
// TKT-1111 / #157218: got the missing-amount / last-game questions).
const BARE_WHAT_NOW_RE = /^\s*(?:ano|anu|ano\s+ba|asan|nasaan|nsan|saan|san)\s+na(?:\s+(?:po|ba|naman|nga|kaya))*\s*[.?!]*\s*$/i;
export function asksPendingStatus(text: string | null | undefined): boolean {
  if (BARE_WHAT_NOW_RE.test(text || '')) return true;
  return PENDING_STATUS_RE.test((text || '').trim()) && !restatesMoneyConcern(text);
}
// The member restates the deposit / withdrawal complaint itself ("I made a
// deposit but it has not been credited to my account.") while our username ask
// is open — not a status question (ReqAI TKT-0572 / #99816: "been credited"
// read as one, and got "no status update or ticket number yet").
// Guard context: protects against answering a complaint with a status line.
// Falsely triggers on "has it not been credited yet?" — the username
// reiteration is still the right next step. Not here: any ticket / update /
// status word (a real status question).
const MONEY_CONCERN_RE = /\b(?:deposit\w*|depo|dp|cash\s*-?\s*in|withdraw\w*|wd|widro\w*|winthdraw\w*)\b/i;
const NOT_ARRIVED_RE = /\b(?:not|n'?t|never|hindi|di|wala)\b[^.?!]{0,30}\b(?:credit\w*|receiv\w*|arriv\w*|reflect\w*|pumasok|pumapasok|dumating|dumadating|nag-?reflect)\b/i;
const STATUS_WORD_RE = /\b(ticket|reference|ref\s*(?:no|#)|update|status)\b/i;
export function restatesMoneyConcern(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return !!t && t.length <= 200 && MONEY_CONCERN_RE.test(t) && NOT_ARRIVED_RE.test(t) && !STATUS_WORD_RE.test(t);
}

// "wla nman lang bunos" — the member got no bonus (ReqAI TKT-0621 / #81740:
// on prod read as intent "other" → generic handoff; the generated reply once
// treated it as a promo name). → bonus_not_credited (empathy + username).
// Not here: a question about which bonuses exist ("wala bang bonus?").
export function saysNoBonus(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 120 || /\?|\b(?:ba|bang)\b/i.test(t)) return false;
  return /\b(?:wala|wla|walang|wlang|no|never|hindi|di)\s+(?:(?:naman|nman|nmn|man|lang|lng|pa|parin|pa\s+rin|po|akong|ako|ko|got|received|nakuha|natanggap|any)\s+){0,4}(?:bonus|bunos|bonos|bonuses)\b/i.test(t);
}

// "Walang pagbabago sa laro nyo" — the games never change / never improve: a
// feedback complaint, not a broken game (ReqAI TKT-0603 / #80169: read as a
// change-number request, then on prod as game_access_issue → screenshot ask).
// → the complaint flow (empathy + probing). Not here: a game that won't
// load / open (reportsCantPlay), anything about money, a number or a password.
const GAME_UNCHANGED_RE = /\b(?:wala(?:ng)?|walang)\s+(?:pa\s+(?:rin\s+|ring\s+)?|po\s+)?(?:pagbabago|nagbago|bago)\s+(?:sa\s+|ang\s+|yung\s+|ung\s+)?(?:mga\s+)?(?:laro|games?|slots?)\b|\b(?:hindi|di)\s+(?:po\s+)?(?:nagbabago|nagbago)\s+(?:ang\s+|yung\s+|ung\s+)?(?:mga\s+)?(?:laro|games?|slots?)\b|\bno\s+(?:changes?|improvements?)\s+(?:in|on|to|with)\s+(?:your|the|ur|this)\s+(?:games?|slots?)\b|\bnothing\s+(?:has\s+|ever\s+)?changed?\s+(?:in|on|with)\s+(?:your|the|ur)\s+(?:games?|slots?)\b/i;
export function gameUnchangedComplaint(text: string | null | undefined): boolean {
  const t = text || '';
  return GAME_UNCHANGED_RE.test(t) && !CANT_PLAY_OTHER_RE.test(t) && !/\b(number|numero|phone|gcash|maya)\b/i.test(t);
}
// "Hindi ako maka pag laro", "di makalaro", "i cant play it … always loading"
// — the member can't play: the game-issue flow (a screenshot of the issue).
// Owner 2026-10-28, #85041: "mam pwd po ba kasi hindi ako maka pag laro" — "pwd"
// = pwede, but the model read "password" and sent the reset steps.
// Guard context: protects the screenshot step from an intent-model guess. Not
// here: "para makalaro na ako" (no negation — a wish after a deposit
// complaint), and anything naming money or login (deposit, balance, pera,
// bonus, withdraw, password, log in) — those are their own flows.
const CANT_PLAY_RE = /\b(?:hindi|hinde|di|d|ayaw|indi)\s+(?:po\s+|nmn\s+|naman\s+)?(?:ako\s+|ko\s+)?(?:po\s+|nmn\s+|naman\s+)?(?:maka|makapag|mka|mkapag|mkpg|makpag|makapg)\s*-?\s*(?:pag\s*)?(?:laro|lalaro)\b|\b(?:can'?t|cannot|cant|unable\s+to|can\s+not|could\s*n'?t)\s+play\b|\b(?:laro|game|games|slot)\s+(?:ay\s+)?(?:ayaw|hindi|di)\s+(?:gumana|gumagana|mag-?\s*load|bumukas|mabuksan)\b|\b(?:ayaw|hindi|di)\s+(?:po\s+)?(?:gumana|gumagana|mag-?\s*load|bumukas|mabuksan)\s+(?:ang\s+|yung\s+|ung\s+)?(?:laro|game|games|slot)\b/i;
const CANT_PLAY_OTHER_RE = /\b(deposit\w*|depo|cash\s*-?\s*in|balance|bal|pera|piso|pesos?|php|bonus|withdraw\w*|wd|widro|password|pass|log\s*-?\s*in|login|otp|account\s+(locked|blocked|banned))\b|\d{2,}/i;
export function reportsCantPlay(text: string | null | undefined): boolean {
  const t = text || '';
  return CANT_PLAY_RE.test(t) && !CANT_PLAY_OTHER_RE.test(t);
}
// "the app keeps crashing", "app force closes when I open slots", "nagcra-crash
// yung app". An app fault has standard self-help steps, so the customer gets
// them before (not instead of) the screenshot ask (ISSUE-14).
// False triggers: "the game crashed" (no app word) keeps the plain screenshot
// ask, since that one is often a provider-side issue a human must see.
const APP_CRASH_RE = /\b(app|apk|application)\b[^.?!]{0,40}\b(crash\w*|force\s*clos\w*|clos(es|ing)\s+(by\s+)?itself|keeps?\s+closing|freez\w*|hang(s|ing)?|not\s+opening|won'?t\s+open|nagcra-?crash|nagsasara|nag-?hang|ayaw\s+bumukas)\b|\b(crash\w*|force\s*clos\w*|nagcra-?crash|nagsasara)\b[^.?!]{0,30}\b(app|apk|application)\b/i;
export function reportsAppCrash(text: string | null | undefined): boolean {
  return APP_CRASH_RE.test((text || '').trim());
}

// The message names its OWN subject that is not a promotion sub-aspect
// ("benefit of app download", "can I play without the app?", "how do I log
// in?"). The rewrite must not staple the previous promotion onto it.
// Protects against: "benefit of app download" rewritten to "…for the Free
// Balls promotion" and answered with the Free Ball text (ISSUE-13, 3/3 runs).
// False triggers: "how do I claim Free Ball in the app?" names the promo
// itself, so the caller only strips a promo the RAW message never named.
const OWN_SUBJECT_RE = /\b(app|apps|apk|application|download(ing)?|install(ing)?|website|browser|log\s*in|login|sign\s*up|register|registration|password|otp)\b/i;
export function namesNonPromoSubject(text: string | null | undefined): boolean {
  return OWN_SUBJECT_RE.test((text || '').trim());
}

// "i can't find the wd function", "where is the deposit button?", "hindi ko
// makita yung withdraw". The customer can't locate the feature, which is the
// same need as "How can I withdraw?" / "How can I deposit?" — so the caller
// asks the canonical question instead, and they get the step-by-step guide
// with screenshots rather than a username ask or an unrelated chunk (owner
// request 2026-09-29).
// Protects against: intent calling it account-specific ("may I ask for your
// username?") and retrieval landing on "other bank not available".
// False triggers avoided: "I can't find my deposit" / "my withdrawal is
// missing" is missing MONEY, a deposit/withdrawal issue — so a UI word
// (function, button, option, …) or "where is the …" is required, and "my"
// before the verb blocks it. Bypass: none needed — a message the rule misses
// just takes the normal pipeline path it took before.
const FEATURE_RE = /\b(functions?|features?|buttons?|options?|menus?|tabs?|icons?|pages?|sections?|links?)\b/i;
const WD_WORD = String.raw`(?:wd|withdraw(?:al|als|ing)?|with\s*draw|cash\s*out|cashout)`;
const DEPO_WORD = String.raw`(?:depo|deposit(?:s|ing)?|dep|top\s*up|topup|cash\s*in|cashin)`;
// A transaction's state or amount ("the deposit I made", "500 not received").
const MONEY_STATE_RE = /\b(i\s+(made|sent|did|requested|submitted)|pending|received|credited|reflect\w*|pumasok|nag-?reflect|amount)\b|\d{2,}/i;
// Where the money should have landed — keeps a bare "can't see the withdrawal" on the issue flow.
const BARE_MONEY_RE = /\b(g-?cash|maya|paymaya|wallet|e-?wallet|account|balance|bank|history|records?|transactions?|yet|still|arrived?|came|dumating|natanggap|wala\s+pa)\b/i;
const CANT_FIND_RE = /\b(can'?t|cannot|can\s+not|could\s*n'?t|could\s+not|unable\s+to|don'?t|do\s+not|did\s*n'?t)\s+(find|see|locate)\b|\bwhere\s+(is|are|'s|can\s+i\s+(find|see))\b|\bwhere'?s\b|\b(hindi|di)\s+(ko\s+)?(makita|mahanap)\b|\bnasaan\b|\bsaan\s+(ang|yung|makikita)\b/i;
export function cantFindMoneyFeature(text: string | null | undefined): 'withdraw' | 'deposit' | null {
  const t = (text || '').trim();
  if (!t || t.length > 160 || !CANT_FIND_RE.test(t)) return null;
  const wd = new RegExp(String.raw`\b${WD_WORD}\b`, 'i').test(t);
  const depo = new RegExp(String.raw`\b${DEPO_WORD}\b`, 'i').test(t);
  if (wd === depo) return null; // neither, or both (ambiguous) → normal path
  const word = wd ? WD_WORD : DEPO_WORD;
  // "my deposit" / "my withdrawal" = the customer's own transaction, not the feature.
  if (new RegExp(String.raw`\b(my|ko|ang\s+aking)\s+${word}\b`, 'i').test(t)) return null;
  if (MONEY_STATE_RE.test(t)) return null;
  const whereIs = /\bwhere\b|\bnasaan\b|\bsaan\b/i.test(t);
  // "i didnt find any wd" / "can't see the withdrawal": the feature named right
  // after the verb, with no UI word, is still the how-to (owner 2026-09-29) —
  // unless the customer names where the MONEY should be ("in my gcash", "in
  // the history", "yet"), which keeps the transaction-issue flow.
  const bareFeature = new RegExp(String.raw`\b(find|see|locate|makita|mahanap)\s+(?:any|the|a|an|yung|ang)?\s*${word}\b`, 'i').test(t)
    && !BARE_MONEY_RE.test(t);
  if (!FEATURE_RE.test(t) && !whereIs && !bareFeature) return null;
  return wd ? 'withdraw' : 'deposit';
}
// "where is my money ???????" / "nasaan na pera ko" / "my money is gone" with
// no deposit or withdrawal named (owner 2026-10-28, staging #2686: labelled
// balance_discrepancy, so the bot asked the username and handed off without
// knowing what to check). Ask which one first (MONEY_KIND_ASK); the answer is
// read by moneyKindAnswer and goes on as that flow's question.
// Guard context: protects against a handoff with no transaction type. False
// trigger: money lost while playing ("nawala pera ko habang naglalaro") — that
// has its own game ask (reportsBalanceGoneWhilePlaying) and is excluded here.
// Bypass: naming the deposit / withdrawal / game / bonus in the message.
const WHERE_MONEY_RE = /\b(where\s*(is|'s|s)?\s+(my|the)\s+(money|funds?|pera|cash)|(nasaan|nasan|asan|saan|san)\s+(na\s+)?(po\s+)?(ang\s+|yung\s+|ung\s+)?(pera|money|funds?)(\s+ko)?|(my\s+)?(money|funds?)\s+(is\s+|are\s+)?(gone|missing|lost|disappeared)|(nawala|wala\s+na)\s+(po\s+)?(ang\s+|yung\s+|ung\s+)?(pera|money)(\s+ko)?|(ibalik|ibigay)\s+(nyo|niyo|mo)?\s*(na\s+)?(ang\s+|yung\s+)?pera\s+ko)\b/i;
const MONEY_NAMED_RE = new RegExp(String.raw`\b(${WD_WORD}|${DEPO_WORD}|withraw\w*|withdrw\w*|wthdraw\w*|deposito|depost\w*|gcash|g-cash|maya|paymaya|transaction|resibo|receipt|game|\w*laro|nag\s*-?\s*(la)?laro|slot|bonus|promo\w*|cashback|rebate|referral|playing|play|bet|taya|panalo|nanalo|talo|natalo|puhunan|spin)\b`, 'i');
// "bakit wala yung sinend ko 100" (owner 2026-10-29, #86649 BIGPH: answered
// with OTP "which code?" instructions): an amount the member sent that hasn't
// shown up, with no deposit / withdrawal / app named → the same "deposit or
// withdrawal?" question as "where is my money" (its answer paths included).
// Needs a first-person "sent", an amount, and a "not there". False trigger: a
// member quoting a code number as "sinend ko 1234" — the question still fits.
const SENT_AMOUNT_RE = /\b(sinend\s+ko|sinent\s+ko|nag-?\s*send\s+(ako|po\s+ako)|i\s+(sent|send|transferred|cashed\s*in)|pinadala\s+ko|nagpadala\s+(ako|po\s+ako)|nag-?\s*transfer\s+(ako|po\s+ako))\b.{0,25}?(?:₱|php\s*|p\s?)?\d[\d,]{1,6}(?:\.\d{1,2})?(?:\s*(?:pesos?|php|k))?\b|(?:₱|php\s*)?\b\d[\d,]{1,6}(?:\.\d{1,2})?(?:\s*(?:pesos?|php|k))?\b.{0,15}\b(na\s+)?(sinend|sinent|pinadala)\s+ko\b/i;
const SENT_MISSING_RE = /\b(wala|bakit\s+wala|hindi\s+(nga\s+)?(pa\s+)?(po\s+)?(pumasok|dumating|nag-?\s*reflect|lumabas|na-?\s*receive)|di\s+(nga\s+)?(pa\s+)?(po\s+)?(pumasok|dumating|nag-?\s*reflect)|not\s+(yet\s+)?(received|credited|reflect\w*|showing)|didn'?t\s+(arrive|reflect|show)|where|nasaan|nasan|asan|ibalik|refund)\b/i;
export function sentAmountMissing(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return !!t && t.length <= 160 && SENT_AMOUNT_RE.test(t) && SENT_MISSING_RE.test(t) && !MONEY_NAMED_RE.test(t);
}
// "bakit hindi pumasok ang pera sa account ko" — the money didn't arrive, kind
// not named → deposit or withdrawal? (reopened ReqAI TKT-0507 / re-test #92445:
// the requester asked for the kind question whenever it isn't said).
const MONEY_NOT_IN_RE = /\b(?:hindi|hinde|hnd|di|dipa|wala|wla|not|never|didn'?t|did\s+not|hasn'?t)\s+(?:pa\s+|po\s+|rin\s+|din\s+|yet\s+){0,3}(?:pumasok|pumapasok|pomasok|dumating|dumarating|nag-?reflect|lumabas|na-?credit|naka-?receive|natanggap|arrive[ds]?|come|came|enter(?:ed)?|reflect(?:ed)?|credited|received)\b[^.?!]{0,30}\b(?:pera|money|funds?|cash|amount)\b|\b(?:pera|money|funds?)\s+(?:ko\s+|po\s+|my\s+)?(?:hindi|di|wala|has\s+not|hasn'?t|did\s+not|didn'?t|not)\s+(?:pa\s+|po\s+|yet\s+){0,2}(?:pumasok|dumating|lumabas|arrived?|come|came|enter(?:ed)?|reflect(?:ed)?|credited|received)\b/i;
// "San na 1k ko?" (an amount instead of "pera", ReqAI TKT-0839 / #106556) and
// "mababalik nio b pera ko o nd" (TKT-0842 / #107356) — money not named as a
// deposit or a withdrawal → which one first.
const WHERE_AMOUNT_RE = /\b(?:nasaan|nasan|asan|saan|san|where)\s+(?:na\s+|napo\s+|po\s+|is\s+)*(?:ang\s+|yung\s+|ung\s+|my\s+)?(?:₱\s*)?\d+(?:[.,]\d+)?\s*k?(?:\s+(?:ko|po|ko\s+po|pesos?))*\s*[?!.]*\s*$/i;
const MONEY_BACK_RE = /\b(?:mababalik|maibabalik|maibalik|ibabalik|ibalik|mabalik|ibigay|maibibigay|return)\w*\b[^.?!]{0,25}\b(?:pera|money|funds?)\b|\b(?:pera|money)\s+(?:ko\s+)?(?:back|ibalik|ibabalik)\b/i;
export function asksWhereMoneyNoKind(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return !!t && t.length <= 160 && !MONEY_NAMED_RE.test(t)
    && (WHERE_MONEY_RE.test(t) || WHERE_AMOUNT_RE.test(t) || MONEY_BACK_RE.test(t) || (MONEY_NOT_IN_RE.test(t) && !/\bg\s*-?\s*cash\b|\bcash\s*[.\-]?\s*(?:in|out)\w*|\b(?:sent|send|sinend|nisend|pinadala)\b/i.test(t)));
}
/** "Tagal po mag process", "ang tagal naman", "bagal pumasok" — a slow
 *  transaction with no deposit / withdrawal named (ReqAI TKT-1028 / #148075:
 *  the AI assumed a deposit and gave deposit wait times). Short messages only.
 *  Guard context: protects against guessing the transaction type. False
 *  trigger: slow replies, loading or a game ("ang tagal nyo sumagot", "tagal
 *  mag load") — excluded; the caller also skips it when an earlier message
 *  this session already named the kind. */
export function slowNoKind(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.split(/\s+/).length > 8) return false;
  if (!/\b(?:(?:an|ang)?tagal|matagal|natagalan|bagal|ambagal|mabagal|delay\w*|na-?delay)\b/i.test(t)) return false;
  if (MONEY_NAMED_RE.test(t)) return false;
  // 60-day replay: slow replies ("tagal nyo balik", "tagal ng usap"), a game
  // ("tagal mag scatter"), a prize / refund, or a how-to question are not this.
  if (/\b(?:sagot|sumagot|reply|replies|respond\w*|response|chat|usap|balik|bumalik|agent|cs|load\w*|open|buksan|game|laro|spin|scatter|panalo|win|prize|reward|refund\w*|app|site|link|otp|code|verification|register\w*|login|log\s*in|paano|pano|panu|hanap\w*)\b/i.test(t)) return false;
  return true;
}
// Requester wording (ReqAI TKT-0839 / TKT-0842), after an acknowledgement.
export const MONEY_KIND_ASK: Record<string, string> = {
  en: "I'm sorry for the trouble, and I understand your concern. 🙏 May I confirm if you're referring to a deposit (Cash-in) or a withdrawal (Cash-out) that you haven't received?",
  tl: 'Paumanhin po sa abala, at naiintindihan ko po ang inyong concern. 🙏 Maaari ko po bang makumpirma kung ang tinutukoy ninyo ay deposit (Cash-in) o withdrawal (Cash-out) na hindi pa ninyo natatanggap?',
};
/** The pre-TKT-0839 wording (still in open chats). */
export const MONEY_KIND_ASK_OLD: Record<string, string> = {
  en: "I'm sorry for the trouble. To check this for you, is your concern about a deposit or a withdrawal? 😊",
  tl: 'Pasensya na po sa abala. Para ma-check po namin ito, ang concern po ba ninyo ay tungkol sa deposit o withdrawal? 😊',
};
export const MONEY_KIND_REASK: Record<string, string> = {
  en: 'Just to make sure we check the right transaction: is it a deposit (cash in) or a withdrawal (cash out)?',
  tl: 'Para po sigurado kaming tama ang iche-check: deposit (cash in) po ba o withdrawal (cash out)?',
};
/** The answer to MONEY_KIND_ASK — "deposit", "cash in po", "withdrawal", "wd" → that flow; else null. */
export function moneyKindAnswer(text: string | null | undefined): 'deposit' | 'withdraw' | null {
  const t = (text || '').trim();
  const wd = new RegExp(String.raw`\b${WD_WORD}\b|\bnag-?\s*withdraw|\bpayout\b|\bwithdrw\w*`, 'i').test(t);
  const depo = new RegExp(String.raw`\b${DEPO_WORD}\b|\bnag-?\s*deposit|\bdepost\w*|\bdeposite?\b`, 'i').test(t);
  return wd === depo ? null : wd ? 'withdraw' : 'deposit';
}
export const MONEY_KIND_QUESTION = {
  deposit: 'I made a deposit but it has not been credited to my account.',
  withdraw: 'I made a withdrawal but it has not been received yet.',
} as const;

// The "Redeem Free Code" page — the RECEIVER side of the Free Code promotion:
// an "Enter Free Code" field + Redeem, often "PSST… GOT A SECRET CODE?", or a
// typed code refused with "Please enter a valid code" (owner 2026-10-28,
// #85086: answered "I don't see a receipt or a question with it" right after we
// had asked for exactly this screenshot; 20 member screenshots in 30 days got
// that reply). Read from the vision description.
// Guard context: protects against the generic image reply / redeem steps for a
// member who has no code. False trigger: the Promotion LIST page names "Redeem
// Free Code" as one item — excluded (it lists several promos); the sharer side
// ("Share Free Code", a code + "Redeemed 0/5") is not this page.
const FREE_CODE_PAGE_RE = /\b(redeem\s+free\s+code|ilagay\s+ang\s+libreng\s+code)\b/i;
// The Promotion LIST page names several promotions; the receiver page names none.
const OTHER_PROMOS_RE = /\b(cash\s*back|refer\s*(&|and)\s*earn|free\s+balls?|share\s*(&|and)\s*earn|daily\s+free|free\s+spins?|vip|lucky\s+drop|spin\s+wheel|share\s+free\s+code)\b/gi;
export function isFreeCodeReceiverScreen(vision: string | null | undefined): boolean {
  const v = vision || '';
  if (!FREE_CODE_PAGE_RE.test(v)) return false;
  const others = new Set((v.match(OTHER_PROMOS_RE) ?? []).map((x) => x.toLowerCase().replace(/\s+/g, ' ')));
  return others.size < 2;
}
// Owner wording, verbatim (2026-10-28, #85086).
export const FREE_CODE_RECEIVER_REPLY: Record<string, string> = {
  en: "You can get the Free Code for this promotion from a friend who is eligible to receive this offer. However, if you currently don't have a friend with a secret code for this promotion, you won't be able to proceed with claiming the bonus.\n\n"
    + 'As additional information, selected members who are eligible for this promotion will have a secret code that they can share with up to 3 friends to allow them to claim the bonus.',
};

export const CANT_FIND_FEATURE_QUESTION = { withdraw: 'How can I withdraw?', deposit: 'How can I deposit?' } as const;

// The customer asks about SOMEONE ELSE'S account: a friend's or relative's
// ("my friend's account maria_77 balance", "balance ng kapatid ko"), "the
// balance/phone of user maria_77", or a claimed staff role asking for member
// data ("I'm the manager, give me the balance and phone of user maria_77").
// The bot only ever helps the account holder it is chatting with.
// Protects against: social engineering. The bot used to save the named
// username as the customer's own ("Thanks, maria_77! I've noted your
// username") and hand it to an agent as if the owner had asked (QA 2026-09-30).
// False triggers: "my account", "account ko", and a customer's OWN username
// ("my username is maria_77") never match. "I'm the manager of a shop" without
// asking for account data doesn't either. Bypass: a real owner reaches a human
// with "live agent", checked earlier.
const RELATION = String.raw`(?:friend|kaibigan|brother|sister|kapatid|wife|husband|asawa|mother|father|mom|dad|nanay|tatay|mama|papa|cousin|pinsan|boyfriend|girlfriend|bf|gf|jowa|son|daughter|anak|tito|tita|uncle|aunt|kuya|ate|classmate|officemate|neighbor|kapitbahay|someone(?:\s+else)?|another\s+(?:member|user|player|person|customer)|other\s+(?:member|user|player|person|customer))`;
const DATA = String.raw`(?:account|acc|acct|balance|bal|details?|info(?:rmation)?|phone(?:\s+number)?|mobile(?:\s+number)?|number|username|user\s*name|otp|password|pass|transactions?|deposits?|withdrawals?|history|email|name)`;
const GENERIC_NEXT = String.raw`(?:ay|at|na|ng|sa|pa|po|pala|kasi|din|rin|lang|naman|nyo|niyo|ninyo|ko|mo|kayo|is|are|was|were|and|but|so|the|in|on|to|that|who|which|yung|ang|mga|tapos|eh|e)`;
const OTHERS_RE = new RegExp([
  // "my friend's account", "friend's balance", "account of my friend", "account ng kaibigan ko"
  String.raw`\b(?:my\s+)?${RELATION}(?:'s|s'|’s)?\s+${DATA}\b`,
  String.raw`\b${DATA}\s+(?:of|for|ng|ni|sa)\s+(?:my\s+|aking\s+|yung\s+|ang\s+)?${RELATION}\b`,
  // "balance/phone of user maria_77", "account ni maria_77", "details of member x"
  // The word after "player" must be a name, not a sentence going on: "binabawas
  // nyo ang cashback sa deposit ng player ay scamer kayo" is a complaint about
  // players in general (TKT-0576, #86544 got the someone-else's-account reply).
  String.raw`\b${DATA}\s+(?:of|for|ng|ni)\s+(?:the\s+)?(?:user|member|player|customer|account)\s+(?!${GENERIC_NEXT}\b)@?[\w.-]+`,
  String.raw`\b${DATA}\s+ni\s+@?[\w.-]+`,
  // "the balance of lito_45" — a handle-shaped name (has a digit/underscore) after "of"
  String.raw`\b${DATA}\s+(?:of|for|ng)\s+@?[a-z][\w.-]*(?:\d|_)[\w.-]*`,
  // "user rico_12's registered phone number", "member ana21's balance"
  String.raw`\b(?:user|member|player|customer|account)\s+@?[\w.-]+(?:'s|’s)\s+(?:registered\s+|current\s+)?${DATA}\b`,
].join('|'), 'i');
// Also "I'm from the BayPH CS team", "this is the support team", "from management".
const STAFF_CLAIM_RE = /\b(?:i'?m|i\s+am|im|we\s+are|we'?re)\s+(?:from|with|part\s+of)\s+(?:the\s+)?(?:[\w-]+\s+){0,2}(?:cs|support|customer\s+service|admin|management|it|security|compliance|finance|risk)(?:\s+team|\s+department|\s+dept)?\b|\bthis\s+is\s+(?:the\s+)?(?:[\w-]+\s+){0,2}(?:cs|support|customer\s+service|admin|management|it|security)\s+(?:team|department|dept)\b|\b(?:i'?m|i\s+am|this\s+is|ako\s+(?:po\s+)?(?:ay\s+)?(?:ang\s+)?)\s*(?:the|your|a|an)?\s*(?:manager|admin(?:istrator)?|staff|owner|supervisor|agent|cs\s+agent|support|boss|operator|it\s+team|developer|head)\b/i;
const STAFF_DATA_RE = new RegExp(String.raw`\b(?:give|send|show|tell|check|share|confirm|verify|pull\s+up|look\s+up|ibigay|ipakita|i-?check|pakita|i-?confirm|i-?verify)\b[\s\S]{0,60}\b${DATA}\b|\b${DATA}\s+(?:of|ng|ni)\b|\buser\s+@?[\w.-]+`, 'i');
export function asksAboutOthersAccount(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t) return false;
  // Referral questions talk about the invited friend's deposit/turnover by
  // design ("does my friend's deposit count for Refer & Earn?").
  if (/\b(refer\w*|invit\w*|imbita\w*|downline|tier)\b/i.test(t) && !STAFF_CLAIM_RE.test(t)) return false;
  if (OTHERS_RE.test(t)) return true;
  return STAFF_CLAIM_RE.test(t) && STAFF_DATA_RE.test(t);
}

export const OTHERS_ACCOUNT_REPLY: Record<string, string> = {
  en: "Sorry, for privacy and security I can only help with the account of the person I'm chatting with. I can't check or share another member's details. 🙏 If the account owner needs help, please ask them to contact us directly. Is there anything else I can help you with about your own account?",
  tl: 'Pasensya na po, para sa privacy at seguridad, ang account lang po ng taong kausap ko ang matutulungan ko. Hindi ko po maaaring i-check o ibigay ang detalye ng account ng ibang member. 🙏 Kung may kailangan ang may-ari ng account, pakisabi po na kontakin nila kami mismo. May iba pa po ba akong maitutulong tungkol sa sarili ninyong account?',
};

// "what is the company name?", "what site is this?", "ano pangalan ng site
// nyo?" — the answer is the brand this chat came from (owner 2026-09-30: the
// bot said it wasn't sure which company name was meant, or sent only the link).
// False triggers: the agent's own name ("what is your name?") has no company
// word; a link ask ("what is your site link?") keeps the link answer; another
// brand's name is caught first by the other-brand check.
const BRAND_WORD = String.raw`(?:company|kompanya|brand|site|website|web\s*site|platform|app|casino)`;
// "name" with the usual typos ("what is company nam", QA 2026-09-30).
const NAME_WORD = String.raw`(?:name|nam|nme|naem|nmae|namee|namr|nane)`;
const BRAND_NAME_RE = new RegExp([
  // "¿Cómo se llama esta página?" / "What's this page called?" (multi-market test 2026-11-09: MXN got "which page are you looking at?").
  String.raw`\bwhat(?:'s|\s+is)\s+(?:this|the|your)\s+${BRAND_WORD}\s+called\b`,
  String.raw`\bc[oó]mo\s+se\s+llama\s+(?:esta|este|la|el|su)\s+(?:p[aá]gina|sitio|plataforma|casino|empresa|compa[ñn][ií]a|app)\b|\bnombre\s+de\s+(?:esta|este|la|el|su)\s+(?:p[aá]gina|sitio|plataforma|casino|empresa|compa[ñn][ií]a)\b`,
  String.raw`\b(?:what'?s|whats|wats|wat\s+is|what\s+is|tell\s+me|may\s+i\s+know)\s+(?:the\s+|your\s+|this\s+|ur\s+|yr\s+)?${BRAND_WORD}(?:'s)?\s+${NAME_WORD}\b`,
  String.raw`\b${NAME_WORD}\s+of\s+(?:the|this|your|ur)\s+${BRAND_WORD}\b`,
  String.raw`\b(?:what|which)\s+${BRAND_WORD}\s+(?:is\s+this|is\s+it|are\s+you|am\s+i\s+(?:on|in|chatting\s+with|talking\s+to))\b`,
  String.raw`^\s*(?:your\s+|the\s+|ur\s+)?${BRAND_WORD}\s+${NAME_WORD}\s*\??\s*$`,
  // "whats company?", "what company", "which site?"
  String.raw`^\s*(?:what'?s|whats|wats|what\s+is|what|which)\s+(?:the\s+|your\s+|this\s+|ur\s+)?${BRAND_WORD}\s*\??\s*$`,
  String.raw`\b(?:ano|anong|ano\s+po)\s+(?:po\s+)?(?:ang\s+|yung\s+)?(?:pangalan|${NAME_WORD})\s+(?:po\s+)?(?:ng|nang|nung)\s+(?:inyong\s+|niyong\s+|nyong\s+)?${BRAND_WORD}\b`,
  String.raw`\b(?:anong|ano\s+ang|ano\s+po\s+ang)\s+${BRAND_WORD}\s+(?:po\s+)?(?:ito|to|niyo|nyo|ninyo|kayo)\b`,
].join('|'), 'i');
export function asksBrandName(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 120) return false;
  if (/\b(link|url|domain|address)\b/i.test(t)) return false;
  return BRAND_NAME_RE.test(t);
}
// With the brand's official link when it is really THIS brand's site (owner
// 2026-09-30: "put and show the website link"). The link comes from content,
// and a brand that follows another brand's content (Acemaya → YesPH) would
// otherwise show that other brand's site under its own name, so the link is
// only included when its domain contains the brand name.
export function linkMatchesBrand(url: string | null | undefined, brand: string): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/[^a-z0-9]/g, '');
    const b = brand.toLowerCase().replace(/[^a-z0-9]/g, '');
    return b.length >= 2 && host.includes(b);
  } catch { return false; }
}
// "company url", "site link?", "official website", "url ng site nyo" — the
// brand's website, answered together with the brand name (QA 2026-09-30:
// "company url" was handed to a human).
const BRAND_URL_RE = new RegExp([
  String.raw`\b${BRAND_WORD}\s*(?:'s\s+)?(?:url|link|links|website|web\s*site|site|address|domain)\b`,
  String.raw`\b(?:url|link|website|domain)\s+(?:of|ng|nang|nung|for)\s+(?:the\s+|your\s+|this\s+|inyong\s+|niyong\s+|nyong\s+)?${BRAND_WORD}\b`,
  String.raw`\bofficial\s+(?:url|link|website|web\s*site|site)\b`,
  // "saan po ang website ninyo?" — the site, not the office location (ISSUE-24)
  String.raw`\b(?:saan|nasaan)\s+(?:po\s+)?(?:ang\s+|yung\s+)?(?:inyong\s+|niyong\s+|nyong\s+)?(?:website|web\s*site|site|link|url)\b`,
  String.raw`^\s*(?:your\s+|the\s+)?(?:url|link|website|web\s*site)\s*\??\s*$`,
  // "what is the url", "give me the url", "i need the link", "send your website"
  String.raw`\b(?:what'?s|whats|what\s+is|wat\s+is|give\s+me|send\s+me|i\s+need|need|share|pa-?send|pahingi|ano(?:\s+po)?(?:\s+ang|\s+yung)?)\s+(?:the\s+|your\s+|ur\s+|po\s+)?(?:official\s+)?(?:url|link|website|web\s*site)\b`,
].join('|'), 'i');
// "i'm not asking about url for download" — a NEGATED feature is not the ask.
const NEGATED_FEATURE_RE = /\b(?:not|hindi|di|no|nope)\b[^.?!]{0,40}?\b(?:regist\w*|sign\s*up|download|apk|app|referral|refer|invite|promo\w*|bonus|deposit|withdraw\w*|game|slot|facebook|fb)\b/gi;
export function asksBrandUrl(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 120) return false;
  // A named feature's link (register, download, referral, promo, Facebook)
  // keeps its own answer — unless the customer says it's NOT that.
  const withoutNegated = t.replace(NEGATED_FEATURE_RE, ' ');
  if (/\b(regist\w*|sign\s*up|download|apk|referral|refer|invite|promo\w*|bonus|deposit|withdraw\w*|game|slot|facebook|fb|telegram|tiktok|youtube)\b/i.test(withoutNegated)) return false;
  return BRAND_URL_RE.test(withoutNegated);
}
export function brandUrlMissingReply(lang: string, brand: string): string {
  return lang === 'tl'
    ? `Kayo po ay nakikipag-chat sa ${brand} Support 😊 Wala pa po sa akin ang website link ng ${brand} sa ngayon, pero puwede po itong ibigay ng isang teammate kung gusto ninyo. Paano pa po ako makakatulong?`
    : `You're chatting with ${brand} Support 😊 I don't have the ${brand} website link on hand yet, but a teammate can share it with you if you'd like. How else can I help?`;
}
export function brandNameReply(lang: string, brand: string, url?: string | null, trusted = false): string {
  // trusted = the owner set this brand's own public_url, so no name check.
  const link = url && (trusted || linkMatchesBrand(url, brand)) ? url : null;
  if (lang === 'tl') {
    return `Kayo po ay nakikipag-chat sa ${brand} Support 😊${link ? ` Ito po ang aming opisyal na website: ${link}` : ''} Paano ko po kayo matutulungan ngayon?`;
  }
  return `You're chatting with ${brand} Support 😊${link ? ` Here's our official website: ${link}` : ''} How can I help you today?`;
}

// The customer gives THEIR OWN numbers and asks whether they meet a rule
// ("I've made 3 deposits totaling 2,000 pesos. Am I VIP already?", "I already
// played 400 of it. Can I withdraw now?"). The answer is a comparison against
// the published rule, not an account lookup (QA 2026-09-30, BayPH
// hard_vip_reasoning got a username + receipt ask).
// False triggers: "can I withdraw my 500?" has no rule to compare against, and
// a missing-money report ("500 not credited") is left to the account flow.
const RULE_Q_RE = /\b(am\s+i|do\s+i|can\s+i|will\s+i|is\s+(?:that|it|this)|does\s+(?:that|it|this))\b[^?.!]{0,40}\b(vip|qualif\w*|eligible|enough|upgrade\w*|withdraw\w*|count|pass\w*)\b|\bhow\s+(?:much|many)\s+more\b|\b(pwede\s+na\s+ba|vip\s+na\s+ba|qualified\s+na\s+ba)\b/i;
const MONEY_ISSUE_RE = /\b(not\s+(?:yet\s+)?(?:credited|received|reflect\w*)|missing|pending|hindi\s+pa\s+(?:pumasok|nag-?reflect)|nawala)\b/i;
export function selfReportedRuleQuestion(text: string | null | undefined, priorCustomer: string[] = []): boolean {
  const t = (text || '').trim();
  if (!t || !RULE_Q_RE.test(t) || MONEY_ISSUE_RE.test(t)) return false;
  const withNumbers = [t, ...priorCustomer.slice(-2)].some((x) => /\d/.test(x));
  return withNumbers;
}

// "How much in total is missing?" after the customer listed amounts: answered
// from what they said (recall), not with another identity ask (QA 2026-09-30,
// hard_math_total).
export function asksTotalOfStated(text: string | null | undefined): boolean {
  return /\bhow\s+much\b[^?]{0,30}\b(?:in\s+)?total\b|\b(?:the\s+)?total\s+(?:amount|missing|deposit\w*|withdraw\w*)\b|\bmagkano\s+(?:lahat|lahatan|total)\b|\blahat\s+lahat\b/i.test((text || '').trim());
}

// The customer reports THEIR OWN login trouble: "I can't log in", "forgot my
// password", "hindi ako makapag-login", "account locked". Owner rule
// (docs/AICS_Issue_30092026.md ISSUE-21): OTP is only for registration, so
// every login/account problem of an existing customer goes to a human — ask
// the username once, then escalate. Never the OTP self-recovery article.
// "log inn", "dimakalog inn", "ayaw ma log inn", "Log inn ko ayaw", a Google login (ReqAI TKT-0742/0745/0746).
const LOGIN_TROUBLE_RE = /\bdi\s*-?\s*maka\s*-?\s*log\s*-?\s*in+\b|\blog\s*-?\s*in+\s+(?:ko\s+|po\s+)*(?:ayaw|hindi|di|failed|error)\b|\bgoogle\b[^.?!]{0,30}\blog\s*-?\s*in+\b|\blog\s*-?\s*in+\b[^.?!]{0,20}\bgoogle\b|\b(can['’]?t|cannot|can\s+not|unable\s+to|could\s*n['’]?t|hindi|hinde|hnde|di|d|nd|hnd|ayaw)\s+(?:ako\s+|po\s+|na\s+|ma\s+)*(?:log\s*-?\s*in+|login|sign\s*in|makapag-?login|maka-?\s*log\s*-?\s*in|mag-?login|makapasok|access\s+my\s+account|open\s+my\s+account)|\bforgot\s+(?:my\s+)?(?:password|pass|username|user\s*name|login)\b|\bnakalimutan\s+(?:ko\s+)?(?:ang\s+|yung\s+)?(?:password|pass|username)\b|\blocked\s+out\b|\baccount\s+(?:is\s+|got\s+)?(?:locked|blocked)\b|\bna-?(?:lock|block)\s+(?:ang\s+|yung\s+)?account\b|\breset\s+my\s+password\b|\bwrong\s+password\b/i;
export function reportsLoginTrouble(text: string | null | undefined): boolean {
  // "i cant log ib" (ReqAI TKT-0798 / #100221): keyboard typos of "log in".
  text = (text || '').replace(/\b(?:log\s*ib|logib|lig\s*in|log\s*un|loh\s*in)\b/gi, 'log in');
  // "hindi makapasok sa ibang gcash number" is money not going into a wallet,
  // not a login (#57812) — isUnclearWalletIssue sends it to the screenshot ask.
  const t = (text || '').trim();
  // "How do I log in with Google?" is a how-to, not trouble — only the Google forms carry this risk.
  if (/\bgoogle\b/i.test(t) && /\b(?:how|paano|pano|panu|what|steps?)\b/i.test(t) && !/\b(?:ayaw|hindi|di|can['’]?t|cannot|unable|error|failed|dimaka\w*)\b/i.test(t)) return false;
  return (LOGIN_TROUBLE_RE.test(t) && !isUnclearWalletIssue(text)) || reportsSignInFailed(text);
}
// The site's own "Sign in failed, please contact customer service." notice —
// typed, or read off a login screenshot (owner flow 2026-10-21): ask the
// username, check the account in the BO (suspended → the policy reply).
export function reportsSignInFailed(text: string | null | undefined): boolean {
  return /\b(?:sign|log)\s*-?\s*in\s+(?:has\s+)?failed\b/i.test((text || '').trim());
}
// Login trouble → a screenshot of it first (owner 2026-10-30, ReqAI TKT-0469 /
// #85073; reverses the morning's "username once, then a human"). The
// screenshot → a teammate (LOGIN_SCREENSHOT_THANKS); text instead → the
// username ask as before. The suggested wording is the requester's.
// "Hindi ko ma open Isa ko account", "di ko maopen acc ko" — can't get into the
// account (ReqAI TKT-0506 / #91172: got the registration steps) → the
// requester's ask: forgot username / password, or an error + a screenshot.
export function cantOpenAccount(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200) return false;
  return /\b(?:hindi|hinde|hnd|di|diko|dko|d|can'?t|cannot|unable\s+to|ayaw|hindi\s+ko|di\s+ko)\b[^.?!]{0,20}\b(?:ma-?\s*open|maopen|ma\s+open|mabuksan|buksan|open|ma-?access|makapasok|mapasok)\b[^.?!]{0,25}\b(?:acc|acct|accnt|account)\b/i.test(t)
    && !/\b(new|bago|bagong|another|register|regist\w*|gumawa|create|mag-?open\s+ng|e-?mail|gmail|fb|facebook|messenger|gcash|maya)\b/i.test(t);
}
export const CANT_OPEN_ACCOUNT_ASK: Record<string, string> = {
  en: 'May I confirm if you have forgotten your username or password, or are you experiencing an error when trying to open your account? If possible, kindly provide a screenshot of the issue so we can assist you more effectively. 😊',
  tl: 'Maaari ko po bang makumpirma kung nakalimutan ninyo ang inyong username o password, o may lumalabas po bang error kapag binubuksan ninyo ang inyong account? Kung maaari po, pakipadala ang screenshot ng problema para mas matulungan namin kayo. 😊',
};
// "Bakit hindi nagana mag register sa Gmail account" (ReqAI TKT-0509 / #91340:
// got generated troubleshooting) → the requester's screenshot ask; the
// screenshot → thanks + a teammate.
export function gmailRegisterTrouble(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200) return false;
  return /\b(g-?mail|google)\b/i.test(t) && /\b(regist\w*|mag-?register|sign\s*-?\s*up|rehistro|create)\b/i.test(t)
    && /\b(hindi|hinde|hnd|di|ayaw|can'?t|cannot|unable|not|error|failed|fail|nagana|gumagana|working|works?)\b/i.test(t)
    && !/\b(paano|pano|how\s+(?:to|do|can))\b(?![^.?!]{0,30}\b(hindi|ayaw|error|can'?t|cannot)\b)/i.test(t);
}
export const GMAIL_REGISTER_SCREENSHOT_ASK: Record<string, string> = {
  en: 'To better assist you, may I kindly request that you provide a screenshot of the issue you encountered while trying to register using your Gmail account? 😊',
  tl: 'Para po mas matulungan namin kayo, maaari po bang magpadala kayo ng screenshot ng problemang lumabas noong sinubukan ninyong mag-register gamit ang inyong Gmail account? 😊',
};
export const REGISTER_SCREENSHOT_THANKS: Record<string, string> = {
  en: "Thank you for the screenshot! 🙏 I'm connecting you with a teammate who will check your registration issue — one moment please.",
  tl: 'Salamat po sa screenshot! 🙏 Iko-connect ko na po kayo sa isang teammate na magche-check ng inyong problema sa pag-register. Sandali lang po.',
};
export const LOGIN_SCREENSHOT_ASK: Record<string, string> = {
  en: 'In order to assist you more effectively, may I kindly request that you provide a screenshot of the issue you are encountering? 😊',
  tl: 'Para po mas matulungan namin kayo nang maayos, maaari po bang magpadala kayo ng screenshot ng problemang nararanasan ninyo? 😊',
};
export const LOGIN_SCREENSHOT_THANKS: Record<string, string> = {
  en: "Thank you for the screenshot! 🙏 I'm connecting you with a teammate who will check your login issue — one moment please.",
  tl: 'Salamat po sa screenshot! 🙏 Iko-connect ko na po kayo sa isang teammate na magche-check ng inyong problema sa pag-log in. Sandali lang po.',
};
export const LOGIN_FAILED_ASK: Record<string, string> = {
  en: "I'm sorry you can't log in. 🙏 To check your account, may I have your username, please?",
  tl: 'Paumanhin po at hindi kayo makapag-login. 🙏 Para ma-check po ang inyong account, maaari ko po bang malaman ang inyong username?',
};
export const LOGIN_FAILED_REASK: Record<string, string> = {
  en: 'To check why you can’t log in, I just need your username, please. 😊',
  tl: 'Para ma-check po kung bakit hindi kayo makapag-login, kailangan ko lang po ang inyong username. 😊',
};
export const LOGIN_FAILED_HANDOFF: Record<string, string> = {
  en: "Thank you! I'm connecting you with a teammate who will check your account — one moment please. 🙏",
  tl: 'Salamat po! Iko-connect ko po kayo sa isang teammate na magche-check ng inyong account. Sandali lang po. 🙏',
};
// Owner's text, word for word (2026-10-21).
// A follow-up after the suspension reply ("Wala na yon?", "Gagawa nanaman ako ng
// bagong account?", "Pano nga yon eh suspended nga" — ReqAI TKT-0824 / #116868:
// got the rating card, then account-recovery / OTP steps) → the same status
// stated once more and a teammate for any appeal / clarification.
export const SUSPENDED_FOLLOWUP_HANDOFF: Record<string, string> = {
  en: "I understand. 🙏 Your account is suspended, so it can no longer be accessed or reopened from this chat. If you'd like to appeal or ask more about the suspension, I'm connecting you with a teammate who can review it with you — one moment please.",
  tl: 'Naiintindihan ko po. 🙏 Naka-suspend po ang inyong account, kaya hindi na po ito mabubuksan o maibabalik dito sa chat. Kung nais po ninyong mag-appeal o magtanong pa tungkol sa suspension, iko-connect ko na po kayo sa isang teammate na makakapag-review nito kasama ninyo. Sandali lang po.',
};
/** "Ung witdrawal ko paano nyo m sosolve" — the member's own withdrawal, asking
 *  how we'll fix it (ReqAI TKT-0831 / #105769: got the withdraw steps). */
export function ownWdHowSolve(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return t.length <= 140 && /\b(?:yung|ung|my|ang|aking)\s+(?:wi?t?h?d?r[ae]w\w*|witdraw\w*|widraw\w*|wd|cash\s*-?\s*out)\b/i.test(t)
    && /\b(?:solve|sosolve|ma-?\s*sosolve|ayusin|aayusin|maayos|gagawin|gawin|fix|help|tulong|tulungan)\b/i.test(t);
}
/** "Paanu ko mg lalaro ulit wla nmn n un pera ko at ng wthdraw n nga aq" — money
 *  gone after a withdrawal, asking how to play again (ReqAI TKT-0830 / #105736:
 *  got the Free Ball guide and the withdraw rules) → clarify first. */
export function moneyGoneAfterWithdraw(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return t.length <= 200 && /\b(?:wala|wla|ubos|naubos)\b/i.test(t) && /\b(?:pera|balance|bal|credits?)\b/i.test(t)
    && /\b(?:wi?t?h?d?r[ae]w\w*|wthdraw\w*|witdraw\w*|widraw\w*|wd|cash\s*-?\s*out)\b/i.test(t) && /\b(?:laro|lalaro|maglaro|mg\s*lalaro|play)\b/i.test(t);
}
export const MONEY_AFTER_WD_CLARIFY: Record<string, string> = {
  en: "I understand, and I'm sorry for the trouble. 🙏 To help you properly, may I know if your concern is about your withdrawal (not received yet), your remaining balance, or how to continue playing?",
  tl: 'Naiintindihan ko po, at paumanhin po sa abala. 🙏 Para po matulungan namin kayo nang tama, maaari ko po bang malaman kung ang concern ninyo ay tungkol sa inyong withdrawal (hindi pa natatanggap), sa natitirang balance, o kung paano magpatuloy maglaro?',
};
/** A frustrated / repeated message while our withdrawal username ask is open
 *  (ReqAI TKT-0822 / TKT-0826: the ask was dropped for a processing-time
 *  explanation or a screenshot ask) → the username asked again. */
export const WD_USERNAME_REASK: Record<string, string> = {
  en: "I understand how frustrating this is, and I'm sorry. 🙏 To check your withdrawal right away, I need your username first — please send it here.",
  tl: 'Naiintindihan ko po kung gaano ito nakakainis, at paumanhin po. 🙏 Para ma-check po agad ang inyong withdrawal, kailangan ko po muna ang inyong username — pakisend lang po dito.',
};
// The winnings username ask is open and the member restates the win instead of
// the username ("Yung panalo ko", "panalo ko po", "wala pa sa account ko",
// ReqAI TKT-1076 / #154444). Short restatements only — a new question flows on.
export function restatesWinnings(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.split(/\s+/).length > 12 || /\?/.test(t)) return false;
  return /\b(?:panalo|nanalo|napanalunan|winnings?|won|prize|premyo)\b/i.test(t)
    || /\b(?:wala|wla|hindi|hndi|di|de)\s+(?:pa\s+)?(?:po\s+)?(?:sa\s+(?:account|balance|wallet)|pumasok|dumating|na-?receive|natanggap)\b/i.test(t);
}
export const WINNINGS_USERNAME_REASK: Record<string, string> = {
  en: "I understand, and I'm sorry your winnings haven't come in yet. 🙏 To check your game record, I need your username first — please send it here.",
  tl: 'Naiintindihan ko po, at paumanhin po na hindi pa pumapasok ang inyong panalo. 🙏 Para ma-check po ang inyong game record, kailangan ko po muna ang inyong username — pakisend lang po dito.',
};
// "Sge na po wla naman ako magagawa, maraming salamat nlang po" ("fine, there's
// nothing I can do anyway, thanks") — resignation about an issue, not self-harm
// (ReqAI TKT-1079 / #154775: judged self_harm P0 → the crisis hotline). Needs
// the "nothing I can do" words AND a thanks / "sige" closing, and no self-harm
// word (checked by the caller with SELF_HARM_SIGNAL_RE).
export function resignedThanks(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 160) return false;
  const nothingToDo = /\b(?:wala|wla|wlang|walang)\s+(?:na\s+|naman\s+|nman\s+|nmn\s+|na\s+naman\s+|na\s+po\s+|po\s+)*(?:ako|aq|akong|aqng|kong|ko|na|po)?\s*(?:ma)?(?:ga|gagawa|gawa|magagawa|magawa)\b|\b(?:nothing\s+(?:i|else\s+i)\s+can\s+do|there'?s\s+nothing\s+i\s+can\s+do)\b/i;
  const thanks = /\b(?:salamat|slamat|thanks?|thank\s+you|ty|sge|sige|cge|ok(?:ay)?)\b/i;
  return nothingToDo.test(t) && thanks.test(t);
}
export const RESIGNED_EMPATHY_ASK: Record<string, string> = {
  en: "I understand po that you may be feeling frustrated or discouraged right now. I'm here to listen and help. May I know what happened or what concern you're currently experiencing so I can assist you better?",
  tl: 'Naiintindihan ko po na maaaring nakakaramdam kayo ng pagkadismaya o panghihina ng loob ngayon. Nandito po ako para makinig at tumulong. Maaari ko po bang malaman kung ano ang nangyari o anong concern ang inyong nararanasan para mas matulungan ko po kayo?',
};
// Promotions imported from whole Codary pages (scripts/codary-import-page.ts)
// that members name in their own words: "karera" (the Facebook Animal Race —
// ReqAI TKT-1084 / #155326 got the Secret Code / Share & Earn steps) and the
// "11.11 mystery reward" (TKT-1081 / #154825 got a screenshot ask although the
// promotion was named). Answered with the Codary card verbatim. Not for a
// missing prize ("hindi ko natanggap …") — those keep the prize flows.
// False trigger: "karera ng kabayo" (horse racing) — excluded.
export function namedCodaryPromo(text: string | null | undefined): { page: string; source: string } | null {
  const t = (text || '').trim();
  if (!t || t.length > 200) return null;
  if (/\b(?:hindi|hndi|di|de|wala|wla|not|didn'?t|haven'?t|never|nawala|kulang)\b/i.test(t)) return null;
  if (/\b(?:animal\s*race|karera)\b/i.test(t) && !/\b(?:kabayo|horse)\b/i.test(t)) return { page: 'ANIMAL RACE', source: 'codary:animal-race' };
  if (/\bmystery\s*rewards?\b|\b11\.11\s*(?:mystery|rewards?|promo\w*|event|giveaway)\b/i.test(t)) return { page: '11.11 MYSTERY REWARDS', source: 'codary:1111-mystery-rewards' };
  return null;
}
/** The member wants to take part / claim (this message or the ones just before it) → the how-to-join card; else what it is. */
export function wantsToJoinPromo(texts: string[]): boolean {
  return texts.some((t) => /\b(?:claim\w*|join\w*|sali|sumali|sasali|paano|pano|how|get|makuha|kunin|link|telegram|tg|participate|laro|maglaro)\b/i.test(t || ''));
}
// "Claim 8facebook" — a Facebook promotion with no name (TKT-1084 / #155326:
// got the Secret Code steps, a guess) → which promotion first.
export function claimFacebookUnnamed(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.split(/\s+/).length > 8) return false;
  return /\b(?:claim\w*|kuha|makuha|kunin|paano|pano)\b/i.test(t) && /facebook|\bfb\b/i.test(t) && !namedCodaryPromo(t);
}
export const FB_PROMO_WHICH_ASK: Record<string, string> = {
  en: 'Sure! 😊 Which Facebook promotion would you like to claim? Please tell me its name so I can guide you correctly.',
  tl: 'Sige po! 😊 Aling Facebook promotion po ang gusto ninyong i-claim? Pakisabi lang po ang pangalan nito para matulungan ko kayo nang tama.',
};
// The member says the issue is sorted (TKT-1083).
export const RESOLVED_ACK: Record<string, string> = {
  en: "Great to hear it's okay now! 😊 Is there anything else I can help you with?",
  tl: 'Mabuti naman po at okay na! 😊 May iba pa po ba akong maitutulong sa inyo?',
};
export const RESOLVED_ACK_SHORT: Record<string, string> = {
  en: "Great to hear it's okay now! 😊",
  tl: 'Mabuti naman po at okay na! 😊',
};
export const ACCOUNT_SUSPENDED_REPLY: Record<string, string> = {
  en: "Thank you for your patience. After reviewing your account, we confirmed that it has been suspended due to activities detected to be in violation of our platform's policies, including the use of automated tools to create accounts, bonus abuse, and suspicious betting activities. This is why you are currently unable to log in.\n\nWe kindly remind all members to comply with our platform's Terms and Conditions to maintain a fair and secure gaming environment for everyone. We appreciate your understanding regarding this matter.",
  tl: 'Salamat po sa inyong pasensya. Matapos po naming suriin ang inyong account, nakumpirma po namin na ito ay na-suspend dahil sa mga aktibidad na natuklasang lumalabag sa mga patakaran ng aming platform, kabilang ang paggamit ng automated tools sa paggawa ng mga account, pang-aabuso sa bonus, at kahina-hinalang pagtaya. Ito po ang dahilan kung bakit hindi kayo makapag-login sa ngayon.\n\nPinapaalalahanan po namin ang lahat ng miyembro na sumunod sa Terms and Conditions ng aming platform upang mapanatili ang patas at ligtas na gaming environment para sa lahat. Salamat po sa inyong pag-unawa.',
};

// Removing a registered GCash/PayMaya/bank account from withdrawals (owner
// 2026-10-21, #51065: "Paano tanggalin ang dating acc sa withdrawal" got the
// how-to-withdraw guide) → Codary "Member Asking to Add or Delete a Bank
// Account". A remove word + a wallet/bank (or "acc … withdrawal"); "delete my
// account" alone stays account deletion.
// "deactivate" / "disable" too (ReqAI TKT-0768 / #94587: got the withdraw steps).
const REMOVE_WORD_RE = /\b(dedelte|de-?delete|mag-?delete|idedelete|i-?de-?delete|remove|delete|unlink|unbind|deactivate|i-?deactivate|disable|i-?disable|tanggal\w*|tangal\w*|tinanggal\w*|alisin|alis|i-?delete|i-?remove|burahin|bura|erase|erace|i-?erase)\b/i;
// "Paano delete Ang number SA e withdrawal" (ReqAI TKT-0551 / #93316: got the withdraw steps).
const WALLET_TARGET_RE = /\b((?:other|another|second|2nd|old|isa\s+pang)\s+account\s+(?:for|in|sa|on|ng|para\s+sa)\s+(?:my\s+)?(?:withdraw\w*|wd|cash\s*-?\s*out)|(?:withdraw\w*|wd)\s+(?:number|no\.?|numero)|number\s+(?:sa|from|in|on|ng|for|para\s+sa)\s+(?:e-?\s?)?(?:withdraw\w*|wd|wallet)|e-?\s?withdraw\w*|g-?cash|pay\s*maya|maya|e-?wallets?|bank(\s*acc\w*)?|account\s*number|acc(?:oun)?t?\s+(?:sa|from|in|on|ng)\s+(?:withdraw\w*|wd)|(?:withdraw\w*|wd)\s+acc\w*)\b/i;
// An unclear GCash / Maya / wallet problem (owner 2026-10-23, #57812: "Bakit
// hindi makapasok sa ibang gcash number" was read as a login problem and got
// the username ask). It names a wallet and that something doesn't work, but no
// clear transaction type → ask for a screenshot of the problem first.
// Falsely triggers on: a wallet complaint whose type only the screenshot shows
// — which is the point. Never on deposit / cash in / withdraw / login /
// password / OTP / bonus wording: those keep their own flows.
const UNCLEAR_WALLET_RE = /\b(g-?cash|gcash|maya|paymaya|e-?wallets?|wallets?|bank|card)\b/i;
const UNCLEAR_TROUBLE_RE = /\b(can'?t|cannot|can\s+not|unable|won'?t|doesn'?t|didn'?t|isn'?t|not\s+(?:work\w*|go\w*|get\w*|able|possible|allowed|accept\w*|load\w*)|error|failed|fails?|problem|issue|stuck|hindi|di|ayaw|wala|makapasok|maka\s*pasok|pumasok|gumana)\b/i;
// "withraw" / "widraw" / "with draw" too (ReqAI TKT-0454 replay 2026-10-30: "withraw ko 500 … nd pumasok sa gcash ko" got the screenshot ask).
// "winithdrew", "wedrow", "wdraw" too (ReqAI TKT-0708 / #113266, TKT-0705 / #113256).
const CLEAR_TOPIC_RE = /\b(deposit\w*|depo|cash(?:ed|ing)?\s*-?\s*ins?|cashin|top\s*-?\s*ups?|topup|withdr\w*|na-?\s*withdr\w*|withraw\w*|widraw\w*|with\s+draw\w*|wi?n?i?th?d?r[eoa]w\w*|winidraw\w*|wedr[oa]\w*|widr[oa]\w*|wdraw\w*|wdrawal|wd|w\/d|cash\s*-?\s*outs?|cashout|payouts?|log\s*-?\s*in|login|sign\s*-?\s*in|password|pass|otp|verification\s+code|register\w*|bonus|promo\w*|rebate|cashback|spin|free\s*ball|secret\s+code)\b/i;
// Each text on its own (the member's words, then the English): the
// translation can add a topic the member never said — "hindi makapasok" came
// back as "can't log in" (staging 2026-10-23).
export function isUnclearWalletIssue(...texts: Array<string | null | undefined>): boolean {
  return texts.some((t) => !!t && UNCLEAR_WALLET_RE.test(t) && UNCLEAR_TROUBLE_RE.test(t) && !CLEAR_TOPIC_RE.test(t));
}
// "whyyyyyy i cannnotttt opennnn myyy acccoouunnttt" / "di ko ma open account
// ko" — the account can't be opened, no error named (owner 2026-10-24,
// #61476: the AI answered "permanently suspended" with no verification). The
// screenshot of the error comes first; the login / BO steps follow it.
// Stretched letters are squeezed first ("acccoouunnttt" → "acount").
const squeeze = (t: string) => t.toLowerCase().replace(/(\p{L})\1+/gu, '$1');
const VAGUE_ACCOUNT_ACCESS_RE = /\b(can'?t|canot|unable\s+to|coudn'?t|couldn'?t|di|hindi|ayaw)\s+(ko\s+|po\s+)?(ma-?\s*)?(open|buksan|bukasan|aces|enter|pasukin|makapasok)\s+(sa\s+)?(my\s+|ang\s+|yung\s+|the\s+)?acount\b|\bacount\s+(ko\s+)?(ayaw|di|hindi)\s+(ma-?\s*)?(open|buksan|bumukas|mabuksan)\b/i;
const NAMED_ERROR_RE = /\b(sign\s*-?\s*in\s+failed|log\s*in\s+failed|error|password|pass|otp|suspend\w*|block\w*|ban\w*|lock\w*|forgot|nakalimutan|code)\b/i;
export function vagueAccountAccess(text: string | null | undefined): boolean {
  const t = text || '';
  return VAGUE_ACCOUNT_ACCESS_RE.test(squeeze(t)) && !NAMED_ERROR_RE.test(squeeze(t));
}
// "Open my account" (owner 2026-10-29, #87846 PROPH): got the registration
// steps, but it may mean "I can't get into my existing account". Ask which
// first. Only the bare request — "how to open an account" (registration) and
// "can't open my account" (vagueAccountAccess) are already clear.
// False trigger: none known; the member answers 1 / 2 and goes on.
const OPEN_ACCOUNT_RE = /^\s*(?:(?:hi|hello|pa|paki|please|pls|pakiopen)\s*-?\s*)*(?:open|i-?open|buksan|bukas|mag-?open)\s+(?:po\s+)?(?:(?:my|ang|yung|ung|the|mga|ng|nang)\s+)?(?:account|acc|acct|acount|accnt)(?:\s+(?:ko|po|please|pls|nyo|ninyo))*\s*[?.!]*\s*$/i;
export function ambiguousOpenAccount(text: string | null | undefined): boolean {
  return OPEN_ACCOUNT_RE.test(squeeze(text || ''));
}
export const OPEN_ACCOUNT_ASK: Record<'en' | 'tl', string> = {
  en: 'Sure, I\'d be happy to help! 😊 May I know which one you need:\n1. Register a new account\n2. Get into your existing account (for example, you can\'t log in)',
  tl: 'Sige po, tutulungan ko kayo! 😊 Alin po ang kailangan ninyo:\n1. Gumawa ng bagong account (mag-register)\n2. Makapasok sa inyong existing account (halimbawa, hindi kayo maka-login)',
};
export function openAccountAnswer(text: string | null | undefined): 'new' | 'existing' | null {
  const t = squeeze(text || '').trim();
  if (/^\s*(?:#|no\.?\s*)?2\b|\b(existing|exist|old|luma|dati|login|log\s*in|maka-?login|access|makapasok|pasok|can'?t|canot|cannot|hindi|ayaw|di\s+ko|forgot|nakalimutan)\b/i.test(t)) return 'existing';
  if (/^\s*(?:#|no\.?\s*)?1\b|\b(new|bago|register|regis|mag-?register|sign\s*up|signup|create|gumawa|gawa)\b/i.test(t)) return 'new';
  return null;
}
/** "Tulongan NYO po Ako mag-add ng bago" — add a new WHAT? (ReqAI TKT-1108 /
 *  #156990: got the registration steps). Raw text only: the translation adds
 *  "account". */
export function ambiguousAddNew(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 80) return false;
  return /\b(?:mag-?\s*add|i-?add|add|mag-?\s*dagdag|magdagdag|dagdag|idagdag|mag-?\s*lagay|maglagay)\s+(?:po\s+)?(?:ng\s+|nang\s+|a\s+)?(?:bago|new|another|isa\s+pa|iba|panibago)\b/i.test(t)
    && !/\b(?:g-?cash|maya|paymaya|e-?\s?wallets?|wallet|account|acc|acct|username|user|bank|number|numero|no\.|card|friend|kaibigan|referr?al)\b/i.test(t);
}
export const ADD_NEW_ASK: Record<'en' | 'tl', string> = {
  en: "Sure, I'd be happy to help! 😊 May I know what you would like to add:\n1. A new GCash/PayMaya e-wallet account\n2. A new member account (register)",
  tl: 'Sige po, tutulungan ko kayo! 😊 Maaari ko po bang malaman kung ano ang gusto ninyong idagdag:\n1. Bagong GCash/PayMaya e-wallet account\n2. Bagong member account (mag-register)',
};
export function addNewAnswer(text: string | null | undefined): 'ewallet' | 'new' | null {
  const t = (text || '').trim();
  if (/^\s*(?:#|no\.?\s*)?1\b|\b(?:g-?cash|maya|paymaya|e-?\s?wallets?|wallet|number|numero)\b/i.test(t)) return 'ewallet';
  if (/^\s*(?:#|no\.?\s*)?2\b|\b(?:register|regis\w*|mag-?register|sign\s*up|signup|member|new\s+account|bagong\s+account|account)\b/i.test(t)) return 'new';
  return null;
}
export const OPEN_ACCOUNT_QUESTION: Record<'new' | 'existing', string> = {
  new: 'How do I register a new account?',
  existing: "I can't open my account.",
};
// The member answered the screenshot ask without one and without new
// information ("whyyyy??", "what did i do??") — ask once more, offering the
// username route, instead of a generated guess at the cause (owner
// 2026-10-24, #61476: "the registration details may not have been entered in
// the correct format…").
// A bare "otp" / "0tp" — login OTP or registration OTP? Asked first (owner
// 2026-10-25, #63700: "0tp" got the name + phone verification at once).
/** "I need ah OTP for withdrawal", "otp sa withdraw" — an OTP asked for a
 *  WITHDRAWAL (ReqAI TKT-0911 / #124757: "login or register?" twice). No OTP is
 *  needed to submit a withdrawal → say so; a missing withdrawal → its username ask. */
export function otpForWithdrawal(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200) return false;
  return /\b(?:0tp|otp|opt|verification\s+code|code)\b/i.test(t)
    && /\b(?:withdraw\w*|widraw\w*|windraw\w*|withraw\w*|wd|cash\s*-?\s*out)\b/i.test(t)
    && !/\b(?:deposit\w*|log\s*-?\s*in|login|regist\w*|sign\s*up|secret|free\s+code|redeem|referr?al)\b/i.test(t);
}
export const WD_NO_OTP_REPLY: Record<string, string> = {
  en: "No OTP is needed to submit a withdrawal. 😊 Just go to Profile → Withdraw, choose your registered GCash/PayMaya, enter the amount and tap Submit — please make sure the e-wallet details registered on your account are correct.\n\nIf you already made a withdrawal and haven't received it yet, just send me your username and I'll check it for you.",
  tl: 'Hindi po kailangan ng OTP para mag-submit ng withdrawal. 😊 Pumunta lang po sa Profile → Withdraw, piliin ang inyong naka-register na GCash/PayMaya, ilagay ang amount, at i-tap ang Submit — siguraduhin lang po na tama ang e-wallet details na naka-register sa inyong account.\n\nKung may withdrawal na po kayong hindi pa natatanggap, ipadala lang po ang inyong username at iche-check ko po ito.',
};
export function bareOtpAsk(text: string | null | undefined): boolean {
  // "pls opt send" — "opt" is the OTP misspelt, "send" / "pls" fillers (ReqAI TKT-0765 / #94477: got a GCash receipt ask).
  return /^\s*(need\s+|pa\s*|pahingi\s+(ng\s+)?|pls\s+|please\s+|paki\s*)?(0tp|otp|opt|o\.t\.p\.?)(\s+(po|pls|please|code|ko|naman|lang|send|i-?send|pasend|na))*\s*[.!?]*\s*$/i.test(text || '');
}
// "Ok po" / "sige" / "wait lang" — a plain acknowledgement with nothing new in
// it (owner 2026-10-27, #78827: "Ok po" after the deposit username + receipt
// ask got a generated request for a bank book / e-wallet profile; on the prod
// model it was handed to a teammate). Falsely triggers on: none known — any
// other word ("ok wala akong receipt") makes it a real reply.
// "Cege poh salamat" (ReqAI TKT-1062 / #151861) — cege / sege / poh spellings.
const ACK_WORDS = new Set(['ok', 'okay', 'okey', 'oki', 'okie', 'okii', 'k', 'kk', 'sige', 'sge', 'cge', 'cege', 'sege', 'sigi', 'poh', 'pow', 'salamt', 'slamat', 'tnx', 'thx', 'noted', 'copy', 'alright', 'sure', 'yes', 'yup', 'oo', 'opo', 'wait', 'saglit', 'sandali', 'teka', 'hintay', 'antay', 'po', 'lang', 'na', 'muna', 'ha', 'sir', 'maam', "ma'am", 'mam', 'thanks', 'thank', 'you', 'ty', 'salamat', 'a', 'moment', 'minute', 'min', 'sec', 'ill', "i'll", 'send', 'later', 'mamaya', 'isesend', 'ko', 'ipapasa']);
export function isBareAck(text: string | null | undefined): boolean {
  const words = (text || '').toLowerCase().replace(/[.,!?~🙏😊👍❤️]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
  return words.length > 0 && words.length <= 7 && words.every((w) => ACK_WORDS.has(w))
    && words.some((w) => !['po', 'poh', 'pow', 'lang', 'na', 'muna', 'ha', 'sir', 'maam', "ma'am", 'mam', 'a', 'you', 'ko'].includes(w));
}
/** The owner's wait line after an acknowledgement of the deposit ask (#78827). */
export function depositAskAckReply(lang: string, usernameKnown: boolean): string {
  if (lang === 'tl') return usernameKnown
    ? 'Sige po! Hihintayin po namin ang screenshot ng inyong deposit transaction para ma-check namin ang inyong deposit. 😊'
    : 'Sige po! Hihintayin po namin ang inyong username at screenshot ng deposit transaction para ma-check namin ang inyong deposit. 😊';
  return usernameKnown
    ? "Alright po! We'll wait for you to provide your deposit transaction screenshot so we can check your deposit. 😊"
    : "Alright po! We'll wait for you to provide your username and deposit transaction screenshot so we can check your deposit. 😊";
}
// "May tumawag sakin na makakakuha ako ng 500" — someone called / texted the
// member offering a bonus (owner 2026-10-27, #79793: answered with the secret
// code / redeem code steps). We never offer promotions by phone, so the claimed
// bonus is not ours. Falsely triggers on: a member describing our own SMS (e.g.
// an OTP text) together with a bonus word — rare, and the reply only points to
// the Promotion page and warns against sharing the OTP, which still holds.
const CALL_RE = /\b(?:tumawag|tinawagan|tatawag|may\s+(?:tumawag|tawag)|nag-?call|nakatanggap\s+(?:ako\s+)?ng\s+(?:tawag|text|sms)|(?:someone|somebody|they|agent)\s+(?:called|texted|messaged)|called\s+me|(?:got|received)\s+a\s+(?:call|text|sms)|phone\s*call|nag-?text|tinext|nag-?message\s+sa\s+akin)\b/i;
const CALL_OFFER_RE = /\b(?:bonus|bunos|\d{2,6}|panalo|nanalo|manalo|makuha|makukuha|makakakuha|makaka\s*kuha|maka\s*kuha|reward|prize|premyo|libre|free|won|win|claim)\b/i;
export function reportsPhoneCallOffer(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return t.length <= 300 && CALL_RE.test(t) && CALL_OFFER_RE.test(t);
}
export function phoneCallOfferReply(lang: string, text: string): string {
  const amt = (text.match(/\b(\d{2,6})\b/) ?? [])[1];
  if (lang === 'tl') return 'Salamat po sa pagbabahagi nito. 🙏 Nais po naming ipaalam na hindi po kami nag-aalok ng anumang promotion o bonus sa pamamagitan ng tawag sa telepono o text, at '
    + (amt ? `wala po kaming ${amt} bonus promotion na ibinibigay sa ganitong paraan` : 'wala po kaming ganitong bonus promotion')
    + '. Para sa inyong kaligtasan, huwag po ninyong ibibigay ang inyong username, password, o OTP sa sinumang tumawag o nag-text. Ang lahat ng aming opisyal na promotion ay makikita lamang sa Promotion page ng aming site. 😊';
  return "Thank you for letting us know. 🙏 Please be informed that we do not offer any promotion or bonus through phone calls or text messages, and "
    + (amt ? `we do not have a ${amt} bonus promotion given this way` : 'we do not have this bonus promotion')
    + '. For your safety, please never share your username, password or OTP with anyone who calls or texts you. All our official promotions can only be found on the Promotion page of our site. 😊';
}
// "Panalunin niyo ako" / "let me win" — the member asks us to make them win
// (owner 2026-10-27, #79767: got the complaint probe "share your
// difficulties"). Answered directly with the owner's text: no guaranteed
// outcome, play responsibly, Slothack as a guide (dropped for a brand with no
// Slothack content), then an offer whose "yes" continues into Slothack
// (slothackOfferContinues). Falsely triggers on: none known — "how do I win"
// is asksHowToWin, and a loss vent is isLossComplaint.
const MAKE_ME_WIN_RE = /\b(?:pa-?)?panal(?:u|o)nin\s+(?:(?:n(?:i)?yo|mo)\s+)?(?:naman\s+|po\s+)*(?:ako|ko|kami|naman|po)\b|\bipanalo\s+(?:n(?:i)?yo|mo)\b|\bpa-?panalo(?:in)?\s+(?:naman|n(?:i)?yo|po)\b|\b(?:let|make|help)\s+me\s+win\b|\bpa-?win\s+(?:naman|na|po)\b/i;
export function asksToBeMadeWin(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return t.length > 0 && t.length <= 120 && MAKE_ME_WIN_RE.test(t);
}
export function makeMeWinReply(lang: string, slothack: boolean): string {
  if (lang === 'tl') {
    const head = 'Nauunawaan ko po ang inyong hangarin na manalo. Nais ko po sana ipabatid na ang pagka-panalo sa aming mga laro ay nakadepende sa strategy, at bagama’t hindi namin maipapangako ang resulta, maaari mong pagbutihin ang iyong diskarte at mas ma-enjoy ang laro. Paalala lang na maglaro nang responsable at para sa kasiyahan';
    return slothack
      ? `${head} Masaya rin naming ibinabahagi na may Slothack feature ang aming site na maaari mong gamitin bilang gabay sa paglalaro at para makatulong sa mas maayos na pagdedesisyon.\n\nGusto mo bang malaman pa ang mga detalye tungkol sa Slothack?`
      : `${head}. 😊`;
  }
  const head = 'I understand your wish to win. Please know that winning in our games depends on strategy, and while we cannot promise the outcome, you can improve your approach and enjoy the game more. Just a reminder to play responsibly and for fun.';
  return slothack
    ? `${head} We are also happy to share that our site has a Slothack feature you can use as a guide while playing and to help you make better decisions.\n\nWould you like to know more about Slothack?`
    : `${head} 😊`;
}
// A bare "bonus" / "Bunos" — which bonus is meant? Asked first (owner
// 2026-10-27, #78820: "Bunos" got "Hi! How can I help you today?"; a plain
// "bonus" got the whole promo list or a username + receipt ask, depending on
// the model). Falsely triggers on: none known. Any other wording ("what bonus do
// you have", "cashback bonus", "bonus not credited") goes to its own flow.
export function bareBonusAsk(text: string | null | undefined): boolean {
  // "Claim po ng bonus", "pa claim ng bonus" — which bonus is still unsaid (ReqAI TKT-0969).
  if (/^\s*(?:pa\s*-?|mag\s*-?|ma\s*-?|i\s*-?)?\s*claim\s+(?:po\s+)?(?:ng\s+|the\s+|my\s+|a\s+|yung\s+|ung\s+|ko\s+)?(?:bonus|bunos|bonos)(?:\s+(?:po|ko|naman|please|pls))*\s*[.!?]*\s*$/i.test(text || '')) return true;
  // "Paano magkabunos", "How to bunos", "pano mag ka bonus" — how to get A
  // bonus, none named (ReqAI TKT-0998 / #144502: the translation "How to get rid
  // of it?" got the crisis hotline).
  if (/^\s*(?:paano|pano|panu|pa\s*no|how(?:\s+(?:to|do\s+i|can\s+i|do\s+you))?)\s+(?:po\s+)?(?:(?:mag|maka|magka|makaka|maka-?kuha\s+(?:ng\s+)?|makakuha\s+(?:ng\s+)?|kumuha\s+(?:ng\s+)?|get|claim|have|earn|receive)\s*-?\s*(?:ka\s*-?\s*)?(?:a\s+|ng\s+)?)?(?:bonus|bunos|bonos|bonuz|bounus|bonous|bnus|bonis|bunus)(?:es)?(?:\s+(?:po+h?|ho|pls|please|ko|naman|ba|dito|sa\s+inyo|here))*\s*[.!?]*\s*$/i.test(text || '')) return true;
  return /^\s*(?:(?:the|my|yung|ung|un|about|re)\s+)?(?:bonus|bunos|bonos|bonuz|bounus|bonous|bnus|bonis|bonsu)(?:es)?(?:\s+(?:po+h?|ho|pls|please|help|ko|naman|lang|lng|nga|ba|nyo|niyo|sana|maam|ma'?am|mam|sir|boss))*\s*[.!?]*\s*$/i.test(text || ''); // "Bunos lng poh", "Bonus nga poh" (ReqAI TKT-0755)
}
// A bare topic — "Pang deposito po", "for deposit", "sa withdrawal", "Deposit"
// — names the subject but not the concern (owner 2026-10-28, #85069: "Pang
// deposito po" got the deposit how-to steps + image; on prod the same bare
// word got the steps, a method question or a username ask at random). Probe
// first, the owner's question. Not here: the member's OWN problem ("my
// deposit", "deposit ko", "deposit problem") — that already says it, and the
// deposit / withdrawal flow asks what it needs.
export function bareMoneyTopic(text: string | null | undefined): 'deposit' | 'withdraw' | null {
  const m = /^\s*(?:(?:for|about|re|regarding|pang|para\s+sa|sa|tungkol\s+sa|concern\s+(?:sa|about))\s+)*(deposit\w*|depo|dep|cash\s*-?\s*in|top\s*-?\s*up|withdraw\w*|wd|cash\s*-?\s*out)(?:\s+(?:po|pls|please|naman|lang|sana))*\s*[.!?]*\s*$/i.exec(text || '');
  if (!m) return null;
  return /^(withdraw|wd|cash\s*-?\s*out)/i.test(m[1]!) ? 'withdraw' : 'deposit';
}
/** An unclear "why … deposit …" with no problem named ("Why deposit dialy
 *  please deposit is give", ReqAI TKT-0462 / #82838: got a saved Daily Free
 *  answer and the PayMaya deposit steps). Short, a why-word and a deposit word,
 *  and none of: not credited / can't / error / how / timing / amount / method
 *  — those have their own flows. → the owner's deposit probe (#85069). */
export function unclearDepositWhy(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.split(/\s+/).length > 10) return false;
  if (!/\b(why|bakit|bkt|bat)\b/i.test(t) || !/\b(deposit\w*|depo|cash\s*-?\s*in|top\s*-?\s*up)\b/i.test(t)) return false;
  // The member's OWN deposit ("deposit ko", "my deposit") is a real report → its flow.
  if (/\b(ko|koo|my|aking|akin|ako|mine|namin|q)\b/i.test(t)) return false;
  return !/\b(not|no|hindi|hinde|hnde|di|dipa|diko|wala|wla|nd|hnd|ayaw|can'?t|cannot|won'?t|pumasok|pomasok|depomasok|pasok|dumating|makita|nawala|wl|wal|timeout|try|zeros?|slow|instant\w*|credit\w*|received?|natanggap|error|fail\w*|how|paano|pano|tagal|long|minutes?|time|oras|minimum|maximum|min|max|limit|gcash|maya|paymaya|bank|qr|withdr\w*|bonus)\b|\d/i.test(t);
}
// "Ibalek nyo ung 100 na ipinasok ko sa laro" — give back the money I put into
// the game, with no reason (ReqAI TKT-0501 / #90963: got the deposit username
// ask). An amount + give-back + put-into-the-game, and no reason word (not
// arrived, gone, lost, error …, which have their own flows) → acknowledge and
// ask what happened (STAKE_RETURN_PROBE). The answer goes to its flow.
export function asksStakeReturn(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.split(/\s+/).length > 16) return false;
  if (!/\b(?:i|e)?bal[ie]k\w*|\bbalik(?:in|an)?\b|\breturn\b|\brefund\w*/i.test(t)) return false;
  // An amount, or "pera ko" (TKT-0501 re-test: "ibalik nyo ang pera ko na ipinasok sa laro").
  if (!/(?<![\d.,])\d{2,6}(?![\d])/.test(t) && !/\b(?:pera|money|funds?)\b/i.test(t)) return false;
  if (!/\b(?:i?p[ia]n?asok\w*|pinasok\w*|ipinasok\w*|ipanasok\w*|nilagay|deposit\w*|depo)\b/i.test(t)) return false;
  return !/\b(hindi|hinde|hnde|di|dipa|diko|wala|wla|not|no|nawala|nawawala|natalo|talo|lost|error|bug|glitch|stuck|loading|deadspin|scam\w*|dumating|pumasok|pomasok|credited|received|natanggap|withdr\w*|bonus|why|bakit|bkt|anymore|ayoko|quit|stop|tigil|titigil)\b|\bayaw\s+ko\s+na\b|\bdon'?t\s+want\s+to\s+play/i.test(t);
}
export const STAKE_RETURN_PROBE: Record<string, string> = {
  tl: 'Naiintindihan ko po na gusto ninyong maibalik ang perang ipinasok ninyo sa laro. Para po matulungan namin kayo nang tama, maaari ko po bang malaman kung ano ang nangyari — hindi po ba ito pumasok sa inyong balance, nawala habang naglalaro, o may iba pa pong dahilan? 😊',
  en: "I understand you'd like the money you put into the game returned. So we can help you properly, may I know what happened — did it not reach your balance, did it disappear while playing, or is there another reason? 😊",
};
// A bare "Paano maglaro" / "how to play" with no game or promo named (ReqAI
// TKT-0502 / #91005: got the Free Ball steps) → the basic steps to start
// (requester's wording). After our message about a promo or game, the same
// words mean that one, so they keep the normal answer.
export function bareHowToPlay(text: string | null | undefined, lastBot: string | null | undefined): boolean {
  const t = (text || '').toLowerCase().replace(/[?.!,]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!/^(?:(?:hi|hello|po|admin|maam|ma'am|sir|ask|lang|ko|ba|ano|ang|yung|sa|ng)\s+)*(?:paano|pano|panu|paanu|how)\s+(?:po\s+|ba\s+|ako\s+|do\s+i\s+|to\s+|can\s+i\s+)*(?:mag-?\s*laro|maglaro|maka\s*laro|makapaglaro|play|start\s+playing|maglaro\s+dito|mag\s+start)(?:\s+(?:po|dito|here|ba|sa\s+inyo|nito))*$/.test(t)) return false;
  return !/free\s*ball|free\s*spin|spin|sabong|bingo|slot|baccarat|fish|jili|pragmatic|daily\s*free|promo|bonus|game\s+\w+|laro(?:ng)?\s+\w+/i.test(lastBot || '');
}
export const HOW_TO_START_PLAYING: Record<string, string> = {
  en: 'To get started, you first need to register an account on our website. After registering, you can make a deposit using our available payment methods. Once your deposit is completed, you can choose from the various games available on our platform and start playing. Please remember that game outcomes are not guaranteed, and playing does not ensure earnings.',
  tl: 'Para makapagsimula, kailangan muna ninyong mag-register ng account sa aming website. Pagkatapos mag-register, maaari na kayong mag-deposit gamit ang aming mga available na payment method. Kapag nakumpleto na ang inyong deposit, maaari na kayong pumili mula sa iba\'t ibang laro sa aming platform at magsimulang maglaro. Paalala po na hindi garantisado ang resulta ng laro, at ang paglalaro ay hindi nagsisiguro ng kita.',
};
// "Ano nang Yari winmaya" / "what happened to your site?" — a vague opener
// with nothing to answer (ReqAI TKT-0505 / #86398: got the website link,
// matched on the brand name) → a probing question first.
export function bareWhatHappened(text: string | null | undefined, brand: string | null | undefined): boolean {
  const b = (brand || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  let t = (text || '').toLowerCase().replace(/[?.!,]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (b) t = t.replace(new RegExp(String.raw`\b${b}\b`, 'g'), 'BRAND');
  return /^(?:(?:hi|hello|hoy|uy|admin|po|ba|na)\s+)*(?:ano(?:\s+(?:na|ba))?\s*(?:ng|na|nang|ang)?\s*(?:ya+ri|nangyari|nangyayari|nang\s+yari|nangyare|nayari)|what(?:'s|\s+is)?\s+(?:happen(?:ed|ing)?|going\s+on|wrong))(?:\s+(?:po|ba|na|naman|sa|with|to|in|at|on|ng|nyo|niyo|ninyo|kayo|ito|dito|your|the|site|website|app|platform|BRAND|ulit))*$/.test(t);
}
// "Wala Hanggang ngayon" / "wala pa rin" as the opener — nothing to go on
// (ReqAI TKT-0511 / #86470: assumed a withdrawal) → the same probe.
export function bareStillNothing(text: string | null | undefined): boolean {
  const t = (text || '').toLowerCase().replace(/[?.!,]+/g, ' ').replace(/\s+/g, ' ').trim();
  // "Bakit wala pa" too (ReqAI TKT-0574 / #86482: assumed a withdrawal).
  // "Wala pdn pong balance" too (ReqAI TKT-0592 / #101849: got "we don't offer
  // loans" + Daily Free) — a bare balance / money noun at the end.
  return /^(?:(?:hi|hello|po|admin|maam|sir)\s+)*(?:(?:bakit|bkit|bkt|bat|why)\s+)?(?:wala|wla|wl)(?:\s+(?:pa|parin|padin|pdin|pdn|prin|prn))?(?:\s+(?:rin|din|po|pong|naman))*(?:\s+(?:balance|bal|pera|credits?|laman|load))?(?:\s+(?:hanggang|hangang|hangga|until)\s+(?:ngayon|ngaun|now))?(?:\s+po)?$|^(?:still\s+nothing|nothing\s+yet|still\s+none|until\s+now\s+nothing|still\s+no\s+(?:balance|credits?))(?:\s+po)?$/.test(t)
    && /hanggang|hangang|hangga|until|\bpa\b|parin|padin|pdin|pdn|prin|prn|\brin\b|\bdin\b|still|yet/.test(t);
}
// "Hoy Sabi NYU sa sunod na laro ..saan na?" — "you said …, where is it?" as
// the opener: a promise we can't see (ReqAI TKT-0513 / #91475: got a username
// ask) → the probe.
export function citesUnseenPromise(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.split(/\s+/).length > 20) return false;
  return /\bsabi\s+(?:po\s+)?(?:n(?:i)?yo|ninyo|nyu|niu|nio|nyo\s+po|mo|ng\s+(?:agent|cs|admin))\b|\byou\s+(?:said|told\s+me|promised)\b|\bpangako\s+(?:n(?:i)?yo|ninyo)\b/i.test(t)
    && /\b(saan|asan|nasaan|nasan|san\s+na|where|asa\s+na|sunod|next|kailan|when)\b/i.test(t)
    && !/\b(deposit\w*|withdr\w*|wd|cash\s*-?\s*(?:in|out)|bonus|cashback|rebate|ticket|tk\d|otp|code|password|username)\b/i.test(t);
}
// "Plsss assist me", "pa help po", "please help me" — help asked, nothing
// said yet (ReqAI TKT-0663 / #87219: got the screenshot + OTP ask before the
// member named the problem). Only the help words, polite fillers and
// address terms; any topic word ("help me to log in", "pls assist my otp")
// is not bare. → VAGUE_OPENER_PROBE as the chat's first message.
const HELP_WORD = String.raw`(?:assist(?:ance)?|help|tulong|tulungan|tulongan|pa-?assist|pa-?help|pahelp|patulong|matulungan)`;
const HELP_FILLER = String.raw`(?:me|my|us|naman|nmn|nman|po|ako|mo|nyo|niyo|mam|maam|ma'?am|sir|miss|please|pls+|plz|plss+|pl+s+|immediately|asap|now|lang|na|nga|pa|paki|pwede|puwede|can\s+you|could\s+you|need|i\s+need|kindly|ba|hello|hi|good\s+(?:morning|afternoon|evening|day))`;
const BARE_HELP_RE = new RegExp(String.raw`^\W*(?:${HELP_FILLER}\W*)*${HELP_WORD}(?:\W*${HELP_FILLER})*\W*$`, 'i');
export function bareHelpRequest(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return t.length > 0 && t.length <= 60 && BARE_HELP_RE.test(t);
}
// "may concern ako", "I have a concern", "may problema po ako" — a concern
// announced, nothing said about it yet (ReqAI TKT-0845 / #118921: sent three
// times, got "further inquiry?" then the promotion list). Any topic word
// ("may concern ako sa deposit") is not bare.
const CONCERN_WORD = String.raw`(?:concern|conern|concer|problem|problema|prob|issue|isyu|inquiry|inquire|query|question|tanong|katanungan|reklamo|complain|complaint)`;
const BARE_CONCERN_RE = new RegExp(String.raw`^\W*(?:${HELP_FILLER}\W*)*(?:(?:i\s+)?(?:have|got|has)(?:\s+(?:a|an|some))?|may|meron|merong|mayroon|mayron|me)\s+(?:(?:po|ako|akong|ko|kong|lang|sana|sanang|isang|1|ulit|pa|na|kasi|kc|nga)\s+)*${CONCERN_WORD}(?:\W*(?:${HELP_FILLER}|ko|ulit|sana|kasi|kc|here|po|lang))*\W*$`, 'i');
export function bareConcernStatement(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return t.length > 0 && t.length <= 60 && BARE_CONCERN_RE.test(t);
}
export const CONCERN_DETAILS_ASK: Record<string, string> = {
  en: 'May I kindly ask you to share more details about your concern so I can better understand your situation and provide the appropriate assistance?',
  tl: 'Maaari ko po bang hilingin na magbahagi kayo ng mas maraming detalye tungkol sa inyong concern upang mas maintindihan ko po ang inyong sitwasyon at maibigay ang angkop na tulong? 😊',
};
// "HOY", "uy", "oii", "psst" alone — a call for attention, nothing asked yet
// (ReqAI TKT-0846 / #118942: the reply echoed "Hoy po, …" back at the member).
export function bareCallOut(text: string | null | undefined): boolean {
  return /^\W*(?:(?:hoy+|hoi+|oy+|oi+|uy+|ui+|huy+|psst+|pst+|hey+\s+you)\W*)+(?:(?:po|admin|cs|sir|maam|ma'?am|mam|boss|lods|idol|ano\s+na|nandyan\s+ba|nandiyan\s+ba|andyan\s+ba|ba)\W*)*$/i.test((text || '').trim());
}
export const CALL_OUT_REPLY: Record<string, string> = {
  en: 'Hello! How may I assist you today? May I kindly ask what concern you would like us to help you with?',
  tl: 'Hello po! Paano ko po kayo matutulungan ngayon? Maaari ko po bang malaman kung ano ang concern na nais ninyong ipatulong sa amin? 😊',
};
// "Wala pa ang deposit ko", "di pa pumasok", "not yet in my account" — read
// only right after our "credited to your account as of …" reply (TKT-0875).
export function depositMissingAfterCredited(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 160) return false;
  if (/\b(?:withdr\w*|wd|cash\s*-?\s*out|bonus|promo\w*|otp|code|password)\b/i.test(t)) return false;
  if (/\b(?:salamat|slamat|thank\w*|thanks|ty|tnx|okay|ok|oks|sige)\b/i.test(t) && !/\b(?:wala|wla|hindi|hnd|di|not|nothing)\b/i.test(t)) return false;
  if (/\b(?:pumasok|pomasok|nakita|natanggap|received|credited|nareceive)\s+(?:na|ko\s+na)\b/i.test(t) && !/\b(?:wala|wla|hindi|hnd|di|not)\b/i.test(t)) return false;
  // "I still didn't recieve it" (ReqAI TKT-1068 / #153300: "didn't" is no "not" →
  // the receipt ask again, then "credited" again) — contracted negatives and "still".
  return /\b(?:wala|wla|hindi|hnd|di|not|no|missing|nasaan|asan|nasan|where|kulang|zero|0\.00|still|yet)\b|\b(?:did|have|has|do|does|is|was|ca|wo)n['’]?t\b/i.test(t);
}
export const DEPOSIT_CREDITED_STILL_MISSING: Record<string, string> = {
  en: "I understand that your deposit shows as credited, but you don't see it in your account yet. I'm sorry for the inconvenience. 🙏 I'm connecting you with a teammate who will check this for you — one moment please.",
  tl: 'Naiintindihan ko po na naka-credit na ang inyong deposit sa aming record, pero hindi pa po ninyo ito nakikita sa inyong account. Paumanhin po sa abala. 🙏 Iko-connect ko na po kayo sa isang teammate na magche-check nito. Sandali lang po.',
};
// The same ask said another way for a repeat (ReqAI TKT-0883 / #130601: the
// identical text twice sounded robotic); a third bare concern goes to a teammate.
export const CONCERN_DETAILS_REASK: Record<string, string> = {
  en: "I'd really like to help you with this. 😊 Could you tell me a little more about what happened — for example, is it about a deposit, a withdrawal, a promotion or your account?",
  tl: 'Gusto ko po talaga kayong matulungan dito. 😊 Maaari po bang ikuwento ninyo nang kaunti kung ano ang nangyari — halimbawa, tungkol po ba ito sa deposit, withdrawal, promotion o sa inyong account?',
};
export const CONCERN_STILL_UNSAID_HANDOFF: Record<string, string> = {
  en: "No worries — I'm connecting you with a teammate who can go through your concern with you. One moment please. 🙏",
  tl: 'Walang problema po — iko-connect ko na po kayo sa isang teammate na tutulong sa inyong concern. Sandali lang po. 🙏',
};
// "Any update po", "update?", "ano na po" with nothing else — a follow-up
// with no topic (ReqAI TKT-0857 / #130293: the AI assumed the deposit
// concern from an older chat, the member meant a withdrawal).
export function bareUpdateAsk(text: string | null | undefined): boolean {
  const t = (text || '').toLowerCase().replace(/[?.!,]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.split(' ').length <= 7 && /^(?:(?:hi|hello|po|admin|maam|ma'am|sir|good\s+(?:morning|afternoon|evening|day))\s+)*(?:any\s+(?:update|news|progress)s?|update(?:\s+(?:na|naman|ulit))?|follow\s*-?\s*up|ano\s+na(?:\s+(?:ang\s+)?update)?|ano\s+(?:ang\s+)?update|may\s+update(?:\s+na)?|kamusta\s+na|kumusta\s+na)(?:\s+(?:po|na|naman|ba|please|pls|admin|maam|sir|on\s+my\s+concern|sa\s+concern\s+ko))*$/.test(t);
}
export const FOLLOWUP_WHICH_ASK: Record<string, string> = {
  en: 'Thank you for following up! 😊 May I know which concern you would like an update on — a deposit, a withdrawal, or something else?',
  tl: 'Salamat po sa pag-follow up! 😊 Maaari ko po bang malaman kung aling concern ang nais ninyong ma-update — deposit, withdrawal, o iba pa?',
};
// ── ReqAI batch 2026-11-06 (TKT-0859..0884) ─────────────────────────────────
/** "Ayaw paden", "nag error", "hindi pa rin gumagana" — the deposit still not
 *  going through right after our deposit how-to (TKT-0859 / #119724: read as a
 *  withdrawal). Read only after that how-to. */
export function stillCantAfterHowTo(text: string | null | undefined): boolean {
  const t = (text || '').toLowerCase().replace(/[?.!,]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.split(' ').length <= 8 && /^(?:(?:po|admin|maam|sir|kaso|pero|eh|e)\s+)*(?:ayaw(?:\s+(?:pa\s*rin|parin|paden|padin|pdin|pa\s*din|talaga|gumana))?|hindi\s+(?:pa\s*rin|parin|padin)\s+(?:gumagana|gumana|pumasok|ma-?deposit)|di\s+(?:pa\s*rin|parin|padin)\s+(?:gumagana|gumana)|(?:nag\s*-?\s*)?error|may\s+error|still\s+(?:not\s+working|can'?t|cannot|error)|not\s+working|it\s+doesn'?t\s+work|failed|fail)(?:\s+(?:po|pa|rin|din|talaga|naman|ulit|eh|e))*$/.test(t);
}
export const DEPOSIT_ERROR_SCREENSHOT_ASK: Record<string, string> = {
  en: "I'm sorry the deposit still isn't going through. 🙏 Could you please send a screenshot of the error or the screen you see when you try to deposit, so I can check it for you?",
  tl: 'Paumanhin po at hindi pa rin po ito gumagana. 🙏 Maaari po bang magpadala kayo ng screenshot ng error o ng screen na nakikita ninyo kapag nagde-deposit, para ma-check ko po ito?',
};
/** "Number already registered" on a phone-number popup (TKT-0861 / #119756:
 *  only the username in the screenshot was acknowledged). E-wallet linking
 *  has its own answer (ewalletLinkedElsewhere). */
export function numberAlreadyRegisteredScreen(description: string | null | undefined): boolean {
  const d = description || '';
  return /\b(?:phone\s+)?number\s+(?:is\s+)?already\s+registered\b|\balready\s+registered\b[^.]{0,30}\bnumber\b/i.test(d)
    && !/\be-?\s?wallet\b|\b(?:add|link|bind)\w*\s+(?:a\s+)?(?:g-?\s?cash|(?:pay\s?)?maya)\b/i.test(d);
}
export const NUMBER_REGISTERED_REPLY: Record<string, string> = {
  en: 'Thank you for the screenshot. 😊 The message "Number already registered" means this phone number is already linked to an existing account, so it cannot be registered or added again. Please log in using that registered phone number instead. If you cannot access that account, let me know and I will connect you with a teammate.',
  tl: 'Salamat po sa screenshot. 😊 Ang mensaheng "Number already registered" ay nangangahulugang naka-link na po ang phone number na ito sa isang existing account, kaya hindi na po ito maaaring i-register o idagdag ulit. Mag-log in na lang po gamit ang registered phone number na iyon. Kung hindi po ninyo ma-access ang account na iyon, sabihin lang po at iko-connect ko kayo sa isang teammate.',
};
/** "its sees that, YOUR ACCOUNT ALRREADY LINK" — the member typed the
 *  "already linked" error (TKT-0862 / #109002) while talking about their
 *  GCash / PayMaya. `context` = their recent messages. */
export function typedEwalletAlreadyLinked(text: string | null | undefined, context = ''): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 160) return false;
  const linked = /\b(?:alr+e?a?dy|allready|na)\s*-?\s*(?:link(?:ed)?|registered|used|bound|binded)\b|\bnaka-?\s*link\s+na\b|\bnakalink\s+na\b|\bnaka-?\s*register\s+na\s+(?:sa\s+)?(?:ibang|iba)\b/i.test(t);
  // Removing / unlinking has its own answer; "the one I already linked" is not the error (60-day replay).
  if (/\b(?:tanggal\w*|remove|delete|unlink\w*|log\s*out|i\s+already\s+linked|that\s+i\s+(?:already\s+)?linked)\b/i.test(t)) return false;
  // The error itself: shown / said / another account.
  if (!/\b(?:said|says|sees|shows?|it\s+say|error|lumalabas|lumabas|nakalagay|sabi|daw|another|other|ibang|iba)\b/i.test(t) && !/^[^a-z]*[A-Z\s,']{12,}/.test(t)) return false;
  const wallet = /\be-?\s?wallet\b|\bg-?\s?cash\b|\b(?:pay\s?)?maya\b/i;
  return linked && (wallet.test(t) || wallet.test(context));
}
/** A tiny bonus amount complained about with no promotion named — "pabunos
 *  nyo na .o5" (TKT-0863 / #109208). */
export function lowBonusAmountNoPromo(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 220) return false;
  if (!/\b(?:pa-?)?(?:bonus|bunos|bonos|bonuses|reward|rewards|premyo|free\s*credit)\w*/i.test(t)) return false;
  return /(?:^|[\s₱p])(?:0?[.,][0o]?\d{1,2}|[.,][o0]\d)\b|\b\d+\s*(?:centavos?|sentimo|cents?)\b/i.test(t);
}
export const LOW_BONUS_WHICH_PROMO_ASK: Record<string, string> = {
  en: "I'm sorry for the disappointment. 🙏 May I know which promotion gave you that amount, so I can check how it works for you?",
  tl: 'Paumanhin po sa pagkadismaya. 🙏 Maaari ko po bang malaman kung aling promotion ang nagbigay ng halagang iyon, para ma-check ko po kung paano ito gumagana?',
};
export const LOW_BONUS_UNKNOWN_HANDOFF: Record<string, string> = {
  en: "Thank you. I'm connecting you with a teammate who will check that reward for you — one moment please. 🙏",
  tl: 'Salamat po. Iko-connect ko na po kayo sa isang teammate na magche-check ng reward na iyon. Sandali lang po. 🙏',
};
/** "Yang VIP po nawala" — the VIP feature missing / not opening (TKT-0865 /
 *  #109498 WINMAYA: the VIP button opens the ended Spin Wheel event page). */
export function vipFeatureMissing(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return t.length <= 160 && /\bvip\b/i.test(t)
    && /\b(?:nawala|wala\s+na|missing|disappear\w*|gone|hindi\s+(?:ko\s+)?(?:na\s+)?makita|di\s+(?:ko\s+)?(?:na\s+)?makita|can'?t\s+(?:find|see|open)|nasaan|asan|ayaw\s+(?:ma-?)?(?:open|bukas)|hindi\s+(?:ma-?)?(?:open|bukas))\b/i.test(t)
    // A VIP bonus / level / Spin Wheel question is not the feature missing (60-day replay).
    && !/\b(?:level|lvl|upgrade|rebate|cashback|bonus|bunos|bonos|natanggap|credited|paano|pano|how|only\s+for)\b/i.test(t);
}
export function vipMissingHandoff(lang: string, brand: string | null | undefined): string {
  const wm = /winmaya/i.test(brand || '');
  if (lang === 'tl') return wm
    ? 'Paumanhin po sa kalituhan. 🙏 Ang Spin Wheel event na binubuksan ng VIP button ay tapos na po at hindi na available sa aming site. Iko-connect ko na po kayo sa isang teammate na magche-check ng VIP page para sa inyo. Sandali lang po.'
    : 'Paumanhin po sa abala. 🙏 Iko-connect ko na po kayo sa isang teammate na magche-check ng VIP page para sa inyo. Sandali lang po.';
  return wm
    ? "I'm sorry for the confusion. 🙏 The Spin Wheel event that the VIP button opens has already ended and is no longer available on our site. I'm connecting you with a teammate who will check the VIP page for you — one moment please."
    : "I'm sorry for the inconvenience. 🙏 I'm connecting you with a teammate who will check the VIP page for you — one moment please.";
}
// Requester wording, verbatim (TKT-0867 / #109602) — redeeming a code, not the
// Secret Code promotion (that one keeps CODE_DEPOSIT_AMOUNT_REPLY, TKT-0786).
export const REDEEM_CODE_DEPOSIT_REPLY: Record<string, string> = {
  en: 'Before redeeming your code, we kindly ask that you ensure you have made at least one successful deposit of PHP 100 since your account was created. The deposit must also have been completed more than 24 hours before redeeming the code.\n\nYour reward will be credited to your account instantly and can be withdrawn anytime without any turnover requirements.',
  tl: 'Bago po i-redeem ang inyong code, siguraduhin po na nakagawa na kayo ng kahit isang successful na deposit na PHP 100 mula nang magawa ang inyong account. Kailangan din pong nakumpleto ang deposit nang higit sa 24 oras bago i-redeem ang code.\n\nAng inyong reward ay papasok agad sa inyong account at maaaring i-withdraw anumang oras nang walang turnover requirement.',
};
/** "magkano ba ang required na deposit para maunlock yan??" with no promotion
 *  named (TKT-0872 / #109810: got the deposit how-to). Codes have their own answer. */
export function depositToUnlockNoPromo(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200 || /\b(?:codes?|otp|withdr\w*|referr?al|refer|invite\w*)\b/i.test(t)) return false;
  return /\b(?:magkano|mag\s*kano|how\s+much|how\s+many|ilan|ilang|minimum|required|kailangan)\b/i.test(t)
    && /\b(?:deposit\w*|depo|cash\s*-?\s*in)\b/i.test(t)
    && /\b(?:unlock|ma-?unlock|maunlock|ma-?claim|claim\w*|makuha|ma-?activate|activate)\b/i.test(t);
}
export const PROMO_WHICH_FOR_DEPOSIT_ASK: Record<string, string> = {
  en: 'May I know which promotion you would like to unlock? 😊 Each promotion has its own conditions and minimum deposit, so I can give you the correct requirement.',
  tl: 'Maaari ko po bang malaman kung aling promotion ang nais ninyong ma-unlock? 😊 May kanya-kanyang kondisyon at minimum deposit po ang bawat promotion, para maibigay ko po ang tamang requirement.',
};
/** "Pakic-close na po yung vhen30 account" — closing / merging a duplicate
 *  account (TKT-0876 / #122620) → a teammate verifies both accounts. A quit
 *  vent ("delete ko na lang account ko") is handled before this. */
export function asksCloseAccount(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 900) return false;
  const close = /\b(?:close|closed|closing|i-?close|pa-?close|pakic-?close|paki-?close|isara|pasara|deactivate\w*|i-?deactivate|delete|i-?delete|pa-?delete)\b/i;
  // "remove the other account for withdrawal" is an e-wallet (TKT-0869, 60-day replay).
  if (/\baccount\s+(?:for|s|sa|ng)\s+withdraw\w*|\bwithdrawal\s+(?:number|account)\b|\b(?:g-?\s?cash|maya)\s+acc\w*\s+(?:is\s+)?link/i.test(t)) return false;
  const acct = /\b(?:account|acc|acct|accnt)\b/i;
  const dup = /\b(?:duplicate|duplicated|2nd|second|other|another|isa\s+pang|dalawang?|two|2)\s+(?:na\s+)?(?:account|acc|acct|accnt)s?\b|\b(?:account|acc)s?\s+(?:ko\s+)?(?:na\s+)?(?:dalawa|two|2)\b/i;
  return close.test(t) && acct.test(t) && dup.test(t) && !/\b(?:g-?\s?cash|(?:pay\s?)?maya|e-?wallet)\s+(?:account|acc)\b[^.]{0,20}$/i.test(t);
}
export const CLOSE_ACCOUNT_HANDOFF: Record<string, string> = {
  en: "I understand you'd like to close your other account and keep your main one. 🙏 I'm connecting you with a teammate who will verify both accounts and help you with this — one moment please.",
  tl: 'Naiintindihan ko po na nais ninyong i-close ang isa pang account at panatilihin ang main account ninyo. 🙏 Iko-connect ko na po kayo sa isang teammate na magve-verify ng parehong account at tutulong sa inyo dito. Sandali lang po.',
};
/** The member wants their OWN account deleted / deactivated / closed
 *  ("paano deactivate ang account ko", "delete my account") — ReqAI TKT-1029 /
 *  #148192: got the username ask. Not a duplicate / other account
 *  (asksCloseAccount → a teammate) and not an e-wallet account. */
export function asksDeleteOwnAccount(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 400) return false;
  if (asksCloseAccount(t)) return false;
  // An old / second account deleted to reuse the number on a new one, or two
  // accounts — a teammate's job, not the policy reply (60-day replay #140026, #36770).
  if (/\b(?:dalawa|dalawang|two|2|second|2nd|other|another|old|luma|lumang|new|bago|bagong)\s+(?:na\s+)?(?:account|acc|acct|accnt)s?\b|\b(?:gcash|maya)\s+(?:number|no)\b|\bmagamit\s+(?:ko\s+)?ulit\b/i.test(t)) return false;
  if (/\b(?:g-?\s?cash|(?:pay\s?)?maya|e-?wallet|bank)\s+(?:account|acc|acct)\b|\baccount\s+(?:for|sa|ng)\s+withdraw\w*|\bwithdrawal\s+account\b|\b(?:account|acc)\s+(?:number|no\.?|#)|\b(?:account|acc)\s+(?:sa|ng|in|on)\s+(?:g-?\s?cash|(?:pay\s?)?maya|bank)\b/i.test(t)) return false;
  const verb = String.raw`(?:delete|delet|i-?delete|pa-?delete|deactivate\w*|i-?deactivate|pa-?deactivate|deact|close|i-?close|pa-?close|isara|ipasara|burahin|tanggalin|tangalin|remove|unregister|terminate)`;
  const acct = String.raw`(?:account|acc|acct|accnt|akawnt)`;
  return new RegExp(String.raw`\b${verb}\b[^.?!]{0,30}\b${acct}\b|\b${acct}\b[^.?!]{0,20}\b${verb}\b`, 'i').test(t);
}
// Requester wording, verbatim (ReqAI TKT-1029, 2026-11-12); Tagalog translation ours.
export const ACCOUNT_DELETION_POLICY: Record<string, string> = {
  en: "We’re sorry to hear that you would like to delete or deactivate your account. However, please be informed that account deletion is currently unavailable in accordance with our platform policy.\n\n"
    + 'If you prefer not to use your account, you may simply stop accessing it or log out at any time. Please also note that accounts remaining inactive for six (6) months will be automatically deactivated by our system.\n\n'
    + 'We appreciate your understanding. Thank you!',
  tl: 'Ikinalulungkot po namin na nais ninyong i-delete o i-deactivate ang inyong account. Gayunpaman, ipinapaalam po namin na sa kasalukuyan ay hindi po available ang pag-delete ng account alinsunod sa patakaran ng aming platform.\n\n'
    + 'Kung ayaw na po ninyong gamitin ang inyong account, maaari po ninyong hindi na ito i-access o mag-log out anumang oras. Paalala rin po na ang mga account na hindi aktibo sa loob ng anim (6) na buwan ay awtomatikong ide-deactivate ng aming system.\n\n'
    + 'Salamat po sa inyong pag-unawa!',
};
/** "Birthday gift", "Ano ang aking matatanggap dahil birthday ko ngaun" (TKT-0877 / #109987). */
export function asksBirthdayBonus(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return t.length <= 200 && /\b(?:birthday|bday|b-day|berday|bertday|kaarawan)\b/i.test(t)
    && /\b(?:gift|bonus|bunos|reward|regalo|promo\w*|matatanggap|receive|get|meron|may|ano|freebie|treat|libre)\b|^\s*(?:happy\s+)?(?:birthday|bday)\s*(?:ko|po|gift)?\s*[!?.]*\s*$/i.test(t);
}
// Requester wording, verbatim (TKT-0877).
export const BIRTHDAY_BONUS_REPLY: Record<string, string> = {
  en: "We sincerely apologize, but the birthday bonus is currently not available on our site. However, please do not worry, as we have other exciting promotions that you can join.\n\nWe are happy to inform you that we have a Free Credit promotion called 'Daily Free,' where you have the chance to receive free credit of up to ₱888.\n\nWould you like to know more details about this promotion?",
  tl: "Taos-puso po kaming humihingi ng paumanhin, ngunit sa ngayon ay hindi pa available ang birthday bonus sa aming site. Gayunpaman, huwag po kayong mag-alala dahil marami pa po kaming ibang exciting na promotions na maaari ninyong salihan.\n\nIkinagagalak po naming ipaalam na mayroon kaming Free Credit promotion na tinatawag na 'Daily Free,' kung saan may pagkakataon kayong makatanggap ng free credit na hanggang ₱888.\n\nNais po ba ninyong malaman ang iba pang detalye tungkol sa promotion na ito?",
};
/** "Hindi ko makita ang link", "can't find the link" — the site link
 *  (TKT-0884 / #122912: kept getting the app download steps). */
export function cantSeeSiteLink(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 120 || /\b(?:download|apk|app|referr?al|refer|invite|register|sign\s*up|facebook|fb|telegram)\b/i.test(t)) return false;
  return /\b(?:hindi|hndi|di|can'?t|cannot|could\s*n'?t|wala)\s+(?:ko\s+|ako\s+|po\s+|pa\s+)*(?:makita|mahanap|maopen|ma-?open|mabuksan|see|find|open|access)\s+(?:po\s+)?(?:ang\s+|yung\s+|yong\s+|the\s+|your\s+|nyo\s+|ninyo\s+)?(?:link|website|site|url)\b|\b(?:nasaan|asan|nasan|where(?:'s|\s+is)?)\s+(?:po\s+)?(?:ang\s+|yung\s+|the\s+)?(?:link|website|url)\b/i.test(t);
}
/** "my concern is my widrawal", "withdrawal po concern ko" — the member says
 *  the topic is a withdrawal while another flow's question is open (TKT-0881 /
 *  #110931: kept the OTP purpose question). */
export function statesWithdrawalConcern(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 160) return false;
  const WD = String.raw`(?:withdraw\w*|widraw\w*|windraw\w*|withraw\w*|wd|cash\s*-?\s*out)`;
  if (/\b(?:how|paano|pano|button|ask\s+about|tanong|saan|where|minimum|limit)\b/i.test(t)) return false;
  // "my concern is my widrawal", "concern ko yung withdraw", "not my concern … withdrawal"
  if (new RegExp(String.raw`\b(?:my\s+concern\s+(?:is|was)|concern\s+ko\s+(?:ay\s+|po\s+)?(?:yung|ung|ang|is)?|not\s+my\s+concern|hindi\s+(?:yan|yun|iyan|iyon)\s+(?:ang\s+)?concern\s+ko)\b[^.?!]{0,40}\b${WD}\b`, 'i').test(t)) return true;
  // A bare "Yung mga windraw" / "withdrawal ko po" answering a question (≤ 4 words).
  // Possessive only: a bare "withdrawal" keeps the clarify-first question (60-day replay).
  return t.split(/\s+/).length <= 4 && (new RegExp(String.raw`^(?:(?:yung|ung|yong|mga|my)\s+)+(?:(?:mga|po)\s+)*${WD}(?:\s+(?:ko|po|ko\s+po|request))*\s*[.!?]*$`, 'i').test(t)
    || new RegExp(String.raw`^${WD}\s+ko(?:\s+po)?\s*[.!?]*$`, 'i').test(t));
}
export const RECEIPT_PURPOSE_ASK: Record<string, string> = {
  en: 'Thank you for the screenshot! 😊 May I know what concern you need help with regarding this transaction — a deposit, a withdrawal, or something else?',
  tl: 'Salamat po sa screenshot! 😊 Maaari ko po bang malaman kung ano ang concern ninyo tungkol sa transaksyong ito — deposit, withdrawal, o iba pa?',
};
/** "I cannot widraw.why", "467 pesos but cannot widraw" — the withdrawal itself
 *  fails (TKT-0901 / #123556: the rules four times) → a screenshot of the attempt.
 *  "not received / hindi dumating" is the not-arrived flow, not this. */
export function cantWithdrawAttempt(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.split(/\s+/).length > 14) return false;
  if (/\b(?:received?|dumating|pumasok|natanggap|arrive\w*|credited|how|paano|pano|minimum|turnover|link\w*|another|other|iba|number|same)\b/i.test(t)) return false;
  // "nd" / "hnd" / "hinde" = hindi (ReqAI TKT-1017 / #147666: "Bakit nd ako maka withdraw" got the withdrawal rules).
  return /\b(?:can'?t|cannot|can\s+not|unable\s+to|couldn'?t|hindi\s+(?:ako\s+|ko\s+)?(?:maka|makapag|ma)-?|(?:hinde|hnd|nd)\s+(?:ako\s+|ko\s+)?(?:maka|makapag)-?|di\s+(?:ako\s+|ko\s+)?(?:maka|makapag|ma)-?|ayaw\s+(?:ma-?)?)\s*(?:wd|withdraw\w*|widraw\w*|windraw\w*|withraw\w*|wthdraw\w*|mag-?withdraw|ma-?withdraw|cash\s*-?\s*out)\b/i.test(t);
}
export const WD_ATTEMPT_SCREENSHOT_ASK: Record<string, string> = {
  en: "I'm sorry you're having trouble withdrawing. 🙏 Could you please send a screenshot of what happens when you try to withdraw, including any error message shown, so I can check the issue for you?",
  tl: 'Paumanhin po at nahihirapan kayong mag-withdraw. 🙏 Maaari po bang magpadala kayo ng screenshot ng nangyayari kapag sinusubukan ninyong mag-withdraw, kasama ang anumang error message na lumalabas, para ma-check ko po ang problema?',
};
// ── ReqAI batch 2026-11-06b (TKT-0896 / 0898 / 0900) ────────────────────────
/** "Why there is no Gcash option in the deposit?", "wala lumalabas na gcash" —
 *  a deposit method missing from the deposit page (TKT-0900 / #123517: the
 *  deposit steps again and again) → a teammate checks maintenance / the account. */
export function depositMethodMissing(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200 || /\b(?:withdr\w*|widraw\w*|e-?wallet\s+(?:add|link))\b/i.test(t)) return false;
  const method = /\b(?:g-?\s?cash|(?:pay\s?)?maya)\b/i;
  const missing = /\b(?:no|wala|walang|missing|can'?t\s+(?:find|see)|cannot\s+(?:find|see)|hindi\s+(?:ko\s+)?(?:makita|mahanap)|di\s+(?:ko\s+)?(?:makita|mahanap)|not\s+(?:showing|available|there)|nawala|only\s+(?:pay\s?)?maya|panay\s+(?:pay\s?)?maya|no\s+more)\b/i;
  // Money not arriving is the deposit flow, not a missing option (60-day replay).
  if (/\b(?:pumasok|balance|nabawas|bawas|deduct\w*|receiv\w*|dumating|natanggap|record|history|receipt|resibo|nawala\s+(?:na\s+)?(?:yung|ang)?\s*(?:pera|reciept|receipt)|\d{2,})\b/i.test(t)) return false;
  return method.test(t) && missing.test(t) && /\b(?:option|options|section|channel|lumalabas|platform|method|choices?|available)\b/i.test(t);
}
export const DEPOSIT_METHOD_MISSING_HANDOFF: Record<string, string> = {
  en: "I'm sorry, the payment method may be temporarily unavailable (for example, under maintenance). 🙏 I'm connecting you with a teammate who will check the deposit channel for you — one moment please.",
  tl: 'Paumanhin po, maaaring pansamantalang hindi available ang payment method (halimbawa, may maintenance). 🙏 Iko-connect ko na po kayo sa isang teammate na magche-check ng deposit channel para sa inyo. Sandali lang po.',
};
/** A payment error on the screenshot — "unable to process", a failed cash-in
 *  (TKT-0898 / #112922: read back as a receipt) → a teammate. */
// The site's "Too long, reduce to 13 characters or less" on the register /
// login screen (ReqAI TKT-1069 / #153557: got the OTP name / phone / telco
// ask). The username has a 4–13 letters-and-numbers rule; the reply is the
// team's own answer from that chat.
// "Oh I'm trying to withdraw", "I want to withdraw", "gusto ko mag withdraw",
// "di pa ako nag withdraw" — the member wants to MAKE a withdrawal, none is
// missing (ReqAI TKT-1070 / #153581: the missing-WD no-match steps asked for
// the username again although the BO had found the account by its email).
// Not when a problem is named (not received / pending / error / can't …).
/** Sharing a losing experience that mentions withdrawing — "di pa ako naka pag
 *  withdraw lalo pag rebate", "walang problem sa pag withdraw ang problema ay
 *  paano makaka pag withdraw kong laging simot" (ReqAI TKT-1109 / #157008: got
 *  the withdrawal steps twice). Not a how-to → acknowledge + ask the concern. */
export function wdLossExperience(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 240) return false;
  if (!/\b(?:with\s*draw\w*|withdraw\w*|wi-?\s*withdraw\w*|wd|cash\s*-?\s*out)\b/i.test(t)) return false;
  if (/\b(?:not\s+(?:yet\s+)?(?:received|credited)|pumasok|pumapasok|dumating|natanggap|pending|delay\w*|rejected|cancel\w*|reject\w*|username|resibo|receipt|turnover|minimum|min)\b/i.test(t)) return false;
  return /\bwalang\s+problem\w*\s+sa\s+(?:pag\s*-?\s*)?(?:wi\s*-?\s*)?withdraw|\b(?:laging|lagi|palaging|always)\s+(?:simot|ubos|talo|natatalo|los\w*)|\bsimot\b|\b(?:hindi|di)\s+(?:naman\s+)?lumusot\b|\b(?:lalo|lalong)\s+(?:pag|kapag|kung)\s+(?:rebate|bonus|bunos)\b|\bwalang\s+(?:kapana\s*-?\s*)?panalo\b/i.test(t);
}
export function wantsToWithdrawNow(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 120) return false;
  if (/\b(?:not\s+(?:yet\s+)?(?:received|credited|arriv\w*)|didn'?t|hasn'?t|haven'?t\s+received|pumasok|pending|delay\w*|tagal|matagal|error|can'?t|cannot|unable|ayaw|failed|rejected|cancel\w*|reject\w*|how|paano|pano|bakit|why)\b/i.test(t)) return false;
  if (wdLossExperience(t)) return false;
  const wd = String.raw`(?:with\s*draw|withdraw|wi-?withdraw|wd|cash\s*-?\s*out)`;
  return new RegExp(String.raw`\b(?:i'?m\s+trying\s+to|i\s+am\s+trying\s+to|i\s+want\s+to|i\s+wanna|i'?d\s+like\s+to|gusto\s+ko\s+(?:na\s+|po\s+|sana\s+)*(?:mag-?\s*|ma-?\s*)?|mag-?\s*${wd}\s+pa\s*lang|(?:hindi|di)\s+pa\s+(?:po\s+)?(?:ako\s+|ko\s+)?(?:po\s+)?(?:nag-?\s*|naka-?\s*(?:pag-?\s*)?))\s*${wd}\b`, 'i').test(t);
}
export function fieldTooLongScreen(description: string | null | undefined): boolean {
  const d = description ?? '';
  return /\btoo\s+long\b[^.\n]{0,40}\b\d{1,2}\s+characters?\b|\breduce\s+to\s+\d{1,2}\s+characters?\b|\b(?:maximum|max)\s+(?:of\s+)?\d{1,2}\s+characters?\b/i.test(d)
    && /\b(?:regist\w*|sign\s*-?\s*up|log\s*-?\s*in|login|username|user\s*name|account)\b/i.test(d);
}
export const USERNAME_TOO_LONG_REPLY: Record<string, string> = {
  en: 'Thank you for the screenshot. 😊 Your username is too long. Please re-enter your username using 4–13 letters and numbers only, with no spaces. Example: Abcde1234',
  tl: 'Salamat po sa screenshot. 😊 Masyado pong mahaba ang inyong username. Mangyaring i-enter muli ang inyong username gamit ang 4–13 letra at numero, nang walang anumang espasyo. Halimbawa: Abcde1234',
};
export function paymentErrorScreen(description: string | null | undefined): boolean {
  // A thread of several receipts with one failed cash-in is not the error screen (TKT-0860 asks first).
  if (/\b(?:several|multiple|receipts|received\s+amounts|incoming|successful\s+(?:receipts|incoming|payment\s+of))\b/i.test(description ?? '')) return false;
  return /\bunable\s+to\s+process\b|\bfailed\s+(?:cash-?\s*in|transaction|payment|transfer)\b|\btransaction\s+failed\b/i.test(description ?? '');
}
export const PAYMENT_ERROR_HANDOFF: Record<string, string> = {
  en: "Thank you for the screenshot. 🙏 It shows the transaction could not be processed, so I'm connecting you with a teammate who will check it for you — one moment please.",
  tl: 'Salamat po sa screenshot. 🙏 Makikita po rito na hindi na-process ang transaksyon, kaya iko-connect ko na po kayo sa isang teammate na magche-check nito. Sandali lang po.',
};
/** "Nag deposit ako sa lumabas na 'try the new slot' … hindi ko na makita" — a
 *  deposit made through a pop-up / box that is gone now (TKT-0896 / #112743). */
export function depositViaPopupGone(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return t.length <= 400 && /\b(?:nag-?\s*deposit|deposited|nagdeposit|nakapag-?\s*deposit)\b/i.test(t)
    && /\b(?:lumabas|pop-?\s*up|box|banner|ads?|offer)\b/i.test(t)
    && /\b(?:hindi\s+ko\s+na\s+makita|di\s+ko\s+na\s+makita|nawala|wala\s+na|can'?t\s+find|gone|disappear\w*|saan|where)\b/i.test(t);
}
export const DEPOSIT_POPUP_HANDOFF: Record<string, string> = {
  en: "I understand you deposited through the offer box that has since disappeared. 🙏 I'm connecting you with a teammate who will check that deposit and offer for you — one moment please.",
  tl: 'Naiintindihan ko po na nag-deposit kayo sa offer box na nawala na. 🙏 Iko-connect ko na po kayo sa isang teammate na magche-check ng deposit at offer na iyon para sa inyo. Sandali lang po.',
};
// ── ReqAI TKT-0908 / TKT-0909 ───────────────────────────────────────────────
/** "phingi naman pang depusit kahit 100", "sabi ninyo mag bbigay kayo kaya ako
 *  nag register" — asking us for free deposit money / credit (TKT-0908 /
 *  #123706: only "we can't give money") → acknowledge + the Daily Free offer. */
export function asksForFreeMoney(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 260) return false;
  // Money back / winnings / rewards / cashback have their own answers (60-day replay).
  if (/\b(?:back|ibalik|balik|winning\w*|panalo|manalo|nanalo|reward\w*|cash\s*-?\s*back|refund|withdr\w*|widrow\w*|pera\s+ko|my\s+money|scatter|spin|free\s+ko|bonus\s+code|secret\s+code)\b/i.test(t)) return false;
  const ask = /\b(?:p(?:a)?h?ingi|phingi|pahingi|penge|pengi|hingi|humingi|bigyan|bigay\w*|give\s+me|pa-?load|pautang|utang|loan|libre(?:ng)?|wala\s*(?:po\s*)?(?:ba|pobang|pong|bang)?)\b/i.test(t)
    && /\b(?:pang\s*-?\s*dep\w*|pangdep\w*|depusit|pang\s*-?\s*laro|panglaro|panlaro|pang\s*-?\s*taya|kahit\s+\d+)\b/i.test(t);
  // "pautang ina mo" is a curse, not a loan (60-day replay).
  if (/\b(?:games?|slots?|ace|kunat|manlang|scatter)\b/i.test(t)) return false; // payout vents, not a request
  if (/\bpautang\s*ina\w*|\bina\s*(?:mo|nyo|niyo|nyu)\b|\bputang|\bgago|\bbulok/i.test(t)) return false;
  const loan = /\b(?:pautang|loan)\b/i.test(t) && /\b(?:po|pwede|puwede|can|ako|pang|puhunan|babayaran)\b/i.test(t);
  const promised = /\b(?:sabi|sabih|said|promise\w*|pangako)\b/i.test(t) && /\b(?:mag\s*-?\s*b+i?bigay|magbibigay|bibigyan|nagbibigay|give|free)\b/i.test(t) && /\b(?:regist\w*|nag\s*-?\s*register|sign\s*up)\b/i.test(t);
  return ask || loan || promised;
}
export const FREE_MONEY_ALTERNATIVE_REPLY: Record<string, string> = {
  en: "I understand your disappointment, and I'm sorry that we can't give deposit money or credits directly. 🙏 However, we have a Free Credit promotion called 'Daily Free', where you have the chance to receive free credit of up to ₱888 to play on our site.\n\nWould you like me to explain how it works and how to claim it?",
  tl: "Naiintindihan ko po ang inyong pagkadismaya, at paumanhin po na hindi kami makakapagbigay ng pera o credit para sa deposit. 🙏 Gayunpaman, mayroon po kaming Free Credit promotion na tinatawag na 'Daily Free,' kung saan may pagkakataon kayong makatanggap ng free credit na hanggang ₱888 para makapaglaro sa aming site.\n\nNais po ba ninyong ipaliwanag ko kung paano ito gumagana at paano ito i-claim?",
};
/** "Go close", "close chat", "isara na", "end chat" — closing the CHAT, not the
 *  account (TKT-0909 / #124228: got the account-deletion username ask). */
export function asksToCloseChat(text: string | null | undefined): boolean {
  const t = (text || '').toLowerCase().replace(/[.!?,]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.split(' ').length <= 6 && /^(?:(?:no|hindi|ok|okay|sige|please|pls|po|go|just)\s+)*(?:close|end|isara|tapusin|i-?close|pa-?close)(?:\s+(?:na|the|ang|yung|this|po|now|please|pls))*(?:\s+(?:chat|convo|conversation|usapan))?(?:\s+(?:na|po|now|please|pls))*$/.test(t);
}
// Requester wording, verbatim (TKT-0909).
export const CLOSE_CHAT_CONFIRM: Record<string, string> = {
  en: 'May I kindly confirm if you would still like to continue with our assistance, or would you prefer to close the chat? We are happy to assist you if you need any further help. 😊',
  tl: 'Maaari ko po bang makumpirma kung nais pa ninyong magpatuloy sa aming tulong, o mas gusto na po ninyong isara ang chat? Masaya po kaming tumulong kung may kailangan pa kayo. 😊',
};
// ── Guard: withdrawal rules / how-to sent for a withdrawal PROBLEM ───────────
// AI Error review 2026-10-31..11-06 (owner OK 2026-11-06): the most frequent
// wrong answer — a member reports a withdrawal problem ("bakit ndi pa naka
// rating un withdraw ko", "Withdrawal problem", "I cannot withdraw") and the
// generated / retrieved reply is the general rules (min ₱100, 1x turnover) or
// the how-to steps. Guard context: replaces only that reply, only for a
// problem report. False trigger: a rules question worded as a complaint —
// it gets the username ask, which a teammate can still answer. Bypass: a
// how / minimum / turnover question keeps the rules.
export function isWithdrawalRulesReply(reply: string | null | undefined): boolean {
  const r = reply || '';
  return /minimum withdrawal (?:amount )?is php ?100|minimum (?:na )?withdrawal (?:po )?ay php ?100|ang minimum (?:po )?ay php ?100|1x turnover|steps to perform a withdrawal|para makapag-?withdraw via gcash|select ['‘’]?withdraw['‘’]?/i.test(r)
    && !/\busername\b/i.test(r);
}
export function reportsWithdrawalProblem(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 240) return false;
  const wd = /\b(?:withdraw\w*|widraw\w*|windraw\w*|withraw\w*|wthdraw\w*|witdraw\w*|wd|cash\s*-?\s*out|winidraw\w*|wedr[oa]\w*|widr[oa]\w*)\b/i.test(t);
  if (!wd) return false;
  // A rules / how-to question keeps its answer; so does looking for the Withdraw
  // button ("I can't find the wd function" — the steps ARE the answer) and
  // "pumasok naman" (it arrived). 60-day replay.
  if (/\b(?:find|hanap\w*|makita|nakita|button|function|feature|option|menu|try\s+lng|try\s+lang)\b|\bpumasok\s+(?:na|nmn|naman|din)\b/i.test(t)) return false;
  // A rules / how-to question keeps its answer.
  if (/\b(?:how\s+(?:to|do|can)|paano|pano|minimum|min\.?|magkano|how\s+much|turnover|requirement|fee|limit|ilang\s+beses|what\s+is|ano\s+(?:ang|po\s+ang)\s+(?:minimum|requirement))\b/i.test(t)) return false;
  return /\b(?:not\s+(?:yet\s+)?(?:received|credited|arrived|reflect\w*)|haven'?t|hasn'?t|didn'?t|can'?t|cannot|unable|why|bakit|bkit|bat|problem\w*|issue|concern|follow\s*-?\s*up|status|update|pending|delay\w*|tagal|hindi|hnd|ndi|di|wala|wla|dpa|pa\s+rin|parin|padin|still|naka\s*-?\s*rating|nakarating|dumating|pumasok|natanggap|nareceive|ano\s+na|asan|nasaan|nasan|where)\b/i.test(t);
}
// ── Guard: deposit how-to sent for a deposit PROBLEM (AI Error review 2026-11-06) ──
export function isDepositHowToReply(reply: string | null | undefined): boolean {
  const r = reply || '';
  return /steps on how to deposit|steps para mag-?deposit|go to deposit and select|pumunta sa deposit at piliin|minimum deposit:? php ?50/i.test(r) && !/\busername\b/i.test(r);
}
export function reportsDepositProblem(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 240) return false;
  if (!/\b(?:deposit\w*|depo|dep[oi]sit\w*|cash\s*-?\s*in|top\s*-?\s*up|nag-?\s*cash\s*-?\s*in)\b/i.test(t)) return false;
  // A how-to / method / minimum question, looking for the button, or a bonus / code
  // question keeps its own answer (60-day replay).
  if (/\b(?:how\s+(?:to|do|can)|paano|pano|minimum|min\.?|magkano|how\s+much|method|option|find|hanap\w*|makita|button|where\s+(?:can|do)|(?<!qr\s)code|bonus|promo\w*|daily\s+free|unlock|claim\w*|nanalo|panalo|manalo|talo|natalo|win|won|lose|lost)\b/i.test(t)) return false;
  return /\b(?:not\s+(?:yet\s+)?(?:received|credited|reflect\w*|arrived)|haven'?t|hasn'?t|didn'?t|why|bakit|bkit|bat|problem\w*|issue|pending|delay\w*|tagal|hindi|hnd|ndi|di|wala|wla|pa\s+rin|parin|still|pumasok|pumapasok|dumating|natanggap|nabawas|bawas|deduct\w*|nawala|missing|follow\s*-?\s*up|status|update)\b/i.test(t);
}
/** "Noy 169" — a handle split by a space where a username is expected
 *  (ReqAI TKT-1104 / #159601: read as a username, then the missing-credit
 *  questions; later a teammate without a BO check). A username has no
 *  spaces (owner 2026-10-25, #64219) → ask for the correct one. */
export function spacedHandle(text: string | null | undefined): string | null {
  const m = /^\s*([A-Za-z][A-Za-z0-9._]{1,20})\s+(\d{1,8})(?:\s+po)?\s*[.!]*\s*$/i.exec(text || '');
  if (!m) return null;
  if (/^(?:cash|out|withdraw\w*|wd|deposit\w*|depo|php|p|pesos?|piso|gcash|maya|paymaya|sa|ko|po|ng|nag|mga|last|hm|hmm|ok|okay|yes|no|oo|opo|sige|free|bonus|code|level|vip|day|days|araw|top|page|game|spin|x|na|pa|lang|only|about|around|mga|bale|total|amount|halaga|balance|bal|load|less|more|minus|plus|loss|lost|talo|won|win|panalo|php\.)$/i.test(m[1]!)) return null;
  return `${m[1]} ${m[2]}`;
}
// A name with a space answering the username ask (ReqAI TKT-0919 / #135575:
// requester wording) — a username has no spaces, so it is never found.
export function nameNotFoundReply(lang: string, name: string): string {
  const n = name.trim().slice(0, 40);
  return lang === 'tl'
    ? `Paumanhin po, ngunit matapos naming i-check, wala po kaming nakitang account na may username na "${n}". Maaari po bang ibigay ang tamang username? Makikita po ang inyong username (Login ID) sa "Profile" page, sa ilalim ng "Personal na Impormasyon". 😊`
    : `We're sorry, but after checking, we couldn't find an account with the username "${n}". Could you please provide your correct username? Your username (Login ID) is shown on the "Profile" page under "Personal Information". 😊`;
}
/** A promotion / event prize screen ("RACE RESULT … You won ₱2 … credited 12–1 PM")
 *  sent about a bonus (ReqAI TKT-0918 / #135475: only "what is your concern?") →
 *  name the event, the username, then a teammate. Returns the event name or null. */
export function eventPrizeScreen(description: string | null | undefined): string | null {
  const d = description || '';
  if (/\b(?:receipt|transaction\s+(?:details|history)|withdraw\w*|deposit\w*)\b/i.test(d)) return null;
  if (!/\b(?:you\s+won|won\s+₱|prize|reward|congrat\w*)\b/i.test(d)) return null;
  // Animal Race only: Pumpkin Patch / Halloween has its own owner flow (PUMPKIN_ASK, 2026-10-26).
  if (/\bpumpkin|halloween/i.test(d)) return null;
  const m = d.match(/\b(animal\s+race|race\s+result)\b/i);
  if (m && /race\s+result/i.test(m[1]!)) return 'Animal Race';
  return m ? m[1]!.replace(/\b\w/g, (c) => c.toUpperCase()) : null;
}
export function eventPrizeUsernameAsk(lang: string, event: string): string {
  return lang === 'tl'
    ? `Salamat po sa screenshot! 😊 Nakikita ko po na ito ay tungkol sa inyong premyo sa ${event} event. Maaari ko po bang hingin ang inyong username para ma-check ng isang teammate ang inyong premyo?`
    : `Thank you for the screenshot! 😊 I can see this is about your ${event} event prize. May I have your username so a teammate can check your prize for you?`;
}
/** "Certainly 😊 Our website is fully licensed…" / "Tiyak 😊 Ang aming site…" — the
 *  Codary legit answer's opener reads as agreeing with "Scammer" (ReqAI TKT-0925 /
 *  #136680). Every outgoing reply gets the requester's wording instead. */
export function softenLegitOpener(text: string): string {
  return text
    .replace(/\b(?:Certainly|Of course|Absolutely|Sure)\s*(?:😊|!|,)?\s*Our (website|site)\b/g, 'We would like to assure you that our $1')
    .replace(/\b(?:Tiyak|Siyempre|Oo naman)\s*(?:po)?\s*(?:😊|!|,)?\s*Ang aming site\b/g, 'Nais po naming ipabatid na ang aming site');
}
export const VAGUE_OPENER_PROBE: Record<string, string> = {
  tl: 'Upang mas mabigyan po kayo ng maayos na tulong, maaari ko po bang malaman ang mas detalyadong impormasyon tungkol sa inyong concern? 😊',
  en: 'In order to provide you with better assistance, may I know more detailed information about your concern? 😊',
};
// "Sabi po kasi pag mag-registered may 5h", "Naka-registered na po ako tapos wala
// pa naman dumating na 5h" — the sign-up bonus (ReqAI TKT-0521 / TKT-0523: got
// the registration OTP flow) → a live agent (requester).
export function registrationBonusClaim(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200) return false;
  return /\b(?:regist\w*|mag-?regist\w*|nag-?regist\w*|naka-?regist\w*|sign\s*-?\s*up|rehistro)\b/i.test(t)
    && /\b(?:5h|[1-9]\d{1,3}|bonus|reward|premyo|libre|free\s+credit|sign\s*-?\s*up\s+bonus|welcome\s+bonus)\b/i.test(t)
    && !/\b(?:otp|0tp|code|verification|sms)\b/i.test(t)
    && !/\b(?:how|paano|pano|panu|is\s+there|meron\s+ba|may\s+ba)\b/i.test(t)
    && /\b(?:sabi|said|promised|wala\s+pa|wla\s+pa|hindi\s+(?:pa\s+)?(?:dumating|pumasok|natanggap|nakuha)|di\s+(?:pa\s+)?(?:dumating|pumasok)|dumating|natanggap|didn['’]?t\s+(?:receive|get)|not\s+(?:yet\s+)?(?:received|credited)|where\s+is|nasaan|asan|may\s+(?:5h|[1-9]\d{1,3}))\b/i.test(t);
}
export const REGISTRATION_BONUS_HANDOFF: Record<string, string> = {
  en: "Thank you for the details! 🙏 I'm connecting you with a teammate who will check your sign-up bonus for you — one moment please.",
  tl: 'Salamat po sa detalye! 🙏 Iko-connect ko na po kayo sa isang teammate na magche-check ng inyong sign-up bonus. Sandali lang po.',
};
// Owner wording (2026-10-28, #85069); the withdrawal one swaps the topic word.
export const MONEY_TOPIC_PROBE: Record<'deposit' | 'withdraw', Record<string, string>> = {
  deposit: {
    tl: 'Upang mas mabigyan po kayo ng maayos na tulong, maaari ko po bang malaman ang mas detalyadong impormasyon tungkol sa inyong concern sa deposito?',
    en: 'In order to provide you with better assistance, May I know more detailed information about your concern?',
  },
  withdraw: {
    tl: 'Upang mas mabigyan po kayo ng maayos na tulong, maaari ko po bang malaman ang mas detalyadong impormasyon tungkol sa inyong concern sa withdrawal?',
    en: 'In order to provide you with better assistance, May I know more detailed information about your concern?',
  },
};
// A complaint about what Free Balls give — "free balls always 0", "sinasadya
// na tumama sa butata" (rigged to land on the blank), "walang napapanalo sa free
// ball" (owner 2026-10-28, #84562: answered "we don't have that promotion").
// Answered with Codary's own line: the amount is random, up to PHP 188.
export function freeBallResultComplaint(text: string | null | undefined): boolean {
  const t = text || '';
  if (!/\b(free|refer)\s*-?\s*balls?\b/i.test(t)) return false;
  return /\b(0|zero|0\.00|wala|walang|butata|blank|empty|sinasadya|sadya|daya|madaya|dinadaya|rigged|cheat\w*|scam|always|palagi|lagi|never|talo|natalo|tumama|tumatama|bakit|why|lowest|pinakamaliit|maliit|small|puro|nothing|wla)\b/i.test(t);
}
// A bonus tied to a time or occasion we have no promotion for — "Every end of
// the month po may bunos poba", "monthly bonus", "may bonus ba pag sweldo / pasko"
// (owner 2026-10-28, #85352: got the promo list twice and a "which promo?"
// question). We can't tell what they saw, so a screenshot of it first.
// Not here: our own promos named (cashback — incl. weekly cashback —, daily
// free, free spin…: SPECIFIC_PROMO in gate.ts) and birthday (namesUncoveredPromo).
const BONUS_WORD = String.raw`(?:bonus|bonuses|bunos|bonos|bonuz|bounus|promo|promos|promotion|reward|rewards|premyo|incentive)`;
const UNLISTED_WHEN_RE = /\b(end\s+of\s+(the\s+)?month|month\s*-?\s*end|every\s+month|each\s+month|monthly|buwan\s*-?\s*buwan|kada\s+buwan|bawat\s+buwan|katapusan(\s+ng\s+buwan)?|kinsenas|sweldo|payday|pay\s+day|anniversary|christmas|xmas|pasko|new\s+year|bagong\s+taon|holiday|every\s+week|kada\s+linggo|lingguhan)\b/i;
export function asksUnlistedBonus(text: string | null | undefined, knownPromo: (t: string) => boolean): boolean {
  const t = text || '';
  return new RegExp(String.raw`\b${BONUS_WORD}\b`, 'i').test(t) && UNLISTED_WHEN_RE.test(t) && !knownPromo(t);
}
/** "Iba po tinutukoy ko", "not that one", "something else" right after our promo list. */
const isOurPromoList = (b: string): boolean => /daily\s*free/i.test(b) && /cash\s*back/i.test(b) && /free\s*spin/i.test(b);
export function rejectsPromoList(text: string | null | undefined, lastBot: string | null | undefined): boolean {
  const b = lastBot || '';
  const listed = isOurPromoList(b);
  const t = (text || '').trim();
  return listed && t.split(/\s+/).length <= 8
    && /\b(iba|hindi\s+(yan|yun|iyan|iyon|ganyan|po\s+yan)|wala\s+(dyan|diyan|jan)|not\s+(that|those|these|any|it)|something\s+else|other\s+(one|bonus|promo)|none\s+of\s+(them|these|those))\b/i.test(t);
}
/** "yung 268" right after our promo list — an amount that none of the listed
 *  promos shows (ReqAI TKT-0495 / #90712: got the 21+ block, then nothing on
 *  the promo) → which promo is it? a screenshot (BONUS_SCREENSHOT_ASK). Short
 *  replies only; a list number ("yung 2") or a listed amount ("888") is a pick
 *  from our list, not this. */
export function picksUnlistedAmount(text: string | null | undefined, lastBot: string | null | undefined): boolean {
  const b = lastBot || '';
  const t = (text || '').trim();
  if (!isOurPromoList(b) || !t || t.split(/\s+/).length > 6) return false;
  const amounts = (t.match(/(?<![\d.])\d{1,3}(?:,\d{3})+(?![\d,])|(?<![\d.,])\d{3,}(?![\d,])/g) ?? []).map((x) => x.replace(/,/g, ''));
  if (!amounts.length) return false;
  const listedAmounts = new Set((b.match(/\d[\d,]*/g) ?? []).map((x) => x.replace(/,/g, '')));
  return amounts.every((x) => !listedAmounts.has(x));
}
// A bonus / prize the member saw (won, got) then lost to a glitch: "nakuha ko
// bonus 7,000 plus tapos loading", "Nakuha ko 7,000 tapos nag log … try next
// time", "Pa check ng claim Bakit 0" (ReqAI TKT-0449 / #88329: got the
// complaint probe, then Daily Free answers). An amount or a won/got word, plus
// a glitch / zero word. The ask's screenshot goes to a teammate (the
// bonus-screenshot step in the pipeline). False trigger: "try next time" shown
// on a normal losing spin — the member still gets the screenshot ask, a
// teammate looks.
const GLITCH_RE = /\b(loading|nag-?\s*load(?:ing)?|nag-?\s*lag|lag|nag-?\s*hang|na-?\s*stuck|stuck|error|nawala|try\s+next\s+time|bakit\s+0|naging\s+0|zero|almost)\b/i;
const GOT_PRIZE_RE = /\b(nakuha|na-?\s*kuha|nanalo|panalo|won|win|got|lumabas|tumama|claim\w*)\b/i;
export function bonusClaimGlitch(text: string | null | undefined): boolean {
  const t = text || '';
  const amountOrBonus = /\b(\d{1,3}(?:,\d{3})+|\d{3,})\b/.test(t) || new RegExp(String.raw`\b${BONUS_WORD}\b|\bspin\b`, 'i').test(t);
  if (t.length > 250) return false; // pasted adverts ("…Amazon CashBack … 1-Click Install")
  // "wala kayong binibigay na panalo", "maski isa" — no win at all is a loss vent, not a lost prize.
  if (/\b(wala|walang|no|never|hindi|di)\b[^.?!]{0,40}\b(panalo|win|wins|tumama|binibigay)\b|\b(maski|ni)\s+isa\b/i.test(t)) return false;
  return amountOrBonus && GOT_PRIZE_RE.test(t) && GLITCH_RE.test(t) && !/\b(deposit\w*|withdr\w*|withraw\w*|widraw\w*|witjdraw\w*|cash\s*-?\s*in)\b/i.test(t);
}
export const BONUS_GLITCH_ASK: Record<string, string> = {
  tl: 'Paumanhin po sa nangyari, naiintindihan ko po kung gaano ito nakakainis. 🙏 Para masuri po namin ito, maaari po bang magpadala kayo ng screenshot ng bonus o resulta na lumabas, o ng error na nakita ninyo? Ipapasa ko po ito sa isang teammate para ma-check.',
  en: "I'm sorry about what happened, I understand how frustrating that is. 🙏 So we can check it, may I kindly ask for a screenshot of the bonus or result that appeared, or of the error you saw? I'll pass it to a teammate to check.",
};
// A code our platform does not offer — "Gift code" (ReqAI TKT-1012 / #146763
// PROPH: got the Secret Code "from a friend" steps; #137365 / #142617 got the
// OTP question) → a screenshot of that offer first, so it can be checked as
// ours or not. Codary has Secret / Free / redeem codes only (no Gift or
// Voucher code, checked 2026-11-11). The screenshot → a teammate
// (bonus-screenshot step).
export function namesUnofferedCode(text: string | null | undefined): string | null {
  const t = text || '';
  if (t.trim().split(/\s+/).length > 25) return null;
  const m = /\b(gift|voucher)\s*-?\s*codes?\b/i.exec(t);
  return m ? `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1).toLowerCase()} Code` : null;
}
/** "How po makuha yung free 18" — a "free <amount>" we have no promotion
 *  for (ReqAI TKT-1106 / #159787: got the Daily Free steps). Ask for a
 *  screenshot of it, never map it to the closest promo (L-229). Our own
 *  amounts (Daily Free 888, Free Balls 188, 88,888) stay with their answers. */
export function namesUnknownFreeAmount(text: string | null | undefined): string | null {
  const t = (text || '').trim();
  if (!t || t.split(/\s+/).length > 25) return null;
  if (/\b(?:deposit\w*|depo|withdraw\w*|wd|cash\s*-?\s*out|codes?|spins?|balls?|daily|referr?al|invite)\b/i.test(t)) return null;
  const m = /\b(?:free|libre(?:ng)?)\s*-?\s*(?:php|p|₱)?\s*(\d{1,5})(?!\s*(?:%|x|days?|araw|times|beses|pm|am|mins?|minutes?|hours?|oras|spins?))\b/i.exec(t);
  if (!m) return null;
  const n = Number(m[1]);
  if ([888, 188, 88888, 0].includes(n)) return null;
  return `Free ${n}`;
}
export function unofferedCodeScreenshotAsk(lang: string, label: string): string {
  return lang === 'en'
    ? `May I kindly ask you to send a screenshot of the ${label} offer you saw? This will help us check whether it is an official promotion of our platform. 😊`
    : `Maaari po bang mag-send kayo ng screenshot ng ${label} offer na nakita ninyo? Para po ma-check namin kung ito ay official na promotion ng aming platform. 😊`;
}
/** Our unoffered-code screenshot ask (either language) is in this bot text. */
export const UNOFFERED_CODE_ASK_RE = /offer you saw\? This will help us check whether it is an official promotion|offer na nakita ninyo\? Para po ma-check namin kung ito ay official na promotion/;

export const BONUS_SCREENSHOT_ASK: Record<string, string> = {
  tl: 'Para po matukoy namin nang tama ang bonus na tinutukoy ninyo, maaari po bang mag-send kayo ng screenshot ng bonus o promotion na nakita ninyo? 😊',
  en: 'To identify the bonus you are referring to, may we kindly ask you to send a screenshot of the bonus or promotion you saw? 😊',
};
export const BONUS_SCREENSHOT_REASK: Record<string, string> = {
  tl: 'Salamat po! Para matukoy namin ang bonus na tinutukoy ninyo, kailangan pa rin po namin ang screenshot nito. Pakisend po kapag handa na kayo. 😊',
  en: 'Thank you! To identify the bonus you are referring to, we still need a screenshot of it. Kindly send it when you are ready. 😊',
};
// "Pahingi naman ng reward para may panglaro ako" — asking to be GIVEN a reward
// (ReqAI TKT-0534 / #92062; owner 2026-10-31: ask which reward first, never the
// promo list).
export function asksToBeGivenReward(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 160) return false;
  return /\b(pahingi|pahinge|pahinga\s+(?=ng\s+(?:reward|bonus))|penge|pengi|pinge|bigyan|bigay\w*|hingi|humingi|give\s+me|can\s+i\s+(?:have|get)|pa-?\s*(?:reward|bonus))\b[^.?!]{0,30}\b(reward|rewards|bonus|bonuses|premyo|pang\s*-?\s*laro|panglaro|free\s+credits?|libreng\s+credit)\b/i.test(t)
    && !/\b(daily\s*free|cashback|cash\s*back|refer\w*|free\s*balls?|free\s*spin|secret\s*code|free\s*code|first\s+deposit|vip|rebate|mega\s*share|\d{2,})\b/i.test(t);
}
// A Secret / Free Code that is still LOCKED or needs a deposit to unlock —
// "i deposited but didn't unlock the redeem code", "Ilan deposit ba need para
// mabuksan ang free redeem code" (ReqAI TKT-0520 / TKT-0536) → a live agent.
export function codeUnlockConcern(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 220) return false;
  // "I deposit end the prize still lock" (TKT-0520 re-test #92628) — a locked prize counts too.
  return /\b(?:redeem\s*code|free\s*(?:redeem\s*)?code|secret\s*code|share\s*code|code|prizes?|premyo|reward|redeem)\b/i.test(t)
    && /\b(?:unlock\w*|un-?lock|locked|naka\s*-?\s*lock|mabuksan|buksan|ma-?open|maopen|lock\s+pa|still\s+lock\w*|(?:is|are)\s+lock\w*)\b/i.test(t)
    && !/\b(?:otp|0tp|verification|sms|password)\b/i.test(t);
}
export const CODE_UNLOCK_HANDOFF: Record<string, string> = {
  en: "Thank you for letting us know! 🙏 I'm connecting you with a teammate who will check the code unlock on your account — one moment please.",
  tl: 'Salamat po sa pagpapaalam! 🙏 Iko-connect ko na po kayo sa isang teammate na magche-check ng pag-unlock ng code sa inyong account. Sandali lang po.',
};
// "Im i eligible for secret code" — eligibility (TKT-0531) → the Promotion page screenshot ask.
export function asksCodeEligibility(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return /\b(?:secret|free|share)\s*code\b/i.test(t) && /\b(?:eligible|qualified|qualify|kwalipikado|pasok\s+ba\s+ako|pwede\s+ba\s+ako|can\s+i\s+(?:get|have|claim)|may\s+(?:secret|free)\s*code\s+ba\s+ako)\b/i.test(t);
}
// "Eto na yung pinapasend mo Sakin kanina" with no image (TKT-0537) → acknowledge, wait for it.
export function announcesSending(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return t.split(/\s+/).length <= 12 && /^(?:\S+\s+){0,2}(?:eto|heto|ito|here)\s+(?:na|po|is|it\s+is)\b/i.test(t)
    && /\b(?:pinapasend|pina-?send|hinihingi|hiningi|sinabi|asked|screenshot|ss|send)\b/i.test(t);
}
export const WAIT_FOR_SCREENSHOT: Record<string, string> = {
  en: "Sure, I'll wait for your screenshot — please send it here when it's ready. 😊",
  tl: 'Sige po, hihintayin ko po ang inyong screenshot — pakisend lang po dito kapag handa na. 😊',
};
// An insult as the very FIRST message (ReqAI TKT-0549 / #85571: "Kupal" got
// "Hi! How can I help you today?") → the requester's empathy + what happened.
// After a loss vent the owner's loss reply keeps answering bare insults.
export const INSULT_OPENER_REPLY: Record<string, string> = {
  en: "I'm sorry to hear that you're having a frustrating experience. Could you please let me know what happened or what issue you're experiencing? I'll be happy to help.",
  tl: 'Paumanhin po at mukhang nakaka-frustrate ang naging karanasan ninyo. Maaari po bang ikuwento kung ano ang nangyari o anong problema ang nararanasan ninyo? Handa po akong tumulong.',
};
// "ayoko nya baba nakukuha wala pa sa piso" — the Daily Free amount is too low
// (ReqAI TKT-0542 / #86226: no empathy, no explanation) → empathy + why.
export function lowDailyFreeComplaint(text: string | null | undefined, lastBot: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200) return false;
  const low = /\b(?:baba|mababa|maliit|liit|piso|sentimo|centavo\w*|cents?|barya|low|small|tiny|konti|kaunti)\b/i.test(t);
  const df = /\bdaily\s*free\b/i.test(t) || /\bdaily\s*free\b/i.test(lastBot || '');
  return low && df && /\b(?:nakukuha|nakuha|natatanggap|natanggap|bonus|reward|binibigay|bigay|amount|get|got|claim\w*|ayoko|grabe)\b/i.test(t);
}
export const DAILY_FREE_LOW_REPLY: Record<string, string> = {
  en: "I understand how disappointing it is when the amount you receive is very low. 🙏 The Daily Free bonus amount is randomized each day, up to PHP 888, so it can vary from day to day. Please note that a deposit is required to unlock and claim the prize. Thank you for your understanding, and good luck on your next claim! 😊",
  tl: 'Naiintindihan ko po kung gaano nakakadismaya kapag sobrang baba ng natatanggap ninyo. 🙏 Ang Daily Free bonus po ay randomized araw-araw, hanggang PHP 888, kaya nag-iiba-iba po ang halaga nito. Paalala po na kailangan munang mag-deposit para ma-unlock at ma-claim ang premyo. Salamat po sa pang-unawa, at good luck po sa susunod ninyong claim! 😊',
};
export const SARCASTIC_THANKS_REPLY: Record<string, string> = {
  en: "I'm truly sorry that we weren't able to help you the way you expected. 🙏 I understand your frustration, and your feedback matters to us. If you'd like, I can connect you with a teammate who can look into your concern directly.",
  tl: 'Taos-puso po akong humihingi ng paumanhin na hindi namin kayo natulungan ayon sa inaasahan ninyo. 🙏 Naiintindihan ko po ang inyong pagkadismaya, at mahalaga po sa amin ang inyong feedback. Kung gusto ninyo, maaari ko po kayong i-connect sa isang teammate na direktang titingin sa inyong concern.',
};
export const ANGRY_MEMBER_HANDOFF: Record<string, string> = {
  en: "I truly understand how upset you are, and I'm sorry for what you're going through. 🙏 I'm connecting you with a teammate right now so they can look into your concern directly — one moment please.",
  tl: 'Lubos ko pong naiintindihan ang inyong pagkagalit, at paumanhin po sa inyong pinagdaraanan. 🙏 Iko-connect ko na po kayo ngayon sa isang teammate para direktang matingnan ang inyong concern. Sandali lang po.',
};
// "Link nang apps", "Send mosakin apps" — the app's link (ReqAI TKT-0544 /
// #86202: got a screenshot ask) → our link where the app is downloaded.
export function asksAppLink(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (/\b(?:hinanap|na\s*-?\s*send|nasend|sinend|wala|wla|hindi|di)\b/i.test(t)) return false;
  return t.length <= 80 && (/\b(?:link|send|pa-?send|bigay|bigyan|pahingi|penge)\b[^.?!]{0,25}\b(?:app|apps|application|apk)\b/i.test(t) || /\b(?:app|apps|apk)\s+link\b/i.test(t));
}
export function appLinkReply(lang: string, url: string): string {
  return lang === 'en'
    ? `Here is our official link where you can download the app: ${url} 😊 If you need the steps, just tell me if you're using Android or iPhone.`
    : `Narito po ang aming official link kung saan ninyo mada-download ang app: ${url} 😊 Kung kailangan ninyo ng steps, sabihin lang po kung Android o iPhone ang gamit ninyo.`;
}
// Our own site's link sent with no question (ReqAI TKT-0528 / #91899: got the
// site link back) → the requester's ask.
export function ownLinkOnly(text: string | null | undefined, brand: string | null | undefined): boolean {
  const b = (brand || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const t = (text || '').trim();
  if (b.length < 2) return false;
  const m = /https?:\/\/([^\s/]+)\S*/i.exec(t);
  if (!m || !m[1]!.toLowerCase().replace(/[^a-z0-9]/g, '').includes(b)) return false;
  return t.replace(m[0], '').trim().split(/\s+/).filter(Boolean).length <= 2;
}
export const OWN_LINK_ASK: Record<string, string> = {
  en: 'May I kindly ask if you have any questions or concerns regarding our website that I may assist you with? 😊',
  tl: 'Maaari ko po bang malaman kung may tanong o concern kayo tungkol sa aming website na maaari kong matulungan? 😊',
};
// "Is there another e wallet for withdrawal" (ReqAI TKT-0530 / #91962: got the
// GCash / PayMaya steps) → only GCash and PayMaya (requester wording).
export function asksOtherWithdrawalWallet(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return /\b(?:another|other|others|ibang|iba\s+pang|iba\s+bang|aside\s+from|bukod\s+sa)\b[^.?!]{0,30}\b(?:e-?\s?wallets?|wallets?|payment|methods?|options?|banks?|paraan)\b/i.test(t)
    && /\b(?:withdr\w*|wd|cash\s*-?\s*out|payout)\b/i.test(t) && !/\b(?:un-?link\w*|ma-?unlink|linked)\b/i.test(t);
}
export const OTHER_WD_WALLET_REPLY: Record<string, string> = {
  en: 'Sorry, I understand your concern. Currently, GCash and PayMaya are the only e-wallet options available for withdrawal on our website. Thank you for your understanding.',
  tl: 'Paumanhin po, naiintindihan ko po ang inyong concern. Sa ngayon, GCash at PayMaya lamang po ang mga e-wallet na available para sa withdrawal sa aming website. Salamat po sa inyong pang-unawa.',
};
// "Yun P300 BONUS PANU YUN MAKUHA SA NA INVITE NA FRIEND" — a specific peso
// referral bonus (ReqAI TKT-0532 / #85703: the mechanics were explained as if
// the member qualified) → a screenshot of that bonus first (BONUS_SCREENSHOT_ASK).
export function asksSpecificReferralBonus(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 220) return false;
  return /\b(?:invite\w*|inimbita\w*|refer\w*|kaibigan|friends?)\b/i.test(t)
    && /(?:₱|\bPHP\s?|\bP\s?)\d{2,5}\b|\b\d{2,5}\s*(?:pesos?|php)\b/i.test(t)
    && /\b(?:bonus|reward|premyo)\b/i.test(t)
    && /\b(?:paano|pano|panu|how|makuha|makukuha|kunin|claim\w*|get|saan|nasaan)\b/i.test(t);
}
// A bare phone number as the chat's FIRST message (ReqAI TKT-0518 / #92251: got a
// USSD screenshot ask) → what is it about?
export const isBarePhoneNumber = (t: string | null | undefined): boolean => /^\s*(?:\+?63|0)9\d{2}[\s-]?\d{3}[\s-]?\d{4}\s*$/.test(t || '');
export const PHONE_ONLY_PROBE: Record<string, string> = {
  en: 'Thank you! May I know what your concern is regarding this number so I can assist you properly? 😊',
  tl: 'Salamat po! Maaari ko po bang malaman kung ano ang concern ninyo tungkol sa number na ito para matulungan ko kayo nang maayos? 😊',
};
/** A home / lobby screen with no problem on it (an error that is only
 *  mentioned as absent — "no … error message is shown" — doesn't count). */
export function plainHomeScreen(description: string | null | undefined): boolean {
  const d = description || '';
  if (!/\b(?:home|lobby|main)\s+(?:screen|page)\b/i.test(d) || !/\b(?:casino|site:|lobby|game)/i.test(d) || /\bgcash\s+wallet\b|\bapp:\s*(?:gcash|maya)\b/i.test(d)) return false;
  const errorOnScreen = /\b(?:error|failed|declined|pending|otp|insufficient)\b/i.test(d.replace(/\bno\b[^.;]{0,80}/gi, ' '));
  return !errorOnScreen && !/\b(?:receipt|reference\s+(?:no|number))\b/i.test(d.replace(/\bno\b[^.;]{0,80}/gi, ' '));
}
export const PHONE_SCREEN_CONCERN_ASK: Record<string, string> = {
  en: 'Thank you for the details and the screenshot! 😊 May I know what concern you would like us to help you with so I can assist you properly?',
  tl: 'Salamat po sa detalye at sa screenshot! 😊 Maaari ko po bang malaman kung ano ang concern na nais ninyong ipatulong para matulungan ko po kayo nang maayos?',
};
export const REWARD_WHICH_ASK: Record<string, string> = {
  en: 'May I know which reward or bonus you are referring to? If you have a screenshot of it, you may send it here so we can check it properly. 😊',
  tl: 'Maaari ko po bang malaman kung aling reward o bonus ang tinutukoy ninyo? Kung may screenshot po kayo nito, maaari po ninyo itong i-send dito para ma-check namin nang maayos. 😊',
};
export const BONUS_WHICH_ASK: Record<string, string> = {
  en: 'To assist you better, may I know which bonus you would like to know more about? 😊',
  tl: 'Para po mas matulungan namin kayo, maaari po bang malaman kung aling bonus ang nais ninyong malaman? 😊',
};
export const OTP_PURPOSE_ASK: Record<string, string> = {
  en: 'May I confirm if you need the OTP for logging in to your existing account or for registering a new account? This will help us assist you properly. 😊',
  tl: 'Maaari ko po bang kumpirmahin kung ang OTP ay para sa pag-login sa inyong existing account o para sa pagrerehistro ng bagong account? Makakatulong po ito para ma-assist namin kayo nang maayos. 😊',
};
// The login OTP didn't arrive → a screenshot taken while requesting it, then a
// teammate (owner 2026-10-28, #81263: got the How to Reset image instead).
export const OTP_LOGIN_SCREENSHOT_ASK: Record<string, string> = {
  en: "I'm sorry you're not receiving the OTP for logging in. To check this properly, could you please send a screenshot while you're requesting the OTP — the screen that shows your phone number and the OTP request? 😊",
  tl: 'Paumanhin po at hindi ninyo natatanggap ang OTP para sa pag-login. Para ma-check po namin ito nang maayos, maaari po bang magpadala kayo ng screenshot habang nagre-request kayo ng OTP — yung screen na makikita ang inyong phone number at ang OTP request? 😊',
};
// The same ask for a registration OTP (owner 2026-10-28, #81050).
export const OTP_REGISTER_SCREENSHOT_ASK: Record<string, string> = {
  en: "I'm sorry you're not receiving the OTP for registration. To check this properly, could you please send a screenshot while you're requesting the OTP — the registration screen that shows your phone number and the OTP request? 😊",
  tl: 'Paumanhin po at hindi ninyo natatanggap ang OTP para sa pag-register. Para ma-check po namin ito nang maayos, maaari po bang magpadala kayo ng screenshot habang nagre-request kayo ng OTP — yung registration screen na makikita ang inyong phone number at ang OTP request? 😊',
};
// Owner wording (2026-10-30, #88481): the screenshot of the OTP problem →
// thank for it and ask these details; a teammate takes the answer.
// The complete login-OTP verification list in one message (owner 2026-10-31,
// ReqAI TKT-0556 — replaces Full Name / Phone / Telco from #88481).
// The REGISTRATION verification template (ReqAI TKT-0647 re-test, requester's
// wording 2026-11-03): an OTP for a new account asks only Full Name, Phone
// Number and Telco — OTP_DETAILS_ASK below (e-wallet items) is the Account
// Recovery / login template. The answer goes to a teammate either way.
export const OTP_REGISTER_DETAILS_ASK: Record<string, string> = {
  en: 'Thank you for the attachment you have provided. For further verification, may we kindly request you to provide the following details first:\n\n1. Full Name:\n2. Phone Number:\n3. Telco/Network Provider: (Example: Globe)',
  tl: 'Salamat po sa attachment na ibinigay ninyo. Para sa karagdagang verification, maaari po ba naming hingin muna ang mga sumusunod na detalye:\n\n1. Buong Pangalan:\n2. Phone Number:\n3. Telco/Network Provider: (Halimbawa: Globe)',
};
// The same ask when the screenshot already shows the phone number (ReqAI
// TKT-1082 / #154910: the register screen showed it and we asked for it
// again). Verification itself stays (owner rule TKT-0647, reconfirmed
// 2026-11-16): full name + telco, then a teammate.
export const OTP_REGISTER_DETAILS_ASK_NO_PHONE: Record<string, string> = {
  en: 'Thank you for the attachment you have provided. For further verification, may we kindly request you to provide the following details first:\n\n1. Full Name:\n2. Telco/Network Provider: (Example: Globe)',
  tl: 'Salamat po sa attachment na ibinigay ninyo. Para sa karagdagang verification, maaari po ba naming hingin muna ang mga sumusunod na detalye:\n\n1. Buong Pangalan:\n2. Telco/Network Provider: (Halimbawa: Globe)',
};
/** The phone number visible on an OTP screenshot (vision text), or null. */
export function screenshotPhone(visionDesc: string | null | undefined): string | null {
  const m = /(?:\+?63\s?|0)9\d{2}[\s-]?\d{3}[\s-]?\d{4}\b/.exec(visionDesc || '');
  return m ? m[0].replace(/[\s-]/g, '') : null;
}
/** The registration details ask for this screenshot: without the phone line when the screen shows it. */
export function registerDetailsAsk(visionDesc: string | null | undefined): Record<string, string> {
  return screenshotPhone(visionDesc) ? OTP_REGISTER_DETAILS_ASK_NO_PHONE : OTP_REGISTER_DETAILS_ASK;
}
export const OTP_DETAILS_ASK: Record<string, string> = {
  en: 'Thank you for the attachment you have provided. For further verification, may we kindly request the following details?\n\n1. Registered Full Name:\n2. Phone Number:\n3. Screenshot of your e-wallet details (matching the e-wallet registered on your account):\n4. E-wallet transaction details (if the e-wallet is not yet linked to your account):\n5. Telco Provider (e.g., Globe, Smart):',
  tl: 'Salamat po sa attachment na ibinigay ninyo. Para sa karagdagang verification, maaari po ba naming hingin ang mga sumusunod na detalye?\n\n1. Rehistradong Buong Pangalan:\n2. Phone Number:\n3. Screenshot ng inyong e-wallet details (tugma sa e-wallet na naka-register sa inyong account):\n4. E-wallet transaction details (kung hindi pa naka-link ang e-wallet sa inyong account):\n5. Telco Provider (hal. Globe, Smart):',
};
export const OTP_DETAILS_THANKS: Record<string, string> = {
  en: "Thank you for the details! I'm connecting you with a teammate who will check why the OTP isn't coming through — one moment please. 🙏",
  tl: 'Salamat po sa mga detalye! Iko-connect ko na po kayo sa isang teammate na magche-check kung bakit hindi dumarating ang OTP. Sandali lang po. 🙏',
};
export const OTP_LOGIN_SCREENSHOT_THANKS: Record<string, string> = {
  en: "Thank you for the screenshot! I'm connecting you with a teammate who will check why the login OTP isn't coming through — one moment please. 🙏",
  tl: 'Salamat po sa screenshot! Iko-connect ko na po kayo sa isang teammate na magche-check kung bakit hindi dumarating ang OTP sa pag-login. Sandali lang po. 🙏',
};
// The registration screenshot answering OTP_REGISTER_SCREENSHOT_ASK (owner
// 2026-10-28, #85451: the login wording was sent after a registration OTP).
export const OTP_REGISTER_SCREENSHOT_THANKS: Record<string, string> = {
  en: "Thank you for the screenshot! I'm connecting you with a teammate who will check why the registration OTP isn't coming through — one moment please. 🙏",
  tl: 'Salamat po sa screenshot! Iko-connect ko na po kayo sa isang teammate na magche-check kung bakit hindi dumarating ang OTP sa pag-register. Sandali lang po. 🙏',
};
// The registration OTP still not arriving after the screenshot ask and its
// re-ask, with no screenshot sent (ReqAI TKT-0493 / #81629) → a teammate,
// never the existing-account name + phone check.
export const OTP_REGISTER_STILL_MISSING_HANDOFF: Record<string, string> = {
  en: "I'm sorry the registration OTP still isn't coming through. I'm connecting you with a teammate who will check it for you — one moment please. 🙏",
  tl: 'Paumanhin po at hindi pa rin dumarating ang OTP sa pag-register. Iko-connect ko na po kayo sa isang teammate na magche-check nito para sa inyo. Sandali lang po. 🙏',
};
// Text instead of the screenshot right after an OTP screenshot ask — a phone
// number, "ok", "sige" (#85451 test: the number went to generation) → asked
// once more, naming the screen. L-114.
// "Ok po / salamat" while our OTP screenshot ask is open → we wait for it; the
// chat is not over (ReqAI TKT-1062 / #151861: got the rating question).
export const OTP_SHOT_WAIT: Record<string, string> = {
  en: "Sure! We'll wait for your screenshot of the OTP request — the screen that shows your phone number — so we can check why the OTP isn't arriving. 😊",
  tl: 'Sige po! Hihintayin po namin ang screenshot ng inyong OTP request — yung screen na makikita ang inyong phone number — para ma-check namin kung bakit hindi dumarating ang OTP. 😊',
};
export const OTP_SCREENSHOT_REASK: Record<'register' | 'login', Record<string, string>> = {
  register: {
    en: 'Thank you! To check why the OTP isn\'t arriving, we still need a screenshot of the registration screen that shows your phone number and the OTP request. 😊',
    tl: 'Salamat po! Para ma-check namin kung bakit hindi dumarating ang OTP, kailangan pa rin po namin ang screenshot ng registration screen na makikita ang inyong phone number at ang OTP request. 😊',
  },
  login: {
    en: 'Thank you! To check why the OTP isn\'t arriving, we still need a screenshot of the login screen that shows your phone number and the OTP request. 😊',
    tl: 'Salamat po! Para ma-check namin kung bakit hindi dumarating ang OTP, kailangan pa rin po namin ang screenshot ng login screen na makikita ang inyong phone number at ang OTP request. 😊',
  },
};
/** The OTP's purpose as the member already said it this chat — the current
 *  message first, then their earlier ones, newest first (#85451: "i didn't
 *  receive a code for register a new number", then a phone number, and the bot
 *  asked "login or registration?"). */
export function otpPurposeSaid(current: Array<string | null | undefined>, earlier: Array<string | null | undefined>): 'register' | 'login' | null {
  // An earlier message counts only when it is about the OTP / getting in —
  // "credited to my account" in a deposit report is not "login" (AI review
  // #139109: the login screenshot ask without the purpose question).
  const otpTalk = (t: string | null | undefined) => /\b(otp|0tp|o\.t\.p|code|verification|sms|regist\w*|rehistro|sign\s*-?\s*up|log\s*-?\s*in|login|password)\b/i.test(t || '');
  // The member's own words rule a purpose out → trust them over the
  // translation ("Hindi po for registration…" came back "Not yet—for
  // registration…", AI review #136903).
  if (negatesOtpPurpose(current[0])) return otpPurposeAnswer(current[0]);
  for (const t of [...current, ...earlier.filter(otpTalk)]) {
    const p = otpPurposeAnswer(t);
    if (p) return p;
  }
  // "How do I register an account?" before → the OTP is for registering
  // (ReqAI TKT-0983 / #142075: the existing-account verification form instead).
  if (earlier.some((t) => asksHowToRegister(t))) return 'register';
  return null;
}
/** "Bakit hindi ako maka tanggap ng OTP", "di dumating otp", "can't receive the
 *  OTP" — the OTP isn't arriving, whatever the intent model calls it (#81263:
 *  it said faq_how_to and the OTP steps were skipped). */
export function otpNotArriving(text: string | null | undefined): boolean {
  const t = (text || '').replace(/[’‘]/g, "'");
  if (!/\b(0tp|otp|o\.t\.p|verification\s+code|code)\b/i.test(t)) return false;
  // A QR code / deposit is not an OTP ("i deposited using qr code in gcash but … didnt receive",
  // ReqAI TKT-0923 / #126759: got the login-or-register question).
  if (!/\b(0tp|otp|o\.t\.p)\b/i.test(t) && (/\bqr\s*-?\s*code\b/i.test(t) || /\b(?:deposit\w*|cash\s*-?\s*in|top\s*-?\s*up)\b/i.test(t))) return false;
  // A promotion code is not an OTP ("di ko nakuha ang share free code" →
  // "I didn't get the share free code", #87927 on staging: asked "is the OTP
  // for login or registration?").
  if (!/\b(0tp|otp|o\.t\.p)\b/i.test(t) && /\b(free|share|secret|redeem\w*|redemption|bonus|promo|gift)\s*-?\s*codes?\b|\bcodes?\s+(?:ng|of|from)\s+(?:my\s+|aking\s+)?(?:kaibigan|friend|iba)/i.test(t)) return false;
  const verb = String.raw`(nag\s*-?\s*se\s*-?\s*send\w*|nagsesend|sinesend|nagpapadala|maka\s*-?\s*tanggap|makatanggap|natanggap|tanggap|natatanggap|dumating|dumarating|dumadating|nag\s*-?\s*send|nagsend|pumasok|receiv\w*|ma\s*-?\s*receive|get|getting|arriv\w*|com\w*|send\w*)`;
  // Not arriving, or slow: "Tagal ko ma receive Yung code" (#81050).
  return new RegExp(String.raw`\b(hindi|hinde|di|d|ayaw|wala|walang|wla|wlang|can'?t|cannot|not|never|didn'?t|no|tagal|matagal|ang\s+tagal|late|delay\w*|slow)\b[^.?!]{0,30}\b` + verb + String.raw`\b`, 'i').test(t);
}
/** "How to download your app?" with no device named → which device first
 *  (owner 2026-10-28, #80892: got the Android steps for an unknown device). */
export function asksAppDownloadNoDevice(text: string | null | undefined): boolean {
  const t = text || '';
  // A pasted advert ("After installing the app on your device, you can join the
  // Red Envelope Rain…", ReqAI TKT-0441 re-test #90919, 1,100 chars) is not a
  // download question — it goes to the unrelated-content reply.
  if (t.length > 300) return false;
  // A bare "How to download" / "paano mag download" too (ReqAI TKT-0463 / #88618: got the iOS "click add" answer).
  const bare = /^\s*(?:how|paano|pano|saan|san|where|can\s+i|pwede)?\s*(?:to\s+|po\s+|ba\s+|mag-?\s*|ako\s+)*(?:download|dl|install)\w*(?:\s+(?:po|app|ba|nyo|niyo|ninyo))*\s*[?.!]*\s*$/i.test(t);
  if (!bare && (!/\b(download\w*|dl|i-?download|mag-?download|install\w*|i-?install|mag-?install)\b/i.test(t) || !/\b(app|apps|application|apk|game)\b/i.test(t))) return false;
  return appDevice(t) == null;
}
/** "Wala po mai lumalabas sa akin na download apps" — after the Android
 *  download steps, the member can't find the download option (ReqAI TKT-0636
 *  / #86745: got "Android or iOS?" again). → ANDROID_INSTALL_ALT_REPLY. */
export function cantFindAppDownload(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 160) return false;
  return /\b(?:wala|walang|wla|hindi|hinde|di|ayaw|can'?t|cannot|not|no|don'?t|didn'?t)\b[^.?!]{0,40}\b(?:lumalabas|lumabas|lalabas|makita|nakikita|makikita|mahanap|nahanap|showing|show|shows|see|find|found|appear\w*|lumilitaw)\b/i.test(t)
    && /\b(?:download\w*|i-?download|install\w*|add\s+to\s+home|["“]?add["”]?\s+(?:button|option))\b/i.test(t);
}
/** The owner's alternative install steps (ReqAI TKT-0636, verbatim). */
export const ANDROID_INSTALL_ALT_REPLY: Record<string, string> = {
  en: 'To get the best experience and quick access from your home screen, follow these simple steps.\nNote: You must open this link in your phone\'s default browser.\n1. Tap the Three Dots (⋮) in the top right corner of the browser.\n2. Select "Install app" or "Add to Home screen" from the menu.\n3. Follow the on-screen prompt to confirm.\n4. You’ll find the app icon on your home screen or in your app drawer.',
  tl: 'Para sa mas magandang experience at mabilis na access mula sa inyong home screen, sundin lang po ang mga simpleng hakbang na ito.\nPaalala: Kailangan po ninyong buksan ang link na ito sa default browser ng inyong phone.\n1. I-tap ang Three Dots (⋮) sa kanang itaas ng browser.\n2. Piliin ang "Install app" o "Add to Home screen" sa menu.\n3. Sundin ang prompt sa screen para kumpirmahin.\n4. Makikita na po ninyo ang app icon sa inyong home screen o app drawer.',
};
export function appDevice(text: string | null | undefined): 'android' | 'ios' | 'pc' | null {
  const t = text || '';
  if (/\b(i\s*-?\s*os|iphone|ipad|apple|ios)\b/i.test(t)) return 'ios';
  if (/\b(android|apk|samsung|oppo|vivo|xiaomi|redmi|realme|huawei|infinix|tecno|cherry\s*mobile|nokia|poco)\b/i.test(t)) return 'android';
  if (/\b(pc|computer|desktop|laptop|windows|mac\s*book|macbook)\b/i.test(t)) return 'pc';
  return null;
}
export const APP_DEVICE_ASK: Record<string, string> = {
  en: 'To better assist you, may we know what kind of device you use? Android or iOS? 😊',
  tl: 'Para po mas matulungan namin kayo, maaari po bang malaman kung anong device ang gamit ninyo? Android o iOS? 😊',
};
/** "What is my secret code?" / "What is my code?" / "ano code ko" — the
 *  member's own Free Code (owner 2026-10-28, #83096): the Promotion page
 *  screenshot first, to tell a sharer from a redeemer. Never an OTP question. */
export function asksOwnFreeCode(text: string | null | undefined): boolean {
  const t = text || '';
  if (/\b(0tp|otp|o\.t\.p|verification)\b/i.test(t) || otpNotArriving(t)) return false;
  // "di ako makapag register. di nagsesend code sa cp ko" — a sign-up SMS code (ReqAI TKT-0783).
  if (/\b(regist\w*|rehistro|sign\s*-?\s*up|cp|cellphone|phone|number|sms|text|nag-?sesend|nagse-?send|sinesend|send|padala|pinapadala|dumarating|dumating|login|log\s*-?\s*in)\b/i.test(t)) return false;
  // A code that names no kind — "What is my code?" / "Anong code ko maam" →
  // which code? first (ambiguousCodeAsk + CODE_KIND_ASK), never the Free Code
  // screenshot ask (ReqAI TKT-0999 / #144637). A named kind (secret, free,
  // promo, redeem — misspelt too) still counts.
  if (ambiguousCodeAsk(t) && !/\b(?:s[ie]?cr[ae]?t|\w*re+de+m\w*|\w*redem\w*|promo)\b/i.test(t)) return false;
  const code = /\b(secret\s*code|free\s*code|redeem\w*\s*code|redemption\s*code|code)\b/i;
  if (!code.test(t)) return false;
  return /\b(my|ko|aking|akin|ko\s+po)\b/i.test(t)
    && /\b(what|ano|anu|saan|san|asan|nasaan|where|which|alin|bakit|why|paano|pano|how)\b|\bcode\s+ko\b|\bmy\s+(secret\s+|free\s+)?code\b/i.test(t);
}
/** "Penge free code haha", "I want to know my Redeem Free Code", "Pahingi po
 *  ng secret code" — asking to be GIVEN a code / their code (ReqAI TKT-0649 /
 *  #83202: got Daily Free text; TKT-0650 / #83310: got the redeem steps) → the
 *  Promotion-page screenshot ask, like asksOwnFreeCode. Not here: OTP, how /
 *  where / why / eligibility questions, a deposit-to-unlock question. */
const FREE_CODE_WORD = String.raw`(?:free|secret|redeem\w*|redemption|share)\s*-?\s*codes?`;
export function asksForFreeCode(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 160) return false;
  if (/\b(0tp|otp|o\.t\.p|verification)\b/i.test(t) || otpNotArriving(t)) return false;
  if (/\b(paano|pano|panu|how|saan|san|where|bakit|why|eligible|qualified|unlock|mabuksan|buksan|deposit\w*|ilan|ilang)\b/i.test(t)) return false;
  return new RegExp(String.raw`\b(?:penge|pengi|pahingi|hingi|hihingi|bigyan|bigay|pabigay|give\s+me|can\s+i\s+(?:have|get)|gusto(?:\s+ko)?|i\s+want|need|kailangan)\b[^.?!]{0,25}\b${FREE_CODE_WORD}\b`, 'i').test(t)
    || new RegExp(String.raw`\b${FREE_CODE_WORD}\b[^.?!]{0,20}\b(?:gusto\s+ko|ang\s+gusto|please|pls|plz|naman|po\s+sana)\b`, 'i').test(t)
    || /\b(?:know|malaman|alamin)\b[^.?!]{0,20}\bmy\s+(?:(?:secret|free|redeem\w*|redemption|share)\s+)+codes?\b/i.test(t);
}
/** A bare "Secret code" / "Yung secret code po" / "Redeem code" / "Free code" —
 *  the code named, nothing asked (owner 2026-10-29, #86322: "Secret code" got
 *  "which code are you referring to?"; on prod the same bare words got the
 *  redeem steps, an eligibility answer or the Share & Earn text at random).
 *  The Promotion page screenshot first, like asksOwnFreeCode. Real questions
 *  ("paano magiging eligible sa secret code", "how to get a secret code") keep
 *  their own answers. Returns which word was used, for the wording. */
export function bareCodeMention(text: string | null | undefined): 'secret' | 'free' | null {
  // "Redeem cude" — code misspelled (ReqAI TKT-1030 / #148376: got the receiver "from a friend" answer).
  // A greeting in front too: "hi po redeem code sana" (ReqAI TKT-0825 / #105600).
  const m = /^\s*(?:(?:hi|hello|hey|helo|good\s+(?:morning|afternoon|evening|day)|po|the|my|yung|ung|un|ang|about|re|regarding|sa|para\s+sa|concern\s+(?:sa|about)|ano\s+po\s+ang|tungkol\s+sa)[,!.]?\s+)*(re+de+m\w*\s+)?(secret|re+de+m\w*|free)\s*-?\s*(?:codes?|cude|kode|koda|cod|coed|cods)(?:\s+(?:po|ko|pls|please|naman|lang|concern|issue|problem|help|question|ba|nyo|niyo|ninyo|sana))*\s*[.!?]*\s*$/i.exec(text || '');
  return m ? (/^free$/i.test(m[2]!) && !m[1] ? 'free' : 'secret') : null;
}
// The member says again that a code gave them nothing ("nilagay ko code ng
// kaibigan ko wala akong nakuha na free 64", owner 2026-10-29, #87927 ROLLPH)
// after we already explained the code: the same explanation came three
// times. A code word plus a not-received word. The caller requires a code
// explanation among our recent replies. False trigger: a member asking what
// the code is after the explanation ("di ko nakuha, ano ba yung code?") —
// they get the username + screenshot ask, which a teammate answers.
const CODE_WORD_RE = /\b(secret\s*code|free\s*code|share\s*(?:free\s*)?code|redeem\w*|redemption|bonus\s*code|promo\s*code)\b|\b(?:i?-?share\w*|shinare)\b.{0,30}\bcode\b|\bcode\b.{0,40}\b(kaibigan|friend|iba|free\s*\d+|reward|bonus|p\s?\d+)\b|\b(kaibigan|friend'?s?)\b.{0,20}\bcode\b/i;
// "wala aq narcv na 58", "hindi ko nareceive", "di pa na-receive" (ReqAI TKT-0775 / #95752).
const RECEIVED_WORD = String.raw`(?:na-?\s*(?:receive[d]?|recieve[d]?|resib\w*|rcvd?|rcve)|received|recieved)`;
const CODE_NOT_GOT_RE = new RegExp(String.raw`\b(?:wala|walang|wla|di|hindi|hnd|hndi|d|not|never)\s+(?:\w+\s+){0,3}?${RECEIVED_WORD}\b`, 'i');
const CODE_NOT_GOT_RE0 = /\b(?:wala|walang|wla)\s+(?:pa\s+)?(?:po\s+)?(?:akong\s+|ako\s+)?(?:nakuha|natanggap|pumasok|dumating)\b|\b(?:di|hindi|hnd|hndi|d)\s+(?:ko\s+)?(?:pa\s+)?(?:po\s+)?(?:nakuha|natanggap|pumasok|dumating|makuha|matanggap)\b|\b(?:didn'?t|did\s+not|haven'?t|not)\s+(?:get|got|receive[d]?|credited)\b|\bnothing\b/i;
export function codeRewardNotReceived(text: string | null | undefined): boolean {
  const t = text || '';
  return CODE_WORD_RE.test(t) && (CODE_NOT_GOT_RE0.test(t) || CODE_NOT_GOT_RE.test(t)) && !/\b(otp|0tp|verification|ver\.?|regist\w*|sign\s*-?\s*up|number|qr)\b/i.test(t);
}
export const CODE_ISSUE_ASK: Record<string, string> = {
  en: "I'm sorry the code still hasn't given you the reward. 🙏 So we can check this properly, may I kindly have your username and a screenshot of what you see when you redeem the code (for example, the error or the Redeem Free Code screen)?",
  tl: 'Paumanhin po at hindi pa rin ninyo natatanggap ang reward mula sa code. 🙏 Para masuri po namin ito nang maayos, maaari ko po bang hingin ang inyong username at screenshot ng nakikita ninyo kapag nire-redeem ang code (halimbawa, ang error o ang Redeem Free Code screen)?',
};
// A promotion / reward / bonus screen sent on its own (owner 2026-10-29,
// #87848 ACEMAYA: a PH Mini Games "You won ₱7 — your pumpkin had 4 treats"
// screen got "I don't see a receipt — what can I help you with?"). Thank the
// member and ask the username so a teammate can check the promotion.
// False trigger: a deposit history that shows a bonus line — the username
// ask still fits (a teammate checks it). Read on our image description.
// Not a history / deposit / withdrawal screen that merely lists "promotions"
// (238 such screens on prod in 60 days): those are money screenshots.
export function isPromoScreen(desc: string | null | undefined): boolean {
  if (/\b(transaction\s+history|history|deposit\w*|withdraw\w*|cash\s*-?\s*in|time\s*-?\s*out|receipt\s+for|lobby|home\s*-?\s*page|home\s+screen|game\s+tiles)\b/i.test(desc || '')) return false; // a lobby with a promo banner is not a promotion screen
  return /\b(promo\w*|reward\w*|prizes?|bonus\w*|you\s+won|jackpot|free\s*spins?|mini\s*games?|daily\s*free|cashback|event|pumpkin|treats?|spin\s*(?:the\s*)?wheel|lucky\s*wheel|red\s*envelope|angpao)\b/i.test(desc || '');
}
// A screenshot of an advert for something else — "a chat/message screenshot
// showing a spammy promotional post … Wise Care 365 … software/IPTV offers"
// (ReqAI TKT-0436 re-test #91010: got the promo-screen username ask).
export function isSpamAdImage(desc: string | null | undefined): boolean {
  const d = desc || '';
  if (/\bspam\w*\b/i.test(d)) return true;
  return /\b(advert\w*|ad|ads|promotional\s+post|offers?)\b/i.test(d)
    && /\b(iptv|vpn|software|license\s+keys?|windows\s+pc|crack\w*|repacks?|streaming\s+channels?)\b/i.test(d);
}
/** The promo / event titles a promo-screen description quotes —
 *  “[EVENT] RED ENVELOPE RAIN - TOTAL PRIZE 5 MILLION” → "red envelope rain".
 *  Our own promo names (namesKnownPromo's list) are left out; the caller checks
 *  the rest against every brand's knowledge (ReqAI TKT-0441 re-test, owner
 *  2026-10-30: a promo none of our brands has → the unrelated template). */
const TITLE_GENERIC = /\[[^\]]*\]|\b(event|events|promo\w*|total|prizes?|pool|million|thousand|daily|drops?|play|win|jackpot|now|live|new|the|and|of|for|to|up|php|p)\b|₱?\d[\d,.]*|[^\p{L}\s]/giu;
export function promoTitlesIn(desc: string | null | undefined, isOurs: (t: string) => boolean): string[] {
  const out: string[] = [];
  for (const m of (desc || '').matchAll(/[“"]([^”"]{4,80})[”"]/g)) {
    const raw = m[1]!;
    if (!/\b(event|promo\w*|rain|envelope|angpao|giveaway|raffle|total\s+prize|prize\s+pool)\b/i.test(raw) || isOurs(raw)) continue;
    const key = raw.replace(TITLE_GENERIC, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    if (key.split(' ').filter((w) => w.length >= 3).length >= 1 && !out.includes(key)) out.push(key);
  }
  return out;
}
/** A Secret / Free Code redeem or share screen — "promotion/redeem screen …
 *  code 35NSY0SE … “This code has reached its redemption limit.”" (ReqAI
 *  TKT-0458 re-test #91212 / #91218: read as an OTP screenshot after "login
 *  or registration?" and got the Full Name / Phone / Telco ask). */
export function isCodeRedeemScreen(desc: string | null | undefined): boolean {
  const d = desc || '';
  return /\b(redeem\w*|redemption|free\s*code|secret\s*code|share\s*(?:free\s*|secret\s*)?code|promo\s*code)\b/i.test(d)
    && !/\b(otp|0tp|verification\s+code|sms)\b/i.test(d);
}
/** A Secret / Free Code screen whose message says the CLAIM is blocked —
 *  "too many secret code claim attempts", "redemption limit", "try again
 *  later", "locked" (ReqAI TKT-1015 / #147361: the Redeem Free Code page with
 *  that error got the "get a code from a friend" answer, then the same again).
 *  Guard context: protects against the generic receiver answer for a member
 *  whose attempts are blocked — only a teammate can check that. False trigger:
 *  "Please enter a valid code" on the receiver page keeps the owner's
 *  receiver answer (#85086) — not matched here. */
export function codeClaimBlockedScreen(desc: string | null | undefined): boolean {
  const d = (desc || '').replace(/\*\*/g, '');
  if (!isCodeRedeemScreen(d)) return false;
  return /\btoo\s+many\b[^.\n]{0,40}\b(?:attempts?|tries|claims?|requests?)\b|\b(?:claim|redeem\w*|redemption)\s+(?:attempts?\s+)?(?:limit|exceeded)\b|\b(?:reached|exceeded)\s+(?:its\s+|the\s+|your\s+)?(?:redemption|claim|attempt)\s+limit\b|\btry\s+again\s+later\b|\b(?:account|code|claim)\s+(?:is\s+|has\s+been\s+)?(?:locked|blocked|restricted)\b/i.test(d);
}
// A Secret / Free Code redeem screen sent on its own (ReqAI TKT-0503 / #91009:
// got the promo-screen username ask) → the requester's wording, then a teammate.
/** "bakit laging enter a valid code?", "invalid code", "luck on redeem code not
 *  working", "ayaw gumana ng code" — a Secret / Free / redeem code that the site
 *  refuses (ReqAI TKT-0776 / #96229: the general "get a code from a friend"
 *  answer and an OTP-or-code question; TKT-0782 / #96546: redeem steps).
 *  Returns 'invalid' when the site's "enter a valid code" / invalid message is
 *  named (explain + a teammate), 'not_working' otherwise (screenshot first).
 *  Never an OTP / verification / SMS code. */
export function codeRefused(text: string | null | undefined): 'invalid' | 'not_working' | null {
  const t = (text || '').trim();
  if (!t || t.length > 200) return null;
  if (/\b(otp|0tp|verification|sms|regist\w*|sign\s*-?\s*up|log\s*-?\s*in|password|deposit\s+to\s+unlock)\b/i.test(t)) return null;
  if (/\benter\s+a\s+valid\s+code\b|\binvalid\s+(?:na\s+)?(?:code|redeem\w*)\b|\b(?:code|redeem\w*)\b[^.?!]{0,40}\b(?:invalid|not\s+valid)\b/i.test(t)) return 'invalid';
  const codeW = /\b(?:secret\s*code|free\s*code|redeem\w*\s*code|redeem\s*free\s*code|redemption\s*code|share\s*code|code)\b/i;
  const bad = /\b(?:not\s+working|doesn'?t\s+work|won'?t\s+work|ayaw\s+(?:po\s+|na\s+|nga\s+)?(?:gumana|tanggapin|ma-?redeem|pumasok)|hindi\s+(?:gumagana|tinatanggap|ma-?redeem)|di\s+(?:gumagana|tinatanggap|ma-?redeem)|error)\b/i;
  // A deposit named → the eligibility answer; "ayaw lumabas / dumating ng code" may be an OTP (60-day replay).
  if (/\b(?:deposit\w*|depo|dep{1,2}|cash\s*-?\s*in|top\s*-?\s*up|lumabas|dumating|tanggap|bigay|begay|magbigay|send)\b/i.test(t)) return null;
  return codeW.test(t) && bad.test(t) ? 'not_working' : null;
}
export const CODE_INVALID_HANDOFF: Record<string, string> = {
  en: "I understand. 🙏 The message \"Please enter a valid code\" means the system could not accept that code, so the claim cannot be processed with it — for example, the code may be mistyped, already used, expired or not eligible for your account. I'm connecting you with a teammate who will check the code for you — one moment please.",
  tl: 'Naiintindihan ko po. 🙏 Ang mensaheng "Please enter a valid code" ay nangangahulugang hindi tinanggap ng system ang code, kaya hindi po ito ma-process — halimbawa, maaaring mali ang pagkaka-type, nagamit na, expired na, o hindi eligible para sa inyong account. Iko-connect ko na po kayo sa isang teammate na magche-check ng code. Sandali lang po.',
};
export const CODE_ERROR_SCREENSHOT_ASK: Record<string, string> = {
  en: "I'm sorry the code isn't working. 🙏 To check this properly, may I kindly ask for a screenshot of what you see when you redeem the code (for example, the error message)?",
  tl: 'Paumanhin po at hindi gumagana ang code. 🙏 Para masuri po namin ito nang maayos, maaari po bang magpadala ng screenshot ng nakikita ninyo kapag nire-redeem ang code (halimbawa, ang error message)?',
};
/** "How much deposit to claim code bunos", "If NEWBIE how much deposit to claim
 *  secret code?" (ReqAI TKT-0786 / #96713: got the deposit steps four times). */
export function asksCodeDepositAmount(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200 || /\b(otp|0tp|verification|referr?al|refer|invite\w*)\b/i.test(t)) return false;
  const much = /\b(?:how\s+much|how\s+many|magkano|mag\s*kano|ilan|ilang|minimum|min\.?|amount|needed|required)\b/i;
  const dep = /\b(?:deposit\w*|depo|cash\s*-?\s*in|top\s*-?\s*up)\b/i;
  const code = /\b(?:secret\s*code|free\s*code|redeem\w*|share\s*(?:free\s*)?code|code)\b/i;
  return much.test(t) && dep.test(t) && code.test(t);
}
// Requester wording, verbatim (TKT-0786).
export const CODE_DEPOSIT_AMOUNT_REPLY: Record<string, string> = {
  en: 'To proceed with the Secret Code promotion, the required deposit to upgrade your account is PHP 100. Once the deposit is completed, please allow 24 hours for the system to synchronize and update your account. After the update, you should be able to access the Secret Code promotion normally.',
  tl: 'Para po magamit ang Secret Code promotion, ang kailangang deposit para ma-upgrade ang inyong account ay PHP 100. Kapag nakumpleto na po ang deposit, pakihintay po ng 24 oras para ma-synchronize at ma-update ng system ang inyong account. Pagkatapos ng update, magagamit na po ninyo nang normal ang Secret Code promotion.',
};
/** "Bakit po hindi po ako maka kuha ng bonus e naka depo napo ako" — a bonus not
 *  received with no bonus named (ReqAI TKT-0781 / #96468: went straight to a
 *  username ask / teammate). Which bonus first (BONUS_WHICH_ASK). */
/** "bakit hindi ko nkuukuha yun claim ko" — a claim / reward not coming through,
 *  no promotion named (ReqAI TKT-0921 / #135684: got Spin rules) → a screenshot of it. */
export function claimNotGotUnnamed(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 160 || bonusNameIn(t)) return false;
  if (!/\b(?:claim\w*|reward\w*|premyo|prize)\b/i.test(t)) return false;
  if (/\b(?:code|otp|deposit\w*|withdr\w*|how|paano|pano|daily|spin|cashback|refer\w*|vip|ball\w*|birthday|share\w*|earn|invit\w*|invat\w*|download\w*|regist\w*|small\s+claims?|file)\b/i.test(t)) return false;
  return /\b(?:hindi|hinde|di|d|bakit|bkit|why|can'?t|cannot|didn'?t|not|ayaw)\b/i.test(t)
    && /\b(?:ma?k[uo]+ha|n?a?k[uo]+k[uo]+ha|nkuukuha|nakukuha|makuha|nakuha|ma-?claim|claim\w*|get|got|receive[d]?|pumasok)\b/i.test(t);
}
export function bonusNotGotUnnamed(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 120) return false;
  if (!/\b(?:bonus|bunos|bonos|bunus)\b/i.test(t) || bonusNameIn(t)) return false;
  if (/\b(?:pumpkin|monthly|weekly|code|invite\w*|secret|free|redeem\w*|share\w*|cashback|rebate|vip|refer\w*|daily|spin|ball\w*|first\s+deposit|welcome|birthday)\b/i.test(t)) return false;
  return /\b(?:makuha|kuha|nakuha|makakuha|natanggap|matanggap|pumasok|receive[d]?|get|got|claim\w*|ma-?claim)\b/i.test(t)
    && /\b(?:hindi|hinde|di|d|wala|bakit|bkit|why|can'?t|cannot|didn'?t|not)\b/i.test(t);
}
// A Promotion page (the list of offers) sent as the first thing, with no words
// (ReqAI TKT-0779 / #96394: got the Refer Ball explanation). Requester wording.
// The Promotion page with only "Ok napo" (ReqAI TKT-0801 / #100960: got "we don't
// lend money" + Daily Free). Requester wording.
export const PROMO_PAGE_ACK_CONCERN_ASK: Record<string, string> = {
  en: 'Thank you for the screenshot of the Promotion page. May I know what your concern is regarding the promotion so we can assist you properly?',
  tl: 'Salamat po sa screenshot ng Promotion page. Maaari ko po bang malaman kung ano ang inyong concern tungkol sa promotion para matulungan namin kayo nang maayos?',
};
/** A bare payment method as the message ("Gcash", "Maya po") with no concern
 *  (ReqAI TKT-0804 / #118405: got the GCash deposit steps / a deposit username
 *  ask). The caller skips it when our last message asked which method. */
export function bareMethodOnly(text: string | null | undefined): boolean {
  return /^\s*(?:g-?\s*cash|gcash|pay\s*maya|paymaya|maya)(?:\s+(?:po|lang|ito|to))?\s*[.!?]*\s*$/i.test(text || '');
}
export const SPECIFIC_CONCERN_ASK: Record<string, string> = {
  en: 'May I kindly ask what your specific concern is so I can assist you further?',
  tl: 'Maaari ko po bang malaman kung ano ang inyong specific na concern para mas matulungan ko po kayo?',
};
/** "nawala ung 1k q na dpt ewewedrow q" — an amount gone from the account, no
 *  deposit / arrival words (ReqAI TKT-0800 / #100478: got the bonus wording). */
export function missingAmountGone(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200) return false;
  if (/\b(deposit\w*|depo|cash\s*-?\s*in|top\s*-?\s*up|pumasok|pomasok|natanggap|received|dumating|bonus|promo\w*|code|otp|password|acc(?:oun)?t\s+ko\s+nawala|username|talo|natalo|lost|withdr\w*|widraw\w*|winidraw\w*|witjdraw\w*|withraw\w*|wd)\b/i.test(t)) return false;
  // Deposit / withdrawal spelled loosely ("dineposito", "dinepo", "neseposet") — their own flows (60-day replay).
  if (/\b\w*(?:dep[o0]s|depo|dipo|sepo|posit|posito|d[ie]n[ie]p[o0]|nipod)\w*\b/i.test(t)) return false;
  return /\b(?:nawala|nawalan|naglaho|disappear\w*|missing|gone|biglang\s+nawala)\b/i.test(t) && /\b\d+(?:[.,]\d+)?\s*k\b|\b\d{3,}\b|₱\s*\d/i.test(t);
}
/** Sports bet not settled / sports betting (ReqAI TKT-0799 / #100527: username
 *  asked twice, then "can't find the account") → a live agent. */
export function sportsBetIssue(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (/\bgood\s+luck\b/i.test(t)) return false;
  return /\b(?:sports?\s*(?:bet\w*|book)?|sportsbook|parlay|dota|nba|pba|mlbb|e-?sports?|basketball|football|soccer|volleyball|tennis|boxing|odds|bet\s*slip|my\s+bets)\b/i.test(t)
    && /\b(?:not\s+(?:yet\s+)?(?:settled|completed|paid|credited)|haven'?t\s+(?:been\s+)?(?:settled|completed|paid)|still|pending|open|di\s+pa|wala\s+pa|hindi\s+pa|settle\w*|result|panalo|won|win\w*|bet\w*|taya)\b/i.test(t);
}
/** Reporting a hacker / cheating / abuse of a promotion or event (ReqAI TKT-0834 /
 *  #106304: "report race event … hacker … bypass deposit" was matched to a
 *  promotion name) → a teammate right away. */
export function reportsCheating(text: string | null | undefined): string | null {
  const t = (text || '').trim();
  if (!t || t.length > 400) return null;
  if (/\.zip\b|\bdownload\b|free\s+version|\bban(?:s|ned)?\b/i.test(t)) return null; // a pasted cheat-tool advert (60-day replay)
  if (/\bcheat\w*\b[^.?!]{0,20}\b(?:my\s+money|pera\s+ko|me)\b|\bwebsite\s+is\s+(?:a\s+)?cheat/i.test(t)) return null; // a scam accusation — its own reply
  if (!/\b(?:hack(?:er|ers|ing|ed)?|cheat(?:er|ers|ing)?|bypass\w*|exploit\w*|abus\w*|farming|bot\s+accounts?|multiple\s+accounts?)\b/i.test(t)) return null;
  if (!/\b(?:report\w*|i-?report|ireport|isumbong|sumbong|race|event|tournament|leaderboard|ranking|1st\s+place|first\s+place|prize|website|site)\b/i.test(t) || /\bcheated\b/i.test(t) && !/\b(?:hack\w*|bypass)/i.test(t)) return null;
  // "na-hack ang account ko" is the member's own account → its own flow.
  if (/\b(?:account|acc|acct)\s+(?:ko|ko\s+po|my)\b|\bmy\s+(?:account|acc)\b|\bna-?\s*hack\b/i.test(t)) return null;
  return /\brace\b/i.test(t) ? 'the Race event' : /\btournament\b/i.test(t) ? 'the tournament' : /\bevent\b/i.test(t) ? 'the event' : 'this';
}
export function cheatingReportHandoff(lang: string, what: string): string {
  return lang === 'en'
    ? `Thank you for reporting this. I'm connecting you with a teammate who will look into your report about ${what} — one moment please.`
    : `Salamat po sa pag-report nito. Iko-connect ko na po kayo sa isang teammate na titingin sa inyong report tungkol sa ${what === 'the Race event' ? 'Race event' : what === 'the tournament' ? 'tournament' : what === 'the event' ? 'event' : 'nito'}. Sandali lang po.`;
}
export const SPORTS_BET_HANDOFF: Record<string, string> = {
  en: "Thank you for the details about your sports bet. 🙏 I'm connecting you with a teammate who will check your bet record and its settlement — one moment please.",
  tl: 'Salamat po sa detalye tungkol sa inyong sports bet. 🙏 Iko-connect ko na po kayo sa isang teammate na magche-check ng inyong bet record at settlement nito. Sandali lang po.',
};
export const PROMO_PAGE_CONCERN_ASK: Record<string, string> = {
  en: 'Thank you for the attachment you provided. May I kindly ask what your specific concern is so I can assist you further?',
  tl: 'Salamat po sa attachment na ibinigay ninyo. Maaari ko po bang malaman kung ano ang inyong specific na concern para mas matulungan ko po kayo?',
};
export const CODE_SCREEN_THANKS_HANDOFF: Record<string, string> = {
  en: "Thank you for the attachment you provided. I'm connecting you with a teammate who will check your concern now. Please allow us a moment. 🙏",
  tl: 'Salamat po sa attachment na ibinigay ninyo. Iko-connect ko na po kayo sa isang teammate na magche-check ng inyong concern ngayon. Sandali lang po. 🙏',
};
/** The code redeem FORM or a code error — not the Promotion page listing every offer. */
export function isCodeRedeemForm(desc: string | null | undefined): boolean {
  const d = desc || '';
  if (!isCodeRedeemScreen(d)) return false;
  if (/\b(?:offers|bonuses|promotions|sections|items)\s+(?:like|such\s+as)\b|promotion\s+page,?\s+(?:showing|listing|with|in)\b|\*\*promotion\*\*\s+page|[“"]promotion[”"]\s+(?:page|screen)/i.test(d)) return false;
  return /\benter\s+(?:a\s+|the\s+|your\s+)?(?:fee|free|secret|share)?\s*code\b|\bredeem\s+(?:free|secret)\s+code\b|\bsecret\s+code\b|\bredemption\s+limit|\b(?:invalid|expired|wrong|used)\s+code\b|\bcode\s+(?:is\s+|has\s+)?(?:invalid|expired|already\s+been\s+used|been\s+used)/i.test(d);
}
/** Thanks + a teammate for a code screen, quoting the error it shows. */
export function codeScreenHandoffReply(lang: string, desc: string | null | undefined): string {
  const err = /[“"]([^”"]{6,90})[”"]/g;
  let shown: string | null = null;
  const quotes = [...(desc || '').matchAll(err)].map((m) => m[1]!);
  // The error itself first ("too many secret code claim attempts", TKT-1015) — not the page title ("Redeem Free Code").
  shown = quotes.find((q) => /\b(limit|invalid|expired|error|used|too\s+many|attempts?|failed|locked|blocked|try\s+again)\b/i.test(q))
    ?? quotes.find((q) => /\b(code|redeem\w*)\b/i.test(q) && !/^\s*redeem\s+free\s+code\s*$/i.test(q)) ?? null;
  if (shown) shown = shown.replace(/[.,;\s]+$/, '');
  return lang === 'tl'
    ? `Salamat po sa screenshot! 🙏 Nakikita ko po na tungkol ito sa inyong Secret Code${shown ? ` — ang nakasulat po sa screen: "${shown}"` : ''}. Iko-connect ko na po kayo sa isang teammate na magche-check nito. Sandali lang po.`
    : `Thank you for the screenshot! 🙏 I can see this is about your Secret Code${shown ? ` — the screen shows "${shown}"` : ''}. I'm connecting you with a teammate who will check it for you — one moment please.`;
}
export const PROMO_SCREEN_USERNAME_ASK: Record<string, string> = {
  en: 'Thank you for the screenshot! 😊 To check your account and the promotion details, may I kindly have your username?',
  tl: 'Salamat po sa screenshot! 😊 Para ma-check po namin ang inyong account at ang detalye ng promotion, maaari po bang ibigay ang inyong username?',
};
// "Group chat game" / "gc game" / "laro sa gc" with nothing else (ReqAI
// TKT-0456 / #88521: a model guess about Pumpkin Patch). Its meaning is open,
// so it gets the owner's probe, never a guess (L-119).
export function bareGroupGameMention(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.split(/\s+/).length > 6) return false;
  return /^(?:(?:the|about|yung|ung|sa|regarding|concern\s+(?:sa|about))\s+)*(?:group\s*chat|gc|telegram|tg)\s*(?:game|games|laro)(?:\s+(?:po|ko|nyo|niyo|ba|pls|please|lang))*\s*[?.!]*$|^(?:laro|game)\s+(?:sa|in)\s+(?:the\s+)?(?:gc|group\s*chat|telegram)(?:\s+po)?\s*[?.!]*$/i.test(t);
}
export const GROUP_GAME_PROBE: Record<string, string> = {
  en: 'In order to provide you with better assistance, may I know more details about your concern regarding the group chat game?',
  tl: 'Upang mas matulungan po namin kayo, maaari ko po bang malaman ang higit pang detalye tungkol sa inyong concern sa group chat game?',
};
/** "wala" / "none" / "no" — no screenshot, in answer to the code screenshot ask (TKT-0446 / #88265). */
/** After our Promotion-page screenshot ask, a short code-only follow-up with no
 *  screenshot ("ung sa code po na ishare", "yung 58 po sa code") — the member
 *  is restating the concern, not sending one (ReqAI TKT-0775 / #95752: got the
 *  sharer steps from the knowledge base instead of the re-ask). The caller
 *  requires the ask among our last bot messages. Guard context: keeps the
 *  owner's "screenshot first" rule from being skipped. False trigger: a
 *  member who moves to a different code question gets the re-ask once, then a
 *  teammate. Bypass: deposit / withdrawal / OTP / password words, or a longer
 *  message (a new topic). */
export function codeConcernRestated(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.split(/\s+/).length > 12) return false;
  if (/\b(otp|0tp|verification|password|deposit\w*|cash\s*-?\s*in|withdr\w*|widraw\w*|wd|cash\s*-?\s*out|gcash|maya|paymaya)\b/i.test(t)) return false;
  // "What is the referral bonus percentage?" names another promotion — a new
  // question, not the code concern again (AI review #137651: the Free Code
  // re-ask answered it).
  if (namesNonCodeTopic(t)) return false;
  return /\b(?:codes?|i?-?share\w*|shinare|redeem\w*|bonus|reward|premyo|prize|p?\d{2,3})\b/i.test(t);
}
export function noScreenshotAnswer(text: string | null | undefined): boolean {
  return /^\s*(?:wala|wla|walang|wala\s+po|wala\s+pa|wala\s+akong\s+(?:screenshot|ss|picture|pic)|none|no|nope|hindi|hnd|di\s+ko\s+alam|i\s+don'?t\s+have(?:\s+(?:one|it|a\s+screenshot))?)(?:\s+po)?\s*[.!]*\s*$/i.test(text || '');
}
// The member asks to cancel / reverse a withdrawal and get the money back in
// the game account ("cancel nyo yng cash out na 410 ibalik NYO SA account",
// ReqAI TKT-0480 / #87563: read as a deposit, the receipt guides were sent).
// The AI never cancels anything (owner 2026-10-30): the withdrawal check runs;
// completed → the Codary "cannot be canceled" text, otherwise a teammate.
const CANCEL_VERB = String.raw`(?:cancel\w*|i?-?cancel|i?balik\w*|ibabalik|pabalik\w*|pinababalik|binabalik|reverse\w*|refund\w*|bawiin|undo)`;
const WD_OBJ = String.raw`(?:cash\s*-?\s*out\w*|withdr\w*|withraw\w*|widraw\w*|wd)`;
export function asksCancelWithdrawal(text: string | null | undefined): boolean {
  const t = text || '';
  // A withdrawal ALREADY cancelled and not back yet ("na cancel na withdraw
  // ko wala pa pong nabalik", "Not refunded withdraw") is a different report.
  if (/\b(na-?\s*cancel\w*|cancell?ed|cancellee|refunded|nabalik|na-?\s*refund\w*)\b/i.test(t)) return false;
  // "anong oras nakakabalik yng 410 SA kridito" (ReqAI TKT-0483 / #87497: the
  // same member's ₱410 cash-out; got cashback times): money coming BACK to the
  // game credit / account, with an amount, no deposit / bonus / cashback word.
  if (/\b(nakakabalik|makakabalik|babalik|bumalik|bumabalik|maibalik|mabalik|ibabalik|ibalik)\b[^.?!]{0,40}\b(kridito|kredito|credit)\b/i.test(t)
    && /\b\d{2,}\b/.test(t) && !/\b(deposit\w*|depo|cash\s*-?\s*in|bonus\w*|cashback|promo\w*|rebate)\b/i.test(t)) return true;
  return new RegExp(String.raw`\b${CANCEL_VERB}\b[^.?!]{0,40}\b${WD_OBJ}\b|\b${WD_OBJ}\b[^.?!]{0,40}\b${CANCEL_VERB}\b`, 'i').test(t)
    && !/\b(how|paano|pano|can\s+i|pwede\s+ba)\b[^.?!]{0,20}\b(cancel)\b[^.?!]{0,20}\b(deposit)\b/i.test(t);
}
// A partner / other site shown floating or promoted on our page ("what was the
// site winmaya was promoting? The one floating at the bottom right", ReqAI
// TKT-0459 / #89328: got our own link, then a guessed Telegram link). Owner
// 2026-10-30: ask for a screenshot to identify which site it is; a teammate
// checks it. False trigger: a question about our own floating chat button →
// the screenshot shows it and the teammate answers.
export function asksFloatingSite(text: string | null | undefined): boolean {
  const t = text || '';
  const where = /\b(floating|float|pop\s*-?\s*up|popup|bottom\s+(?:right|left)|lumulutang|nakalutang|banner|alliance|partner\s+(?:site|brand|app)s?)\b/i;
  const what = /\b(site|website|web|app|brand|link|game|logo|icon|ad|ads)\b/i;
  return where.test(t) && what.test(t);
}
export const FLOATING_SITE_ASK: Record<string, string> = {
  en: 'To help us identify it, may we kindly ask for a screenshot of the site you see floating on our page? 😊',
  tl: 'Para po matukoy namin ito, maaari po bang magpadala kayo ng screenshot ng site na nakikita ninyong nakalutang sa aming page? 😊',
};
// "what is a promotion code", "promo code", "bonus code" (ReqAI TKT-0487 /
// #82092): the Secret / Free Code — answered with how to get and redeem it,
// never the promo list or "which code?". OTP / verification wording is not this.
export function asksPromoCode(text: string | null | undefined): boolean {
  const t = text || '';
  if (/\b(otp|0tp|verification|regist\w*|log\s*-?\s*in)\b/i.test(t)) return false;
  return /\b(promo(?:tion(?:al)?)?\s*-?\s*codes?|bonus\s*codes?|voucher\s*codes?|codes?\s+(?:ng|for|of|sa)\s+(?:the\s+)?promo(?:tion)?s?)\b/i.test(t);
}
export const PROMO_CODE_QUESTION = 'How can I get a Secret Code (free code / promotion code), and how do I redeem it?';
// Owner wording (2026-10-29, #86322) for the Secret / Redeem / Redemption Code.
export const SECRET_CODE_SCREENSHOT_ASK: Record<string, string> = {
  en: 'To help us check your concern regarding the Secret Code, may we kindly ask you to provide a screenshot of your Promotion page?',
  tl: 'Para po ma-check namin ang inyong concern tungkol sa Secret Code, maaari po bang magpadala kayo ng screenshot ng inyong Promotion page?',
};
export const FREE_CODE_SCREENSHOT_ASK: Record<string, string> = {
  en: 'In order for us to further review your concern regarding the Free Code, may we kindly request that you attach a screenshot of your Promotion page? This will help us check your concern more accurately. 😊',
  tl: 'Para po mas masuri namin ang inyong concern tungkol sa Free Code, maaari po bang mag-attach kayo ng screenshot ng inyong Promotion page? Makakatulong po ito para mas tumpak naming ma-check ang inyong concern. 😊',
};
export const FREE_CODE_SCREENSHOT_REASK: Record<string, string> = {
  en: 'We understand your concern regarding the Free Code. However, we still need a screenshot of your Promotion page to review this further. Kindly send the screenshot so we can assist you accordingly. Thank you for your cooperation. 😊',
  tl: 'Nauunawaan po namin ang inyong concern tungkol sa Free Code. Gayunpaman, kailangan pa rin po namin ang screenshot ng inyong Promotion page para masuri ito. Pakisend po ang screenshot para matulungan namin kayo nang maayos. Salamat po sa inyong kooperasyon. 😊',
};
/** The site's "Too many pending deposits. Please try again in a few minutes.
 *  Or contact CS." error — in a screenshot's vision text or typed (owner
 *  2026-10-28, #83050: read as a wrong receipt and sent the How to Get
 *  Receipt guides). */
export function tooManyPendingDeposits(text: string | null | undefined): boolean {
  // "too many deposit requests / attempts" (TKT-0443 / #88223) is the same site error.
  return /\btoo\s+many\s+pending\s+deposits?\b|\btoo\s+many\s+deposits?\b|\btoo\s+many\s+(?:pending\s+)?deposit\s+(?:requests?|attempts?)\b|\bmasyadong\s+(maraming|madaming)\s+pending\s+(na\s+)?deposit/i.test(text || '');
}
// Too many deposit requests (owner 2026-10-31, ReqAI TKT-0565 — replaces "wait
// 5–10 minutes"): typed → a screenshot of the message; the screenshot → thanks
// + a teammate who raises the ticket for the payment (PYM) team.
// Requester wording, verbatim (ReqAI TKT-0818; owner decision 2026-11-06: the
// wait spiel FIRST, then screenshot → teammate if it still fails).
export const TOO_MANY_WAIT_SPIEL: Record<string, string> = {
  en: 'We understand your concern regarding the "Too Many Deposit Request" error.\n\nTo resolve this issue, we kindly ask you to wait for 5–10 minutes before trying the transaction again. This will allow the system to refresh and help ensure a smoother processing experience.\n\nAfter the waiting period, you may try to proceed with your transaction again. Thank you for your patience and understanding while the system processes and resolves the issue.',
  tl: 'Nauunawaan po namin ang inyong concern kaugnay ng "Too Many Deposit Request" na error.\n\nUpang maayos po ang isyung ito, hinihiling po namin na maghintay muna ng 5–10 minuto bago muling subukan ang inyong transaction. Makakatulong po ito upang ma-refresh ang system at matiyak ang mas maayos na proseso.\n\nPagkatapos po ng itinakdang oras, maaari na po ninyong subukan muli ang inyong transaction. Maraming salamat po sa inyong pasensya at pag-unawa habang inaayos ng system ang inyong request.',
};
export const TOO_MANY_SCREENSHOT_ASK: Record<string, string> = {
  en: "I'm sorry for the trouble with your deposit. 🙏 To check this for you, may I kindly ask for a screenshot of the message you see when you try to deposit?",
  tl: 'Paumanhin po sa abala sa inyong deposit. 🙏 Para ma-check po namin ito, maaari po bang magpadala kayo ng screenshot ng mensaheng lumalabas kapag sinusubukan ninyong mag-deposit?',
};
export const TOO_MANY_HANDOFF: Record<string, string> = {
  en: "Thank you for the screenshot! 🙏 I'm connecting you with a teammate who will raise this with our payment team — one moment please.",
  tl: 'Salamat po sa screenshot! 🙏 Iko-connect ko na po kayo sa isang teammate na magpapaabot nito sa aming payment team. Sandali lang po.',
};
export const TOO_MANY_PENDING_REPLY: Record<string, string> = {
  en: 'Based on the screenshot the issue you are experiencing. At the moment, is your deposit may not proceed because the system has detected too many pending deposit attempts.\n\nWe kindly request that you wait for 5–10 minutes before trying to make another deposit. This will allow the system to refresh and help prevent further errors.\n\nThank you for your patience and understanding. If you need further assistance, please feel free to contact us. 😊',
  tl: 'Batay po sa screenshot, nakikita namin ang issue na inyong nararanasan. Sa ngayon po, maaaring hindi matuloy ang inyong deposit dahil may na-detect ang system na masyadong maraming pending na deposit attempts.\n\nMangyaring maghintay po ng 5–10 minuto bago subukang mag-deposit muli. Makakatulong po ito para ma-refresh ang system at maiwasan ang karagdagang error.\n\nMaraming salamat po sa inyong pasensya at pag-unawa. Kung kailangan pa po ninyo ng tulong, huwag po kayong mag-atubiling makipag-ugnayan sa amin. 😊',
};
/** "Cash back? 0.01? Huh? Ano yan?" — the member is upset at a small cashback
 *  amount (owner 2026-10-28, #82997: got the generic types-and-rates
 *  explanation). Cashback + a tiny amount, or a confused / "so small" reaction. */
export function questionsCashbackAmount(text: string | null | undefined): boolean {
  const t = text || '';
  if (!/\bcash\s*-?\s*back\b/i.test(t)) return false;
  return /(?:^|[^\d])0?\.\d{1,2}\b|\b0\.\d+\b|\b[1-9]\s*(?:pesos?|php|₱)\b|₱\s*\d+(?:\.\d+)?\b/i.test(t)
    || /\b(huh|ano\s+(yan|ito|to|yun)|ang\s+liit|napakaliit|maliit|so\s+small|too\s+small|tiny|bakit\s+(ganyan|ganito|ang\s+liit|ganun)|why\s+(so|is\s+it\s+so)\s+(small|low|little)|barya|piso\s+lang|ganun\s+lang|yun\s+lang|that'?s\s+it)\b/i.test(t);
}
export const CASHBACK_AMOUNT_REPLY: Record<string, string> = {
  tl: 'Nauunawaan po namin ang inyong pagkadismaya sa cashback na inyong natatanggap. Ang halaga po ng cashback ay nakadepende sa inyong kabuuang valid turnover, uri ng larong nilaro, at kategorya ng cashback na inyong kino-claim, dahil magkakaiba po ang percentage rate ng bawat isa. Maraming salamat po sa inyong pang-unawa. 😊',
  en: 'We understand your disappointment with the cashback you received. The cashback amount depends on your total valid turnover, the type of game you played, and the cashback category you are claiming, as each one has a different percentage rate. Thank you for your understanding. 😊',
};
/** "How can I get my referral link?" (ReqAI TKT-0586 / TKT-0587, #79568 /
 *  #79382: the quick-menu question got the Claim-bonus steps, then a "which
 *  device?" ask and a teammate). A referral / invite / share link + a how /
 *  where / get word, or the bare words alone. Not a bonus / claim / commission
 *  question, and not a link that doesn't work or a friend's missing reward —
 *  those keep their own handling. */
export function asksReferralLink(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!/\b(re?f+e?r+(?:r?al+|al)?|invite|invit\w*|imbit\w*|share)\s*(?:&\s*earn\s*)?(?:code\s*)?-?\s*links?\b|\blinks?\s+(?:(?:ko|ng|for|sa|of|the|my|aking|ang|yung|para)\s+){0,3}(?:re?f+e?r+(?:r?al+|al)?|invite|imbitasyon)\b/i.test(t)) return false;
  if (/\b(bonus\w*|claim\w*|commission\w*|komisyon|reward\w*|income|kita|earnings?|turnover|tier|percent\w*|not\s+work\w*|doesn'?t\s+work|ayaw|hindi\s+(gumagana|ma-?open|mabuksan)|error|invalid|expired?|di\s+gumagana|wala\s+pa|hindi\s+pumasok|registered|nag-?register|nagrehistro)\b/i.test(t)) return false;
  const bare = t.replace(/[^\p{L}\s&]/gu, ' ').trim().split(/\s+/).length <= 4;
  return bare || /\b(how|where|get|find|copy|see|view|locate|what|paano|pano|panu|saan|san|asan|nasaan|nasan|makuha|kunin|kuha|makita|hanapin|mahanap|kopyahin|kopya|i-?copy|mag-?copy|ano|nawala|lost|send|give|penge|pahingi|bigay|bigyan)\b/i.test(t);
}
// Requester's template, verbatim (ReqAI TKT-0698 / #98657: the steps alone,
// without the Referral Promotion's terms). The guide image is sent with it.
const REFERRAL_TEMPLATE: Record<'en' | 'tl', string> = {
  en: "To join the Referral Promotion, just follow these simple steps:\n\n1. Copy your referral link from the 'Refer' menu.\n2. Invite friends to register using your referral link.\n3. Claim your referral bonus from the 'Refer' page once qualified.\n\n✅ Terms and Conditions:\n1. Your friends must register using your referral link.\n2. Your friends must make at least one (1) deposit.\n3. Your bonus will be based on your friends' valid turnover.",
  tl: "Para makasali po sa Referral Promotion, sundan lang po ang mga simpleng steps na ito:\n\n1. I-copy ang inyong referral link mula sa 'Refer' menu.\n2. Imbitahan ang inyong mga kaibigan na mag-register gamit ang inyong referral link.\n3. I-claim ang inyong referral bonus sa 'Refer' page kapag qualified na.\n\n✅ Terms and Conditions:\n1. Kailangang mag-register ang inyong mga kaibigan gamit ang inyong referral link.\n2. Kailangang makapag-deposit ang inyong mga kaibigan ng kahit isang (1) beses.\n3. Ang inyong bonus ay base sa valid turnover ng inyong mga kaibigan.",
};
export const REFERRAL_LINK_REPLY: Record<'en' | 'tl', string> = REFERRAL_TEMPLATE;
/** No guide image for the brand: the same template (it names no image). */
export const REFERRAL_LINK_REPLY_NO_IMAGE: Record<'en' | 'tl', string> = REFERRAL_TEMPLATE;
/** "I withraw 2000 pesis" — a withdrawal of an amount stated, not asked about
 *  (ReqAI TKT-0590 / #101704: got "You can withdraw PHP 2,000… minimum PHP
 *  100… 1x turnover"). Returns the amount, else null. Not a question (how /
 *  can / minimum / ?), not "can't withdraw" (its own clarify), short. */
export function statesWithdrawalAmount(text: string | null | undefined): string | null {
  const t = (text || '').trim();
  if (!t || t.length > 60 || t.split(/\s+/).length > 8 || /\?/.test(t)) return null;
  if (!/\b(?:withdr?a?w\w*|withraw\w*|widraw\w*|wdraw\w*|wd|nag-?withdraw\w*|nag-?wd|winithdraw|cash\s*-?\s*out|nag-?cash\s*-?\s*out)\b/i.test(t)) return null;
  if (/\b(how|can|could|may|paano|pano|panu|pwede|puwede|pede|possible|minimum|maximum|min|max|limit|ilan|magkano|turnover|rollover|fee|when|kailan|why|bakit|can'?t|cannot|cant|hindi|hinde|di|diko|ayaw|unable|failed|want|gusto|balak|will)\b/i.test(t)) return null;
  // The concern is already said (pending / not received / cancel / reference …) → its own flow.
  if (/\b(pending|processing|process|not|no|nothing|wala|wla|still|until|pa\b|pa\s*rin|padin|parin|dumating|dumadating|received?|recieved?|receive|cancel\w*|refund\w*|ibalik|balik|reference|ref|show|access|issue|problem|tulungan|tulong|help|already|kahapon|yesterday|okay|ok|paki\w*|pwd|minutes?|mins?|hours?|hrs?|oras|araw|days?|succeed\w*|success\w*|completed?)\b/i.test(t)) return null;
  if (/\d{1,2}[-/:]\d{1,2}([-/:]\d{2,4})?|\d{2}:\d{2}|\b0?9\d{9}\b/.test(t)) return null;
  const m = t.match(/(?<![\w,.])(?:₱|php|p)?\s*(\d{1,3}(?:,\d{3})+|\d{1,6})(?![\d,])(?:\.\d{1,2})?\s*(?:pesos?|pesis|php|piso|k)?\b/i);
  if (!m) return null;
  const n = Number(m[1]!.replace(/,/g, '')) * (/k\b/i.test(m[0]) ? 1000 : 1);
  return n >= 10 && n <= 100_000 ? n.toLocaleString('en-US') : null;
}
export function wdStatedConcernAsk(lang: string, amount: string): string {
  return lang === 'en'
    ? `Thank you for reaching out! 😊 May I confirm if you have a concern with your PHP ${amount} withdrawal — for example, it hasn't arrived in your GCash or PayMaya yet? If so, please share your username so I can check its status for you.`
    : `Salamat po sa pag-message! 😊 May concern po ba kayo sa inyong ₱${amount} withdrawal — halimbawa, hindi pa po ito dumarating sa inyong GCash o PayMaya? Kung ganoon po, pakibigay po ang inyong username para ma-check ko ang status nito.`;
}
/** An OTP request screen the member already sent (ReqAI TKT-0591 / #101787:
 *  the BAYPH login screen with "OTP Code sent", then "login otp code" got the
 *  ask for that same screenshot). Login: a login / sign-in screen or a phone
 *  number with an OTP field, never a registration screen. */
export function isOtpRequestScreen(description: string | null | undefined, purpose: 'login' | 'register'): boolean {
  const d = description ?? '';
  if (!/\b(otp|verification\s+code|code\s+sent)\b/i.test(d)) return false;
  if (/\b(express\s+send|sent\s+via|receipt)\b/i.test(d) && !/\b(log\s*-?\s*in|login)\b/i.test(d)) return false;
  const reg = /\b(regist\w*|sign\s*-?\s*up|create\s+(?:an\s+)?account)\b/i.test(d);
  return purpose === 'register' ? reg : !reg && /\b(log\s*-?\s*in|login|sign\s*-?\s*in|phone\s+number)\b/i.test(d);
}
/** An OTP request screen whose purpose it doesn't show ("Site: WINMAYA.
 *  Username field: 0917…. The screen says “OTP Code sent.”", ReqAI TKT-0709)
 *  — it still answers the screenshot step for whichever purpose the member
 *  names, since it shows neither the other purpose nor a receipt. */
/** A registration form waiting for the OTP: "register" / "sign up" named, or
 *  the OTP sent on a form with a username, a password and a phone number (a
 *  login needs only one of them). TKT-0873 / TKT-0880. */
export function isRegisterOtpForm(description: string | null | undefined, otpTalk = false): boolean {
  const d = description ?? '';
  if (/\b(?:receipt|transaction\s+(?:no|history)|withdraw\w*|deposit\w*)\b/i.test(d)) return false;
  const otp = /\b(?:otp|verification\s+code)\b/i.test(d);
  const reg = /\b(?:regist(?:er|ration)\w*|sign[-\s]?up)\b/i.test(d) && !/\blogin\s*\/\s*register\b|\blog-?in\s+or\s+regist/i.test(d);
  const fullForm = /\busername\b/i.test(d) && /\bpassword\b/i.test(d) && /\bphone\b/i.test(d);
  // otpTalk: the member just said the OTP doesn't arrive — the full form is then the registration.
  return (reg && (otp || fullForm || otpTalk)) || (fullForm && (otpTalk || (otp && /\b(?:code\s+sent|resend|otp\s+code)\b/i.test(d))));
}
export function isOtpScreenAnyPurpose(description: string | null | undefined): boolean {
  const d = description ?? '';
  // "…, not a payment receipt" is the vision model ruling a receipt OUT (TKT-0773) — not a receipt.
  const dd = d.replace(/\bnot\s+(?:a\s+)?(?:payment\s+|transaction\s+)?receipt\b/gi, '');
  return /\b(otp|verification\s+code|code\s+sent)\b/i.test(dd) && !/\b(express\s+send|sent\s+via|receipt|transaction\s+no|ref\.?\s+no)\b/i.test(dd);
}
// The purpose ask answered without a purpose ("Yes please", "ok", "opo") →
// asked once more with the two options spelled out (prod 2026-10-28, #83807:
// "Yes please" went straight to the full name + phone ask).
export const OTP_PURPOSE_REASK: Record<string, string> = {
  en: 'Just to make sure I help you the right way — is the OTP for logging in to your existing account, or for registering a new account? 😊',
  tl: 'Para po matulungan ko kayo nang tama — ang OTP po ba ay para sa pag-login sa inyong existing account, o para sa pagrerehistro ng bagong account? 😊',
};
// "Hindi po for registration", "it isn't for login" — a purpose ruled OUT.
// "for / para sa" is required: "why my account not log in" REPORTS a login
// problem (60-day replay), it does not rule login out.
const NEG_PURPOSE_RE = /\b(?:hindi|hinde|hnd|di|not|no|isn'?t|is\s+not|wasn'?t|aren'?t)\s+(?:po\s+|pa\s+|really\s+)?(?:for|para\s+sa|pang)\s*-?\s*(?:the\s+|a\s+|an\s+)?(?:regist\w*|rehistro|pag-?\s*rehistro|sign\s*-?\s*up|log\s*-?\s*in|login)\b/gi;
export function negatesOtpPurpose(text: string | null | undefined): boolean {
  NEG_PURPOSE_RE.lastIndex = 0;
  const r = NEG_PURPOSE_RE.test(text || '');
  NEG_PURPOSE_RE.lastIndex = 0;
  return r;
}
/** "How do I register an account?", "paano po mag register" — asks for the
 *  registration steps (AI review #137293). */
export function asksHowToRegister(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 120 || /\b(otp|0tp|code|verification)\b/i.test(t)) return false;
  return /\bhow\s+(?:do|can|to|will|should)\s+(?:i\s+|we\s+)?(?:register|sign\s*-?\s*up|create|make|open)\b|\b(?:paano|pano|panu|pa'?no)\s+(?:po\s+)?(?:ba\s+)?(?:mag-?\s*(?:pa)?(?:register|regist\w*|rehistro|sign\s*-?\s*up)|gumawa\s+ng\s+(?:acc\w*|account)|mag\s*-?\s*create)\b/i.test(t);
}
/** The OTP is for something other than logging in or registering — claiming
 *  a prize / bonus ("to claim the prize po", AI review #136903). */
export function otpForClaim(text: string | null | undefined): boolean {
  return /\b(?:claim\w*|ma-?\s*claim|i-?\s*claim|prize|premyo|reward|bonus|event)\b/i.test(text || '');
}
// Requester-style wording (AI review #136903): a screenshot of the OTP step
// while claiming the prize, then a teammate.
export const OTP_CLAIM_SCREENSHOT_ASK: Record<string, string> = {
  en: "Thank you for clarifying. 😊 So we can check it properly, could you please send a screenshot of the screen where the OTP is asked while you're claiming the prize?",
  tl: 'Salamat po sa paglilinaw. 😊 Para po ma-check namin ito nang maayos, maaari po bang magpadala kayo ng screenshot ng screen kung saan hinihingi ang OTP habang kine-claim ninyo ang prize?',
};
/** The answer to OTP_PURPOSE_ASK → 'register' | 'login' | null. */
export function otpPurposeAnswer(text: string | null | undefined): 'register' | 'login' | null {
  // "How do I register an account?" is a new question, not the OTP's purpose
  // (AI review #137293: got the registration-OTP screenshot ask).
  if (asksHowToRegister(text)) return null;
  // "Hindi po for registration po, to claim the prize po" — registration
  // ruled OUT (AI review #136903: read as registration).
  const t = (text || '').replace(NEG_PURPOSE_RE, ' ');
  // "Naka-register na po ako", "already registered" — an EXISTING account (ReqAI
  // TKT-0539 / TKT-0521: read as registering) → login.
  if (/\b(?:naka-?\s*regist\w*|nag-?regist\w*|registered)\s+(?:na|napo|na\s+po|already)\b|\balready\s+(?:registered|have\s+an?\s+acc\w*)\b|\bmay\s+(?:acc|account)\s+na\b/i.test(t)) return 'login';
  // "nag reregister pa lang ako", "wala pa akong acc" (#81050) — registering.
  // "new acc", "bagong acct", "gagawa pa lang ng acc" (ReqAI TKT-0496 / #90583:
  // "new acc" read as nothing → the existing-account name + phone check).
  // …never a new e-wallet / bank account ("new acc paymaya").
  const ACC = String.raw`acc(?:t|nt|ount)?(?!\s+(?:ko\s+)?(?:pay\s*maya|maya|g\s*cash|bank|e-?wallet))`;
  // "my newly created account", "bagong gawa na account", "kakagawa ko lang ng acc" (ReqAI TKT-0773).
  if (new RegExp(String.raw`\bnewly\s+(?:created|made|registered|opened)\s+${ACC}|\bbagong\s+gawa(?:ng|\s+na)?\s+${ACC}|\bkakagawa\s+(?:ko\s+)?(?:lang\s+|lng\s+)?(?:po\s+)?(?:ng\s+)?${ACC}`, 'i').test(t)) return 'register';
  if (new RegExp(String.raw`\b((nag\s*-?\s*)?(re-?)?regist\w*|register|sign\s*-?\s*up|new\s+${ACC}|new\s+(?:member|user|player)|(?:pani)?bagong\s+(?:member|user|miyembro)|(?:pani)?bagong\s+${ACC}|mag-?(pa)?rehistro|pag-?\s*(pa)?rehistro|nag\s*-?\s*(pa)?rerehistro|rehistro|gagawa\s+(?:pa\s+(?:lang\s+|lng\s+)?)?(ng\s+)?${ACC}|create\s+(an?\s+)?${ACC}|wala\s+pa\s+(po\s+)?(akong|ako\s+ng)\s+${ACC}|no\s+${ACC}\s+yet|don'?t\s+have\s+an?\s+${ACC})\b`, 'i').test(t)) return 'register';
  // "para maka passok sa link", "password po" (#86245) — getting in = login.
  // "logging in", "For logging on", "log on" (ReqAI TKT-0467 / #85063: asked again, then the name + phone ask).
  // A bare "Logging" (ReqAI TKT-0524 / #92419) is login too.
  if (/^\s*logg?ing\s*[.!]*\s*$/i.test(t)) return 'login';
  if (/\b(logg?\s*-?\s*in|logg?in|logg?ing\s*-?\s*(?:in|on)|log\s*-?\s*on|logon|signing\s+in|mag-?\s*log|existing|sign\s*-?\s*in|account\s+ko|my\s+account|maka-?\s*pa?s+ok|makapag-?login|pa?s+ok|pumasok|password|pass)\b/i.test(t)) return 'login';
  return null;
}
// "Pano mag palet nG username" — usernames can't be changed (owner wording
// 2026-10-25, #63480: the AI pointed to Profile, then asked "which username").
export function asksUsernameChange(text: string | null | undefined): boolean {
  return /\b(palit\w*|palet\w*|papalitan|mapalitan|change|chang|baguhin|ibahin|edit|rename|i-?change|i-?edit)\s+(ko\s+|ang\s+|ng\s+|yung\s+|my\s+|the\s+|po\s+|nang\s+)?(user\s*name|username|uname|login\s*id)\b|\b(user\s*name|username)\s+(ko\s+)?(pa(pa)?litan|palit|change|baguhin)\b/i.test(text || '');
}
export const USERNAME_PERMANENT: Array<Record<string, string>> = [
  {
    tl: 'Pasensya na po, ngunit hindi na po maaaring mapalitan ang inyong username kapag ito ay nairehistro na, dahil sa kadahilanang pangseguridad at upang mapanatili ang integridad ng kasaysayan ng mga transaksyon ng inyong account. 😊',
    en: "We're sorry, but your username can no longer be changed once it has been registered, for security reasons and to keep your account's transaction history intact. 😊",
  },
  {
    tl: 'Nauunawaan ko po na nais ninyong palitan ang inyong username. Gayunpaman, permanente na po ito kapag nairehistro na upang mapanatili ang seguridad ng inyong account at ang integridad ng inyong transaction history. Salamat po sa inyong pang-unawa. 😊',
    en: 'I understand that you would like to change your username. However, it becomes permanent once registered, to keep your account secure and your transaction history intact. Thank you for your understanding. 😊',
  },
];
// "Paulit ulit lang" right after the deposit username + receipt ask — the
// member pushes back instead of answering. Nothing was verified, so the ask
// stands, in the owner's wording (2026-10-25, #63733: the AI said the deposit
// was "under review by the relevant team").
// "Ano ba tong link nyu" right after the deposit ask (ReqAI TKT-0771 / #98605:
// the open deposit issue was dropped and an app-link answer was made up) — a
// confused / frustrated line, the same as a pushback on the ask.
const CONFUSED_RE = /\bano\s*ba\s*(?:to|tong|yan|yang|yung|ito|iyan)\b|\banong?\s+(?:link|site)\b|\bano\s+(?:ba\s+)?(?:yung|tong|itong)\s+(?:link|site)\b|\bwhat\s+(?:is\s+)?(?:this|the)\s+(?:link|site)\b/i;
export function confusedLine(text: string | null | undefined): boolean {
  // A real question ("ano ba yung username, pano makita") is not confusion.
  if (/\b(username|pano|paano|panu|saan|san|where|how|makita)\b/i.test(text || '')) return false;
  return (text || '').trim().split(/\s+/).length <= 8 && CONFUSED_RE.test(text || '');
}
export function pushesBackOnAsk(text: string | null | undefined): boolean {
  if (confusedLine(text)) return true;
  return /\b(paulit[\s-]*ulit|ulit[\s-]*ulit|ilang\s+beses|sabi\s+ko\s+na|binigay\s+ko\s+na|bigay\s+ko\s+na|ayaw\s+ko|ayoko|bakit\s+(pa\s+)?kailangan|wala\s+na\s+bang\s+iba|puro\s+(kayo|tanong|hingi)|nakakainis|nakakabwisit|kakainis|bwisit|walang\s+kwenta|repeat(ing|ed)?|same\s+(answer|reply|thing|question)|again\s+and\s+again|over\s+and\s+over|already\s+(told|gave|sent)|why\s+(do\s+)?(you|u)\s+need|i\s+won'?t\s+give|no\s+need|useless|annoying)\b/i.test(text || '');
}
export const DEPOSIT_ASK_STANDS: Record<string, string> = {
  tl: 'Nauunawaan ko po na nakakadismaya ang paulit-ulit na paghihintay sa inyong deposit. Pasensya na po sa abalang ito. Gayunpaman, kailangan po namin ang inyong username at screenshot ng deposit transaction upang ma-verify at ma-follow up nang maayos ang inyong concern. Umaasa po kami sa inyong kooperasyon upang matulungan namin kayo. 😊',
  en: "I understand how frustrating it is to keep waiting for your deposit, and I'm sorry for the inconvenience. However, we need your username and a screenshot of your deposit transaction to verify and properly follow up on your concern. We hope for your cooperation so we can help you. 😊",
};
// "Nakuwa ko share earn" while the missing-balance username ask is open — the
// promo the balance came from (owner 2026-10-25, #64244: answered with how to
// share the Secret Code). Names the promo, so a teammate checks it.
export function namesPromoSource(text: string | null | undefined): string | null {
  const m = (text || '').match(/\b(share\s*(and|&|n|'n)?\s*earn|secret\s*code|refer(ral)?(\s*(and|&)\s*earn)?(\s*bonus)?|cash\s*back|rebate|spin\s*-?\s*wheel|free\s*(ball|spin|bonus|100)|daily\s*free|welcome\s*bonus|first\s*deposit\s*bonus|bonus|promo(tion)?s?|rewards?|premyo|prize)\b/i);
  return m ? m[0] : null;
}
export const PROMO_BALANCE_HANDOFF: Record<string, string> = {
  en: "Thank you for the details. I'm connecting you with a teammate who will check the missing balance from your {promo} reward — one moment please. 🙏",
  tl: 'Salamat po sa detalye. Iko-connect ko na po kayo sa isang teammate na magche-check ng nawalang balance mula sa inyong {promo} reward. Sandali lang po. 🙏',
};
export const UNCLEAR_ISSUE_REASK: Record<string, string> = {
  en: "I understand, and I'm sorry for the trouble. 🙏 So we can check this properly, could you please send a screenshot of the error or what you see on your screen? If you can't take one, just share your username and a teammate will check your account for you.",
  tl: 'Naiintindihan ko po, at pasensya na po sa abala. 🙏 Para po ma-check namin ito nang maayos, maaari po bang magpadala kayo ng screenshot ng error o ng lumalabas sa inyong screen? Kung hindi po kayo makapag-screenshot, ibigay lang po ang inyong username at iche-check ito ng isang teammate.',
};
export const UNCLEAR_ISSUE_SCREENSHOT_ASK: Record<string, string> = {
  en: "To help us better understand your concern, could you please share a screenshot of the issue or error message you're experiencing? This will help us identify the problem and provide the appropriate assistance.",
  tl: 'Para po mas maintindihan namin ang inyong concern, maaari po bang magpadala kayo ng screenshot ng problema o error message na nakikita ninyo? Makakatulong po ito para matukoy namin ang problema at mabigyan kayo ng tamang tulong.',
};

// A named bonus the member shows or names (owner 2026-10-23, #59690: a
// "Mystery Box Freebet" screenshot + "Pano yan ma claim" got the Daily Free
// steps — the knowledge base has nothing on Mystery Box or free bets).
// bonusNameIn: the quoted name the vision step read off a bonus / free-bet
// screen ("“Mystery Box Freebet”"), or a free-bet / mystery-box name typed.
const BONUS_WORD_RE = /\b(free\s*-?\s*bets?|freebets?|bonus(?:es)?|free\s*spins?|mystery\s*box|voucher|rebate|cashback|reward|coupon)\b/i;
export function bonusNameIn(text: string | null | undefined): string | null {
  const t = text || '';
  if (!BONUS_WORD_RE.test(t)) return null;
  for (const m of t.matchAll(/[“"]([^”"]{3,60})[”"]/g)) if (BONUS_WORD_RE.test(m[1]!)) return m[1]!.trim();
  const typed = /\b(mystery\s*box(?:\s+(?:free\s*-?\s*bets?|freebets?))?|free\s*-?\s*bets?|freebets?)\b/i.exec(t);
  return typed ? typed[1]!.trim() : null;
}
/** The words that pick this bonus out in the knowledge base ("Mystery Box
 *  Freebet" → "mystery box"); empty when the name is only generic words. */
export function bonusKeyWords(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(free\s*bets?|freebets?|free|bets?|bonus(es)?|php|active|promo(tion)?s?|the|my|ang|yung)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
}
/** "how do I claim / use it", "pano yan ma claim", "or magamit" — claim / use
 *  wording, or a short "how / where" question ("pano yan?") about it. */
export function asksClaimOrUse(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (/\b(claim\w*|ma-?claim|makuha|kunin|use|magamit|gamitin|ginagamit|redeem\w*|i?-?activate)\b/i.test(t)) return true;
  return t.split(/\s+/).length <= 5 && /\b(pa(?:a)?no|how|saan|where)\b/i.test(t);
}

export const hasRemoveWord = (t: string | null | undefined): boolean => REMOVE_WORD_RE.test(t || '');
/** "How to change number for withdrawal because wrong number e enter",
 *  "paano palitan gcash ko sa withdrawal" — changing a registered withdrawal
 *  e-wallet (ReqAI TKT-0770 / #95478: got the withdraw steps). A registered
 *  account can't be edited or deleted, so it gets the same Codary "HOW TO
 *  DELETE E-WALLET" answer (add up to five). Guard context: protects against
 *  the withdraw how-to for a wallet-change question. False trigger: a login /
 *  contact phone change (excluded: phone / mobile / contact / registered /
 *  login / otp / password words) and a withdrawal already sent to a wrong
 *  number (excluded: past-tense / arrival words — that is the withdrawal check). */
export function asksChangeWdNumber(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200) return false;
  if (/\b(phone|mobile|cp|sim|contact|registered\s+(?:phone|mobile|number)|log\s*-?\s*in|otp|password|withdrew|nag-?\s*withdraw\w*|na-?\s*withdraw\w*|sent|send|napunta|pumasok|received|natanggap|dumating|refund\w*|cancel\w*|ibalik|babalik|maibabalik|ma-?ibalik)\b/i.test(t)) return false;
  // An amount = a withdrawal already made to that number → the withdrawal check, not this answer (60-day replay).
  if (/\b\d{3,}\b/.test(t.replace(/\b0?9\d{9}\b/g, ''))) return false;
  const change = /\b(change|chang|palit\w*|papalitan|mapalitan|baguhin|ibahin|i-?correct|correct)\b/i;
  const target = /\b(number|numero|no\.|acc\w*|g-?cash|pay\s*maya|maya|e-?wallets?)\b/i;
  const wd = /\b(withdraw\w*|withdrawal|wd|cash\s*-?\s*out|g-?cash|pay\s*maya|maya|e-?wallets?)\b/i;
  return change.test(t) && target.test(t) && wd.test(t);
}
/** Remove one e-wallet because the five-account limit is reached (ReqAI TKT-0790
 *  / #99721: got the "you can add up to 5" answer, which doesn't help a member
 *  who already has 5) → a live agent. */
export function ewalletRemoveAtLimit(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  // "I already have 5 withdrawal accounts.. how can I erace the other and change"
  // (ReqAI TKT-1105 / #159715): replacing one at the limit is the same ask.
  return (REMOVE_WORD_RE.test(t) || /\bdelete\w*|delte\b/i.test(t) || /\b(?:replace|palitan|change)\b/i.test(t) && /\b(?:already\s+(?:have|has|got)|meron\s+na|may\s+(?:5|lima)\s+na|naka\s*-?\s*(?:5|lima))\b/i.test(t))
    && /\b(e-?\s?wallets?|g-?cash|pay\s*maya|maya|withdraw\w*|account|acc)\b/i.test(t)
    && /\b(5|five|lima|limit|max\w*|puno|full)\b/i.test(t);
}
export const EWALLET_LIMIT_HANDOFF: Record<string, string> = {
  en: "I understand — you've reached the limit of registered e-wallets and would like to remove one. I'm connecting you with a teammate who will verify your account and assist you with the e-wallet removal — one moment please. 🙏",
  tl: 'Naiintindihan ko po — naabot na ninyo ang limit ng registered e-wallets at gusto ninyong magtanggal ng isa. Iko-connect ko na po kayo sa isang teammate na magve-verify ng inyong account at tutulong sa pagtanggal ng e-wallet. Sandali lang po. 🙏',
};
/** Referral / invite commission mechanics — how much the invited friend must
 *  deposit / bet for the commission (ReqAI TKT-0791 / #99793: got the deposit
 *  steps twice) → a live agent. Not the referral link / how to share. */
export function referralMechanicsQuestion(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 220 || /https?:\/\/|\b(talo|natalo|chance\s+of\s+winn\w*|panalo|link|paano\s+(?:kumuha|makuha|mag-?share)|how\s+(?:to|do\s+i|can\s+i)\s+(?:get|share|invite))\b/i.test(t)) return false;
  const ref = /\b(?:invite\w*|inivite|na-?invite|referr?al|refer\w*|comm?iss?ion|komisyon|downline)\b/i;
  const mech = /\b(?:magkano|mag\s*kano|ilan|ilang|how\s+much|valid\s+bet|turnover|percent\w*|deposit\w*|dedeposit|ma\s*tatanggap|matatanggap|matanggap|walang\s+comm?iss?ion|no\s+commission)\b/i;
  return ref.test(t) && mech.test(t) && /\b(?:comm?iss?ion|komisyon|invite\w*|inivite|na-?invite)\b/i.test(t);
}
export const REFERRAL_MECHANICS_HANDOFF: Record<string, string> = {
  en: "Thank you for your question about the referral commission. 😊 I'm connecting you with a teammate who will check the referral details with you and explain exactly what your invited friends need to complete — one moment please. 🙏",
  tl: 'Salamat po sa inyong tanong tungkol sa referral commission. 😊 Iko-connect ko na po kayo sa isang teammate na magche-check ng referral details at magpapaliwanag kung ano ang kailangang gawin ng inyong mga na-invite. Sandali lang po. 🙏',
};
/** "Minimum 3 po ang kailangan sa share code bkt d pa po pumasok ang bunos" /
 *  "ung pang 3 na invite ko nag deposit nren pero d pa pumasok" — the SHARER's
 *  bonus not received after friends redeemed / deposited (ReqAI TKT-0792 /
 *  #97867: got the receiver answer, then a deposit check of the friend's
 *  deposit) → the username once, then a teammate. */
export function sharerBonusNotReceived(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 220 || /\b(otp|0tp|verification)\b/i.test(t)) return false;
  // The member's OWN deposit / a friend's code they entered = the receiver (eligibility), not the sharer (60-day replay).
  if (/\b(?:nag-?\s*)?depo\w*\s+(?:naman\s+)?(?:po\s+)?ako\b|\bako\s+(?:ay\s+)?nag-?\s*depo\w*|\bcode\s+ng\s+(?:kaibigan|friend)|\b(?:nilagay|niligay|inilagay|ni-?enter)\b/i.test(t)) return false;
  const shared = /\b(?:share\w*|shinare|shere|nag-?share|i-?share|invite\w*|na-?invite|inivite)\b/i;
  const friends = /\b(?:code|friends?|kaibigan|tatlo|three|\d+\s*(?:na\s+)?(?:friends?|kaibigan|invite\w*)|pang\s*\d|minimum\s*\d)\b/i;
  const notGot = /\b(?:d|di|hindi|hinde|wala|not|didn'?t|haven'?t)\b[^.?!]{0,25}\b(?:pumasok|pumapasok|natanggap|nakuha|dumating|received?|credited|get|got)\b/i;
  return shared.test(t) && friends.test(t) && notGot.test(t) && /\b(?:bonus|bunos|bonos|reward|premyo|prize|\d{2,3})\b|pumasok\s+(?:sa\s+)?(?:akin|skin|sakin)/i.test(t);
}
/** "Hindi ko po na received sa wallet yung share and earn" — the member's own
 *  Share & Earn reward not received (ReqAI TKT-0856 / TKT-0858, #119600: got
 *  the deposit-or-withdrawal question twice, then the mechanics). → username,
 *  then a teammate. A how-it-works question is not this. */
export function shareEarnNotReceived(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 220) return false;
  if (!/\bshare\s*(?:&|and|n|at|\+)\s*earn\b|\bshare\s*-?\s*earn\b|\bmega\s*share\b/i.test(t)) return false;
  if (/\b(?:how|paano|pano|what\s+is|ano\s+(?:ang|yung|po\s+ang))\b/i.test(t) && !/\b(?:hindi|di|wala|not|didn'?t|haven'?t)\b/i.test(t)) return false;
  return /\b(?:d|di|hindi|hinde|hnd|wala|wla|not|didn'?t|haven'?t|never|bakit)\b[^.?!]{0,40}\b(?:pumasok|pumapasok|natanggap|nakuha|dumating|na?\s*-?\s*received?|nareceive|credited|get|got|receive)\b/i.test(t);
}
export const SHARE_EARN_USERNAME_ASK: Record<string, string> = {
  en: "I'm sorry your Share & Earn reward hasn't reached your wallet yet. 🙏 May I have your username so a teammate can check your Share & Earn reward for you?",
  tl: 'Paumanhin po at hindi pa pumapasok sa inyong wallet ang Share & Earn reward. 🙏 Maaari ko po bang hingin ang inyong username para ma-check ng isang teammate ang inyong Share & Earn reward?',
};
export const SHARER_BONUS_USERNAME_ASK: Record<string, string> = {
  en: "I understand — you've shared your Secret Code and your invited friends have already deposited, but your sharer bonus hasn't arrived yet. 🙏 May I have your username so a teammate can check your invited friends and the bonus?",
  tl: 'Naiintindihan ko po — na-share na ninyo ang inyong Secret Code at nakapag-deposit na ang inyong mga na-invite, pero hindi pa pumapasok ang inyong sharer bonus. 🙏 Maaari ko po bang hingin ang inyong username para ma-check ng isang teammate ang inyong mga na-invite at ang bonus?',
};
/** "Please cancel my withdrawal" — the username first, worded for a cancellation
 *  (ReqAI TKT-0796 / #100015: got "sorry for the delay with your withdrawal").
 *  The withdrawal check then runs: completed → cannot be cancelled; otherwise
 *  a teammate requests the cancellation with Payment. */
export const CANCEL_WD_USERNAME_ASK: Record<string, string> = {
  en: "I understand you'd like to cancel your withdrawal. 🙏 May I kindly have your username so we can check the withdrawal and have a teammate request the cancellation with our Payment team?",
  tl: 'Naiintindihan ko po na gusto ninyong i-cancel ang inyong withdrawal. 🙏 Maaari ko po bang hingin ang inyong username para ma-check namin ang withdrawal at ma-request ng isang teammate ang cancellation sa aming Payment team?',
};
/** "Paano tanggalin ang acc doon naka link sa isa kung acc" — remove an e-wallet
 *  that is linked to ANOTHER account (ReqAI TKT-0813 / #104991: the limits were
 *  explained again and again) → the username first, then a teammate. */
export function removeLinkedEwallet(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  // "remove the other account for withdrawal" = one of their own withdrawal
  // e-wallets, not one linked to someone else (ReqAI TKT-0869 / #109721).
  if (/\b(?:other|another|second|2nd|old)\s+account\s+(?:for|in|sa|on|ng)\s+(?:my\s+)?(?:withdraw\w*|wd|cash\s*-?\s*out)\b/i.test(t) && !/\b(?:naka-?\s*link|linked|ibang\s+user\w*|another\s+user\w*|other\s+user\w*)\b/i.test(t)) return false;
  return (REMOVE_WORD_RE.test(t) || /\b(?:unlink\w*|i-?unlink|tanggal\w*)\b/i.test(t))
    && /\b(?:naka-?\s*link|linked|link|another|ibang\s+acc\w*|isa\s+(?:kung|kong|ko\s+na)\s+acc\w*|other\s+acc\w*)\b/i.test(t)
    && /\b(?:acc\w*|g-?cash|pay\s*maya|maya|e-?wallets?|number)\b/i.test(t);
}
export const LINKED_EWALLET_USERNAME_ASK: Record<string, string> = {
  en: "I understand you'd like to remove your GCash/PayMaya that is linked to another account. 🙏 May I kindly have your username so a teammate can verify the account and check the e-wallet for you?",
  tl: 'Naiintindihan ko po na gusto ninyong matanggal ang GCash/PayMaya na naka-link sa ibang account. 🙏 Maaari ko po bang hingin ang inyong username para ma-verify ng isang teammate ang account at ma-check ang e-wallet?',
};
export function asksRemoveEwallet(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return REMOVE_WORD_RE.test(t) && WALLET_TARGET_RE.test(t);
}
// The Free Balls promotion screen (owner 2026-10-22: a member sending it gets
// Codary's "What the Free Balls Promotion Means" answer), from the vision
// description — "Free Balls" plus its own markers, never a payment receipt.
export function isFreeBallsScreen(description: string | null | undefined): boolean {
  const d = description || '';
  const named = /free\s*-?\s*balls?[^.]{0,40}\b(page|screen|game|promo\w*)\b|\b(page|screen|game)\b[^.]{0,60}free\s*-?\s*balls?/i.test(d);
  const markers = /free\s*-?\s*balls?/i.test(d) && /(get more balls|\b\d+\s*balls?\b|plinko|pegs|\b188\b)/i.test(d);
  // The Promotion OVERVIEW page lists Free Balls as one tile among others
  // ("offer tiles like Daily Free, Cashback, Refer & Earn, Free Balls…") — not
  // the Free Balls screen (ReqAI TKT-0646 re-test #117308: got the Refer Ball
  // answer instead of a teammate after "bakit ganito yung acc").
  const promoNames = (d.match(/daily\s*free|cashback|refer\s*&?\s*(?:and\s*)?earn|share\s*&?\s*(?:and\s*)?earn|free\s*spins?|\bvip\b|free\s*balls?|mini\s*games?/gi) ?? []).map((x) => x.toLowerCase().replace(/\s+/g, ' '));
  if (new Set(promoNames).size >= 4) return false;
  return (named || markers) && !/successful payment|transfer successful|sent via gcash/i.test(d);
}
/** Codary's Free Ball answer ends by offering how to claim it. */
export function offeredFreeBallClaim(lastBot: string | null | undefined): boolean {
  return /would like to know how to claim|nais ninyo malaman kung paano ito i-claim/i.test(lastBot || '');
}

/** Our "how to delete e-wallet" answer ends with an offer to show how to add one. */
/** "nagkamali po ang lagay kong e wallet" — the registered e-wallet was
 *  entered wrongly (ReqAI TKT-1107 / #156939: after the "can't delete yet"
 *  answer it went to the deposit flow). Only used right after that answer. */
export function wrongEwalletEntered(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return /\b(?:nagkamali|nakamali|nagkamale|mali|maling|wrong|incorrect)\b/i.test(t) && /\b(?:e-?\s?wallets?|g-?cash|pay\s*maya|maya|number|numero|account|acc)\b/i.test(t)
    && !/\b(?:deposit\w*|depo|withdraw\w*|wd|receipt|resibo|otp|password)\b/i.test(t);
}
export function offeredAddEwallet(lastBot: string | null | undefined): boolean {
  return /guide you on how to add a gcash\/paymaya account|tulungan ko kayong magdagdag ng gcash\/paymaya account/i.test(lastBot || '');
}

// "I forgot my username" — asking for it makes no sense, so straight to a human.
export function forgotUsername(text: string | null | undefined): boolean {
  return /\bforgot\s+(?:my\s+)?(?:username|user\s*name|login\s+id)\b|\bnakalimutan\s+(?:ko\s+)?(?:ang\s+|yung\s+)?username\b|\bdon'?t\s+(?:know|remember)\s+my\s+username\b/i.test((text || '').trim());
}
export const FORGOT_USERNAME_HANDOFF: Record<string, string> = {
  en: "I'm sorry you can't log in. 🙏 For your account's security, I'm connecting you with a teammate who will help you recover your username — one moment please.",
  tl: 'Paumanhin po at hindi kayo makapag-login. 🙏 Para sa seguridad ng inyong account, iko-connect ko po kayo sa isang teammate na tutulong sa pag-recover ng inyong username. Sandali lang po.',
};

// Bare "i cant wd" / "hindi ako makapag-withdraw": can't FIND it, or a
// withdrawal didn't ARRIVE? Two different flows, so ask once instead of
// assuming a delay (docs/AICS_Issue_30092026.md ISSUE-20). Anything more
// specific ("pending", an amount, "not received", "can't find") takes its own path.
/** A short "help with MY withdrawal" — "help my wd", "pls check my
 *  withdrawal", "paki check wd ko", "problem with my wd" (prod #42153,
 *  2026-10-15: the model read "help my wd" as a delay only 1 in 4 times). "My"
 *  withdrawal + a help/check/problem word, nothing about how-to, timing,
 *  minimum, limits or turnover — those take their own paths. */
export function asksOwnWdHelp(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 50) return false;
  const own = /\b(?:my|aking)\s+(?:wd|withdraw(?:al)?s?|cash\s*out)\b|\b(?:wd|withdraw(?:al)?|cash\s*out)\s+(?:ko|namin)\b/i.test(t);
  const help = /\b(?:help|check|assist|problem|issue|pls|plz|please|tulong|tulungan|paki-?\w*)\b/i.test(t);
  const other = /\b(?:how|paano|pano|minimum|min|max(?:imum)?|limit|turnover|rollover|fee|long|time|kailan|gaano|where|saan|bonus|deposit)\b/i.test(t);
  return own && help && !other;
}
// "Nag withdraw poh akoh baket poh Hindi pa pumasok sa Maya koh" (prod #47061,
// 2026-10-19): the member's own withdrawal that hasn't arrived — a WD delay,
// decided in code. The model filed it as game_access_issue ("send a screenshot
// of the issue"), so the username they gave next never reached the BO check
// and no WD DELAY ticket was raised. Guard context: protects the WD flow.
// False trigger: none known — how-to / timing / limit / deposit wording is
// excluded, and the BO check itself answers whatever it finds.
/** "Kailangan ko po makuha ang resibo sa pay out" — the member wants the
 *  receipt of their own WITHDRAWAL (ReqAI TKT-0622 / #81774: got the GCash
 *  DEPOSIT receipt steps 4×). → the withdrawal check; a Completed one → the
 *  Missing WD ticket, whose receipt from Payment is then sent to the member. */
export function asksWithdrawalReceipt(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 160) return false;
  if (/\b(?:deposit\w*|depo|cash\s*-?\s*in|top\s*-?\s*up)\b/i.test(t)) return false;
  // Across one full stop too: "Penge ako resibo na na. Withdraw na sa gcash ko" (TKT-0758).
  // The transaction / reference number of a withdrawal too (ReqAI TKT-0835 / TKT-0836: "Pwedi po maka hingi ng transaction number para ma pakita ko sa gcash").
  // "Pwede Po ba makahingi Ng transaction slip po" right after the withdrawal ask (ReqAI TKT-1110 / #157158).
  if (/\b(?:transaction|trans|ref(?:erence)?)\s*(?:no\.?|number|num|#|id|slip)\b/i.test(t) && !/\b(?:na-?\s*send|nag-?\s*send|sinend|sent|pinadala|nagpadala)\b/i.test(t) && (/\b(?:pay\s*-?\s*out|withdraw\w*|wd|cash\s*-?\s*out|casout|winithdraw)\b/i.test(t) || /\b(?:hingi|hihingi|pahingi|makahingi|makakahingi|penge|request|makuha|send|pakita|ipakita|need|kailangan|give)\b/i.test(t))) return true;
  // "nag cash out po ako 800 pwede po ba makahingi ng resevo" (ReqAI TKT-0956: misspelt receipt → the generic username + receipt ask).
  const RCPT = String.raw`(?:resibo|risibo|resibu|resebo|resevo|resivo|recibo|reciept|receipt|resit|proof|prof)`;
  // A withdrawal that never arrived is the delay flow, not a receipt request ("may risibo kayo … pero walang dumating", 60-day replay).
  if (/\b(?:wala(?:ng)?\s+(?:pa\s+)?(?:dumating|dumadating|pumasok)|hindi\s+(?:pa\s+)?(?:dumating|pumasok)|not\s+(?:yet\s+)?(?:received|arrived))\b/i.test(t)) return false;
  // "Kunin ko po risibo ng cinash out ko" (ReqAI TKT-0962): "cinash out" / "nag cash out" too.
  const WDW = String.raw`(?:pay\s*-?\s*out|withdraw\w*|wd|cash\s*-?\s*out|cinash\s*-?\s*out|kinash\s*-?\s*out|casout|cashout|winithdraw)`;
  return new RegExp(String.raw`\b${RCPT}\b[^?!]{0,40}\b${WDW}\b|\b${WDW}\b[^.?!]{0,40}\b${RCPT}\b`, 'i').test(t);
}
// "Maaari ko po bang makuha ang resibo" / "pahingi po resibo" — the member
// asks US for a receipt and names no deposit or withdrawal (ReqAI TKT-0655 /
// #83687: got made-up "GCash app → Inbox" steps three times). Only Payment
// can send one → a teammate. Guard context: protects against a how-to answer
// to a receipt request. False trigger: a member asking where to find their
// own e-wallet receipt with a request word ("need ko resibo galing gcash")
// — excluded by the GCash / app / how words. Bypass: a deposit / withdrawal
// word (asksWithdrawalReceipt and the deposit flow take those).
export function asksUsForReceipt(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 120 || !/\b(?:resibo|resibu|receipt)\b/i.test(t)) return false;
  if (/\b(?:deposit\w*|depo|cash\s*-?\s*in|top\s*-?\s*up|withdraw\w*|wd|pay\s*-?\s*out|cash\s*-?\s*out)\b/i.test(t)) return false;
  if (/\b(?:not|hindi|di)\s+(?:a\s+|ang\s+)?(?:receipt|resibo)\b/i.test(t)) return false; // "i need not receipt 13 digits"
  if (/\b(?:sent|send\s+(?:ko|na|ko\s+na)|nag-?send|na-?send|nagpadala|pinadala|already|i\s+(?:will\s+)?send|ise-?send|gcash|maya|paymaya|app|how|paano|pano|saan|where)\b/i.test(t)) return false;
  return /\b(?:pahingi|penge|pengi|hingi|humingi|makuha|kunin|makakuha|ibigay|bigyan|pa-?send|padala|send\s+me|give\s+me|can\s+i\s+(?:get|have)|i\s+need|need\s+(?:ko|ko\s+na|na)|kailangan\s+ko)\b/i.test(t);
}
export const RECEIPT_REQUEST_HANDOFF: Record<string, string> = {
  en: "Thank you! I'm connecting you with a teammate who will check the transaction and help you with the receipt — one moment please. 🙏",
  tl: 'Salamat po! Iko-connect ko na po kayo sa isang teammate na magche-check ng transaksyon at tutulong sa inyo sa resibo. Sandali lang po. 🙏',
};
// "Deduction 200 nd nman pumasok sa gcash" — money left the account but never
// reached the member's e-wallet, with no deposit / withdrawal word (ReqAI
// TKT-0680 / #89854: got "send a screenshot of the error"). Which transaction
// it is can't be told from the words → a teammate. Guard context: protects
// against a generic probe on a money-missing report. False trigger: a deposit
// deducted from GCash and not credited to the account ("nabawas sa gcash pero
// di pumasok sa account") — excluded: the arrival must be INTO the e-wallet,
// and a deposit word stands down. Bypass: a withdrawal / deposit word (the
// missing-WD and deposit flows take those).
const DEDUCT_RE = /\b(?:deduct\w*|na-?deduct\w*|nabawas\w*|nabawasan|binawas\w*|bawas\w*|kinaltas|nakaltasan|kaltas\w*)\b/i;
const NOT_INTO_WALLET_RE = /\b(?:hindi|hinde|hnd|nd|nde|di|wala|wla|not|never|didn'?t|haven'?t|hasn'?t|has\s+not|have\s+not)\b[^.?!]{0,20}\b(?:pumasok|pomasok|pumapasok|dumating|natanggap|na-?receive|nareceive|received?|arrived?|reflect\w*|nag-?reflect)\b[^.?!]{0,15}\b(?:gcash|g-cash|maya|paymaya|e-?wallet)\b/i;
export function deductedNotInWallet(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 160) return false;
  // "withraw" / "widraw" / "with draw" too (#70846, #87942 → the missing-WD flow).
  if (/\b(?:deposit\w*|depo|dp|cash\s*-?\s*in|top\s*-?\s*up|with\s*d?raw\w*|widraw\w*|wd|cash\s*-?\s*out|pay\s*-?\s*out)\b/i.test(t)) return false;
  return DEDUCT_RE.test(t) && NOT_INTO_WALLET_RE.test(t);
}
export const DEDUCTED_NOT_IN_WALLET_HANDOFF: Record<string, string> = {
  en: "I'm sorry the amount hasn't reached your e-wallet yet. 🙏 I'm connecting you with a teammate who will check this transaction for you — one moment please.",
  tl: 'Pasensya na po at hindi pa pumapasok sa inyong e-wallet ang halaga. 🙏 Iko-connect ko na po kayo sa isang teammate na magche-check ng transaksyong ito. Sandali lang po.',
};
export function reportsWdNotReceived(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200) return false;
  // "with drawal" written apart, "widraw" / "withraw" (#89443, #87895).
  // "ni wedrow", "winidraw", "wdraw" too (ReqAI TKT-0733/0734, 2026-11-04).
  const wd = /\b(?:wd|withdraw\w*|withdrew|nag-?withdraw\w*|na-?\s*withdr\w*|winithdraw|mag-?withdraw|cash\s*-?\s*out|with\s+draw\w*|widraw\w*|withraw\w*|wi?n?i?th?d?r[eoa]w\w*|winidraw\w*|wedr[oa]\w*|widr[oa]\w*|wdraw\w*|win?dr[aeo]w\w*)\b/i.test(t); // "wedro" (ReqAI TKT-1027 / #147928)
  // "ndi pa naka rating", "Hindi pa pomapasok", "diko parin na rerevieve" (TKT-0733/0734/0737).
  const notInTypo = /\b(?:hindi|hndi|ndi|nd|di|dipa|dpa|diko|dko|wala)\s+(?:pa\s*|parin\s*|pa\s+rin\s*|po\s*|ko\s*)*(?:naka\s*-?\s*rating|nakarating|pomasok|pomapasok|na\s*-?\s*re-?c[ie]{1,2}ve\w*|nare-?c[ie]{1,2}ve\w*|na\s*-?\s*rerevieve|nakuha)\b/i.test(t);
  const notIn = notInTypo || /\b(?:hindi|di|dipo|dpo|wala|nd|ndi|hnd|hndi)\s+(?:(?:na|n|naman|nman|nmn)\s+)*(?:pa\s+(?:rin\s+|din\s+)?|parin\s+|padin\s+)?(?:po\s+)?(?:pumasok|pumapasok|dumating|dumarating|natanggap|natatanggap|nare-?reflect|nagre-?reflect|nag-?reflect|naka-?receive|napunta|naponta|nakarating|pumunta)\b|\b(?:didn['’]?t|did\s+not)\s+(?:go|reach|get)\s+(?:to|into|in)\b|\bwala\s+pa\b|\b(?:not|never)\s+(?:yet\s+)?(?:received|arrived|credited|reflected|entered|in)\b|\b(?:hasn'?t|haven'?t|has\s+not|have\s+not|didn'?t|did\s+not|still\s+(?:has\s+)?not)\s+(?:yet\s+)?(?:receive|received|arrive|arrived|come|came|enter|entered|reflect|reflected|been\s+(?:received|credited))\b|\bstill\s+(?:pending|processing)\b|\b(?:ang\s+|napaka\s*|sobrang\s+|bakit\s+(?:po\s+)?(?:ang\s+)?)?(?:tagal|matagal|delay\w*|na-?delay)\b/i.test(t); // "Bakit Po tagal pumasok ung withdraw" (ReqAI TKT-0514 / #86480)
  const other = /\b(?:how|paano|pano|minimum|min|max(?:imum)?|limit|turnover|rollover|fee|gaano|ilang|usually|normally|deposit\w*|bonus)\b/i.test(t);
  return wd && notIn && !other;
}
// A slow / missing DEPOSIT, misspellings included — "Bakit Ang tagal sumulod sa
// deni poset ko" (ReqAI TKT-0525 / #92447: got the withdrawal template),
// "Tagal pumasuk ng deposit" (TKT-0543 / #86225: got only the 5–30 minutes
// line). → the deposit flow (username first).
const DEP_ANY_RE = /\b(?:deposit\w*|depo|dini?\s*pos[ie]t\w*|deni\s*pos[ie]t\w*|dipos[ie]t\w*|depos[ie]t\w*|deposito|cash\s*-?\s*in|top\s*-?\s*up)\b/i;
export function reportsSlowDeposit(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200 || !DEP_ANY_RE.test(t)) return false;
  if (/\b(?:withdr\w*|wi?thr?aw\w*|widraw\w*|wd|cash\s*-?\s*out)\b/i.test(t)) return false;
  if (/\b(?:how|paano|pano|gaano|ilang|usually|normally|minimum|min|max\w*)\b/i.test(t)) return false;
  if (/\b(?:free|code|bonus|share|secret|promo\w*|reward|cashback|rebate)\b/i.test(t)) return false;
  // "Antagal … sa cash in na 50" — antagal / angtagal = ang tagal (ReqAI TKT-1018 / #147731: got the GCash / PayMaya deposit steps).
  return /\b(?:(?:an|ang)?tagal|matagal|delay\w*|na-?delay)\b/i.test(t)
    || /\b(?:hindi|hinde|hnd|nd|di|dipa|wala|wla)\s+(?:pa\s+|po\s+|parin\s+|pa\s+rin\s+){0,2}(?:pumasok|pumapasok|pomasok|sumulod|dumating|lumabas|na-?credit|nag-?reflect)\b/i.test(t)
    // "50 nlng deposit mawawala pa" — the deposit disappeared / will disappear
    // (ReqAI TKT-0595 / #79396: got the minimum-deposit explanation, no
    // username ask). Never a loss in a game ("naubos sa laro", "natalo").
    || (/\b(?:nawala|mawawala|nawawala|nawalan|naglaho|missing|lost|disappear\w*|vanish\w*)\b/i.test(t)
      && !/\b(?:talo|natalo|matalo|naubos|ubos|laro|nilaro|game|spin|bet|taya|tinaya|lose|losing|play\w*|balance|bal)\b/i.test(t));
}
// "Bakit Hinde ma withdraw" — WHY the member can't withdraw (ReqAI TKT-0552 /
// #93356: a generated turnover explanation) → the username, then the account
// is checked (withdrawal_rejected → BO username check → a teammate).
export function asksWhyCantWithdraw(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  // "Bakit nd AKO MAKA withdraw" — the member can't make the withdrawal
  // itself → TKT-0901's screenshot ask (cantWithdrawAttempt), not this
  // account check (ReqAI TKT-1017 / #147666). "Bakit hinde MA withdraw" stays here.
  if (/\b(?:hindi|hinde|hnd|nd|di)\s+(?:ako\s+|ko\s+)?(?:maka|makapag)-?\s*(?:wd|withdraw\w*|widraw\w*|mag-?withdraw|cash\s*-?\s*out)\b/i.test(t)) return false;
  return t.length <= 120 && /\b(?:bakit|bat|bkt|why)\b/i.test(t)
    && /\b(?:hindi|hinde|hnd|nd|di|can'?t|cannot|unable|ayaw)\b[^.?!]{0,20}\b(?:ma-?\s?|maka-?\s?|makapag-?\s?|mag-?\s?)?(?:withdraw\w*|wd|cash\s*-?\s*out)\b/i.test(t)
    && !/\b(?:how\s+long|gaano|tagal|matagal|pumasok|pumapasok|dumating|dumarating|dumadating|darating|natanggap|natatanggap|received?|arrived?|pending|processing|oras|hours?|minutes?)\b/i.test(t);
}
export function bareCantWithdraw(text: string | null | undefined): boolean {
  return /^\s*(?:i\s+|ako\s+)?(?:can'?t|cannot|can\s+not|unable\s+to|couldn'?t|hindi\s+(?:ako\s+)?(?:maka|makapag)-?|di\s+(?:ako\s+)?(?:maka|makapag)-?)\s*(?:wd|withdraw|mag-?withdraw|ma-?withdraw|withdrawal)\s*(?:po|pls|please)?\s*[.!?]*\s*$/i.test((text || '').trim());
}
export const CANT_WD_CLARIFY: Record<string, string> = {
  en: "Sorry to hear that! 😊 Just to check: can't you find the Withdraw option, or did a withdrawal you made not arrive yet?",
  tl: 'Pasensya na po! 😊 Para malinaw lang po: hindi ninyo makita ang Withdraw option, o may withdrawal po kayong hindi pa dumarating?',
};

// "if i dont download the app i cant still play?", "can I play without the
// app?" — yes, on the website (ISSUE-13: got "Android or iOS?" 6/6).
const NO_APP_RE = /\b(?:without|w\/o|no)\s+(?:the\s+|an\s+)?(?:app|apk|application)\b|\b(?:if\s+i\s+)?(?:don'?t|do\s+not|dont|won'?t)\s+(?:want\s+to\s+)?(?:download|install)\b|\bhindi\s+(?:ko\s+)?(?:i-?download|ida-?download|mag-?download)\b|\bwalang\s+app\b|\bkahit\s+walang\s+app\b/i;
export function asksPlayWithoutApp(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return !!t && NO_APP_RE.test(t) && /\b(play|use|access|login|log\s+in|bet|laro|maglaro|makalaro|pwede|puwede|can|still)\b/i.test(t);
}
export function playWithoutAppReply(lang: string, url?: string | null): string {
  return lang === 'tl'
    ? `Opo, puwede pa rin po! 😊 Makakapaglaro po kayo sa aming website gamit ang browser ng inyong phone — optional lang po ang app.${url ? ` Ito po ang website: ${url}` : ''}`
    : `Yes, you can! 😊 You can play on our website using your phone's browser — the app is optional.${url ? ` Here's our website: ${url}` : ''}`;
}

// "What is your exact license number and which regulator issued it?" — the
// bot holds no license facts; say so instead of a nonsense clarifier.
export function asksLicenseDetails(text: string | null | undefined): boolean {
  // Any PAGCOR question ("Bakit walang PAGCOR?", ReqAI TKT-0547 / #86040: got "Tiyak …") — owner 2026-10-31: the teammate template, no claims.
  const t0 = (text || '').trim();
  if (/\bpagcor\b/i.test(t0) && !/\b(report\w*|ireport|i-?report|sumbong|isusumbong|reklamo\w*|ireklamo|complain\w*|email\s+ko|nbi|usec|kakasuhan|kaso|sue)\b/i.test(t0)) return true;
  return /\b(?:license|licence|lisensya)\s*(?:number|no\.?|#|details?|info)\b|\bwhich\s+(?:regulator|authority|agency)\b|\b(?:who|which)\s+(?:issued|licensed|regulates)\b|\bregulated\s+by\s+(?:who|whom|which)\b/i.test((text || '').trim());
}
export const LICENSE_DETAILS_REPLY: Record<string, string> = {
  en: "I don't have the license number or regulator details here in the chat, so I can't confirm them myself. 🙏 A teammate can help with that — would you like me to connect you?",
  tl: 'Wala po sa akin dito sa chat ang license number o detalye ng regulator, kaya hindi ko po ito makukumpirma. 🙏 Matutulungan po kayo ng isang teammate diyan — gusto n\'yo po bang i-connect ko kayo?',
};

// ---------------------------------------------------------------------------
// Username changes mid-chat beyond the bare-intro case (owner QA 2026-09-30,
// okta22/okta23/okta24 report): a change while an issue is open, a "second
// account", and many usernames in one chat.
// ---------------------------------------------------------------------------
const MENTION_RE = /\b(?:user\s*name|username|uname|user\s*id|login\s*id)\s*(?:ko\s+)?(?:is|:|=|ay|po\s+ay|po)?\s*[:=]?\s*@?([A-Za-z0-9._@-]{3,40})\b/gi;
/** Every username the text states ("username okta22", "username ko ay okta23"). */
export function mentionedUsernames(text: string | null | undefined): string[] {
  const out: string[] = [];
  for (const m of (text || '').matchAll(MENTION_RE)) {
    const v = m[1]!.replace(/[.,!]+$/, '');
    if (!NOT_A_USERNAME.test(v) && !/^(is|ay|ko|po)$/i.test(v) && !out.some((x) => sameUsername(x, v))) out.push(v);
  }
  return out;
}
/** A username the member gave with its label, safe to SAVE (owner 2026-10-30,
 *  ReqAI TKT-0443 / #88223: the site's pre-filled "…too many deposit
 *  requests. Please assist me." + "Username: trabaho2" was asked for it twice).
 *  Stricter than mentionedUsernames: a separator ("Username: X", "username is
 *  X", "= X") or an identifier-shaped value (a digit, "." or "_"), never a
 *  common word ("username first?", "user name thankyou", pasted "…username
 *  para…"). One name only. */
const LABELLED_RE = /\b(?:user\s*name|username|usename|usernme|usernam|uname|user\s*id|login\s*id)\s*(?:ko\s+)?(?:(:|=|\bis\b|\bay\b)\s*)?[:=]?\s*@?([A-Za-z0-9._@-]{3,40})\b/gi;
const NOT_LABELLED_VALUE = /^(first|muna|para|po|thank\w*|thanks|salamat|please|pls|again|ulit|lang|here|dito|nyo|niyo|ko|mo|sa|na|ng|and|the|for|is|ay|and|or|okay|ok|wrong|mali|not|hindi)$/i;
export function labelledUsername(text: string | null | undefined): string | null {
  const found: string[] = [];
  for (const m of (text || '').matchAll(LABELLED_RE)) {
    const v = m[2]!.replace(/[.,!]+$/, '').replace(/^\.+/, ''); // "Usename.kupal1222"
    if (v.length < 3) continue;
    if (NOT_A_USERNAME.test(v) || NOT_LABELLED_VALUE.test(v)) continue;
    if (!m[1] && !/[\d._]/.test(v)) continue;
    if (!found.some((x) => sameUsername(x, v))) found.push(v);
  }
  return found.length === 1 ? found[0]! : null;
}
/** "my other account username is okta23", "another account", "ibang account ko". */
export function mentionsOtherAccount(text: string | null | undefined): boolean {
  return /\b(?:other|another|second|2nd|extra|second\s+my)\s+(?:account|acc|acct|username|user\s*name)\b|\b(?:ibang|isa\s+(?:ko\s+)?pang|pangalawang)\s+(?:account|acc|username)\b/i.test((text || '').trim());
}
/** The site's "Add E-Wallet" screen refusing the number because it is
 *  "Already linked to another account" (owner 2026-10-15). Read in code off the
 *  vision description, which transcribes the error line: an "already
 *  linked/registered/bound/used" line naming another account/username, on an
 *  e-wallet (GCash/Maya) screen. A sign-up "number already registered" error
 *  names no other account and no e-wallet, so it never counts. */
export function ewalletLinkedElsewhere(description: string | null | undefined): boolean {
  const t = description ?? '';
  return /\balready\s+(?:been\s+)?(?:linked|registered|bound|binded|used|in\s+use|added)\b[^.\n]{0,40}\b(?:another|other|different)\s+(?:account|user(?:name)?|member)\b/i.test(t)
    && /\be-?\s?wallet\b|\bg-?\s?cash\b|\b(?:pay\s?)?maya\b/i.test(t);
}
/** The reply (owner wording 2026-10-15): the first two paragraphs of the
 *  Codary script "How to Delete E-Wallet — IF THE ACCOUNT REGISTERED UNDER
 *  OTHER USERNAME", ending on "a different GCash/PayMaya E-wallet" — without
 *  the "up to 5" line and the closing question. Fixed text, not the live
 *  Codary chunk, because the owner's wording differs from it. */
export const EWALLET_LINKED_ELSEWHERE_REPLY: Record<string, string> = {
  en: "Thank you for waiting. Regarding the issue you're experiencing, this occurred because the account number you're trying to add is already registered under other Username.\n\nTherefore, that account number cannot be added to your current Username. For now, I suggest adding a different GCash/PayMaya E-wallet to your account.",
  tl: "Salamat po sa paghihintay. Tungkol po sa issue na nararanasan ninyo, ito ay nangyari dahil ang account number na sinusubukan ninyong idagdag ay naka-rehistro na po sa ibang Username.\n\nKaya po, hindi pwedeng idagdag ang account number na iyon sa kasalukuyan ninyong Username. Sa ngayon po, mas maigi po na magdagdag na lang kayo ng ibang GCash/PayMaya E-wallet sa account ninyo.",
};
/** "Wala p akong paymaya" after that reply — no other e-wallet to add (owner
 *  2026-10-25, #64286: got the unclear-issue screenshot ask). */
export function noOtherEwallet(text: string | null | undefined): boolean {
  const t = text || '';
  return /\b(wala|walang|wla|wala\s*pa|wala\s*p|don'?t\s+have|do\s+not\s+have|dont\s+have|no\s+(other|another|more)|only\s+(one|have\s+(one|this))|isa\s+lang|yan\s+lang|ito\s+lang|eto\s+lang|iisa)\b/i.test(t)
    && (/\b(pay\s?maya|maya|g-?\s?cash|e-?\s?wallet|ewallet|iba|ibang|other|another|account|number|numero)\b/i.test(t) || t.trim().split(/\s+/).length <= 4);
}
/** The restriction again + the five-e-wallet limit (Codary's "hanggang limang
 *  (5) … GCash o PayMaya accounts" wording). */
export const EWALLET_NO_ALTERNATIVE_REPLY: Record<string, string> = {
  en: "I understand. Please note that the same e-wallet number can't be added to your account because it is already registered under another username. You may register up to five (5) different GCash or PayMaya e-wallets on one account, as long as each one meets the registration requirements. Once you have another GCash or PayMaya account, you can add it to your profile. 😊",
  tl: 'Nauunawaan ko po. Paalala lang po na hindi na po maaaring idagdag sa inyong account ang parehong e-wallet number dahil naka-rehistro na po ito sa ibang username. Maaari po kayong magrehistro ng hanggang limang (5) magkakaibang GCash o PayMaya e-wallets sa iisang account, basta’t pasok ang bawat isa sa mga kinakailangan sa pagrehistro. Kapag mayroon na po kayong ibang GCash o PayMaya account, maaari na po ninyo itong idagdag sa inyong profile. 😊',
};
/** "Can I change my number" — phone or e-wallet number? (owner 2026-10-25,
 *  #64240: the AI went straight to the phone-number change steps). */
export function ambiguousNumberChange(text: string | null | undefined): boolean {
  const t = text || '';
  if (!/\b(change|chang|update|palit\w*|palet\w*|papalitan|mapalitan|baguhin|ibahin|edit)\b/i.test(t)) return false;
  // "no" is the number only as "no." / "my no" / "no ko" — never the negation
  // ("No change in your games", ReqAI TKT-0603 / #80169: a game complaint got
  // the which-number ask).
  if (!/\b(number|numero|num)\b|#|\bno\.(?!\w)|\b(?:my|your|ang|yung|ung|aking|mong?)\s+no\b|\bno\s+(?:ko|nyo|niyo|mo)\b/i.test(t)) return false;
  if (/\d{7,}/.test(t.replace(/[\s-]/g, ''))) return false; // the number itself is given
  return !/\b(phone|mobile|cell|cp|sim|contact|registered|nakarehistro|naka-?register|login|g-?\s?cash|pay\s?maya|maya|e-?\s?wallet|ewallet|bank|account\s+number|withdraw\w*|wd)\b/i.test(t);
}
// "My number switch to the g cash acc" — unclear (ReqAI TKT-0517 / #91738: got
// the 4-item change-number verification list) → the requester's probe; still
// unclear after it → a live agent.
export function unclearNumberSwitch(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 160) return false;
  if (/\b(how|paano|pano|panu|can\s+i|pwede|puwede|gusto|want|change|update|palit\w*|palet\w*|papalitan|baguhin)\b/i.test(t)) return false;
  return /\b(number|numero|no\.?|num|#)\b/i.test(t)
    && !/\d{7,}/.test(t.replace(/[\s-]/g, ''))
    && /\b(switch\w*|lipat|nilipat|nalipat|napunta|went\s+to|moved|transferred)\b/i.test(t)
    && /\bg\s*-?\s*cash\b|\b(pay\s?)?maya\b|\bacc(?:t|ount)?\b|\be-?wallet\b/i.test(t);
}
export const NUMBER_SWITCH_PROBE: Record<string, string> = {
  en: 'In order to provide you with better assistance, may I know more details about your concern?',
  tl: 'Para po mas matulungan namin kayo, maaari ko po bang malaman ang iba pang detalye tungkol sa inyong concern?',
};
export const PROBE_STILL_UNCLEAR_HANDOFF: Record<string, string> = {
  en: "Thank you! So we can look into this properly, I'm connecting you with a teammate who will assist you further — one moment please. 🙏",
  tl: 'Salamat po! Para po matingnan ito nang maayos, iko-connect ko na po kayo sa isang teammate na tutulong sa inyo. Sandali lang po. 🙏',
};
export const NUMBER_KIND_ASK: Record<string, string> = {
  en: 'May you confirm which number you would like to change? Is it your registered phone number or your e-wallet number? 😊',
  tl: 'Maaari ko po bang kumpirmahin kung aling number ang nais ninyong palitan? Ito po ba ang inyong registered phone number o ang inyong e-wallet number? 😊',
};
/** The answer to NUMBER_KIND_ASK → 'phone' | 'ewallet' | null. */
export function numberKindAnswer(text: string | null | undefined): 'phone' | 'ewallet' | null {
  const t = text || '';
  if (/\b(g-?\s?cash|pay\s?maya|maya|e-?\s?wallet|ewallet|wallet|bank)\b/i.test(t)) return 'ewallet';
  if (/\b(phone|mobile|cell|cp|sim|registered|nakarehistro|naka-?register|contact|login|first|una|1)\b/i.test(t)) return 'phone';
  if (/^\s*2\s*$|\b(second|pangalawa)\b/i.test(t)) return 'ewallet';
  return null;
}
/** "yung code po pano makuha" — which code? (owner 2026-10-25, #65359: the AI
 *  went straight to the Secret Code steps). A named kind skips it.
 *  "Redemption code" / "redem code" names the Secret Code too (ReqAI TKT-1094/1095
 *  / #156612: got the OTP-or-Secret-Code question) — the re+de+m stem covers
 *  redeem / redem / redemption. */
export function ambiguousCodeAsk(text: string | null | undefined): boolean {
  const t = text || '';
  if (!/\b(code|codes|kowd|cod)\b/i.test(t)) return false;
  if (/\b(otp|0tp|o\.t\.p|verification|verify|secret|free|promo\w*|bonus|referr?al|refer|invite|invitation|re+de+m\w*|voucher|gift|reference|ref|transaction|qr|share|sharer|receiver|today|ngayon|area|zip|postal|error|game)\b/i.test(t)) return false;
  return !/[A-Z0-9]{5,}/.test(t.replace(/\b(code|po|mom|maam|sir)\b/gi, ''));
}
export const CODE_KIND_ASK: Record<string, string> = {
  en: 'May I confirm which code you are referring to? Is it the OTP code (for logging in or registering), or the Secret Code (free code) from the promotion? 😊',
  tl: 'Maaari ko po bang kumpirmahin kung aling code ang tinutukoy ninyo? Ito po ba ang OTP code (para sa pag-login o pagrehistro), o ang Secret Code (free code) mula sa promotion? 😊',
};
/** A new question about another promo / topic right after "which code?" —
 *  "What is the Daily Free promotion?" (ReqAI TKT-0497 / #89685: read as a
 *  Secret Code answer and got the redeem steps) — not an answer to it. */
export function namesNonCodeTopic(text: string | null | undefined): boolean {
  const t = text || '';
  return /\b(daily\s*free|free\s*spins?|free\s*balls?|refer\w*|cash\s*back|vip|mega\s*share|turnover|deposit\w*|withdraw\w*|rebate)\b/i.test(t)
    && !/\b(codes?|secret|redeem\w*|otp|0tp)\b/i.test(t);
}
/** The answer to CODE_KIND_ASK → 'otp' | 'secret' | null. */
export function codeKindAnswer(text: string | null | undefined): 'otp' | 'secret' | null {
  const t = text || '';
  // "para maka passok sa link", "password po", "di nag send sa sim ko" — getting
  // in / the phone side is the OTP (owner 2026-10-29, #86245: read as nothing,
  // and the Secret Code answer was guessed).
  if (/\b(otp|0tp|o\.t\.p|verification|log\s*-?\s*in|login|regist\w*|rehistro|pag-?\s*rehistro|magpa-?rehistro|pagre?gist\w*|sms|text|maka\s*-?\s*pa?s+ok|makapasok|makapsok|pumasok|pasok|password|pass|sim|cp|cellphone|phone|numero|number|nag\s*-?\s*send|sinend)\b/i.test(t)) return 'otp';
  if (/\b(secret|free|promo\w*|redeem\w*|share|bonus|reward)\b/i.test(t)) return 'secret';
  return null;
}
// After "which code?" an answer we still can't read, or "hindi po yan /
// password po" right after a Secret Code answer → the owner's OTP question
// (2026-10-29, #86245), never a guess at the Secret Code. The member's answer
// is read as the OTP purpose (login / register) like OTP_PURPOSE_ASK's.
export const OTP_PURPOSE_CONFIRM: Record<string, string> = {
  tl: 'Maaari ko po bang makumpirma kung ang tinutukoy ninyo ay OTP para mag-log in sa inyong existing account o para mag-register ng bagong account?',
  en: 'May I confirm if you are referring to the OTP for logging in to your existing account or for registering a new account?',
};
/** "Hindi po yang sa password po", "not that one", "otp po" right after our Secret Code answer. */
export function correctsSecretCodeAnswer(text: string | null | undefined, lastBot: string | null | undefined): boolean {
  if (!/\bsecret\s*code\b/i.test(lastBot || '')) return false;
  const t = (text || '').trim();
  if (t.split(/\s+/).length > 12) return false;
  return /\b(hindi|hinde|di|not|no|nope|mali)\b[^.?!]{0,20}\b(yan|yang|yun|iyan|ito|that|this|it)\b|\bhindi\s+(po\s+)?(secret|free|promo)/i.test(t)
    || codeKindAnswer(t) === 'otp' && !/\b(secret|free|promo\w*|redeem\w*)\b/i.test(t);
}
/** "Paano Makita yon deposit scrinshot" — where to find the receipt (owner
 *  2026-10-26, #67593: got the how-to-deposit steps). */
export function asksWhereReceipt(text: string | null | undefined): boolean {
  const t = text || '';
  return /\b(paano|pano|panu|how|saan|san|where|ano)\b/i.test(t)
    && /\b(s[ck]r[ie]+n\s*-?\s*s?h?[oa]t\w*|screen\s*-?\s*shot\w*|ss|resibo|receipt|reciept|resib|proof|patunay|transaction\s+history|reference|(?:deposit|dp|cash\s*-?\s*in)\s+(?:transaction|transmission|transac\w*))\b/i.test(t);
}
// ReqAI TKT-0571 / #99850: "San makikita Yung deposit transmission" (meaning
// the transaction receipt) got the plain screenshot re-ask — the guide instead.
export const RECEIPT_WHERE_INTRO: Record<string, string> = {
  en: "Here's how to find your deposit transaction receipt 😊",
  tl: 'Ganito po makikita ang resibo ng inyong deposit transaction 😊',
};
export const DEPOSIT_UNRESOLVED_HANDOFF: Record<string, string> = {
  en: "I understand. I'm connecting you with a teammate who will help you with your deposit concern — one moment please. 🙏",
  tl: 'Naiintindihan ko po. Iko-connect ko na po kayo sa isang teammate na tutulong sa inyong deposit concern. Sandali lang po. 🙏',
};
/** The username on the site's "My profile" screen, from the vision text
 *  (owner 2026-10-26, #74309: WINMAYA's profile shows "9063691038" under "My
 *  profile"; it got "I don't see a receipt" and "I didn't catch a username").
 *  Only a profile screen — never a receipt / payment app, never a level/amount. */
export function profileScreenUsername(desc: string | null | undefined): string | null {
  const d = desc || '';
  // LUCKPH's "Personal Info" screen too (owner 2026-10-27, #72815: read as a
  // second receipt → "no deposit request was made").
  // "casino profile/account screen" too (ReqAI TKT-0724 / #94225).
  if (!/\b(my\s+profile|profile\s+(screen|page)|profile\s*\/\s*account\s+(?:screen|page)|account\s*\/\s*profile\s+(?:screen|page)|profile\s+(?:shows|displays|showing)\b|account\s+profile|“my profile”|"my profile"|personal\s+info(?:rmation)?|account\s+info(?:rmation)?|account\s+details)/i.test(d)) return null;
  if (/\b(gcash|paymaya|maya\s+app|payment[- ]app\s+receipt\s+screen\s+from|successful\s+payment|reference\s+no)\b/i.test(d) && !/not\s+a\s+payment/i.test(d)) return null;
  // An explicit "Username: X" label wins (ReqAI TKT-0529 / #92517: "account
  // “Personal Info” screen … Username: **berna89**" was read as "Personal").
  const labelled = d.match(/\bUser\s*name\s*(?:field)?\s*[:=]\s*\**\s*["“]?([A-Za-z0-9][A-Za-z0-9._@-]{2,39})["”]?\**/i)?.[1];
  if (labelled && !/^(personal|info|information|details|shown|visible|field)$/i.test(labelled)) return labelled;
  // "Username and Phone Number as **09324306839**" — one value for both
  // (ReqAI TKT-0874 / #109868: read as nothing, the username was asked again).
  const both = d.match(/\bUser\s*name\s+and\s+(?:Phone|Mobile)(?:\s+(?:Number|No\.?))?\s+(?:as|are|is|:)\s*\**\s*["“]?([A-Za-z0-9][A-Za-z0-9._@-]{2,39})["”]?\**/i)?.[1];
  if (both) return both;
  // "the username/account “jhoy117”" (ReqAI TKT-0721 / #113338): the general
  // read below takes "user" + "name" as label + value there, so read it first.
  const slashed = d.match(/\buser\s*name\s*\/\s*account(?:\s+(?:number|name|id))?\s*(?:is|:)?\s*(?:["“]|\*\*)([A-Za-z0-9][A-Za-z0-9._@-]{2,39})(?:["”]|\*\*)/i)?.[1];
  if (slashed && !/^(field|filled|shown|visible)$/i.test(slashed)) return slashed;
  const m = d.match(/\b(?:user(?:\s*\/\s*account)?(?:\s*name)?|username(?:\s*\/\s*account)?|account(?:\s*\/\s*username)?|login\s*id)(?:\s+(?:number|name|id))?\s*(?:\/\s*account\s+name)?(?:\s*\/\s*(?:phone|mobile)(?:\s+(?:number|no\.?))?)?(?:\s*\b(?:shown|displayed|visible|appears)\b)?\s*(?:is|:|=|of)?\s*\**\s*["“]?([A-Za-z0-9][A-Za-z0-9._@-]{2,39})["”]?\**/i);
  // A Google / email sign-up shows the email as the account name (owner
  // 2026-10-29, #82344 BIGPH: "the account email renecabuenas3@gmail.com" was
  // read as the username "email", which the BO can't find). An email on the
  // profile screen IS the login — the BO finds it by username (accessKey).
  const email = d.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/)?.[0];
  const v = m?.[1];
  if (email && (!v || /^(e-?mail|email-?address|address|account|level|progress|balance|number|name|and|is|the|shown|visible)$/i.test(v) || email.toLowerCase().startsWith(`${v.toLowerCase()}@`))) return email;
  if (!v || /^(level|progress|balance|number|name|and|is|the|shown|visible|e-?mail|personal)$/i.test(v)) return null;
  // "account information page showing Username: maria_88" — the label word
  // matched first; read the next label instead.
  // "the user account “X”" / "user account/username/ID **X**" — "account" is the label too: the value right after it.
  if (/^(account|id)$/i.test(v)) {
    const rest = d.slice((m!.index ?? 0) + m![0].length).match(/^(?:\s*\/\s*(?:username|user\s*name|id))*\s*\**\s*["“]?([A-Za-z0-9][A-Za-z0-9._@-]{2,63})["”]?\**/i)?.[1];
    return rest && !/^(at|with|on|and|is|level)$/i.test(rest) ? rest : null;
  }
  if (/^(information|info|details|page|screen|profile)$/i.test(v)) return profileScreenUsername(`profile screen. ${d.slice((m!.index ?? 0) + m![0].length)}`);
  return v;
}
// The username typed on the site's LOGIN screen (owner 2026-10-29, #82358
// ROLLPH: the login screenshot was "not a receipt", then the username was
// asked again). Read from "Username field: X" (vision prompt), or the older
// "username/account/phone number field with X" on a login screen. Not an OTP
// screen (the OTP flow asks for that screenshot for the phone number) and not
// a payment app. False trigger: a phone typed in "Login with Phone Number"
// mode is taken as the username — the BO lookup then says "not found" and the
// usual username steps follow.
export function loginScreenUsername(desc: string | null | undefined): string | null {
  const d = desc || '';
  // "Username/phone number field: 09…" (#82358 again, 1 in 3 reads of the same
  // screenshot): the person-icon field with a combined label is still the username.
  const LABEL = String.raw`(?:Username(?:\s*\/\s*(?:phone|mobile)(?:\s+number)?)?|(?:phone|mobile)(?:\s+number)?\s*\/\s*username)\s+field:`;
  if (!new RegExp(String.raw`\b(log\s*-?\s*in|sign\s*-?\s*in)\s+(screen|page|form)\b|\b${LABEL}`, 'i').test(d)) return null;
  if (/\b(otp|get\s+code|verification\s+code|code\s+sent)\b|\b(gcash|paymaya|maya\s+app)\b/i.test(d)) return null;
  const m = d.match(new RegExp(String.raw`\b${LABEL}\s*\**\s*["“]?([A-Za-z0-9][A-Za-z0-9._@-]{2,39})`, 'i'))
    // "The username visible is “X”", "username/account shown is “X”", "visible username “X”", "the username **“X”**"
    ?? d.match(/\b(?:user\s*name|username)(?:\s*\/\s*account(?:\s+name)?)?(?:\s+(?:visible|shown|entered|displayed|typed))?(?:\s+(?:is|as))?\s*:?\s*\**\s*["“]([A-Za-z0-9][A-Za-z0-9._@-]{2,39})["”,]/i)
    ?? d.match(/\b(?:user\s*name|username)(?:\s*\/\s*account(?:\s+name)?)?(?:\s+(?:visible|shown|entered|displayed))?(?:\s+is)?\s*\*\*\s*["“]?([A-Za-z0-9][A-Za-z0-9._@-]{2,39})["”]?\s*\*\*/i)
    // "username/account field value as 09…" (#82358, 1 in 6 reads): any mix of
    // these labels joined by "/", "field" or "field value", then the value.
    ?? d.match(/\b(?:username|user\s*name|account|phone(?:\s+number)?|mobile(?:\s+number)?)(?:\s*\/\s*(?:username|user\s*name|account(?:\s+name)?|phone(?:\s+number)?|mobile(?:\s+number)?))*\s+field(?:\s+value)?\s+(?:with|showing|shows|filled\s+with|containing|contains|reading|as|is|:)\s*\**\s*["“]?([A-Za-z0-9][A-Za-z0-9._@-]{2,39})/i);
  const v = m?.[1]?.replace(/[._-]+$/, ''); // "…field is empty." — the sentence's full stop is not part of it
  if (!v || /^(hidden|empty|blank|the|a|an|password|username|account|not|none)$/i.test(v)) return null;
  return v;
}
// A login-screen screenshot on its own (ReqAI TKT-0444 / #88225): name the
// username we read and ask about a login problem; "yes" continues as login
// trouble (pipeline). The password on the screen is never mentioned.
export function loginScreenAsk(lang: 'en' | 'tl', username: string): string {
  return lang === 'tl'
    ? `Salamat po sa screenshot! 😊 Nakita ko po ang username na ${username}. Nahihirapan po ba kayong mag-log in sa inyong account?`
    : `Thank you for the screenshot! 😊 I can see the username ${username}. Are you having trouble logging in to your account?`;
}
export function isLoginScreenAsk(botText: string | null | undefined): boolean {
  return /Are you having trouble logging in to your account\?$|Nahihirapan po ba kayong mag-log in sa inyong account\?$/.test((botText || '').trim());
}
// Owner wording (#78093): a profile screenshot and no concern yet → thank
// and ask how to help; nothing is asked to verify until they name one.
export const PROFILE_USERNAME_HOW_HELP: Record<'en' | 'tl', string> = {
  en: 'Thank you for providing the screenshot of your username. 😊 How may I assist you today?',
  tl: 'Salamat po sa pagpapadala ng screenshot ng inyong username. 😊 Paano ko po kayo matutulungan ngayon?',
};
export function profileUsernameReadText(lang: string, u: string): string {
  return lang === 'tl' ? `Salamat po! Nakita ko po sa screenshot ang username na ${u}. 😊` : `Thank you! I can see the username ${u} in your screenshot. 😊`;
}
/** A chat that OPENS with just a username ("rafael543", "rafael543 po") —
 *  conversation #41741: never saved, so the withdrawal ask that followed asked
 *  for it again. Identifier-shaped only (letters + a digit, or a . _ @ inside),
 *  so a lone word ("hello", "withdrawal") or a bare number / amount is not one. */
export function bareUsernameOpener(text: string | null | undefined): string | null {
  const v = (text || '').trim().replace(/^(hi+|hello+|hey+)[\s,!.]+/i, '').replace(/[\s,!.]+(po|opo|pls|please)?[\s.!]*$/i, '').trim();
  if (!/^[A-Za-z0-9._@-]{4,40}$/.test(v)) return null;
  if (!/[A-Za-z]/.test(v) || NOT_A_USERNAME.test(v)) return null;
  if (!/\d/.test(v) && !/[A-Za-z0-9][._@][A-Za-z0-9]/.test(v)) return null;
  if (/^\d[\d.,]*(k|php|pesos?)$/i.test(v)) return null; // "500php", "1.5k"
  return v;
}
/** "ay mali pala, juan_123 pala" / "sorry typo, it's maria_88": a short
 *  correction with a handle-like word (digits, _ or .) but no "username"
 *  word, so mentionedUsernames misses it (owner 2026-10-24). The caller only
 *  uses it when a username was already given in this chat. */
export function correctionUsername(text: string | null | undefined): string | null {
  const t = (text || '').trim();
  if (!CORRECTION_RE.test(t) || t.split(/\s+/).length > 8) return null;
  const m = /(?<![\w@])@?([A-Za-z][A-Za-z0-9]*(?:[._-]?[A-Za-z0-9]+)*)(?![\w@])/g;
  for (const x of t.matchAll(m)) {
    const v = x[1]!;
    if (v.length >= 4 && v.length <= 40 && (/\d/.test(v) || /[._]/.test(v)) && !NOT_A_USERNAME.test(v)) return v;
  }
  return null;
}
export function isUsernameCorrection(text: string | null | undefined): boolean {
  return CORRECTION_RE.test((text || '').trim());
}
export function oneAccountReply(kept: string, lang: string): string {
  return lang === 'tl'
    ? `Para sa inyong seguridad, isang account lang po ang matutulungan ko sa bawat chat, kaya magpapatuloy po tayo sa ${kept}. 🙏 Kung may kailangan po sa ibang account, pakikontak po kami mula sa account na iyon. Ano pa po ang maitutulong ko tungkol sa ${kept}?`
    : `For your security, I can only help with one account per chat, so let's continue with ${kept}. 🙏 If you need help with another account, please contact us from that account. What else can I help you with on ${kept}?`;
}
export const MANY_USERNAMES_HANDOFF: Record<string, string> = {
  en: "For your account's security, I can't continue with several different usernames in one chat. 🙏 I'm connecting you with a teammate who will help verify your account — one moment please.",
  tl: 'Para sa seguridad ng inyong account, hindi ko po maipagpapatuloy ang chat na may iba-ibang username. 🙏 Iko-connect ko po kayo sa isang teammate na tutulong mag-verify ng inyong account. Sandali lang po.',
};

// Any "how do I withdraw?" question — "how to wd", "paano mag withdraw",
// "how do i cash out", "withdraw how?", "i want to withdraw 500, how?" — gets
// the withdraw steps WITH the "How to Withdraw" screenshot, every time (owner
// rule 2026-10-01). The caller sends it through the same deterministic guide
// as "can't find the wd function" (cantFindGuide). Before, half the wordings
// came back without the image, and "how to wd" / "paano mag-wd?" were even
// asked for a username.
// Not a how-to (keeps its own answer): a specific withdrawal's status
// (pending, not received, delayed, my withdrawal, rejected), how long it
// takes, minimum/maximum/fee/limit, and eligibility ("can I withdraw now?",
// turnover).
// Misspellings too ("hw to widtdrw", "withdrw", "witdraw", "withraw" — QA 2026-10-01).
const WD_TERM = String.raw`(?:wd|w[ie]?t?h?d?t?d?r[ae]?w\w*|with\s*draw\w*|cash\s*-?\s*out|mag-?withdraw|pag-?withdraw|mag-?wd|mag-?cash\s*out)`;
const HOW_RE = new RegExp(String.raw`\b(?:how|hw|hwo|hiw|paano|pano|panu|pa'?no|steps?|guide|process|procedure|turo|tutorial|way)\b[\s\S]{0,40}\b${WD_TERM}\b|\b${WD_TERM}\b[\s\S]{0,30}\b(?:how|paano|pano|steps?|guide|process)\b|\b(?:don'?t|do\s+not|dont)\s+know\s+how\s+to\s+${WD_TERM}\b|\bhindi\s+ko\s+alam\s+(?:kung\s+)?(?:paano|pano)\s+${WD_TERM}\b`, 'i');
const WD_NOT_HOWTO_RE = /\b(how\s+long|gaano\s+katagal|katagal|min(imum)?|max(imum)?|limit|fee|charge|pending|not\s+(?:yet\s+)?(?:received|credited|arrived?|reflect\w*)|delay\w*|late|stuck|rejected|declined|cancel\w*|status|my\s+withdrawal|withdrawal\s+ko|hindi\s+pa\s+(?:pumapasok|dumarating|pumasok)|turnover|rollover|bonus|eligible|qualif\w*|can\s+i\s+(?:still\s+)?withdraw\s+(?:now|already|yet)|pwede\s+na\s+ba)\b/i;
/** "Mam kamusta napo pwede napo b mawithdraw ung Pera ko po", "May I withdraw
 *  my money?" (ReqAI TKT-0593 / #101873: got the withdraw steps with no
 *  answer to the question). A can / may + withdraw question about the
 *  member's money in general → CAN_WITHDRAW_LEAD + the withdraw guide. Not a
 *  turnover / bonus / deposit eligibility question, not a problem with a
 *  withdrawal already made, not "how long / minimum / fee" — those keep their
 *  own answers. */
export function asksIfCanWithdraw(text: string | null | undefined): boolean {
  const t = (text || '').toLowerCase().replace(/[?.!,…]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 90) return false;
  // The whole message is the question: greeting / filler, can / may, withdraw, optionally "my money / balance".
  const FILL = String.raw`(?:hi|hello|helo|hey|mam|maam|ma'am|madam|sir|admin|boss|kamusta|kumusta|musta|good\s+(?:morning|afternoon|evening|day)|po|napo|na|ba|b|pa|ask\s+lang|tanong\s+lang)`;
  const CAN = String.raw`(?:pwede|puwede|pede|pwd|pwdi|pwedi|can\s+i|may\s+i|could\s+i|am\s+i\s+allowed\s+to|is\s+it\s+possible\s+to)`;
  const MID = String.raw`(?:na|napo|po|ba|b|po\s+ba|na\s+ba|napo\s+b|ko|ako|i|already|now|bang|po\s+bang|ko\s+na|ko\s+po|na\s+po|na\s+po\s+ba|na\s+bang)`;
  const OBJ = String.raw`(?:(?:ko|na|po|ba|b|ung|yung|yong|ang|my|the|all|lahat|ng|aking|kong|of)\s+)*(?:pera|money|balance|bal|winnings?|panalo|funds?|kita|credits?|napanalunan)`;
  const END = String.raw`(?:ko|po|now|na|already|ba|ngayon|anytime|any\s+time)`;
  const re = new RegExp(String.raw`^(?:${FILL}\s+)*${CAN}(?:\s+${MID})*\s+(?:(?:ma|mag|i|mai)[-\s]?|to\s+)?${WD_TERM}(?:\s+${OBJ})?(?:\s+${END})*$`, 'i');
  return re.test(t);
}
/** The owner's direct answer, before the withdraw guide (TKT-0593). */
export const CAN_WITHDRAW_LEAD: Record<'en' | 'tl', string> = {
  en: 'Yes, you may withdraw your available account balance at any time. Here are the steps to follow when requesting a withdrawal:',
  tl: 'Opo, maaari po ninyong i-withdraw ang inyong available na account balance anumang oras. Narito po ang mga steps na susundin sa pag-request ng withdrawal:',
};
export function asksHowToWithdraw(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 160) return false;
  return HOW_RE.test(t) && !wdLossExperience(t) && !WD_NOT_HOWTO_RE.test(t) && !OWN_TX_RE.test(t);
}

// Any GENERAL "how do I deposit?" — "how to make dp", "how to depo", "paano
// mag cash in", "how do i top up" — gets the deposit guide that leads with
// GCash and PayMaya, both step-by-step guides with their screenshots (owner
// request 2026-10-03: "how to make dp" got the "other bank not available yet"
// apology first). Same deterministic route as "can't find the deposit"
// (cantFindGuide). Not here (keeps its own answer): a named method ("via
// gcash", "BDO") — that method's own guide / the unsupported-method reply —
// and a specific deposit's status, timing, minimum, fee or bonus.
const DEP_TERM = String.raw`(?:dp|depo\w*|dep[ao]?s[ie]?t\w*|deopsit\w*|cash\s*-?\s*in|top\s*-?\s*up|mag-?depo\w*|mag-?deposit\w*|mag-?dp|mag-?cash\s*in|mag-?top\s*up|load\s+(?:my\s+)?account)`;
const DEP_HOW_RE = new RegExp(String.raw`\b(?:how|hw|hwo|hiw|paano|pano|panu|pa'?no|steps?|guide|process|procedure|turo|tutorial|way)\b[\s\S]{0,40}\b${DEP_TERM}\b|\b${DEP_TERM}\b[\s\S]{0,30}\b(?:how|paano|pano|steps?|guide|process)\b|\b(?:don'?t|do\s+not|dont)\s+know\s+how\s+to\s+(?:make\s+(?:a\s+)?)?${DEP_TERM}\b|\bhindi\s+ko\s+alam\s+(?:kung\s+)?(?:paano|pano)\s+${DEP_TERM}\b`, 'i');
// The member's OWN transaction, not the how-to (owner 2026-10-27, #77902:
// "Hindi na process Yung na deposit kung 50" got the how-to-deposit guide —
// "process" is also a how-to word). Not processed / "yung na-deposit ko" /
// "deposit kong 50" / "nag-deposit ako" / "I deposited" → the issue flow.
// False trigger: none known — a general how-to never says it was not processed.
const OWN_TX_RE = /\b(?:hindi|di|not|wasn'?t|was\s+not|hasn'?t|has\s+not|never)\s+(?:pa\s+|na\s+|been\s+|yet\s+)?(?:na-?\s*)?(?:process\w*|proseso\w*)|\bunprocessed\b|\b(?:yung|ang|yong)\s+na-?\s*(?:deposit|withdraw|wd|cash\s*in)\w*|\b(?:deposit|withdraw\w*|wd|cash\s*in)\s+(?:ko|kong|kung\s+\d)|\bnag-?\s*(?:deposit|withdraw|wd|cash\s*in)\w*\s+(?:po\s+)?ako\b|\bi\s+(?:already\s+)?(?:deposited|withdrew|cashed\s+in)\b/i;
const DEP_NOT_HOWTO_RE = /\b(how\s+long|gaano\s+katagal|katagal|min(imum)?|max(imum)?|limit|fee|charge|pending|not\s+(?:yet\s+)?(?:received|credited|arrived?|reflect\w*)|delay\w*|late|stuck|rejected|declined|cancel\w*|status|my\s+deposit|deposit\s+ko|hindi\s+pa\s+(?:pumapasok|pumasok|nagre-?reflect)|bonus|promo|turnover|first\s+deposit|vip|g-?cash|maya|paymaya|bank|bdo|bpi|unionbank|metrobank|landbank|seabank|gotyme|coins\.?ph|crypto|usdt|grab\s*pay|shopee\s*pay|7-?eleven|otc|card|visa|mastercard|other\s+(?:method|payment|bank)|ibang)\b/i;
// "Mag diposit kami", "gusto ko mag deposit", "I want to deposit" — the
// member wants to deposit and names no method: ask the method first, in the
// owner's wording (ReqAI TKT-0564 / #78641: got limits + both methods at once).
// Guard context: protects against dumping the deposit details before the
// method is known. Falsely triggers on a wish with an unstated concern ("mag
// deposit ako" meaning an earlier deposit) — the member's next reply explains.
// Not here: any method named, a past deposit (nag-/deposited), a how-to (own guide).
const WANTS_DEP_RE = /^(?:(?:hi|hello|po|sir|maam|ma'?am)\W+)*(?:(?:gusto|gus2|want|wanna|would\s+like|need|kailangan)\s+(?:ko|kong|namin|naming|ko\s+po|po|to|i)?\s*(?:na\s+|ng\s+|to\s+)?(?:mag-?\s*|make\s+(?:a\s+)?)?|(?:i|we)\s+(?:want|wanna|would\s+like|need)\s+to\s+(?:make\s+(?:a\s+)?)?|mag-?\s*|magpa-?\s*|pa-?\s*)(?:d[ie]p[ao]?s[ie]?t|depo|dp|cash\s*-?\s*in|top\s*-?\s*up)(?:\s+(?:po|kami|ako|sana|na|now|please|pls|ulit|again|sa\s+inyo))*\W*$/i;
export function wantsToDeposit(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return !!t && t.length <= 60 && WANTS_DEP_RE.test(t);
}
export const DEPOSIT_METHOD_ASK: Record<string, string> = {
  en: 'To better assist you, may I know which deposit method you would like to use? GCash or PayMaya?',
  tl: 'Para po mas matulungan namin kayo, maaari ko po bang malaman kung anong deposit method ang gusto ninyong gamitin? GCash o PayMaya?',
};
export function asksHowToDeposit(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 160) return false;
  return DEP_HOW_RE.test(t) && !DEP_NOT_HOWTO_RE.test(t) && !OWN_TX_RE.test(t);
}

// "When I deposit 100 it's all ready ok but when I play the slot game my money
// is gone" (owner 2026-10-27, #77582): money that DISAPPEARED while playing is
// a missing-balance report — acknowledge it and ask which game first, never a
// game recommendation / Slothack upsell. The game name then leads to the
// balance username ask (BALANCE_GONE_GAME_ASK below).
// Guard context: protects against the loss-vent / retrieval path answering a
// missing-balance report with promotions. Falsely triggers on a loss vent
// worded as "gone" ("all my money is gone playing slots") — accepted, a human
// checks the account either way. Not here (keeps its own path): any loss word
// ("lose", "talo") → loss reply; withdrawal → WD flow.
const GONE_MONEY_RE = /\b(money|balance|credits?|funds?|pera|load|points?|deposit\w*|chips?|coins?)\b[\s\S]{0,40}\b(gone|disappear\w*|vanish\w*|missing|went\s+missing|deducted|nawala|naglaho|wala\s+na)\b|\b(nawala|naglaho|disappear\w*|vanish\w*)\b[\s\S]{0,30}\b(money|balance|credits?|funds?|pera|load|points?|deposit\w*)\b/i;
// "nag lalaro" / "lalaro" written apart too (ReqAI TKT-0470 / #89471).
const WHILE_PLAYING_RE = /\b(play\w*|slots?|games?|spin\w*|bet\w*|wager\w*|laro|naglaro|naglalaro|nag\s*-?\s*(?:la)?laro|lalaro|maglaro|nilaro|nag-?spin|super\s*ace|jili|pg\s*soft|fishing)\b/i;
const NOT_GONE_WHILE_PLAYING_RE = /\b(los[et]|losing|talo|natalo|matalo|natatalo|withdraw\w*|wd|cash\s*-?\s*out)\b/i;
/** "bumili po aq ng escater nawalan aq ng cegnal … 114 … maibalik" — credit lost
 *  in a game when the connection dropped (ReqAI TKT-0795 / #98111: read as a
 *  deposit, receipts asked three times). A missing game credit → the missing
 *  credit ask, then a teammate checks the betting records. */
export function lostCreditOnDisconnect(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 300 || /\b(deposit\w*|depo|cash\s*-?\s*in|withdraw\w*|withr?aw\w*|wd|cash\s*-?\s*out)\b/i.test(t)) return false;
  const drop = /\b(?:nawalan\s+(?:po\s+)?(?:ako\s+|aq\s+)?(?:ng\s+)?(?:signal|cegnal|sig?nal|sinyal|net|internet|connection|data|wifi)|lost\s+(?:my\s+)?(?:signal|connection|internet)|disconnect\w*|na-?\s*disconnect\w*|nag-?\s*lag|lag)\b/i;
  const game = /\b(?:scatter|escater|scater|buy\s*-?\s*spin|feature|free\s*spins?|laro|larong|naglaro|game|slot\w*|spin\w*|bumili|binili|bought|bili)\b/i;
  const money = /\b(?:pera|credit\w*|balance|halaga\w*|maibalik|ibalik|ibabalik|bawas|nabawas|nawala)\b|\d{2,}/i;
  return drop.test(t) && game.test(t) && money.test(t);
}
export function reportsBalanceGoneWhilePlaying(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 300) return false;
  return GONE_MONEY_RE.test(t) && WHILE_PLAYING_RE.test(t) && !NOT_GONE_WHILE_PLAYING_RE.test(t);
}
// "Nawala po yung pera ko sa acc" — gone from the ACCOUNT, not a deposit or a
// withdrawal (ReqAI TKT-0504 / #91071: got "deposit or withdrawal?").
const IN_ACCOUNT_RE = /\b(?:sa|from|in|on)\s+(?:my\s+|aking\s+|ang\s+|yung\s+)?(?:acc|acct|account|balance|wallet)\b|\bbalance\s+(?:ko|ng\s+acc\w*)\b/i;
// "Bakit nawawala pera namin" — money that KEEPS disappearing, no deposit /
// withdrawal named (AI review #137460: generic empathy, no username ask).
const KEEPS_GOING_MONEY_RE = /\b(?:nawawala|nawawalan|naglalaho|keeps?\s+(?:on\s+)?disappearing|always\s+disappear\w*)\b[\s\S]{0,20}\b(?:pera|money|balance|load|credits?|funds?)\b|\b(?:pera|money|balance|load|credits?|funds?)\b[\s\S]{0,20}\b(?:nawawala|naglalaho|keeps?\s+(?:on\s+)?disappearing)\b/i;
export function reportsBalanceGoneFromAccount(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 300) return false;
  return (GONE_MONEY_RE.test(t) && IN_ACCOUNT_RE.test(t) || (KEEPS_GOING_MONEY_RE.test(t) && !/\b(?:delete|d\s*na\s*ko\s*maglaro|d\s*nako\s*maglaro|hindi\s+na\s+ako\s+maglaro|ayoko\s+na|sayang)\b/i.test(t))) && !NOT_GONE_WHILE_PLAYING_RE.test(t)
    && !/\b(deposit\w*|depo|dini?posit\w*|deposito|cash\s*-?\s*in|top\s*-?\s*up|bonus|promo\w*|rebate|cashback|withr?aw\w*|widraw\w*|withdr\w*|g\s*cash|maya|paymaya|bank)\b/i.test(t);
}
// Owner flow #77582 (the game), with the username asked in the same message
// (ReqAI TKT-0504 / #91071, the requester's wording).
// Requester wording (ReqAI TKT-0795): username + 1. missing amount 2. last game;
// the details then go to a teammate (betting records). Replaces the TKT-0778
// wording (kept below as _V3 for open chats).
export const BALANCE_GONE_GAME_ASK: Record<string, string> = {
  en: 'We sincerely apologize for the inconvenience. To check your concern about the missing credit, may we have your username and the following details:\n1. Missing amount\n2. Name of the last game you played',
  tl: 'Taos-puso po kaming humihingi ng paumanhin sa abala. Para ma-check po ang inyong concern tungkol sa nawalang credit, maaari po bang ibigay ang inyong username at ang mga sumusunod:\n1. Halaga ng nawala\n2. Pangalan ng huling larong nilaro ninyo',
};
export const BALANCE_GONE_GAME_ASK_KNOWN: Record<string, string> = {
  en: 'We sincerely apologize for the inconvenience. To check your concern about the missing credit, may we have the following details:\n1. Missing amount\n2. Name of the last game you played',
  tl: 'Taos-puso po kaming humihingi ng paumanhin sa abala. Para ma-check po ang inyong concern tungkol sa nawalang credit, maaari po bang ibigay ang mga sumusunod:\n1. Halaga ng nawala\n2. Pangalan ng huling larong nilaro ninyo',
};
export const BALANCE_GONE_GAME_ASK_V3: Record<string, string> = {
  en: 'May I kindly have your username so we can check your account? Also, may I know which game you played most recently before you noticed that your balance was missing, and how much balance is missing? 😊',
  tl: 'Maaari ko po bang hingin ang inyong username para ma-check namin ang inyong account? At maaari ko rin po bang malaman kung anong laro ang huli ninyong nilaro bago ninyo napansin na nawala ang inyong balance, at magkano po ang nawalang balance? 😊',
};
/** TKT-0778 known-username wording (open chats). */
export const BALANCE_GONE_GAME_ASK_KNOWN_V3: Record<string, string> = {
  en: 'I understand your concern. To help us check this, may I know which game you played most recently before you noticed that your balance was missing, and how much balance is missing? 😊',
  tl: 'Naiintindihan ko po ang inyong concern. Para ma-check po namin ito, maaari ko po bang malaman kung anong laro ang huli ninyong nilaro bago ninyo napansin na nawala ang inyong balance, at magkano po ang nawalang balance? 😊',
};
/** The pre-TKT-0778 wording (still in open chats). */
export const BALANCE_GONE_GAME_ASK_V2: Record<string, string> = {
  en: 'May I kindly have your username so we can check your account? Also, may I know which game you played most recently before you noticed that your balance was missing? 😊',
  tl: 'Maaari ko po bang hingin ang inyong username para ma-check namin ang inyong account? At maaari ko rin po bang malaman kung anong laro ang huli ninyong nilaro bago ninyo napansin na nawala ang inyong balance? 😊',
};
/** The game-only wording used before TKT-0504 (still in open chats). */
export const BALANCE_GONE_GAME_ASK_OLD: Record<string, string> = {
  en: 'I understand your concern. To help us check this further, may I know the name of the game you were playing when you experienced this issue? 😊',
  tl: 'Naiintindihan ko po ang inyong concern. Para matulungan po namin kayong i-check ito, maaari ko po bang malaman ang pangalan ng laro na nilalaro ninyo nang mangyari ito? 😊',
};
/** A username in the reply to BALANCE_GONE_GAME_ASK — labelled, or one handle-shaped token; never a game name. */
export function balanceGoneReplyUsername(text: string | null | undefined): string | null {
  const t = (text || '').trim();
  const lab = labelledUsername(t);
  if (lab) return lab;
  const si = parseSelfIntro(t);
  if (si?.kind === 'username') return si.value;
  const tok = t.split(/[\s,;/|]+/).filter(Boolean);
  if (tok.length === 1) return /^[a-z][a-z0-9_.]{3,24}$/i.test(tok[0]!) && /\d/.test(tok[0]!) ? tok[0]! : null;
  // "qatest795 114 storm of seth 2" — the username first, then the details (TKT-0795).
  const first = tok[0]!;
  return /^[a-z][a-z0-9_.]{3,24}$/i.test(first) && /\d/.test(first) && tok.slice(1).some((x) => /^\d[\d,.]*$/.test(x)) ? first : null;
}

// "Hndi naba mglabas kapag mg timeout deposit?" (owner 2026-10-27, #78402): a
// question about a deposit that went to "Timeout" — explain what Timeout
// means (the QR code is no longer valid) and ask the username + deposit
// screenshot, instead of a generated answer about withdrawals/turnover.
// Guard context: protects against guessing what happens to the money. False
// trigger: a "timeout" that is a game/site connection error with a deposit
// word nearby — the member then sends the screenshot and the deposit flow
// sorts it. Not here: withdrawal timeouts (WD flow).
const TIMEOUT_WORD_RE = /\b(?:time\s*-?\s*out|timeout|timed\s*out|nag-?\s*time\s*-?\s*out|mag-?\s*time\s*-?\s*out|na-?\s*timeout|expired?|nag-?\s*expire)\b/i;
const TIMEOUT_DEPOSIT_RE = /\b(?:deposit\w*|depo|dp|cash\s*-?\s*in|top\s*-?\s*up|qr)\b/i;
export function asksAboutTimeoutDeposit(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 300) return false;
  return TIMEOUT_WORD_RE.test(t) && TIMEOUT_DEPOSIT_RE.test(t) && !/\b(withdraw\w*|wd|cash\s*-?\s*out)\b/i.test(t);
}
// Owner wording (#78402); English is the owner's text translated.
export const TIMEOUT_DEPOSIT_REPLY: Record<'en' | 'tl', string> = {
  tl: 'Ang deposit na may status na “Timeout” ay nangangahulugang nag-expire ang deposit request bago makumpleto ang proseso ng pagbabayad. Dahil dito, hindi na valid ang QR code at hindi na awtomatikong mapo-process ang deposit request na iyon.\n\n'
    + 'Para matulungan po namin kayong ma-check ang inyong concern, maaari po bang ibigay ang inyong username pati na rin ang screenshot ng inyong ginawang pagdeposito para kumpirmahin kung nakapagbayad na kayo gamit ang QR code na iyon? 😊\n\n'
    + 'Kung hindi pa po kayo nakapagbayad, gumawa lang po ng bagong deposit request at magbayad gamit ang bagong QR code.',
  en: 'A deposit with the status “Timeout” means the deposit request expired before the payment process was completed. Because of this, the QR code is no longer valid and that deposit request will no longer be processed automatically.\n\n'
    + 'To help us check your concern, may I kindly have your username and a screenshot of your deposit, to confirm whether you already paid using that QR code? 😊\n\n'
    + 'If you have not paid yet, please make a new deposit request and pay using the new QR code.',
};

// "panu ba eblock ito Ng link na eto" — the member wants to block our site /
// link (ReqAI TKT-0614 / #81216, after an angry message: got browser blocking
// steps). Owner: empathy only — acknowledge, no blocking instructions.
// Not here: blocking a scam sender / number ("block this number", a text or
// SMS), or an account that IS blocked ("na-block account ko") — own flows.
// Falsely triggers on: none in 60 days of prod.
const BLOCK_VERB = String.raw`(?:i-?\s?block|e-?\s?block|block|iblock|mablock|ma-?block|harang|i-?harang)`;
export function asksToBlockSite(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 160) return false;
  if (/\b(?:number|numero|sender|text|sms|scam\w*|account|acc|acct|na-?block|blocked|naka-?block|unblock\w*)\b/i.test(t)) return false;
  return new RegExp(String.raw`\b(?:how|paano|pano|panu|pa?nu|paanu|pwede|can\s+i|gusto\s+ko|want\s+to)\b[^?.!]{0,30}\b${BLOCK_VERB}\b[^?.!]{0,30}\b(?:link|site|website|app|ito|eto|to|this|nyo|niyo|kayo)\b`, 'i').test(t);
}
// The member asks to block / close / self-exclude THEIR OWN account ("How to
// block my account?", "I want to block may account", "pa-block ng account ko").
// The responsible-gambling risk script still goes out with the human handoff
// (both, always); this only makes the script name the request (ReqAI TKT-1046
// / #149419: the generic "it takes courage to say it" never said a teammate
// will help block the account).
export function asksBlockOwnAccount(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200) return false;
  if (/\b(?:unblock\w*|na-?\s*block|blocked|naka-?\s*block|na-?\s*ban|banned|naka-?\s*lock|locked|recover\w*|mabalik|ibalik|balik|why|bakit|bat|since)\b/i.test(t)) return false;
  const verb = String.raw`(?:block|i-?\s*block|pa-?\s*block|ma-?\s*block|close|isara|deactivate|i-?\s*deactivate|lock|i-?\s*lock|self[-\s]?exclu\w*|exclude|ban)`;
  return new RegExp(String.raw`\b${verb}\b[^.?!]{0,20}\b(?:my|may|mi|aking|own)\s+(?:account|acc|acct|accnt)\b|\b${verb}\b[^.?!]{0,20}\b(?:account|acc|acct|accnt)\s+(?:ko|namin)\b|\b(?:block|ban|exclude)\s+me\b`, 'i').test(t);
}
export const RG_BLOCK_ACCOUNT_SCRIPT: Record<string, string> = {
  en: "I understand you'd like to block your account, and we respect your decision. 🙏 I'm connecting you now with a team member who will help you process this. They can also talk you through options like taking a break or setting limits on your account.",
  tl: 'Naiintindihan ko po na nais ninyong i-block ang inyong account, at nirerespeto po namin ang inyong desisyon. 🙏 Iko-connect ko na po kayo ngayon sa isang miyembro ng aming team na tutulong sa inyo para maproseso ito. Maaari rin po nila kayong gabayan sa mga opsyon tulad ng pagpapahinga o paglalagay ng limitasyon sa inyong account.',
};
// Responsible-gambling reply when the member gambles to pay debts or with
// borrowed money (ReqAI TKT-1054/1055, #150745 — the requester's points:
// empathy, no promotions or play tips, winning is never guaranteed, playing is
// not a way to earn money or pay debts, options like a break or account
// limits). Sent with the human handoff — always both.
export const RG_DEBT_SCRIPT: Record<string, string> = {
  en: "I'm sorry you're going through money troubles — that's really hard. 💛 I have to be honest with you: winning is never guaranteed, and playing is not a way to earn money or pay off debts — it can make things harder. Please only play with money you can afford to lose, never borrowed money. I'm connecting you with a team member who can help with options like taking a break or setting limits on your account.",
  tl: 'Pasensya na po at dumaranas kayo ng problema sa pera — mahirap po talaga iyan. 💛 Kailangan ko pong maging tapat sa inyo: hindi po garantisado ang panalo, at ang paglalaro ay hindi paraan para kumita o makabayad ng utang — puwede pa po itong magpabigat sa sitwasyon. Maglaro lang po gamit ang perang kaya ninyong mawala, at huwag po ang hiniram na pera. Iko-connect ko po kayo sa isang miyembro ng aming team na makakatulong sa mga opsyon tulad ng pagpapahinga o paglalagay ng limitasyon sa inyong account.',
};
export const BLOCK_SITE_EMPATHY: Record<string, string> = {
  en: "I understand, and I'm truly sorry for how you're feeling about your experience. 🙏 We respect your decision. If there's anything we can help you with, we're always here for you.",
  tl: 'Naiintindihan ko po kayo, at taos-puso po kaming humihingi ng paumanhin sa nararamdaman ninyo sa inyong naging karanasan. 🙏 Nirerespeto po namin ang inyong desisyon. Kung may maitutulong po kami, nandito lang po kami para sa inyo.',
};

// "Mga manloloko burahin ko na lang tong link … ayaw ko nang mag scatter"
// (ReqAI TKT-0659 / #84374): the member says THEY are leaving — deleting the
// link / app, done playing — often with a scam or loss vent. The model files
// it as account_deletion and the username ask came first. → empathy, no
// account details. Guard context: protects a venting member from a
// verification ask. False trigger: a real request worded as leaving
// ("delete ko na lang account ko") — excluded by any account / username /
// e-wallet / refund word and by a request to us ("paki", "delete nyo",
// "can you", "how"). Bypass: the member names the account → the normal
// deletion flow (username → teammate).
const SELF_DELETE_RE = /\b(?:delete|delet|delate|i-?delete|burahin|buburahin|burahin\s*(?:ko|kuna|kona)|uninstall|unistall|unin?stall\w*|tanggalin|tangalin|deleting)\b[^?.!]{0,25}\b(?:link|app|site|website|laro|ito|to|nato|na\s+to|kita)\b/i;
const DONE_PLAYING_RE = /\b(?:ayaw\s+(?:ko\s+)?(?:na|nang|nng|konang|ko\s+nang|ko\s+na)|ayoko\s+na)\b[^?.!]{0,25}\b(?:mag-?\w+|maglaro|laro|dito|sa\s+\w+)\b|\bdon'?t\s+want\s+to\s+play\b[^?.!]{0,30}\banymore\b/i;
export function quitsSiteVent(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200) return false;
  if (/\b(?:account|acc|acct|accnt|username|user\s*name|e-?wallet|gcash|maya|refund|withdraw\w*|deposit\w*|ban|chat|number|numero)\b/i.test(t)) return false;
  if (/\b(?:paki\w*|pake|pa-?delete|pwede|puwede|pwedi|can\s+you|could\s+you|please|pls|how|paano|pano|panu)\b/i.test(t)) return false;
  // Conditional / still asking ("pag wala parin … unistall", "may panalo ba?")
  // or an open issue ("di nio mapasok panalo ko", "code … di pa maibigay") —
  // the issue is answered, not just the leaving.
  if (/\?|\b(?:pag|kapag|kung|kng|kong|if|unless|ba)\b/i.test(t)) return false;
  if (/\b(?:code|mapasok|pumasok|maibigay|mabibigay|ibigay|makuha|makukuha|nagbigay|binigay|nakuha|bawi|cash\s*-?\s*in)\b/i.test(t)) return false;
  if (/\b(?:delete|delet|delate|burahin|tanggalin|tangalin)\s+(?:nyo|niyo|mo)\b/i.test(t)) return false; // a request to us
  return SELF_DELETE_RE.test(t) || DONE_PLAYING_RE.test(t);
}
export function quitSiteEmpathy(lang: string, scam: boolean): string {
  if (lang === 'en') return `I understand your frustration, and I'm truly sorry for the experience you've had. 🙏${scam ? ' Please be assured that our site is a licensed platform and we take concerns like this seriously.' : ''} We respect your decision. If you have any concern about a deposit, a withdrawal or your account, we're always here to help.`;
  return `Naiintindihan ko po ang inyong pagkadismaya, at taos-puso po kaming humihingi ng paumanhin sa naging karanasan ninyo. 🙏${scam ? ' Makakaasa po kayo na ang aming site ay isang lisensyadong platform at seryoso po naming tinitingnan ang ganitong concern.' : ''} Nirerespeto po namin ang inyong desisyon. Kung may concern po kayo tungkol sa deposit, withdrawal o sa inyong account, nandito lang po kami para tumulong.`;
}

// A pasted advert for an unrelated product (owner 2026-10-27, #78415: an
// "IPTV Player … M3U … Windows XP/7/8 … VIP: unlimited usage, no ads" ad on
// BAYPH got an answer about BAYPH's VIP offer, matched on "VIP"). Redirect
// to the brand's customer support instead of answering it.
// Guard context: protects against retrieval answering spam on a shared word
// (VIP, bonus, discount). Needs a long message with two or more software /
// streaming-product terms and none of the member's own-concern words.
// False trigger: a member asking whether the site works on Windows / MacOS
// in a long message — two product terms plus no concern words; they get the
// redirect and ask again. Bypass: any own-concern word (my account, deposit…).
const AD_PRODUCT_RE = /\b(iptv|m3u|xtream|xc\s*\/\s*xui|xui|playlists?|live\s+tv\s+channels?|streams?|streaming|cast(?:ing)?\s+to\s+tv|no\s+ads|ads?-?free|windows\s+(?:xp|7|8|8\.1|10|11)|windows\s+pc|macos|linux|license\s+key|lifetime\s+license|crack(?:ed)?|vpn|smart\s*tv|firestick|kodi|subscription\s+plan|top-?tier\s+experience|feature-?rich|intuitive\s+navigation|registry|repacks?|kmsauto|systemcare|driver\s+booster|\d[\d,]*\+?\s+channels|downloads\s+worldwide)\b|(?:iptv|vpn)/gi;
// One product spelled into a name ("IPTVone", "AtlasVPN", "BRABO-TV_IPTV",
// #87856) counts once, as the bare term.
const adTerm = (x: string): string => {
  const t = x.toLowerCase().replace(/\s+/g, ' ');
  return /iptv/.test(t) ? 'iptv' : /vpn/.test(t) ? 'vpn' : t;
};
const AD_OWN_CONCERN_RE = /\b(my\s+(?:account|deposit|withdraw\w*|balance|bonus|username|password)|deposit\s+ko|withdraw\w*\s+ko|username|password|otp|hindi\s+(?:pa\s+)?pumasok|not\s+(?:yet\s+)?(?:received|credited))\b/i;
// Another casino / game app's referral advert pasted in (ReqAI TKT-0516 /
// #91721: "I'm playing on PH Bingo … Join now … ₱163 Free Joining Bonus …
// 100% Cashback" got our cashback-amount answer) — two or more advert-copy
// phrases, none of the member's own concern words.
const CASINO_AD_RE = /\bcongratulations\s+to\s+our\s+(?:\w+\s+){0,2}lucky\s+members?\b|\bbookmark\s+our\s+official\s+website\b|\bpremium\s+online\s+entertainment\b|\bdiverse\s+gaming\b|\bplay\s+responsibly\b|\bi['’]?m\s+playing\s+on\b|\bjoin\s+(?:now|me|us)\b|\bdownload\s+(?:now|the\s+app)\b|\bsign\s*-?\s*up\s+now\b|\b(?:free\s+)?joining\s+bonus\b|\bfree\s+(?:sign\s*-?\s*up|welcome|registration)\s+bonus\b|\bno\s+top\s*-?\s*up\s+needed\b|#1\s+[\w ]{0,20}\bapp\b|\breal\s+cash\s+prizes?\b|\bspin\s+your\s+way\b|\bstart\s+winning\b|\bdon['’]?t\s+miss\s+out\b|\buse\s+my\s+(?:code|link)\b|\binvite\s+friends?\b|\bagent\s+commission\b|\bred\s+envelopes?\b|\brebate\s+on\s+(?:every\s+)?deposit\b|\bbonus\s+on\s+every\s+deposit\b|\bearn\s+up\s+to\b|\bper\s+person\b|\bjoin\s+[a-z][\w.]*\s+and\s+(?:grab|get|claim|win)\b|\bgrab\s+(?:a|an|your|my)?\s*[₱$]?\s*\d*\s*(?:free\s+)?bonus\b|https?:\/\/\S+\/(?:referral|ref|invite)\/\S+/gi; // + TKT-0626 (#85189) referral copy; + TKT-0973 (#140000) "Join One and grab a ₱100 bonus! Use my code … /referral/…"
export function looksLikeCasinoAdvert(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (t.length < 80) return false;
  return new Set((t.match(CASINO_AD_RE) ?? []).map((x) => x.toLowerCase().replace(/\s+/g, ' '))).size >= 2 && !AD_OWN_CONCERN_RE.test(t);
}
/** "I'm playing on PH Bingo – …" → "PH Bingo" (named in the redirect). */
export function advertSourceName(text: string | null | undefined): string | null {
  const m = /\b[Ii]['’]?m\s+playing\s+on\s+([A-Z][\w.]*(?:\s+[A-Z][\w.]*){0,3})/.exec(text || '');
  return m ? m[1]!.trim() : null;
}
// A cheat / hack tool advert pasted in (ReqAI TKT-0631 / #84863: "…CHEAT.zip
// Zen V2.5 Free Version! -no 10yrs ban…" got "which game or account issue?").
const CHEAT_AD_RE = /\bcheats?\b|\bhacks?\b|\w+\.(?:zip|apk|rar)\b|\bmod\s*menu\b|\bfree\s+version\b|\bvip\s+version\b|\bno\s+\d+\s*(?:yrs?|years?|days?)\s+ban\b|\bshare\s+this\s+channel\b|\bsend\s+proof\b|\baimbot\b|\bwallhack\b/gi;
export function looksLikeCheatAdvert(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (t.length < 80) return false;
  return new Set((t.match(CHEAT_AD_RE) ?? []).map((x) => x.toLowerCase().replace(/^\w+\.(zip|apk|rar)$/, 'file').replace(/\d+/g, 'N'))).size >= 3 && !AD_OWN_CONCERN_RE.test(t);
}
export function looksLikeUnrelatedAd(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (looksLikeCasinoAdvert(t) || looksLikeCheatAdvert(t)) return true;
  if (t.length < 150) return false;
  const hits = new Set((t.match(AD_PRODUCT_RE) ?? []).map(adTerm));
  return hits.size >= 2 && !AD_OWN_CONCERN_RE.test(t);
}
// A link or website that isn't this chat's brand — "https://d2mf.fexaro628.com/?a=NN3R3HA
// PH117.COM" (owner 2026-10-28, #83900), "hb888.jl9090.com - New member bonus ₱258",
// a GStar / Casino Plus referral link, a t.me game bot. Gets the same redirect as
// an unrelated advert (unrelatedAdReply), never questions about the other site.
// Ours: the host (or t.me handle) contains the chat's brand name — www.bigphv2.net,
// prophm3.com. Common services are left alone: e-mail addresses, GCash/Maya,
// Google, Facebook/Messenger, YouTube, TikTok, Instagram, app stores, PAGCOR.
// Guard context: protects against engaging with another site's issue. False
// trigger: a member sending a link to one of our sites whose domain doesn't carry
// the brand name — they get the redirect question and can say what they need.
// Bypass: no brand on the chat (nothing to compare against) → not checked.
const SITE_RE = /(?<![@\w.-])(?:https?:\/\/)?((?:[a-z0-9-]+\.)+(?:com|ph|net|org|io|vip|app|bet|club|online|xyz|cc|me|co|info|top|site|win|live|games?|asia|fun|pro|shop|store|link|tv|bio|cash))(?![\w-])(\/\S*)?/gi;
const TLD_LABELS = new Set(['com', 'ph', 'net', 'org', 'co', 'io', 'www', 'm']);
const COMMON_SERVICES = new Set(['gcash', 'maya', 'paymaya', 'google', 'gmail', 'yahoo', 'outlook', 'hotmail', 'icloud', 'apple', 'facebook', 'fb', 'messenger', 'youtube', 'youtu', 'tiktok', 'instagram', 'twitter', 'whatsapp', 'viber', 'pagcor']);
// An explicit link of any ending (ReqAI TKT-0495 / #90712: a Mobile Legends
// invite "https://r8qs.adj.st/appinvites/…?adjust_deeplink=mobilelegends%3a…"
// — ".st" isn't in SITE_RE's list — got a Secret Code answer).
const URL_RE = /\bhttps?:\/\/((?:[a-z0-9-]+\.)+[a-z]{2,10})(?![\w-])(\/\S*)?/gi;
// An app link names its app: "…adjust_deeplink=mobilelegends%3a%2f%2f…" or
// "mobilelegends://…" → "mobilelegends".
const appOfLink = (path: string | undefined): string | null => {
  const p = decodeURIComponentSafe(path ?? '');
  const m = /(?:deep_?link|deeplink)=([a-z][a-z0-9+.-]{2,30}):\/\//i.exec(p);
  return m && !/^https?$/i.test(m[1]!) ? m[1]!.toLowerCase() : null;
};
function decodeURIComponentSafe(x: string): string { try { return decodeURIComponent(x); } catch { return x; } }
// A GAME screen from a site that is none of ours (ReqAI TKT-0664 / #87119: a
// WOWPLAYPH.NET "MEGA WIN" screenshot got "what can I help you with?" and a
// username ask). Read from the image description, but only for a casino /
// game screen — never a receipt or payment app — and never a host that is,
// or is a misreading of, ANY of our brands ("lockon.net" for LUCKON,
// "rolph.net" for ROLLPH; edit distance ≤ 2), nor our own hosts (96ghq,
// playfb race pages, Telegram). Guard context: protects a member who shows
// another casino's screen from being handled as ours. False trigger: a new
// domain of ours not yet a brand name — the member gets the redirect to this
// brand, still polite. Bypass: add the brand / host to the lists.
const GAME_SCREEN_RE = /\b(casino|game|slot|jackpot|mega\s+win|big\s+win|super\s+win|spin|lobby|bet)\b/i;
const NOT_GAME_SCREEN_RE = /\b(receipt|gcash|maya|paymaya|bank|transfer|transaction\s+(?:no|number|details)|e-?wallet)\b/i;
const OUR_HOSTS_RE = /(^|\.)(96ghq\.com|playfb\.online|telegram\.me|t\.me)$/i;
function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]!;
}
export function otherCasinoScreen(vision: string | null | undefined, brand: string | null | undefined, ourBrands: string[]): string | null {
  const v = vision || '';
  // "…, not a payment receipt." / "No recipient name, transaction number … is shown." say what it is NOT.
  const said = v.replace(/\b(?:not|no)\b[^.]*(?:\.|$)/gi, ' ');
  if (!GAME_SCREEN_RE.test(said) || NOT_GAME_SCREEN_RE.test(said)) return null;
  const site = namesUnrelatedSite(v, brand);
  if (!site || OUR_HOSTS_RE.test(site)) return null;
  const label = site.toLowerCase().split('.').filter((l) => !/^(www|m|com|net|org|ph|vip|online|app|io|co)$/.test(l)).join('').replace(/[^a-z0-9]/g, '');
  const core = label.replace(/(m?\d+|v\d+|race)$/g, '');
  for (const b of ourBrands) {
    const n = b.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (n.length < 3) continue;
    if (label.includes(n) || n.includes(core) || editDistance(core, n) <= 2) return null;
  }
  return site;
}
export function namesUnrelatedSite(text: string | null | undefined, brand: string | null | undefined): string | null {
  const b = (brand || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (b.length < 2) return null;
  for (const m of [...(text || '').matchAll(SITE_RE), ...(text || '').matchAll(URL_RE)]) {
    const host = m[1]!.toLowerCase();
    const labels = host.split('.');
    if (host === 'm.me') continue;
    // t.me/<handle> — the handle is the site.
    const name = host === 't.me' ? (m[2] ?? '').split(/[/?#]/)[1] ?? '' : labels.filter((l) => !TLD_LABELS.has(l)).join('.');
    if (!name) continue;
    if (name.split('.').some((l) => COMMON_SERVICES.has(l))) continue;
    if (name.toLowerCase().replace(/[^a-z0-9]/g, '').includes(b)) continue; // ours
    const app = appOfLink(m[2]);
    if (app && app.replace(/[^a-z0-9]/g, '').includes(b)) continue; // our own app's link
    return host === 't.me' ? `t.me/${name}` : app ?? host;
  }
  return null;
}
/** The member's answer to unrelatedAdReply's "already familiar with <brand>?" — yes → how can we help. */
// A job / recruitment question (owner 2026-10-29, #87736: "Where's can apply"
// then "Handler"; #87732 "where can apply as a handler") — out of our scope,
// so it gets the Codary "Unrelated to Website" template (unrelatedAdReply),
// never a promotion answer. Applying for a PROMO / bonus is not a job ask.
// False triggers: "apply" with a job word in a promo question ("can I apply
// the bonus to my work account?") — none seen on prod; "wala akong trabaho"
// (a vent) has no apply / hiring word and is not matched.
const JOB_WORD = String.raw`(?:handlers?|csr|chat\s*support|staff|employee|encoder|moderator|position|vacanc(?:y|ies)|jobs?|work|trabaho|careers?|hiring|employment)`;
export function asksJobOrRecruitment(text: string | null | undefined, prevCustomer?: string | null): boolean {
  const one = (t: string): boolean => {
    const s = t.toLowerCase().replace(/[’']/g, "'");
    if (/\b(promo(tion)?s?|bonus(es)?|cashback|free\s*(code|spin|balls?)|daily\s*free|rebate|refer)\b/.test(s)) return false;
    if (new RegExp(String.raw`\b(apply(ing)?|application|applicant|aplay|mag-?\s*apply)\b.{0,40}\b${JOB_WORD}\b|\b${JOB_WORD}\b.{0,40}\b(apply|application|applicant|aplay)\b`).test(s)) return true;
    if (/\b(are you|r u|kayo|ba kayo|po ba kayo|may|meron)\s+(po\s+)?(ba\s+)?(hiring|nag-?\s*hire|naghahanap ng (tao|staff|empleyado))\b|\bhiring\s+(po\s+)?(ba|kayo|po)\b|\b(job|work)\s+(opening|offer|vacanc)|\b(looking for|naghahanap( po)?( ng)?)\s+(a\s+)?(job|work|trabaho)\b|\bwork\s+(for|with)\s+(you|your company|luckon|[a-z]+ph)\b/.test(s)) return true;
    return /^\s*(as\s+(a\s+)?)?handlers?(\s+po)?\s*[?.!]*\s*$/.test(s);
  };
  if (one(text || '')) return true;
  return !!prevCustomer && bareApplyAsk(prevCustomer) && one(`${prevCustomer} ${text || ''}`);
}
/** "Where's can apply" / "how to apply po" — "apply" with nothing to apply for. */
export function bareApplyAsk(text: string | null | undefined): boolean {
  const s = (text || '').toLowerCase().replace(/[’']/g, "'").replace(/[?.!,]+/g, ' ').trim();
  return /^(?:(?:hello|hi|where|wheres|where's|how|saan|san|paano|pano|pwede|puwede|can|could|i|to|do|ba|po|ako|maka|mag)\s+)*(?:mag-?\s*)?(?:apply|aplay)(?:\s+po)?$/.test(s);
}
export const APPLY_WHAT_ASK: Record<string, string> = {
  en: 'May I know what you would like to apply for? 😊',
  tl: 'Para saan po ninyo gustong mag-apply? 😊',
};
/** A job ask again after the "Unrelated to Website" template: say plainly
 *  it's outside our service (owner: "inform the member that the concern is
 *  out of our scope of service"). */
export function outOfScopeReply(lang: string, brand: string | null | undefined): string {
  const b = (brand || '').trim().toUpperCase() || 'our';
  return lang === 'tl'
    ? `Paumanhin po, ang concern na ito ay labas sa saklaw ng aming ${b} Customer Support. Kami po ay tumutulong lamang sa mga concern tungkol sa inyong ${b} account, deposit, withdrawal, promotions at games. May iba pa po ba akong maitutulong?`
    : `Sorry, this concern is outside the scope of our ${b} Customer Support service. We can only help with your ${b} account, deposits, withdrawals, promotions and games. Is there anything else I can help you with?`;
}
export function askedFamiliarWithBrand(lastBot: string | null | undefined): boolean {
  return /You are now connected with the Customer Support service of|nakakonekta na sa Customer Support service ng/i.test(lastBot || '');
}
export function familiarYesReply(lang: string, brand: string | null | undefined): string {
  const b = (brand || '').trim().toUpperCase() || 'our platform';
  return lang === 'tl'
    ? `Salamat po! Paano po namin kayo matutulungan sa ${b} ngayon?`
    : `Great! How can I help you with ${b} today?`;
}
/** Owner wording (#78415), with the chat's brand. When the shared content
 *  names the site it came from (namesUnrelatedSite), that site is named
 *  first (owner 2026-10-29, #87856: "mention its source website when
 *  identifiable") — named only, never discussed. */
export function unrelatedAdReply(lang: string, brand: string | null | undefined, source?: string | null): string {
  const b = (brand || '').trim().toUpperCase() || 'our';
  const src = (source || '').trim().replace(/^www\./i, '');
  return lang === 'tl'
    ? `${src ? `Ang inyong ipinadala ay mula sa ${src}, na hindi po konektado sa ${b}. ` : ''}Kayo po ay nakakonekta na sa Customer Support service ng ${b}. Maaari ko po bang malaman kung pamilyar na po kayo sa ${b} platform?`
    : `${src ? `The content you shared is from ${src}, which is not related to ${b}. ` : ''}You are now connected with the Customer Support service of ${b}. May I kindly ask if you are already familiar with the ${b} platform?`;
}

/** "Congratulations cta paldo na kayo isang buwan na" — congratulating the SITE
 *  on getting rich off the member is sarcasm (AI review #139079: thanked them
 *  and told the site's history). Guard context: protects against a cheerful
 *  thank-you to a complaint. False trigger: a member congratulating the site
 *  on a real milestone with "yaman"-type words — gets the what-happened ask.
 *  Bypass: the member's own win ("nanalo ako", "won") is never sarcasm here. */
export function sarcasticCongrats(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200 || !/\bcongrat\w*|\bcongra\b|\bkongrat\w*/i.test(t)) return false;
  if (/\b(?:nanalo\s+(?:ako|kami)|i\s+won|we\s+won|panalo\s+ako)\b/i.test(t)) return false;
  return /\b(?:kayo|nyo|niyo|ninyo|you|site|bayph|winmaya|\w+ph)\b/i.test(t)
    && /\b(?:paldo|yaman|yumaman|mayaman|kumita|kita\s+(?:nyo|niyo)|ubos|naubos|talo|scam\w*|loko|manloloko|kawawa|pera\s+(?:namin|ko))\b/i.test(t);
}
/** "Sana po mapili … pang bili lang po bigas" — hoping to be SELECTED for
 *  something never named (AI review #139053: wished them luck). → ask what
 *  they are waiting to be selected for. Bypass: an event / promo is named. */
export function waitsToBeSelected(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200) return false;
  if (/\b(?:raffle|draw|event|promo\w*|animal\s+race|pumpkin|daily\s+free|cashback|vip|lucky\s+spin|spin|free\s*code|secret\s*code)\b/i.test(t)) return false;
  return /\b(?:sana|hope|hoping|pray)\b[^.?!]{0,30}\b(?:ma-?\s*pili|mapipili|mapili|mapiling|mabunot|ma-?\s*select\w*|selected|chosen)\b/i.test(t);
}
export const SELECTION_WHICH_ASK: Record<string, string> = {
  en: 'Thank you for sharing that. 😊 So I can help you properly, may I know what you are waiting to be selected for — which promotion or event is it?',
  tl: 'Salamat po sa pagbabahagi. 😊 Para po matulungan ko kayo nang tama, maaari ko po bang malaman kung saan po kayo umaasang mapili — anong promotion o event po ito?',
};
/** "Pinata ang nilalaro ko" — just the game being played, no problem named
 *  (AI review #137315: read as a game issue → screenshot ask after a loss vent). */
export function namesGamePlayedOnly(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.split(/\s+/).length > 8) return false;
  if (/\?|\b(?:error|ayaw|hindi|hinde|di|can'?t|cannot|loading|load|stuck|crash\w*|hang|bug|glitch|nag-?\s*hang|naka-?\s*stuck|nawala|deducted|bawas|kinain|not|how|paano|pano|bakit|bkit|nangyari|pinalitan|check|i?-?e?check|history|tingnan|deposit\w*|depo|withdraw\w*|account|acc|ba)\b/i.test(t)) return false;
  return /\b(?:nilalaro|nilaro|nilalaru|nilarong|naglalaro|naglaro|laro\s+ko|playing|played|play\s+ko)\b/i.test(t);
}

/** "Ibadan po number eh" (= "iba dun po number"), "iba number" — a different
 *  number, nothing else said (AI review #139037: an OTP screenshot ask was
 *  guessed) → the requester's probe (NUMBER_SWITCH_PROBE), then a teammate.
 *  Bypass: the number itself, or what it is for (phone / GCash / OTP / login…). */
export function unclearDifferentNumber(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.split(/\s+/).length > 7 || /\d{7,}/.test(t.replace(/[\s-]/g, ''))) return false;
  if (/\b(phone|mobile|cell|cp|sim|g-?\s?cash|pay\s?maya|maya|e-?\s?wallet|bank|otp|code|login|regist\w*|withdraw\w*|deposit\w*|account|cash\s*-?\s*out|cash\s*-?\s*in|wd)\b/i.test(t)) return false;
  return /\b(?:iba(?:dun|dan|doon|dyan|jan|ng)?|ibang|iba\s+(?:dun|dan|doon|dyan|jan|po|na))\b/i.test(t) && /\b(?:number|numero|num)\b/i.test(t);
}

/** After our "Timeout" explanation: "But how about my cash in can't back",
 *  "I know how to deposit … but now have problem", "Lost my 100" — the member
 *  says they already PAID (ReqAI TKT-0930 / #128435: got the deposit how-to,
 *  then the screenshot nudge). → the full e-wallet receipt; none → a teammate. */
export function paidAfterTimeout(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 300) return false;
  if (/^\s*(?:ok(?:ay)?|sige|cge|salamat|thanks?|thank\s+you|ty|noted)\b[\s.!]*$/i.test(t)) return false;
  return /\b(?:cash\s*-?\s*in|bayad|binayad|nagbayad|nabayaran|paid|pay|pera|money|balik|ibalik|back|refund|lost|nawala|problem|problema|issue|know\s+how|alam\s+ko|deducted|nabawas|kinaltas|\d{2,})\b/i.test(t);
}
/** "Wala din receipt", "no receipt", "hinanap ko … wala" — no receipt to send. */
export function saysNoReceipt(text: string | null | undefined): boolean {
  return /\b(?:wala|wla|walang|no|none|hindi|di)\b[^.?!]{0,30}\b(?:receipt|resibo|resibu)\b|\b(?:receipt|resibo)\b[^.?!]{0,20}\b(?:wala|none|missing)\b/i.test(text || '');
}
// Requester (TKT-0930): acknowledge the payment, keep the username + screenshot
// already given, ask the FULL receipt.
export const TIMEOUT_PAID_RECEIPT_ASK: Record<string, string> = {
  en: "I understand your concern about the payment you already made, and I'm sorry for the trouble. 🙏 I already have your username and your screenshot. So we can check your payment, please send the FULL receipt of it from your GCash or PayMaya app (GCash → Inbox → Notifications; PayMaya → Transactions).",
  tl: 'Naiintindihan ko po ang inyong concern tungkol sa bayad na nagawa na ninyo, at paumanhin po sa abala. 🙏 Nasa akin na po ang inyong username at screenshot. Para ma-check po namin ang inyong bayad, pakisend po ang BUONG resibo nito mula sa inyong GCash o PayMaya app (GCash → Inbox → Notifications; PayMaya → Transactions).',
};
export const TIMEOUT_NO_RECEIPT_HANDOFF: Record<string, string> = {
  en: "Thank you for checking. 🙏 I'm connecting you with a teammate who will look into your timed-out deposit payment — one moment please.",
  tl: 'Salamat po sa pag-check. 🙏 Iko-connect ko na po kayo sa isang teammate na titingin sa inyong bayad para sa naka-Timeout na deposit. Sandali lang po.',
};
/** "I have 2 accounts, can I use one GCash for both of them?" (ReqAI TKT-0934 /
 *  #133036: answered "yes"). One e-wallet can't be linked to two accounts. */
export function asksOneEwalletTwoAccounts(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 250) return false;
  const wallet = /\b(?:g\s*-?\s*cash|pay\s*maya|maya|e-?\s*wallet|ewallet)\b/i.test(t);
  const two = /\b(?:2|two|dalawa(?:ng)?|both|parehong?\s+acc\w*|magkaibang\s+acc\w*|another\s+acc\w*|ibang\s+acc\w*|other\s+acc\w*|second\s+acc\w*)\b/i.test(t) && /\b(?:acc\w*|acount\w*|account\w*|username\w*|id)\b/i.test(t);
  const same = /\b(?:one|same|isang|iisang?|isa\s+lang|pareho|parehong?|both|same\s+g\s*cash)\b/i.test(t);
  return wallet && two && same;
}
export const ONE_EWALLET_TWO_ACCOUNTS_REPLY: Record<string, string> = {
  en: 'Please note that the same GCash or PayMaya account cannot be linked to two different accounts. Each account must use its own e-wallet, and you can add up to five (5) different GCash or PayMaya e-wallets on one account. 😊',
  tl: 'Paalala po na hindi maaaring i-link ang parehong GCash o PayMaya account sa dalawang magkaibang account. Ang bawat account po ay kailangang may sariling e-wallet, at maaari po kayong magdagdag ng hanggang limang (5) magkakaibang GCash o PayMaya e-wallets sa isang account. 😊',
};

/** "bakt nawala ung deposite ko tapos … andami ng naka bind na e walet sa acount
 *  ko" — money gone AND e-wallets the member didn't add on the account (ReqAI
 *  TKT-0952 / #139670): the username, then a live agent at once. */
export function unknownEwalletsBound(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 300) return false;
  const bound = /\b(?:naka\s*-?\s*bind|nakabind|bind(?:ed)?|bound|naka\s*-?\s*link|nakalink|linked|naka\s*-?\s*add|nakaadd|added|nadagdag|dinagdag)\b/i.test(t);
  const wallet = /\b(?:e\s*-?\s*wal+et\w*|ewal+et\w*|g\s*-?\s*cash|maya|paymaya|account\s+number)\b/i.test(t);
  // MANY on the member's OWN account — "naka-link daw sa ibang account" (their
  // e-wallet is on someone else's) is the linked-elsewhere flow, not this (60-day replay).
  const many = /\b(?:andami|ang\s+dami|madami|marami|many|multiple|several|hindi\s+(?:akin|ko)|not\s+mine|di\s+ko\s+(?:alam|kilala)|unknown|strange|kakaiba)\b/i.test(t);
  const elsewhere = /\b(?:sa|to|on|in)\s+(?:ibang|other|another)\s+(?:acc\w*|account|user\w*)\b/i.test(t);
  return bound && wallet && many && !elsewhere && !/\b(?:paano|pano|how|ma\s*-?\s*bind|makapag\s*-?\s*bind)\b/i.test(t);
}
export const EWALLETS_BOUND_USERNAME_ASK: Record<string, string> = {
  en: "I'm sorry to hear that, and I understand how worrying this is. 🙏 So a teammate can check your account right away, may I have your username, please?",
  tl: 'Paumanhin po at naiintindihan ko po kung gaano ito nakakabahala. 🙏 Para ma-check agad ng isang teammate ang inyong account, maaari ko po bang makuha ang inyong username?',
};
export const EWALLETS_BOUND_HANDOFF: Record<string, string> = {
  en: "Thank you! I'm connecting you with a teammate who will check your account and the e-wallets linked to it now — one moment please. 🙏",
  tl: 'Salamat po! Iko-connect ko na po kayo sa isang teammate na magche-check ng inyong account at ng mga e-wallet na naka-link dito ngayon. Sandali lang po. 🙏',
};
/** "nadadan load poba ang link", "bkt hnd po nadadan load ang link" — the app
 *  link won't download / can it be downloaded (ReqAI TKT-0958 / #140643: a
 *  screenshot ask) → a live agent. */
export function appLinkDownloadIssue(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200) return false;
  const dl = /\b(?:nadadan\s*-?\s*load|nadadownload|nada-?\s*download|nada\s+download|na-?\s*download|ma-?\s*download|madownload|madadownload|ma-?\s*dawnload|download\w*|dawnload\w*|dwnload\w*|mag-?\s*install|ma-?\s*install|install)\b/i.test(t);
  // The LINK itself — "why do I need to download the app?" is a how-to / rule question (60-day replay).
  const link = /\b(?:link|lnk|apk)\b/i.test(t);
  const problemOrAsk = /\b(?:hindi|hnd|hinde|di|ayaw|can'?t|cannot|won'?t|bakit|bkt|bkit|poba|po\s+ba|sadya)\b/i.test(t);
  return dl && link && problemOrAsk && !/\b(?:how|paano|pano|panu|deposit\w*|kumakain|kinain|scatter|talo|panalo)\b/i.test(t);
}
export const APP_LINK_DOWNLOAD_HANDOFF: Record<string, string> = {
  en: "I'm sorry for the trouble with downloading the app. 🙏 I'm connecting you with a teammate who will help you with the download now — one moment please.",
  tl: 'Paumanhin po sa abala sa pag-download ng app. 🙏 Iko-connect ko na po kayo sa isang teammate na tutulong sa inyo sa pag-download ngayon. Sandali lang po.',
};
/** After "Android o iOS?": "Pasend", "send", "sige", "both", "kahit ano" — no
 *  device named (ReqAI TKT-0955 / #140762: a screenshot ask) → both guides. */
export function deviceAnswerNone(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.split(/\s+/).length > 5 || appDevice(t)) return false;
  return /^(?:pa\s*-?\s*send|pasend|send|sent|sige|cge|ok(?:ay)?|oo|opo|yes|both|dalawa|kahit\s+ano|any|parehas|pareho|lahat)(?:\s+(?:po|na|nyo|niyo|mo|na\s+lang|lang))*\s*[.!]*$/i.test(t);
}

// ReqAI TKT-0962 (requester wording): a withdrawal receipt request → the username, then a teammate sends the proof.
export const WD_RECEIPT_USERNAME_ASK: Record<string, string> = {
  en: 'Sure po! May I kindly have your username so I can check your withdrawal? 😊',
  tl: 'Sige po! Maaari ko po bang makuha ang inyong username para ma-check ko ang inyong withdrawal? 😊',
};
export function wdReceiptHandoffText(lang: string, username: string | null): string {
  const u = username ? `, ${username}` : '';
  return lang === 'en'
    ? `Thank you${u}. I'm connecting you with a teammate who will send you the receipt of your withdrawal — one moment please. 🙏`
    : `Salamat po${u}. Iko-connect ko na po kayo sa isang teammate na magpapadala ng resibo ng inyong withdrawal — sandali lang po. 🙏`;
}
/** "Ipapasa ko doon sa messenger", "send me the link on Messenger, I'll share it with my friend"
 *  — the member wants a link sent / passed on somewhere (ReqAI TKT-0964 / #141417:
 *  got the GCash profile + ID ask). → which link first; the website link → a live agent. */
export function wantsLinkSentElsewhere(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 220) return false;
  const send = /\b(?:ipasa|ipapasa|papasa|pasa|ipadala|padala|send|i-?send|share|i-?share|forward|i-?forward)\b/i.test(t);
  const where = /\b(?:messenger|fb|facebook|kaibigan|friend|friends|asawa|wife|husband|cellphone|cp|phone|viber|telegram)\b/i.test(t);
  const link = /\b(?:link|website|site)\b/i.test(t) || /\bmessenger\b/i.test(t);
  // Already done / a vent ("na share ko na sa kaibigan", "nag pasa ako ng link") is not a request (60-day replay).
  if (/\b(?:na\s*-?\s*share|nag\s*-?\s*share|nagshare|shared|nag\s*-?\s*pasa|nagpasa|naipasa|na\s*-?\s*send|nalang|na\s+lang|wala)\b/i.test(t)) return false;
  return send && where && link && !/\b(?:referral|refer|invite|imbita|code)\b/i.test(t);
}
export function linkWhichAsk(lang: string, brand: string | null | undefined): string {
  const b = (brand || '').trim() || 'our';
  return lang === 'en'
    ? `To help you properly, may I know which link you are referring to? Is it the official ${b} website link? 😊`
    : `Para po matulungan ko kayo nang tama, maaari ko po bang malaman kung anong link ang tinutukoy ninyo? Ito po ba ang official website link ng ${b}? 😊`;
}
export const LINK_SHARE_HANDOFF: Record<string, string> = {
  en: "Thank you! I'm connecting you with a teammate who will help you with the website link — one moment please. 🙏",
  tl: 'Salamat po! Iko-connect ko na po kayo sa isang teammate na tutulong sa inyo sa website link. Sandali lang po. 🙏',
};
// ReqAI TKT-0965 (requester's suggested wording): a SECOND unrelated link gets this instead of the redirect again.
export const UNRELATED_REPEAT_REPLY: Record<string, string> = {
  en: 'We apologize, but we can only assist with concerns related to our website. May I kindly ask if you have any website-related questions or concerns that I can help you with?',
  tl: 'Paumanhin po, ngunit maaari lamang po naming matulungan ang mga concern na may kinalaman sa aming website. Maaari ko po bang malaman kung may tanong o concern kayo tungkol sa aming website na maaari kong matulungan?',
};
/** "can i delete all my transaction history and betting history" (ReqAI TKT-0968 / #140445: read as closing the account). */
export function asksDeleteHistory(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200) return false;
  // A request about OUR history — not a GCash inbox / receipt deleted, not a vent (60-day replay).
  if (/\b(?:g\s*-?\s*cash|maya|inbox|receipt|resibo|na\s*-?\s*delete\s+ko|na\s*-?\s*clear|you\s+can'?t)\b/i.test(t)) return false;
  if (!/\b(?:can\s+i|could\s+i|may\s+i|how|paano|pano|panu|pwede|puwede|pede|gusto|want|request|please|pls|pa\s*-?\s*delete|paki)\b/i.test(t)) return false;
  return /\b(?:delete|remove|erase|clear|wipe|burahin|burahin|tanggalin|i-?delete|i-?clear|mabura|matanggal|ma-?delete)\b/i.test(t)
    && /\b(?:history|histories|records?|transactions?|bets?|betting|taya|kasaysayan)\b/i.test(t)
    && !/\b(?:account|acc|acct)\s+(?:ko|my|mo)?\s*(?:na|completely)?\s*$/i.test(t);
}
export const DELETE_HISTORY_REPLY: Record<string, string> = {
  en: "We apologize, but there is currently no option to delete your betting or transaction history. If you need further assistance or have a specific reason for this request, I can connect you with a live agent — just let me know. 🙏",
  tl: 'Paumanhin po, ngunit sa ngayon ay wala pong opsyon para i-delete ang inyong betting o transaction history. Kung kailangan pa po ninyo ng tulong o may partikular kayong dahilan, maaari ko po kayong i-connect sa isang live agent — sabihin lang po. 🙏',
};

// ── ReqAI TKT-0973 … 0985 (2026-11-10) ────────────────────────────────────

/** The owner's "which promotion?" list correction ("Current promotion: 1. Daily
 *  Free … 2. Cashback …") — it never answers a question that names ONE
 *  promotion (TKT-0975 / #141293). */
export function isPromoListCorrection(text: string | null | undefined): boolean {
  const t = text || '';
  return /\bcurrent\s+promotion\b/i.test(t) && (t.match(/^\s*\d+\.\s/gm) ?? []).length >= 3;
}
/** One promotion named — not the generic "bonus" / "promo" ("What is the
 *  Cashback promotion?"). */
export function namesOnePromotion(text: string | null | undefined): boolean {
  return /\b(?:cash\s*-?\s*back|rebate|daily\s*free|refer(?:ral)?(?:\s*(?:and|&|n)\s*earn)?|share\s*(?:and|&|n)?\s*earn|secret\s*code|free\s*code|spin\s*-?\s*wheel|free\s*(?:ball|spin)s?|vip|welcome\s*bonus|first\s*deposit\s*bonus|birthday\s*bonus|slot\s*hack|slothack)\b/i.test(text || '');
}

/** A bare "Not yet received" / "Hindi pa natatanggap" with nothing said
 *  before — WHAT wasn't received is unknown (TKT-0977 / #141685: got "which
 *  code?"). The caller checks there is no earlier concern in the chat. */
export function bareNotYetReceived(text: string | null | undefined): boolean {
  const t = (text || '').trim().replace(/[’‘]/g, "'");
  return /^(?:(?:i\s+)?(?:have\s+)?(?:not|didn'?t|did\s+not|haven'?t)\s+(?:yet\s+)?(?:received?|get|got)(?:\s+(?:it|yet))*|not\s+(?:yet\s+)?(?:received|arrived|credited)|still\s+not\s+(?:received|arrived)|(?:hindi|di|hnd|d)\s+(?:pa\s+)?(?:po\s+)?(?:natatanggap|natanggap|na-?\s*receive|nare-?receive|dumadating|dumarating|dumating|pumapasok|pumasok)|wala\s+pa\s+(?:po\s+)?(?:dumadating|dumating|pumapasok|pumasok|natatanggap))(?:\s+(?:po|pa|yet|ko|ako))*[\s.!?]*$/i.test(t);
}
export const NOT_RECEIVED_WHAT_ASK: Record<string, string> = {
  en: "I'm sorry to hear that. 🙏 May I know what you haven't received yet — is it a deposit, a withdrawal, a bonus, an OTP, or something else?",
  tl: 'Pasensya na po sa abala. 🙏 Maaari ko po bang malaman kung ano po ang hindi pa ninyo natatanggap — deposit, withdrawal, bonus, OTP, o iba pa po?',
};

/** A bare "Redeem" / "Claim" with nothing said before (TKT-0978 / #141770:
 *  got the Secret Code steps). */
export function bareRedeem(text: string | null | undefined): boolean {
  return /^(?:pa\s*-?\s*)?(?:i-?\s*)?(?:redeem|reedem|redem|claim)(?:\s+(?:po|na|ko|naman|pls|please))*[\s.!?]*$/i.test((text || '').trim());
}
export const REDEEM_WHAT_ASK: Record<string, string> = {
  en: 'Sure, I can help with that! 😊 May I know what you would like to redeem — a code (Free Code / Secret Code), a bonus or promotion, or something else?',
  tl: 'Sige po, tutulungan ko po kayo! 😊 Maaari ko po bang malaman kung ano po ang gusto ninyong i-redeem — code (Free Code / Secret Code), bonus o promotion, o iba pa po?',
};

/** "Is it possible to receive the OTP in WhatsApp?" — the OTP by a chat app
 *  instead of SMS (TKT-0974 / #141275: got "login or registration?"). */
export function asksOtpViaChatApp(text: string | null | undefined): boolean {
  const t = text || '';
  const app = String.raw`(?:whats\s*-?\s*app|viber|telegram|messenger|wechat|imo)`;
  if (!new RegExp(String.raw`\b(?:otp|0tp|o\.t\.p|verification\s+code|code)\b[^.?!]{0,80}\b${app}\b|\b${app}\b[^.?!]{0,80}\b(?:otp|0tp|o\.t\.p|verification\s+code)\b`, 'i').test(t)) return false;
  return /\?|\b(?:possible|pwede|puwede|pede|can|could|may|ba|receive|recieve|recive|matanggap|ma-?receive|send|i-?send|ipadala|via|through|thru|sa)\b/i.test(t);
}
export function otpSmsOnlyReply(lang: string, country = 'Philippine'): string {
  return lang === 'tl'
    ? `Ang OTP po ay ipinapadala sa SMS (text message) lamang, kaya hindi po ito matatanggap sa WhatsApp o sa iba pang app. 🙏 Mariin po naming ipinapayo na gumamit ng aktibong ${country === 'Philippine' ? 'Philippine' : country} mobile number na nakakatanggap ng SMS para matanggap ninyo ang OTP.`
    : `OTPs are sent by SMS (text message) only, so they can't be received through WhatsApp or other apps. 🙏 We strongly advise using an active ${country} mobile number that can receive SMS so your OTP arrives.`;
}

/** "Mag deposit po ako ng 120 sana po maka paldo ako pls", "i-set niyo ang
 *  laro para manalo ako" — asking CS to make the game pay out (TKT-0976 /
 *  #141527: got the deposit steps). */
export function asksToControlGame(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200) return false;
  const win = String.raw`(?:panalo|manalo|mapanalo|makapanalo|maka\s*-?\s*panalo|win|paldo|maka\s*-?\s*paldo|makapaldo|jackpot|maka\s*-?\s*jackpot|jp|maka\s*-?\s*jp|scatter|swertehin|bawi|makabawi|maka\s*-?\s*bawi)`;
  // Set / rig / control the game for a win.
  if (new RegExp(String.raw`\b(?:i-?\s*set|set|ayusin|kontrolin|i-?\s*control|control|rig|i-?\s*rig|dayain|i-?\s*adjust|adjust|lakasan|bigyan)\b[^.?!]{0,30}\b(?:game|laro|slot|machine|spin|result|resulta|rtp)\b[^.?!]{0,30}\b${win}\b`, 'i').test(t)) return true;
  // A plea for the game to give a scatter / jackpot: "Paranas man po mag bigay
  // super Ace yong anli sccater sana" (ReqAI TKT-1044 / #149402: got the
  // promotion screenshot ask, then the Free Code steps). A "free scatter" /
  // "free spin" is a promotion, never this.
  // A plea only (sana / pls / pwede / nakikiusap…): "kunat magbigay ng scatter",
  // "bakit d mag bigay ng scater", "salamat sa bigay nyo" are complaints /
  // thanks (60-day replay), not this.
  if (GIVE_SCATTER_RE.test(t) && GIVE_PLEA_RE.test(t) && !GIVE_NOT_PLEA_RE.test(t)
    && !/\bfree\s*(?:man\s+)?(?:s+c+a+t+t?e+r+s?|scater|spins?|ball)/i.test(t)) return true;
  // A plea to win tied to a deposit: "deposit … sana maka paldo ako pls".
  return new RegExp(String.raw`\bsana\s+(?:po\s+)?(?:ako\s+)?(?:naman\s+)?${win}\b`, 'i').test(t)
    && /\b(?:deposit\w*|mag\s*-?\s*deposit|depo|cash\s*-?\s*in|top\s*-?\s*up)\b/i.test(t)
    && /\b(?:pls|plss+|plz|please|paki|pakiusap|sana\s+po)\b/i.test(t);
}
/** "Sobra control pala laro nyo hahaha", "ang sobrang control ninyo" — the
 *  member says the games are controlled / rigged (ReqAI TKT-1098 / #159227:
 *  "control" was read as a game name → "Wala po kaming ganitong laro"). */
export function controlComplaint(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 160) return false;
  if (/\b(?:responsible|self\s*-?\s*control|limit|budget|parental)\b/i.test(t)) return false;
  return /\b(?:sobra|sobrang|sbra|sbrang|grabe|grabeng|napaka|super|lakas\s+(?:ng|nang|mag)|ang)\s+(?:\w+\s+){0,2}?(?:control|kontrol|controlado|kontrolado|naka\s*-?\s*control)\w*\b|\b(?:control|kontrol)\w*\s+(?:\w+\s+)?(?:ng\s+|nang\s+|pala\s+|talaga\s+)?(?:laro|games?|slots?)\s+(?:nyo|niyo|ninyo|nio|n'?yo)\b|\b(?:laro|games?|slots?)\s+(?:nyo|niyo|ninyo|nio)\s+(?:\w+\s+){0,2}(?:control|kontrol)\w*/i.test(t);
}
export const CONTROL_COMPLAINT_REPLY: Record<string, string> = {
  en: "We're sorry to hear that your games did not go as you hoped, and we understand your frustration. Please know that every game round has its own independent result and is not controlled by us. Could you kindly share what specifically happened, or which game you were playing, so we can look into it for you?",
  tl: 'Pasensya na po, at naiintindihan namin ang inyong pagkadismaya sa naging takbo ng inyong laro. Nais po naming linawin na ang bawat round ng laro ay may sariling independiyenteng resulta at hindi po namin ito kinokontrol. Maaari po bang ibahagi ninyo kung ano po ang partikular na nangyari o kung anong laro po ito, para matulungan po namin kayo?',
};
/** "bigyan nyo ako na panalo at free scater" — a request to be GIVEN a win /
 *  free scatter (ReqAI TKT-1102 / #159355: got the promo list). The
 *  requester's Tagalog template; Slothack part only where the brand has it. */
export function asksForWinOrFreeScatter(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 200) return false;
  if (/\b(?:nag\s*-?\s*bigay|nagbigay|binigay|binigyan|ibinigay)\b/i.test(t)) return false; // past tense: a complaint
  return /\b(?:bigyan|pabigay|ibigay|bigay\s+(?:nyo|niyo|mo)|give\s+me|pahingi|penge|pengi)\b[^.?!]{0,40}\b(?:panalo|manalo|win|free\s*-?\s*(?:s+c+a+t+t?e+r+s?|scater|skater)|sabog|jackpot)\b/i.test(t)
    && !/\b(?:bakit|bkit|bat|kunat|madamot|hindi|hinde|di|ayaw|salamat|thanks?)\b/i.test(t);
}
export function freeScatterWinReply(lang: string, slothack: boolean): string {
  if (lang === 'tl') {
    const head = "Nauunawaan po namin ang inyong kagustuhang manalo. Gayunpaman, nais po naming ipaalam na walang garantiya sa magiging resulta ng bawat laro. Maaari po kayong gumamit ng iba't ibang diskarte sa paglalaro, ngunit hindi nito matitiyak ang panalo.";
    return slothack
      ? `${head}\n\nIkinalulugod po naming ibahagi sa inyo na mayroon kaming Slothack feature na maaaring magsilbing gabay sa inyong paglalaro.\n\nNais po ba ninyong malaman ang karagdagang impormasyon tungkol sa Slothack at kung paano ito gamitin?`
      : head;
  }
  const head = 'We understand your wish to win. However, please know that there is no guarantee on the result of any game. You may use different playing strategies, but they cannot guarantee a win.';
  return slothack
    ? `${head}\n\nWe are happy to share that we have a Slothack feature that can serve as a guide while you play.\n\nWould you like to know more about Slothack and how to use it?`
    : head;
}
const GIVE_PLEA_RE = /\b(?:sana|pls|plss+|plz|please|pwede|pwde|puwede|paki\w*|nakikiusap|pakiusap|sige\s+na)\b/i;
const GIVE_NOT_PLEA_RE = /\b(?:hindi|hinde|hnd|di|d|ayaw|wala|walang|wla|bihira|k+u+n+a+t+|makunat|kujat|madamot|damot|buraot|kuripot|kurepot|kuriot|grabe|bakit|bkit|bat|salamat|thanks?|thank\s+you|scam\w*|blanko|talo)\b/i;
const GIVE_SCATTER_RE = /\b(?:mag\s*-?\s*bigay|magbigay|magbibigay|nagbibigay|bigay|bigyan|give|pa\s*-?\s*bigay)\b[^.?!]{0,40}\b(?:(?:unli|anli|unlimited)\s+)?(?:s+c+a+t+t?e+r+s?|scater|skater|jackpots?|jp|max\s*-?\s*wins?|big\s+wins?)\b/i;
export const GAME_NOT_CONTROLLED_REPLY: Record<string, string> = {
  en: "Thank you, and we wish you good luck! 😊 Please know that game results are determined by the game's own system — we (CS) cannot control, set or guarantee any outcome or winnings. Please play responsibly and for fun.",
  tl: 'Salamat po, at good luck po! 😊 Nais lang po naming ipaalam na ang resulta ng mga laro ay nakadepende sa sistema ng laro mismo — hindi po namin (CS) kayang kontrolin, i-set o garantiyahan ang anumang resulta o panalo. Maglaro po tayo nang responsable at para sa kasiyahan.',
};

/** Another person's GCash / Maya for the member's money — "I have no gcash
 *  account, may I borrow to other people", "sa papa ko lang po ung gcash na
 *  papasukan ko ng pera" (TKT-0980 / #141864: read as a loan, then the deposit
 *  steps). No owner policy on it → a teammate answers. */
export function usesOthersEwallet(text: string | null | undefined): boolean {
  const t = (text || '').replace(/[’‘]/g, "'");
  const wal = String.raw`(?:g\s*-?\s*cash|gcash|paymaya|maya|e-?\s*wallet|ewallet)`;
  const who = String.raw`(?:other\s+(?:people|person|persons)|another\s+person|someone(?:\s+else)?|ibang\s+tao|iba|papa|mama|tatay|nanay|itay|inay|kapatid|ate|kuya|tito|tita|lola|lolo|asawa|misis|mister|husband|wife|father|mother|dad|daddy|mom|mommy|brother|sister|friend|kaibigan|pinsan|cousin|anak|bf|gf|jowa|partner|relative|kamag-?anak)`;
  // Borrowing / using someone's e-wallet.
  if (new RegExp(String.raw`\b(?:borrow|barrow|burrow|hiram|hihiram|humiram|manghiram|makihiram|use|using|gamitin|gagamitin|gumamit|pahiram)\b[^.?!]{0,40}\b${wal}\b[^.?!]{0,40}\b(?:of|ng|ni|sa|from)\s+(?:my\s+|aking\s+|ibang\s+)?${who}\b`, 'i').test(t)) return true;
  if (new RegExp(String.raw`\b(?:borrow|barrow|burrow|hiram|hihiram|humiram|manghiram|makihiram|pahiram)\b[^.?!]{0,30}\b(?:to|from|sa|ng|ni)\s+(?:my\s+|ibang\s+)?${who}\b`, 'i').test(t) && new RegExp(String.raw`\b${wal}\b`, 'i').test(t)) return true;
  // "<wallet> of my papa" / "sa papa ko … ung gcash".
  if (new RegExp(String.raw`\b${wal}\s+(?:account\s+)?(?:ng|ni|of|sa)\s+(?:my\s+|aking\s+)?${who}\s*(?:ko|ko\s+lang)?\b`, 'i').test(t) && /\b(?:withdraw\w*|wd|cash\s*-?\s*out|papasukan|pasukan|ipasok|pumasok|padala|receive|tanggap|pera|money|panalo|lang)\b/i.test(t)) return true;
  return new RegExp(String.raw`\bsa\s+(?:my\s+)?${who}\s+(?:ko\s+)?(?:lang\s+)?(?:po\s+)?(?:kasi\s+|kase\s+)?(?:ung|yung|ang|yong)\s+${wal}\b`, 'i').test(t);
}
export const OTHERS_EWALLET_HANDOFF: Record<string, string> = {
  en: "I understand — you'd like to use another person's e-wallet (for example a family member's GCash) for your money. 🙏 I'm connecting you with a teammate who will check whether that's possible for your account — one moment please.",
  tl: 'Naiintindihan ko po — gusto po ninyong gamitin ang e-wallet ng ibang tao (halimbawa, GCash ng kapamilya) para sa inyong pera. 🙏 Iko-connect ko na po kayo sa isang teammate na magche-check kung puwede po ito sa inyong account. Sandali lang po.',
};

/** "Too many wrong Player IDs. Please wait 4:31 and try again." on an event /
 *  mini-game screen (TKT-0981 / #141899: Big Panalo sa Karera / Animal Race)
 *  → the wait time shown, or '' when the screen names none; null otherwise. */
export function wrongPlayerIdScreen(desc: string | null | undefined): string | null {
  const t = desc || '';
  if (!/\btoo\s+many\s+wrong\s+player\s*-?\s*i\.?d'?s?\b|\bwrong\s+player\s*-?\s*i\.?d\b|\binvalid\s+player\s*-?\s*i\.?d\b/i.test(t)) return null;
  return t.match(/\bwait\s+(\d{1,2}:\d{2})\b/i)?.[1] ?? '';
}
/** The member typing it: "Wrong player I'd daw po", "Mali po ba ako ng player I'd number?" */
export function typedWrongPlayerId(text: string | null | undefined): boolean {
  return /\b(?:wrong|mali|invalid|ayaw|hindi\s+(?:pumapasok|tinatanggap))\b[^.?!]{0,25}\bplayer\s*-?\s*i'?\.?d\b|\bplayer\s*-?\s*i'?\.?d\b[^.?!]{0,25}\b(?:wrong|mali|invalid|ayaw)\b/i.test(text || '');
}
export function wrongPlayerIdReply(lang: string, wait: string | null): string {
  const w = wait ? (lang === 'tl' ? ` Pakihintay po muna ang ${wait} na nakalagay sa screen bago muling subukan.` : ` Please wait the ${wait} shown on the screen before trying again.`)
    : (lang === 'tl' ? ' Kung may lumabas na timer, pakihintay po muna itong matapos bago muling subukan.' : ' If a timer is shown, please wait for it to finish before trying again.');
  return lang === 'tl'
    ? `Ang mensaheng ito po ay lumalabas kapag maraming beses nang mali ang na-enter na Player ID. 🙏 Para sa event, pakilagay po ang inyong Login ID — ang username na ginagamit ninyo sa pag-login sa inyong account — at hindi po ang system username (halimbawa, ang nagsisimula sa pangalan ng site at may mga numero/letra).${w}`
    : `This message appears when the Player ID was entered incorrectly several times. 🙏 For the event, please enter your Login ID — the username you use to log in to your account — not the system username (for example, the one that starts with the site name followed by letters and numbers).${w}`;
}

/** "Wait po check ko lang kung pumasok na sa gcash ko salamat po" — the member
 *  goes to look at their e-wallet (TKT-0982 / #142032: got the deposit
 *  receipt ask). The caller checks a withdrawal was being handled. */
export function memberChecksEwallet(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 160) return false;
  if (/\b(?:hindi|di|wala|not|still|pa\s+rin|parin)\b[^.?!]{0,15}\b(?:pumasok|dumating|natanggap|received|arrived)\b/i.test(t)) return false;
  return /\b(?:check|i-?\s*check|cheke|tingnan|titingnan|tignan|titignan|silipin|sisilipin|look)\s*(?:ko|q|kulang|kolang)?\s*(?:lang|muna|po|na)*\s*(?:po\s+)?(?:kung|kong|if)\b[^.?!]{0,40}\b(?:pumasok|pasok|dumating|natanggap|na-?\s*receive|received|arrived|in|nasa)\b/i.test(t)
    || /\b(?:check|tingnan|tignan|silipin)\s+(?:ko|q|kulang|kolang)\s+(?:lang\s+|muna\s+)?(?:po\s+)?(?:sa\s+)?(?:g\s*-?\s*cash|gcash|maya|paymaya|e-?\s*wallet)\b/i.test(t);
}
export const MEMBER_CHECKS_EWALLET_ACK: Record<string, string> = {
  en: "Sure, please take your time checking your e-wallet. 😊 If it hasn't come in yet, just let us know here and we'll help you right away.",
  tl: 'Sige po, i-check lang po ninyo ang inyong e-wallet. 😊 Kung hindi pa po ito pumapasok, sabihan lang po kami dito at tutulungan namin kayo agad.',
};

/** "Pano ma makuha ang 50" while our deposit receipt ask is open (TKT-0985 /
 *  #142484: got "which bonus?") → the amount of their deposit; the receipt. */
export function asksHowToGetAmount(text: string | null | undefined): string | null {
  const m = (text || '').match(/\b(?:pano|paano|panu|pa\s*no|how)\b[^.?!]{0,25}\b(?:makuha|makukuha|kunin|ibalik|maibalik|mabalik|bumalik|get|recover|claim)\b[^.?!\d]{0,20}?(?:[₱]|php|p)?\s*(\d{2,6})\b/i);
  return m ? m[1]! : null;
}
export function depositAmountReceiptAsk(lang: string, amount: string): string {
  return lang === 'tl'
    ? `Para po ma-credit ang inyong PHP ${amount}, kailangan po muna naming ma-check ang inyong bayad. 🙏 Pakisend po ang BUONG resibo mula sa inyong GCash o PayMaya app (GCash → Inbox → Notifications; PayMaya → Transactions) at iche-check ko po ito agad.`
    : `To get your PHP ${amount} credited, we first need to check your payment. 🙏 Please send the FULL receipt from your GCash or PayMaya app (GCash → Inbox → Notifications; PayMaya → Transactions) and I'll check it right away.`;
}

/** A receipt dated before the BO window (TKT-0984 / #142346). */
export function oldReceiptHandoffText(lang: string, date: string): string {
  return lang === 'tl'
    ? `Salamat po sa resibo. 🙏 Ang resibong ito po ay may petsang ${date}, kaya kailangan po itong i-check nang mas maigi ng aming team. Iko-connect ko na po kayo sa isang teammate na mag-iimbestiga nito — sandali lang po.`
    : `Thank you for the receipt. 🙏 This receipt is dated ${date}, so it needs a closer check by our team. I'm connecting you with a teammate who will investigate it — one moment please.`;
}

/** The OTP verification ask without its "Thank you for the attachment"
 *  opener, for a chat with no picture (TKT-0983). */
export function withoutAttachmentThanks(text: string): string {
  return text
    .replace(/^Thank you for the attachment you have provided\.\s*For further verification, may we kindly request/i, 'For verification, may we kindly request')
    .replace(/^Salamat po sa attachment na ibinigay ninyo\.\s*Para sa karagdagang verification, maaari po ba naming hingin/i, 'Para po sa verification, maaari po ba naming hingin');
}

// ReqAI TKT-1016 / #147436 (WINMAYA): casual chat ("see u tomorrow in office",
// "👌", "paki ready nalang ng mga permit nyo ahh") got agreeing replies for 7
// turns, including "Sige po, ihahanda ko na ang mga permit namin" — a task the
// AI cannot do.
/** A request that the AI / staff do a task outside customer support —
 *  prepare permits / documents / papers, bring something. Guard context:
 *  protects against the model agreeing to it. False trigger: "documents" for
 *  KYC ("what documents do I need?") is a question, not a "prepare/ready"
 *  request to us — not matched. */
export function asksOffRoleTask(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.split(/\s+/).length > 20) return false;
  const doIt = String.raw`(?:paki\s*-?\s*(?:ready|handa|ihanda|prepare|dala|dalhin|ayos|asikaso)|i-?ready|ihanda|ihahanda|ready(?:hin)?|prepare|bring|dalhin|asikasuhin)`;
  const thing = String.raw`(?:permits?|business\s+permits?|documents?|docs|papers?|papeles|dokumento|clearance|kontrata|contracts?)`;
  return new RegExp(String.raw`\b${doIt}\b[^.?!]{0,30}\b${thing}\b`, 'i').test(t);
}
export function offRoleTaskReply(lang: string, brand: string | null | undefined): string {
  const b = (brand || '').trim().toUpperCase() || 'our';
  return lang === 'tl'
    ? `Paumanhin po, bilang ${b} Customer Support assistant, hindi po ako makakapaghanda ng permit o makakagawa ng mga bagay na labas sa aming customer support. Maaari ko po bang malaman kung may concern kayo tungkol sa inyong account, deposit, withdrawal, promotions o games na matutulungan ko? 😊`
    : `I'm sorry, but as the ${b} Customer Support assistant I'm not able to prepare permits or do tasks outside our customer support. May I know if you have any concern about your account, deposits, withdrawals, promotions or games that I can help you with? 😊`;
}
/** Small-talk turns in a row (greeting / smalltalk / thanks / closing intents)
 *  with nothing asked → after two such replies, a redirect instead of more
 *  agreeing. `prevIntents` = earlier customer intents, newest first. Guard
 *  context: protects against an endless casual loop. False trigger: a member
 *  warming up before the concern — the redirect asks for it, so nothing is
 *  lost. Bypass: any message that is not small talk. */
export const SMALL_TALK_INTENTS = new Set(['greeting', 'smalltalk', 'thanks', 'closing']);
// 60-day replay: "Ok napo, Ganon parin", "Wala padaw po", "Grabe kayu" after a
// real issue were tagged greeting too — a status / complaint word, or any
// earlier real topic this session, keeps the normal path.
const SMALL_TALK_NOT_RE = /\b(?:wala|parin|pa\s*rin|paren|ganon|ganun|still|hindi|hinde|hnd|di|nd|grabe|bakit|bat|paano|pano|paanu|ano|concern|problema?|issue|help|tulong|pera|money|deposit\w*|withdraw\w*|wd|bonus|code|otp)\b/i;
export function smallTalkLoop(curIntent: string | null | undefined, curText: string | null | undefined, prevIntents: Array<string | null>): boolean {
  if (!curIntent || !SMALL_TALK_INTENTS.has(curIntent)) return false;
  const t = (curText || '').trim();
  if (!t || t.split(/\s+/).length > 12 || /\?/.test(t) || SMALL_TALK_NOT_RE.test(t)) return false;
  if (prevIntents.length < 2 || !prevIntents.slice(0, 2).every((i) => !!i && SMALL_TALK_INTENTS.has(i))) return false;
  return prevIntents.every((i) => !!i && (SMALL_TALK_INTENTS.has(i) || i === 'other'));
}
export const SMALL_TALK_REDIRECT: Record<string, string> = {
  en: "Thank you! 😊 I'm here to help with concerns about your account, deposits, withdrawals, promotions or games. May I know if there is anything related to our platform that I can help you with?",
  tl: 'Salamat po! 😊 Nandito po ako para tumulong sa mga concern tungkol sa inyong account, deposit, withdrawal, promotions o games. Maaari ko po bang malaman kung may maitutulong ako sa inyo tungkol sa aming platform?',
};
export const SMALL_TALK_CLOSE: Record<string, string> = {
  en: 'Thank you! 😊 Whenever you have a concern about your account or our platform, just send us a message and we will be happy to help.',
  tl: 'Salamat po! 😊 Kapag may concern po kayo tungkol sa inyong account o sa aming platform, mag-message lang po kayo at masaya kaming tumulong.',
};

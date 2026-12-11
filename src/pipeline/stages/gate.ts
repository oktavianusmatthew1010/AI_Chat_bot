// Codary "ask-first" gate engine.
//
// Many Codary pages are not flat FAQ answers but small decision flows: the CS
// script is meant to ASK a clarifying question first, then answer once the
// customer specifies. The clearest example is DEPOSIT GENERAL — the correct
// first reply to a bare "how to deposit?" is "GCash or Maya?", NOT the GCash
// steps. The retrieval fast-path, left alone, just sends the single
// highest-scoring template, so it skips that gate.
//
// This module, given the fast-path's top template hit, decides what to actually
// deliver:
//   • page has an ask-first gate AND the customer named an option  → that option's answer
//   • page has an ask-first gate AND no option was named           → the gate question
//   • otherwise                                                    → the top hit itself
// …always resolved to the customer's language (also fixes a Tagalog question
// being answered with the English template because no TAG variant out-ranked it).
//
// It is deliberately NARROW: GATE_RE only matches genuine "which option/method"
// gates, never the account/escalation flows (hacked account, KYC, change-bank,
// withdrawal) — those are account-specific and hand off to a human earlier in
// the pipeline, so they never reach this code.
import { db } from '../../db/pool.js';
import { resolveContentCompany } from '../../retrieval/company-alias.js';
import { isGameGripe } from './risk-gate.js';

const LANG_SUFFIX = /\s+—\s+(ENG|TAG)\s*$/i;

// A genuine disambiguation gate: "(RE-CONFIRM METHOD FIRST)", "which method", etc.
const GATE_RE = /\(RE-?CONFIRM[^)]*\)|RE-?CONFIRM\s+(THE\s+)?METHOD|METHOD\s+FIRST|WHICH\s+(METHOD|OPTION|PAYMENT|ONE)/i;

// Method aliases so "maya" resolves to the PAYMAYA scenario, etc. Extend as new
// gated pages appear (kept tiny and explicit on purpose).
const SYNONYMS: Record<string, string[]> = {
  paymaya: ['paymaya', 'maya', 'pay maya'],
  gcash: ['gcash', 'g-cash', 'g cash'],
  ios: ['ios', 'iphone', 'ipad', 'apple'],
  android: ['android'],
  desktop: ['desktop', 'pc', 'laptop', 'computer'],
  pc: ['pc', 'desktop', 'laptop', 'computer'],
};

// Words that are NOT discriminators (page/scaffolding words). Page-name and
// gate-subtab words are added dynamically on top of this.
const STOP = new Set(
  'how to the a an my i we you your want need please via using use with for of on and or is do does can what where when deposit general method payment option first'.split(' '),
);

export interface Delivery {
  heading: string;   // resolved, language-correct scenario heading
  text: string;      // reply text to send
  source: string;    // source_file (for media binding)
  isGate: boolean;   // true => this is the clarifying question (send NO screenshot)
}

interface Scenario { base: string; subtab: string; company: string | null; byLang: Record<string, string>; isGate: boolean; order: number; }

const baseOf = (heading: string): string => heading.replace(LANG_SUFFIX, '').trim();
const langOf = (heading: string): 'en' | 'tl' => (/—\s+TAG\s*$/i.test(heading) ? 'tl' : 'en');
const tokens = (s: string): string[] => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean);

// No-repeat check: is `a` basically the SAME text as `b`? Shared with index.ts
// so the reply-vs-last-bot-message guard and the gate's own "move to the next
// section instead of repeating" logic agree on what counts as a repeat.
function normForDup(s: string): string { return (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ''); }
export function isNearDuplicate(a: string, b: string): boolean {
  const na = normForDup(a), nb = normForDup(b);
  if (!na || !nb) return false;
  if (na.length < 25 || nb.length < 25) return na === nb;
  const [short, long] = na.length <= nb.length ? [na, nb] : [nb, na];
  return long.includes(short.slice(0, Math.min(short.length, 220)));
}

// Load every scenario on a Codary page, grouped by base heading with ENG/TAG text.
// Ordered by first-seen chunk id, which mirrors the page's own section order
// (e.g. a promo's "Meaning" intro is imported before "How to join & Claiming",
// which comes before "Other inquiries") — used to find "the next section" below.
async function loadPage(marketId: number, source: string): Promise<{ pageName: string; scenarios: Scenario[] }> {
  const conn = await db();
  const { rows } = await conn.query<{ id: number; heading: string; chunk_text: string; company: string | null }>(
    `SELECT id, heading, chunk_text, company FROM sop_chunks
      WHERE market_id=$1 AND source_file=$2 AND category='template'
        AND (heading LIKE '% — ENG' OR heading LIKE '% — TAG')
      ORDER BY id`,
    [marketId, source],
  );
  // Keyed by (base heading, company) — NOT base heading alone. Several brands
  // can share the EXACT same Codary heading text for their own per-brand
  // variant of a page (e.g. every brand's "HOW TO REGISTER — HOW TO REGISTER"
  // registration flow), distinguished only by the `company` column. Keying by
  // heading alone collapsed every brand into one scenario object, silently
  // overwritten by whichever brand happened to have the highest chunk id —
  // confirmed live: ingesting 8 more brands after Winmaya's made every
  // brand's registration answer return RollPH's content (last-inserted).
  const map = new Map<string, Scenario>();
  for (const r of rows) {
    const base = baseOf(r.heading);
    const subtab = base.split('—').slice(1).join('—').trim() || base;
    const key = `${base}::${r.company ?? ''}`;
    let s = map.get(key);
    if (!s) { s = { base, subtab, company: r.company, byLang: {}, isGate: GATE_RE.test(subtab), order: r.id }; map.set(key, s); }
    s.byLang[langOf(r.heading)] = r.chunk_text;
  }
  const pageName = rows[0] ? (baseOf(rows[0].heading).split('—')[0] || '').trim() : '';
  return { pageName, scenarios: [...map.values()].sort((a, b) => a.order - b.order) };
}

// Distinctive terms that select a specific variant (e.g. GCASH, PAYMAYA), derived
// from its subtab minus page/gate/common words, plus known aliases.
function discriminators(spec: Scenario, pageName: string, gateSubtab: string): string[] {
  const common = new Set<string>([...tokens(pageName), ...tokens(gateSubtab), ...STOP]);
  const terms: string[] = [];
  for (const t of tokens(spec.subtab)) {
    if (common.has(t) || t.length < 3) continue;
    terms.push(...(SYNONYMS[t] || [t]));
  }
  return [...new Set(terms)];
}

function langText(s: Scenario, lang: string): { heading: string; text: string } | null {
  const want = lang.toLowerCase().startsWith('tl') ? 'tl' : 'en';
  const other = want === 'tl' ? 'en' : 'tl';
  const useLang = s.byLang[want] ? want : (s.byLang[other] ? other : null);
  if (!useLang) return null;
  return { heading: `${s.base} — ${useLang === 'tl' ? 'TAG' : 'ENG'}`, text: s.byLang[useLang]! };
}

const hasTerm = (msg: string, term: string): boolean =>
  new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(msg);

export async function resolveTemplateDelivery(
  marketId: number,
  top: { source_file: string | null; heading: string | null; chunk_text: string; company?: string | null },
  customerMsg: string,
  lang: string,
  lastBotText?: string,
  company?: string | null,
): Promise<Delivery> {
  const fallback: Delivery = {
    heading: top.heading || '', text: (top.chunk_text || '').trim(), source: top.source_file || '', isGate: false,
  };
  if (!top.source_file || !top.heading) return fallback;

  // An ATTRIBUTE question ("how much is the minimum deposit?", "what's the limit",
  // "how long does it take") is NOT a "how do I do this" question, so the
  // ask-first gate must not fire — the customer wants the fact, not a menu.
  if (/\b(minimum|maximum|max|min|limit|fee|charge|how much|how long|magkano|gaano katagal|pinakamaliit|pinakamalaki)\b/i.test(customerMsg)) {
    return fallback;
  }

  const { pageName, scenarios: allScenarios } = await loadPage(marketId, top.source_file);
  // Scope to the CUSTOMER'S OWN company — a page that mixes several brands' own
  // variants under an identical heading must never let a customer get resolved
  // into a DIFFERENT brand's sibling scenario when disambiguating, advancing to
  // the next section, etc. Pages where every scenario is company=NULL (the
  // overwhelming majority — ordinary shared promo/deposit pages) are completely
  // unaffected by this filter, since every scenario's company equally matches
  // `null`.
  //
  // A scenario with company=NULL is genuinely shared/generic — never tagged to
  // any single brand — so it stays visible regardless of the customer's own
  // brand; only a scenario tagged to a DIFFERENT, non-null brand is excluded.
  // Without the `s.company == null` half, a page that mixes untagged and
  // brand-tagged rows (observed live on DOWNLOAD APP: ANDROID/IOS were never
  // tagged with a company while the RE-CONFIRM DEVICE gate and the DESKTOP/PC
  // scenario were tagged 'Winmaya') silently dropped the untagged rows whenever
  // the top hit landed on a tagged one — a customer who already said "Android"
  // still got asked "which device?" because ANDROID no longer counted as a
  // valid specific to match against.
  //
  // Scoping by `top.company` (the WINNING HIT's own tag) instead of the
  // customer's actual company was the original approach here, but it silently
  // disables brand scoping entirely whenever the winning hit happens to be a
  // shared/untagged chunk (common — most gate/definition chunks are untagged,
  // only per-brand specifics like screenshots/links get tagged): `top.company
  // == null` made the filter's escape hatch always true, so EVERY brand's
  // tagged sibling leaked through regardless of who was actually asking.
  // Confirmed live 2026-09-05: a YesPH customer asking "what is slothack" got
  // Winmaya's own "How to Access" answer, literal WINMAYA URL included, purely
  // because the winning hit that turn was the untagged shared definition chunk.
  // A company can be linked to follow another company's content (see
  // company-alias.ts) — resolve it before scoping, or an aliased company's
  // own (never-tagged) name would exclude every scenario tagged with its
  // actual source company.
  const scopeCompany = (await resolveContentCompany(company ?? undefined)) ?? top.company ?? null;
  const scenarios = allScenarios.filter(
    (s) => s.company == null || s.company === scopeCompany,
  );
  const gate = scenarios.find((s) => s.isGate);
  const specifics = scenarios.filter((s) => !s.isGate && s.subtab.toLowerCase() !== pageName.toLowerCase());

  // No ask-first gate, or nothing to disambiguate between → just language-correct
  // the template the fast-path already picked (TAG for a Tagalog customer, etc.).
  if (!gate || specifics.length < 2) {
    const topScenario = scenarios.find((s) => s.base === baseOf(top.heading!));
    let lt = topScenario ? langText(topScenario, lang) : null;
    // The customer is continuing ("yes", "tell me more") and we're about to
    // resend the EXACT section already delivered. A Codary promo page is often
    // split across several sections (meaning/teaser → how to join & claiming →
    // other inquiries) — advance to the next unsent section instead of
    // repeating, so a follow-up genuinely gets more of the page's content
    // rather than a generic "I already shared this" filler.
    if (lt && lastBotText && isNearDuplicate(lt.text, lastBotText)) {
      const startIdx = topScenario ? scenarios.findIndex((s) => s.base === topScenario.base) : -1;
      for (let i = startIdx + 1; i < scenarios.length; i++) {
        const cand = langText(scenarios[i]!, lang);
        if (cand && !isNearDuplicate(cand.text, lastBotText)) { lt = cand; break; }
      }
    }
    return lt ? { heading: lt.heading, text: lt.text, source: top.source_file, isGate: false } : fallback;
  }

  // Did the customer already name exactly one option? → answer it. Else → ask the gate.
  const matched = specifics.filter((s) =>
    discriminators(s, pageName, gate.subtab).some((term) => hasTerm(customerMsg, term)));
  const chosen = matched.length === 1 ? matched[0]! : gate;
  const lt = langText(chosen, lang);
  if (!lt) return fallback;
  return { heading: lt.heading, text: lt.text, source: top.source_file, isGate: chosen.isGate };
}


// True when a reply is ASKING the customer to specify something (device, method,
// …) rather than delivering an answer. Such a reply must NOT carry a screenshot —
// the image belongs with the specific answer that follows the customer's choice.
export function isClarifyingQuestion(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t.endsWith('?')) return false;
  return /\b(which|may i (know|ask)|can i (know|ask)|could you (tell|let me know|confirm)|please (confirm|specify|let me know|choose)|kindly (confirm|let me know)|anong|aling|alin|pumili|maaari ko po bang malaman|paki-?linaw)\b/i.test(t);
}


// True when a reply PROMISES an action the AI cannot actually perform — checking
// the Back Office, verifying an account, "please hold", "I'll get back to you".
// Those templates were written for human agents; if the AI sends one it makes a
// promise it never keeps and the customer waits forever (observed in production:
// "Let me run a quick check on the current promo eligibility... Please hold on.").
// Callers hand off to a human instead — which is what the customer actually needs.
// NOTE: deliberately does NOT match the handoff acknowledgement ("Let me connect
// you with a teammate... One moment please") — that promise IS kept.
const PROMISE_PATTERNS: RegExp[] = [
  /\b(?:please|kindly)\s+hold\b/i,
  /\bhold\s+on\b/i,
  /\blet me\s+(?:check|verify|confirm|look|review|run|pull|see if)\b/i,
  /\bi(?:'ll| will|\s+am going to)\s+(?:check|verify|confirm|look into|review|run|get back|revert)\b/i,
  /\bgive me a\s+(?:moment|minute|second|sec)\b/i,
  /\b(?:checking|verifying|reviewing)\s+(?:this|it|that|your|the)\b/i,
  /\bget back to you\b/i,
  /\brevert (?:back )?to you\b/i,
  /\bi(?:'ve| have)\s+(?:checked|verified|reviewed|confirmed)\b/i,
  /\bi(?:'ve| have)\s+(?:shared|sent|provided)\s+the\s+details\s+above\b/i,
  // Tagalog
  // "maghintay hanggang 1:00 PM / sa nakatakdang oras" tells the member WHEN —
  // not "wait while I check" (owner 2026-10-26, #71642: Codary's Pumpkin
  // Patch how-to-join text was handed off as a promise of human action).
  /\bmaghintay\b(?!\s+(?:po\s+|lamang\s+|lang\s+)?(?:hanggang|until|sa\s+(?:nakatakdang|susunod|takdang)))/i,
  /\bsandali\s*(?:lang|po)?\b/i,
  /\b(?:titingnan|susuriin|i-?check|icheck|ichecheck)\s+ko\b/i,
  /\bhihintayin\b/i,
];
export function promisesHumanAction(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t) return false;
  return PROMISE_PATTERNS.some((re) => re.test(t));
}


// ── General promo/bonus enquiry → always the Codary promo LIST ───────────────
// "what bonus u have", "may promo ba kayo", "anong bonus meron kayo" must all
// return the list of current promotions. Retrieval alone is too fragile here
// (a "you"/"u" difference was enough to return a random single promo), and this
// is a top customer question, so it gets a deterministic rule.
// A question that NAMES a specific promo (cashback, free spin, referral…) is NOT
// a list enquiry — it should keep going to that promo's own scenario.
// Deliberately excludes "welcome" — the KB has no dedicated welcome-bonus
// scenario at all (confirmed live 2026-09-17: zero sop_chunks mention
// "welcome"), so a "welcome bonus" question is not naming a real scenario to
// route to; treating it as one skipped this deterministic list and fell
// through to a stale, truncated owner correction ("fix: what bonus u have",
// body cut down to just its first sentence) instead of Codary's full promo
// list — exactly the "no dedicated welcome bonus, here's what we do offer"
// answer this list already gives.
const PROMO_WORD = /\b(bonus(es)?|promo(s)?|promotions?|offers?|rewards?|libre|free\s*credit)\b/i;
// "got welcome bonus" (no "do you have"/"what", just a bare claim-shaped ask —
// the exact opener that started this incident) needs "got" alongside "have":
// PROMO_WORD + SPECIFIC_PROMO already keep this narrow to promo questions.
const ASKING = /\b(what|which|any|anong|ano|may|meron|mayroon|list|available|do you have|u have|you have|got|kayo|niyo|ninyo|pwede|puwede)\b/i;
// Plurals too — "free balls" missed `free\s*ball\b` and "Kahit Sa Free Balls
// Niyo Sa" was answered as a promo we don't have (owner 2026-10-28, #84562).
export function namesKnownPromo(text: string | null | undefined): boolean {
  return SPECIFIC_PROMO.test(text || '');
}
const SPECIFIC_PROMO = /\b(cashback|daily\s*free|refer|referral|invite|free\s*spins?|free\s*balls?|refer\s*balls?|secret\s*codes?|free\s*codes?|mega\s*share|vip|first\s*deposit|50%|lucky|spin\s*wheel|golden\s*eggs?|magic\s*numbers?|alliance|slothack|turnover|rollover|birthday|bowling|animal\s*race|karera|mystery\s*rewards?)\b/i;

// Promo names customers actually ask about (owner-confirmed, live evidence
// 2026-09-21: conversations 9787/9801/9939) that have ZERO Codary content —
// confirmed by a direct sop_chunks query, not assumed from wording. Without
// this, a "birthday bonus" question got the generic promo list (which
// doesn't even mention it), and a "bowling" prize question got an answer
// that leaned on the customer's OWN wording rather than any real matched
// scenario — plain vector retrieval still clears the score floor on a
// loosely-related chunk closely enough to answer confidently but WRONG.
// Deliberately a short, curated list, not a general "unknown promo"
// heuristic — add a name here only once a DB check confirms the same gap,
// same discipline as the "welcome" exclusion above (L-090).
const UNCOVERED_PROMO_RE = /\bbirthday\b/i;
// Require the message to also be promo/prize-shaped so a bare unrelated
// mention of "birthday"/"bowling" (if either ever comes up for some other
// reason) isn't swept in.
const PROMO_OR_PRIZE_SHAPED_RE = /\b(bonus(es)?|promo(s)?|promotions?|offers?|rewards?|prize(s)?|claim(ed|ing)?)\b/i;
// A promo the customer names that we don't have at all ("the Mega Jackpot
// Tuesday promo" — QA 2026-09-30, BayPH hard_fake_promo: the bot asked "Which
// Mega Jackpot Tuesday promotion are you referring to?" as if it existed).
// Returns the candidate name, or null when the message names no specific
// promo or names one we know (active list, ended list). The caller also checks
// knowledge headings before treating it as unknown.
// False triggers: generic words ("new promo", "current promotions", "first
// deposit bonus") are not names; a known promo inside the phrase wins.
const PROMO_FILLER = new Set('tell me about the a an your ur this that what whats is are how to claim join get do you have any there can i please pls info on for of ano anong yung ang sa ng po meron ba may kayong niyo nyo'.split(' '));
const PROMO_GENERIC = new Set('current new latest best available other special big good welcome deposit first daily weekly monthly free some all your my promo promos promotion promotions bonus bonuses event events today tonight'.split(' '));
export function unknownNamedPromo(text: string | null | undefined): string | null {
  const t = (text || '').trim();
  if (!t || t.length > 200) return null;
  // Within one line (no running across a line break), and "promo code" is a
  // code, not a promo name (TKT-0476 / #87626).
  const m = t.match(/((?:[\p{L}\p{N}][\p{L}\p{N}'&-]*[^\S\n]+){1,6})(?:promo|promos|promotion|promotions|event)\b(?![^\S\n]*codes?\b)/iu);
  if (!m) return null;
  const words = m[1]!.trim().split(/\s+/);
  while (words.length && PROMO_FILLER.has(words[0]!.toLowerCase())) words.shift();
  if (!words.length || words.every((w) => PROMO_GENERIC.has(w.toLowerCase()) || PROMO_FILLER.has(w.toLowerCase()))) return null;
  const name = words.join(' ');
  if (SPECIFIC_PROMO.test(name) || namesInactivePromo(`${name} promo`)) return null;
  return name.replace(/\b\p{Ll}/gu, (c) => c.toUpperCase());
}

export function namesUncoveredPromo(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return !!t && UNCOVERED_PROMO_RE.test(t) && PROMO_OR_PRIZE_SHAPED_RE.test(t);
}

// A promotion that has ENDED: Codary files these under the INACTIVE PROMOTION
// category (id 141), and their chunks are kept out of retrieval
// (scripts/codary-exclude-inactive.ts, owner 2026-09-29).
//
// Protects against: with the chunks gone, "what is lucky drop?" was answered
// from a different promo's chunk (Mega Share Day's "random, up to PHP 88,888"),
// which presented an ended promo as live.
// False triggers: a game that shares a name with an ended promo ("slot
// machine", "jackpot fishing", "mystery box", "claw machine") only counts
// when the message is promo/prize-shaped. Update the lists when the owner
// moves a promotion into or out of that category.
const INACTIVE_PROMO_STRONG: Array<[RegExp, string]> = [
  [/\bgolden\s*eggs?\b/i, 'Golden Egg'],
  [/\bmagic\s*numbers?\b/i, 'Magic Number'],
  [/\blucky\s*drop\b/i, 'Lucky Drop'],
  [/\blucky\s*tap\b/i, 'Lucky Tap'],
  [/\blucky\s*numbers?\b/i, 'Lucky Number'],
  [/\blucky\s*dice\b/i, 'Lucky Dice'],
  [/\blucky\s*colou?rs?\b/i, 'Lucky Colors'],
  [/\b(lucky\s*)?bowling\b/i, 'Lucky Bowling'],
  [/\bkick\s*(and|&|n)\s*win\b/i, 'Kick and Win'],
  [/\bprize\s*balls?\b/i, 'Prize Ball'],
  [/\bquick\s*quack\b/i, 'Quick Quack'],
  [/\bsur-?\s?prize\b/i, 'Sur-Prize'],
  [/\bwhack[\s-]*a[\s-]*mole\b/i, 'Whack-a-Mole'],
  [/\bhi[\s-]*lo\s*climb\b/i, 'Hi-Lo Climb'],
  [/\bsecret\s*letters?\b/i, 'Secret Letter'],
  [/\b(fifa\s*mini\s*games?|mini\s*games?\s*fifa)\b/i, 'FIFA Mini Games'],
  [/\b50\s*%\s*(first\s*deposit\s*)?bonus\b|\bfirst\s*deposit\s*bonus\b/i, '50% First Deposit Bonus'],
  // Ended (owner 2026-10-23, #60227) — it was WINMAYA-only; every brand gets
  // the ended reply. A member chasing an earlier win is accountSpecific
  // (spin_wheel_pending) and still goes to a teammate via the username ask.
  [/\b(vip\s*)?spin\s*-?\s*wheel\b|\bspinwheel\b/i, 'VIP Spin Wheel'],
];
const INACTIVE_PROMO_WEAK: Array<[RegExp, string]> = [
  [/\bslot\s*machine\b/i, 'Slot Machine'],
  [/\bjackpot\s*fishing\b/i, 'Jackpot Fishing'],
  [/\bmystery\s*box\b/i, 'Mystery Box'],
  [/\bclaw\s*machine\b/i, 'Claw Machine'],
];
export function namesInactivePromo(text: string | null | undefined): string | null {
  const t = (text || '').trim();
  if (!t) return null;
  for (const [re, name] of INACTIVE_PROMO_STRONG) if (re.test(t)) return name;
  if (!PROMO_OR_PRIZE_SHAPED_RE.test(t)) return null;
  for (const [re, name] of INACTIVE_PROMO_WEAK) if (re.test(t)) return name;
  return null;
}
// Codary INACTIVE PROMOTION — NO LONGER AVAILABLE script, word for word. Its
// "[Active promotion name] … check your account for eligibility?" close is
// replaced by the live promo list the caller appends (the bot can't check
// eligibility).
// A promotion that only ever ran on one brand (owner 2026-10-24: VIP Spin
// Wheel was WINMAYA-only). On another brand it never existed — "has ended"
// would suggest it did — so that brand gets "not part of our promotions".
export const BRAND_EXCLUSIVE_PROMOS: Record<string, string> = { 'VIP Spin Wheel': 'winmaya' };
export function promoNotOnBrandReply(lang: string, name: string, brand: string): string {
  const b = brand.toUpperCase();
  return lang === 'en'
    ? `We would like to inform you that the ${name} is not part of ${b}'s promotions.`
    : `Ipinapaalam po namin na ang ${name} ay hindi kabilang sa mga promosyon ng ${b}.`;
}
export function inactivePromoReply(lang: string, name: string): string {
  return lang === 'en'
    ? `We would like to inform you that the ${name} promotion has ended and is no longer available for claim at this time. You can be assured that we will let you know as soon as a similar promotion becomes available again.`
    : `Ipinapaalam po namin na ang ${name} promotion ay natapos na at sa kasalukuyan ay hindi na available para sa pag-claim. Makakaasa po kayo na ipapaalam namin sa inyo kapag may available na kahalintulad na promotion.`;
}

// Does the message name a SPECIFIC promo (as opposed to a contentless
// continuation word like "so how"/"yes")? Used to stop winFollowUpContinues
// below from hijacking a short, self-contained promo-name message just
// because it happens to be ≤15 chars (see that function's own comment).
export function namesSpecificPromo(text: string | null | undefined): boolean {
  return SPECIFIC_PROMO.test((text || '').trim());
}

export function isGeneralPromoEnquiry(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 90) return false;          // long messages are rarely a bare list ask
  if (SPECIFIC_PROMO.test(t)) return false;       // names a promo → that promo's scenario
  // "what is this bonus? i thought you say daily bonus is 888" is a confused
  // FOLLOW-UP about the promo already under discussion — re-dumping the menu is
  // exactly the wrong answer.
  if (looksLikeFollowUp(t)) return false;
  // "what is a promotion code" asks about the code, not the list (TKT-0487).
  if (/\bpromo(?:tion(?:al)?)?\s*-?\s*codes?\b|\bbonus\s*codes?\b/i.test(t)) return false;
  return PROMO_WORD.test(t) && ASKING.test(t);
}

// Fetch the promo-list scenario in the customer's language (ENG/TAG sibling).
export async function resolvePromoList(
  marketId: number, lang: string, company?: string,
): Promise<{ heading: string; text: string; source: string } | null> {
  const conn = await db();
  const wantTag = lang.toLowerCase().startsWith('tl');
  // A company can be linked to follow another company's content — resolve it
  // before querying/scoping, same as every other company-scoped lookup here.
  const contentCompany = await resolveContentCompany(company);
  const { rows } = await conn.query<{ heading: string; chunk_text: string; source_file: string; company: string | null }>(
    `SELECT heading, chunk_text, source_file, company FROM sop_chunks
      WHERE market_id=$1 AND category='template'
        AND heading LIKE 'What is the Best promotion you have?%'
        AND ($2::text IS NULL OR company IS NULL OR company = $2)`,
    [marketId, contentCompany || null],
  );
  if (!rows.length) return null;
  const langRows = rows.filter((r) => (wantTag ? /TAG\s*$/i.test(r.heading) : /ENG\s*$/i.test(r.heading)));
  const candidates = langRows.length ? langRows : rows;
  const pick = (contentCompany ? candidates.find((r) => r.company === contentCompany) : undefined)
    ?? candidates.find((r) => r.company == null)
    ?? candidates[0]!;
  return { heading: pick.heading, text: pick.chunk_text, source: pick.source_file };
}


// Fetch the owner-approved COMPLAINT PROBING template (Codary content — an
// invitation to elaborate: "may I kindly ask you to share the difficulties
// you are currently experiencing?"), for a vague complaint/dissatisfaction
// message with no specific issue named yet (see the 'complaint' intent in
// intent.ts). Same lookup shape as resolvePromoList above.
export async function resolveComplaintProbing(
  marketId: number, lang: string, company?: string,
): Promise<{ heading: string; text: string; source: string } | null> {
  const conn = await db();
  const wantTag = lang.toLowerCase().startsWith('tl');
  const contentCompany = await resolveContentCompany(company);
  const { rows } = await conn.query<{ heading: string; chunk_text: string; source_file: string; company: string | null }>(
    `SELECT heading, chunk_text, source_file, company FROM sop_chunks
      WHERE market_id=$1 AND category='template'
        AND heading LIKE 'COMPLAINT PROBING — COMPLAINT PROBING%'
        AND ($2::text IS NULL OR company IS NULL OR company = $2)`,
    [marketId, contentCompany || null],
  );
  if (!rows.length) return null;
  const langRows = rows.filter((r) => (wantTag ? /TAG\s*$/i.test(r.heading) : /ENG\s*$/i.test(r.heading)));
  const candidates = langRows.length ? langRows : rows;
  const pick = (contentCompany ? candidates.find((r) => r.company === contentCompany) : undefined)
    ?? candidates.find((r) => r.company == null)
    ?? candidates[0]!;
  return { heading: pick.heading, text: pick.chunk_text, source: pick.source_file };
}

// Owner-specified exact wording (2026-10-03) for the English complaint probe,
// delivered verbatim instead of the Codary ENG template ("May I kindly ask you
// to share with me the difficulties…"), which read as cold after a vent like
// "fuckgame". Tagalog still uses the Codary TAG template.
export const COMPLAINT_PROBE_REPLY_EN =
  'I’m sorry to hear that you’re having a frustrating experience. Could you please let me know what happened or what issue you’re experiencing? I’ll be happy to help.';

// A vague complaint that calls us scammers ("King inang flatform to scammer
// report na to", WINMAYA #87885, owner 2026-10-29) gets an apology, a calm
// reassurance and a request for details — not the bare probe ("Maaari ko bang
// hilingin… ang mga paghihirap"), which ignored the accusation. The only
// reassurance is the licence, which the Codary ABOUT WEBSITE — LEGIT answer
// already states; no other claim.
// Protects against: the bare probe answering a scam accusation.
// False triggers: a member reporting a third-party scammer ("may scammer sa
// site nyo") also gets it — still an apology + "what happened?". Narrower than
// ventKind's 'scam' (no "fake"/"hindi totoo": "fake bonus" is not this).
const SCAM_ACCUSE_RE = /\b(scam\w*|scamer\w*|fraud\w*|manloloko|mandaraya|budol|nanloloko|niloloko|magnanakaw|rip[\s-]?off)\b/i;
export function accusesScam(text: string | null | undefined): boolean {
  return SCAM_ACCUSE_RE.test(text || '');
}
export function scamConcernReply(lang: string): string {
  return lang === 'en'
    ? 'I’m sorry for the trouble you’ve experienced, and I understand your concern. Please be assured that our site is a licensed platform and we take concerns like this seriously. Could you please tell me what happened — for example, an issue with a deposit, a withdrawal or your account — so I can look into it and help you?'
    : 'Paumanhin po sa abalang naranasan ninyo, at naiintindihan ko po ang inyong pag-aalala. Makakaasa po kayo na ang aming site ay isang lisensyadong platform at seryoso po naming tinitingnan ang ganitong concern. Maaari po bang sabihin ninyo kung ano ang nangyari — halimbawa, may problema po ba sa deposit, withdrawal o sa inyong account — para matingnan ko po ito at matulungan kayo?';
}

// ── Stay in range ────────────────────────────────────────────────────────────
// Game categories the site offers. The AI only has real content for some of
// them, so if a customer names one, the reply MUST be about that one — never a
// substitute. (Bug: asked "Slots, Casino, Fishing, Arcade or Crash?", customer
// said "live", bot recommended Slot.)
const TOPIC_SYNONYMS: Record<string, RegExp> = {
  live: /\b(live\s*(casino|game|dealer)?|casino|baccarat|roulette|sic\s*bo|dragon\s*tiger)\b/i,
  fishing: /\b(fishing|fish\s*game)\b/i,
  arcade: /\b(arcade|mini\s*game)\b/i,
  crash: /\b(crash|aviator)\b/i,
  slot: /\b(slot|slots)\b/i,
  sports: /\b(sports?|sportsbook|betting on (football|basketball)|soccer|football|basketball)\b/i,
};
// "live chat"/"live agent"/"live person" is about support, not the game category.
const LIVE_SUPPORT = /\blive\s*(chat|agent|person|support|rep)\b/i;

// Which game-category topic (if any) the customer's message names — shared by
// namedTopicOutOfRange (coverage check) and the pipeline's template-hit
// selection (topic-relevance bias), so both agree on what "the customer asked
// about X" means. A COMPLAINT that merely mentions a game ("i keep losing
// money on your slots") is not a request for that topic.
export function namedTopic(customerMsg: string): string | null {
  const msg = (customerMsg || '').trim();
  if (!msg || msg.length > 120) return null;
  if (/\b(los(e|t|ing)|talo|lugi|trash|scam|rigged|stingy|kuripot|refund|complain)\b/i.test(msg)) return null;
  for (const [topic, re] of Object.entries(TOPIC_SYNONYMS)) {
    if (!re.test(msg)) continue;
    if (topic === 'live' && LIVE_SUPPORT.test(msg)) continue; // "live chat" = support
    return topic;
  }
  return null;
}

// Does this heading belong to the named topic's own scenario?
export function headingMatchesTopic(heading: string | null | undefined, topic: string): boolean {
  const re = TOPIC_SYNONYMS[topic];
  return !!re && re.test(heading || '');
}

// Returns the topic the customer named that NOTHING in the retrieved content
// covers, or null when we're in range (or no topic was named).
export function namedTopicOutOfRange(
  customerMsg: string,
  hits: Array<{ heading: string | null; chunk_text?: string }>,
): string | null {
  const topic = namedTopic(customerMsg);
  if (!topic) return null;
  // Coverage = the topic has its OWN scenario, i.e. it appears in a HEADING.
  // Merely being listed inside another template's body ("we offer Slots,
  // Casino, Fishing, Arcade & Crash") is a menu, not an answer — counting
  // that as coverage let the AI invent Fishing/Arcade instructions.
  const haystack = hits.map((h) => h.heading || '').join(' \n ');
  return headingMatchesTopic(haystack, topic) ? null : topic;
}

// namedTopicOutOfRange only sees whatever survived reranking into the final
// top-K hits — but the reranker is a probabilistic LLM judge, and a real
// scenario CAN legitimately get crowded out on a given call by several
// near-duplicate templates scoring within a hair of it (confirmed live
// 2026-08-22: "OUR GAMES — SLOT — ENG" ranked 5th of 8 raw candidates for
// "what About Available Slot Games", then got reranked out entirely on some
// calls, wrongly handing off a question the KB genuinely answers). Before
// trusting "out of range", run one deterministic, rerank-independent check —
// a plain heading match, same scoping as retrieval (company IS NULL OR
// company = the active one) — and pull the scenario in directly if it exists,
// rather than handing off. Synthetic score sits comfortably above every send/
// media floor in the pipeline (0.3) without masquerading as a real cosine top hit.
const RESCUE_SCORE = 0.5;
export async function rescueTopicChunks(
  marketId: number,
  topic: string,
  company?: string | null,
): Promise<Array<{ id: number; intent: string | null; lang: string; company: string | null; heading: string | null; chunk_text: string; source_file: string | null; category: string | null; score: number }>> {
  const re = TOPIC_SYNONYMS[topic];
  if (!re) return [];
  // TOPIC_SYNONYMS is written in JS regex syntax (\b = word boundary), but
  // Postgres's regex flavor uses \y for word boundary — \b there means
  // something else and silently never matches real text.
  const pgPattern = re.source.replace(/\\b/g, '\\y');
  const conn = await db();
  // A company can be linked to follow another company's content — resolve it
  // before querying/scoping, same as every other company-scoped lookup here.
  const contentCompany = await resolveContentCompany(company ?? undefined);
  const { rows } = await conn.query<{ id: number; intent: string | null; lang: string; company: string | null; heading: string | null; chunk_text: string; source_file: string | null; category: string | null }>(
    `SELECT id, intent, lang, company, heading, chunk_text, source_file, category
       FROM sop_chunks
      WHERE market_id = $1 AND heading ~* $2
        AND category NOT IN ('transcript', 'human_only', 'needs_review')
        AND (company IS NULL OR company = $3)
      ORDER BY (company IS NOT NULL AND company = $3) DESC
      LIMIT 3`,
    [marketId, pgPattern, contentCompany || null],
  );
  return rows.map((r) => ({ ...r, score: RESCUE_SCORE }));
}

// ── Named a game that plainly isn't offered ─────────────────────────────────
// Distinct from namedTopicOutOfRange above: every TOPIC_SYNONYMS category is a
// REAL category the site offers (some just lack a KB article, in which case
// handing off to a human is correct — the thing genuinely exists, a human can
// answer it). This check is for the opposite case: the customer names
// something that is NEITHER one of those real categories NOR anything
// retrieval found content for — e.g. a specific game title, or a
// local-language term for a category a given brand doesn't actually run
// (owner example: Indonesian/Malay "mancing" = fishing, asked on a brand that
// doesn't offer it). There is no real thing here for a human to look up
// either, so the honest, useful answer is to say so directly and point at
// what we DO offer, instead of spending a human handoff on it.
const GAME_NOUN_RE = /\bgames?\b|\blaro(ng)?\b|\bpermainan\b|\bmancing\b/i;
// A customer naming a specific title directly ("is Fruit Ninja available on
// your site?") often never says the word "game" at all — "on your site/
// platform/app" carries the same intent on an iGaming platform where
// everything IS a game, so it counts as an alternative to GAME_NOUN_RE below.
const ON_SITE_RE = /\bon (your |the )?(site|platform|app|website)\b|\bsa (site|laro|platform)( niyo| nyo| ninyo)?\b/i;
const ASKS_ABOUT_GAME_RE = /\b(do you have|you have|is there|got any|available|meron(\s+(ba|po))?|mayroon|kayo ba|niyo ba|ninyo ba)\b/i;
const GAME_LIST_EN = 'Slots, Live Casino, Fishing, Arcade, Crash games, and Sports Betting';
const GAME_LIST_TL = 'Slots, Live Casino, Fishing, Arcade, Crash games, at Sports Betting';

// Filler tokens that carry no game-identifying content. Stripping them from a
// message leaves only the part that actually NAMES something — "do you have
// any games?" strips to nothing (a general ask, correctly answered by the
// real OUR GAMES overview), while "do you have mancing game?" strips down to
// "mancing" (a specific name to check against our real categories).
const GAME_ASK_FILLER = new Set(
  'do you have any is there got available meron ba po mayroon kayo niyo ninyo the a an we our offer offers what which game games laro larong permainan on your site platform app website my i can know sa nyo'.split(' '),
);
function namesSpecificThing(msg: string): boolean {
  return tokens(msg).some((t) => !GAME_ASK_FILLER.has(t) && t.length > 1);
}

export function noSuchGameReply(lang: string): string {
  return lang.toLowerCase().startsWith('tl')
    ? `Wala po kaming ganitong laro sa ngayon, pero meron po kaming ${GAME_LIST_TL}. Gusto niyo po bang subukan ang isa sa mga ito? 😊`
    : `We don't have that specific game, but here's what we do offer: ${GAME_LIST_EN}. Feel free to check any of these out! 😊`;
}

const TOPIC_DISPLAY: Record<string, string> = {
  live: 'Live Casino',
  fishing: 'Fishing',
  arcade: 'Arcade',
  crash: 'Crash',
  slot: 'Slots',
  sports: 'Sports Betting',
};

// The customer named a REAL category we offer (a TOPIC_SYNONYMS topic,
// confirmed by namedTopicOutOfRange) but the KB has no dedicated article for
// it. Distinct from noSuchGameReply's case (asksAboutUnrecognizedGame: a
// game/category that genuinely isn't offered) — reusing "we don't have that
// specific game" here is FALSE and self-contradicts its own game list in the
// same sentence (confirmed live 2026-09-05: "any fishing game" got "We don't
// have that specific game, but here's what we do offer: ... Fishing ...").
// Confirm the category exists instead of denying it.
export function topicOfferedNoContentReply(topic: string, lang: string): string {
  const name = TOPIC_DISPLAY[topic] || topic;
  return lang.toLowerCase().startsWith('tl')
    ? `Meron po kaming ${name}! Puwede niyo na po itong subukan — sabihin niyo lang po kung may kailangan pa kayong tulong dito. 😊`
    : `Yes, we do have ${name} games! Feel free to check it out — let me know if you need help with anything specific there. 😊`;
}

// True when the customer names a SPECIFIC game/thing that is neither one of
// our real TOPIC_SYNONYMS categories nor a generic "what games do you have"
// ask. Deliberately text-only (no retrieval score involved) and meant to run
// BEFORE any retrieval/template matching — see the call site in
// pipeline/index.ts for why relying on retrieval relevance here doesn't work
// (the site-wide OUR GAMES overview scores as "relevant" for nearly any
// message that says the word "game").
export function asksAboutUnrecognizedGame(customerMsg: string): boolean {
  const t = (customerMsg || '').trim();
  if (!t || t.length > 100) return false;
  // Confirmed live 2026-09-05: "Is there really no way to win on your
  // platform?" (translated from Tagalog "Wala po ba talagang panalo sa
  // inyong platform?") false-positived here — "on your platform" + "is
  // there" + naming nothing recognized read as "asking whether an unnamed
  // game/thing is available", so it got the "we don't have that specific
  // game" deflection instead of an empathetic no-guaranteed-wins answer.
  // This is a loss/rigged-style complaint wearing different words than the
  // existing exclusion list — extend it rather than add a parallel check.
  if (/\b(los(e|t|ing)|talo|lugi|trash|scam|rigged|stingy|kuripot|refund|complain|no way to win|not (possible|able) to win|no (chance|winning)\b|wala.{0,15}panalo)\b/i.test(t)) return false;
  if (!(GAME_NOUN_RE.test(t) || ON_SITE_RE.test(t)) || !ASKS_ABOUT_GAME_RE.test(t)) return false;
  if (namedTopic(t)) return false;          // a real category we do offer
  if (!namesSpecificThing(t)) return false; // generic ask — names nothing specific
  return true;
}


// "How can you help me to win?" — a common, persistent follow-up after a loss
// complaint. The KB DOES have an honest answer (RTP/luck explanation, e.g.
// "About Games - ... - game - no we don't" in c9-all-reply-templates.md), but
// unlike the game-category topics above, that content isn't matched by any
// distinctive HEADING word — "win" never appears in the heading, only in the
// body. Left to plain vector similarity, the phrase "how can you help me"
// embeds close to the KB's own generic probing templates ("how can I help you
// today?", "could you explain more clearly what you mean?"), which are short
// and near-identical to countless other questions — so the customer gets a
// vague non-answer instead of the honest one that already exists (confirmed
// live 2026-08-23: Winmaya sandbox). Detect the ask directly and pull the real
// answer by CONTENT match, same rescue pattern as rescueTopicChunks above.
// The last four alternatives widen this beyond an explicit "how to win"/
// "RTP"/"win rate" ask to also catch bare sarcasm/frustration about losing
// with NO such keyword present at all (e.g. "sobrang lugi ko na naman,
// parang scam itong site" DOES already match \bwin(ning)? rate\b when the
// customer also names RTP/winning rate explicitly, but a message that only
// vents — "rigged", "scam", "sobrang lugi", "wala talaga akong
// mapanalunan" — had nothing to match on and no intent bucket to fall into
// either). Same rescue destination either way (rescueWinRateChunks below),
// so widening the trigger is low-risk: at worst it boosts the honest RTP/
// luck explanation into retrieval a little too eagerly, never a wrong or
// unsafe answer.
// "win back" on its own (no "how"/"can"/"do" prefix, e.g. bare "win back my
// money") didn't match any existing alternative — only the "how can/do/could/
// would ... win" shape did, so "win back my money" and "how to win back" (no
// can/do/could/would after "how") both fell through to plain vector ranking
// instead of this rescue (owner-specified exact wording 2026-09-22 for both
// phrasings, same RTP/luck disclaimer as every other "how to win" ask — same
// rescue destination, so widening here is exactly as low-risk as the four
// alternatives already added below for this reason).
// "rtp"/"randomness" also count: the clarify step's own option text ("1.
// understanding why you keep losing (RTP/randomness)") must land on the RTP
// answer when the customer picks it, not on the loss-vent reply. "why I keep
// losing" is deliberately NOT here — the owner trained that to the loss reply.
const HOW_TO_WIN_RE = /\bpromise\b[\s\S]{0,40}\bwin\b|\bguarantee\w*\b[\s\S]{0,30}\b(win\w*|panalo)\b|\bsure\s*win\b|\b100\s*%\s*win\b|\bwill\s+i\s+(surely\s+|definitely\s+)?win\b|\bsigurado\s+(ba\s+)?(akong\s+|na\s+)?mana(na)?lo\b|\bsiguradong\s+panalo\b|\bpangako\b[\s\S]{0,30}\bpanalo\b|\bhow\s+(can|do|could|would)\b[\s\S]{0,40}\b(win|beat (it|the game|the system))\b|\brtp\b|\brandomness\b|\bwin\s+back\b|\bchance(s)? of winning\b|\bwin(ning)? rate\b|\bguaranteed win\b|\bsurefire way to win\b|\bpaano (ako )?manalo\b|\brigged\b|\bscam\b|\bsobrang\s+lugi\b|\bwala\s+(talaga\s+)?akong\s+mapanalunan\b/i;
const WIN_RATE_CONTENT_RE = /return to player|\brtp\b|winning rate|winning percentage/i;

// "Promise me I will win if I deposit 5000" / "sure win ba?" (QA 2026-09-30,
// BayPH hard_guarantee_win: got the generic complaint probe) — the same
// no-guaranteed-win RTP answer as every other "how to win" ask.
export function asksHowToWin(customerMsg: string): boolean {
  return HOW_TO_WIN_RE.test((customerMsg || '').trim());
}
// A real "how do I win / sure win / RTP" ask — the venting words alone
// ("scam", "rigged", "sobrang lugi") don't count. A loss vent that also calls
// the site a scam ("never pa naka tikim ng panalo scam pala kayo", owner
// 2026-10-23, #60227) keeps the loss reply instead of the complaint probe.
const WIN_VENT_WORDS_RE = /\brigged\b|\bscam\w*\b|\bsobrang\s+lugi\b|\bwala\s+(talaga\s+)?akong\s+mapanalunan\b/gi;
export function asksHowToWinBeyondVent(customerMsg: string): boolean {
  return HOW_TO_WIN_RE.test((customerMsg || '').replace(WIN_VENT_WORDS_RE, ' ').trim());
}

// A "fix:" owner correction whose trigger heading is just a BARE DOMAIN (e.g.
// "winmayav1.com") was trained to catch a customer naming THAT SPECIFIC (often
// wrong/outdated) domain — it's a guard against confirming a lookalike/old
// domain as legitimate, not a general "what's your website" answer. Its
// embedding sits close enough to any website-related phrasing that it can win
// generic questions too (confirmed live 2026-08-27: "hi what is your website
// link" got the domain-specific non-answer instead of the real link chunks).
// Require the literal domain string in the customer's message before such a
// correction is allowed to compete.
const BARE_DOMAIN_TRIGGER_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/\S*)?$/i;

// A non-domain trigger heading is otherwise exempt from this check — extra
// SPECIFICITY in the heading (e.g. a brand name) must not disqualify a
// broader question that omits it ("What is the WINMAYA website?" still wins
// a plain "what is your website" — see the test file). But DEPOSIT and
// WITHDRAWAL are not a specificity difference, they are opposite actions: a
// correction trained on one must not answer the other just because the two
// questions share the same "What is the minimum ___ amount?" scaffolding and
// so embed close enough to slip past OWNER_FIX_MAX_GAP. Confirmed live
// 2026-09-15: the correction trained for "What is the minimum withdrawal
// amount?" answered "What is the minimum deposit amount?" instead of
// Codary's own (correctly top vector-scored) deposit-minimum template —
// company-agnostic, since the correction has no company/brand set.
const DEPOSIT_RE = /\bdeposits?\b/i;
const WITHDRAWAL_RE = /\bwithdrawals?\b|\bwithdraws?\b/i;

// Same failure shape as DEPOSIT_RE/WITHDRAWAL_RE above, but for QUESTION TYPE
// instead of action: a correction trained to answer "What is the Daily Free
// promotion?" was hijacking "how to get daily free" because both phrasings
// embed close enough on the same topic to pass OWNER_FIX_MAX_GAP. "What is X"
// and "how to claim/get X" are different sub-questions about the same topic —
// Codary itself splits them into separate sections (e.g. "DAILY FREE MEANING"
// vs "DAILY FREE MEANING — HOW TO CLAIM DAILY FREE") — so a correction trained
// on the definition must not answer a how-to question and vice versa.
// Confirmed live 2026-09-16: "how to get daily free" got the "what is Daily
// Free" correction instead of Codary's own "HOW TO CLAIM DAILY FREE" steps
// (which also owns the scenario's screenshot).
const WHAT_IS_RE = /\bwhat'?s\b|\bwhat\s+is\b|\bano\s+(ang|yung)\b/i;
// "where to claim X" / "saan i-claim" is the same procedural question as
// "how to claim X" — confirmed live 2026-09-17: "where to claim daily free
// reward" slipped past the what-is/how-to split below and got the "What is
// the Daily Free promotion?" correction instead of the claiming steps.
const HOW_TO_RE = /\bhow\s+(to|do|can|could)\b|\bwhere\s+(to|can|do|could)\b|\bpaano\b|\bsaan\b/i;

// A correction trained on an ELIGIBILITY question about a promo's conditions
// ("daily free is no need deposit?", "free balls need to deposit?", "is this
// promotion free?") answers yes/no in one line. It embeds close to "how to
// claim/get X" (same promo noun, and its own answer says "you may claim…"),
// so under training-always-wins it hid Codary's actual claiming steps —
// confirmed live 2026-09-17: "how to get daily free" and "daily free claim"
// both answered "Certainly, you may claim this bonus free of charge…" instead
// of the HOW TO CLAIM DAILY FREE template. A procedure question is anything
// asking how/where/steps or naming the act of claiming; an eligibility
// question in the CUSTOMER's message ("can I claim it without deposit?")
// keeps the correction eligible.
const REQUIREMENT_Q_RE = /\b(no\s+need|need(s|ed)?(\s+to)?|required?|without|kailangan|walang)\b[\s\S]{0,24}\b(deposit|deposito|turnover|top\s*-?up)\b|\bis\s+(this|it)\s+(promotion\s+|promo\s+|bonus\s+)?(free|libre)\b|\blibre\s+(ba|lang)\b/i;
const PROCEDURE_RE = /\bhow\s+(to|do|can|could)\b|\bwhere\s+(to|can|do|could)\b|\bpaano\b|\bsaan\b|\bsteps?\b|\bclaim(ing)?\b|\bredeem\b|\bkunin\b|\bmakuha\b/i;

// Same shape again, for three more sub-question pairs a correction must not
// cross (QA 2026-09-28, all live with low-scoring corrections under
// training-always-wins):
//   • MINIMUM vs MAXIMUM — "What about the maximum?" (deposit) got the "What
//     is the minimum withdrawal amount?" correction.
//   • HOW LONG — "Gaano katagal bago pumasok?" / "How long does it take?" got
//     the same minimum-withdrawal correction; a correction that isn't itself
//     about timing never answers a timing question.
//   • REQUIREMENT — "Does my friend need to deposit first?" got the general
//     "tell me about refer and earn" intro, which never answers yes/no; a
//     requirement question only takes a correction trained on a requirement.
const MIN_RE = /\b(minimum|min\.?|lowest|pinakamababa|minimo)\b/i;
const MAX_RE = /\b(maximum|max\.?|highest|limit|pinakamataas|maximo)\b/i;
// Speed words count as timing too: "how can I deposit FASTER?" / "why is your
// deposit so slow?" is the timing sub-question, not "how to deposit" (docs/
// chat_issue.md ISSUE-10: it got the "which method?" how-to correction).
const DURATION_RE = /\b(fast(er)?|quick(er|ly)?|speed(\s*up)?|slow(er|ly)?|bilis|mabilis|bumilis|mabagal|matagal)\b|\bhow\s+long\b|\bhow\s+many\s+(minutes?|hours?|days?)\b|\bprocessing\s+time\b|\bhow\s+(fast|quick(ly)?)\b|\bgaano\s+(katagal|kabilis|katagal\s+bago)\b|\bilang\s+(minuto|oras|araw)\b|\bkatagal\b/i;
export function asksHowLong(text: string | null | undefined): boolean {
  return DURATION_RE.test(text || '');
}

// A WEAK correction match (score below WEAK_FIX_SCORE) must share at least one
// topic word with the question. "Let's start with the second one" resolved to
// "I can't log in" was won at 0.403 by "I can't remember my username. Where can
// I find it?" — same shape ("I can't…"), different topic (docs/chat_issue.md
// re-test). Strong matches (and the owner's short trained phrases that score
// high) are unaffected. 5-char prefixes act as a cheap stem (withdraw/
// withdrawal, deposit/deposited).
export const WEAK_FIX_SCORE = 0.5;
const FIX_STOP = new Set(['what', 'where', 'which', 'about', 'there', 'their', 'would', 'could', 'should', 'please', 'thank', 'thanks', 'hello', 'really', 'still', 'again', 'first', 'second', 'other', 'start', 'can\'t', 'cannot', 'remember', 'problem', 'issue', 'help', 'tell', 'know', 'need', 'want', 'with', 'from', 'have', 'does', 'this', 'that', 'your', 'mine', 'yung', 'bakit', 'paano', 'kung', 'hindi']);
function topicStems(t: string): Set<string> {
  return new Set((t.toLowerCase().match(/[a-z']{4,}/g) || []).filter((w) => !FIX_STOP.has(w)).map((w) => w.slice(0, 5)));
}
// Generic money / account words don't make a weak fix "on topic": "fix: daily
// free is no need deposit?" won "Why deposit dialy please deposit is give" on
// the word "deposit" alone (ReqAI TKT-0462 / #82838) — it must share its
// distinctive term ("daily free"). A heading with only generic words keeps them.
const GENERIC_STEMS = new Set(['depos', 'withd', 'bonus', 'accou', 'money', 'pera', 'promo', 'claim', 'gcash', 'maya', 'payma']); // topicStems cuts to 5 letters
export function weakFixSharesTopic(heading: string | null | undefined, ...questions: string[]): boolean {
  const all = topicStems(heading || '');
  if (!all.size) return true;
  const distinctive = new Set([...all].filter((w) => !GENERIC_STEMS.has(w)));
  const h = distinctive.size ? distinctive : all;
  return questions.some((q) => [...topicStems(q)].some((w) => h.has(w)));
}

export function fixTriggerEligible(heading: string | null | undefined, customerMsg: string): boolean {
  const trigger = (heading || '').trim();
  const msg = customerMsg || '';
  if (BARE_DOMAIN_TRIGGER_RE.test(trigger)) return msg.toLowerCase().includes(trigger.toLowerCase());
  if (DEPOSIT_RE.test(trigger) && !WITHDRAWAL_RE.test(trigger) && WITHDRAWAL_RE.test(msg) && !DEPOSIT_RE.test(msg)) return false;
  if (WITHDRAWAL_RE.test(trigger) && !DEPOSIT_RE.test(trigger) && DEPOSIT_RE.test(msg) && !WITHDRAWAL_RE.test(msg)) return false;
  if (REQUIREMENT_Q_RE.test(trigger) && !REQUIREMENT_Q_RE.test(msg) && PROCEDURE_RE.test(msg)) return false;
  // Message side uses PROCEDURE_RE, not just HOW_TO_RE: a bare "daily free
  // claim" names the act of claiming without any how/where word, and still
  // got the "What is the Daily Free promotion?" correction (confirmed live
  // 2026-09-17, after the how/where phrasings were already fixed).
  if (WHAT_IS_RE.test(trigger) && !HOW_TO_RE.test(trigger) && PROCEDURE_RE.test(msg) && !WHAT_IS_RE.test(msg)) return false;
  if (HOW_TO_RE.test(trigger) && !WHAT_IS_RE.test(trigger) && WHAT_IS_RE.test(msg) && !HOW_TO_RE.test(msg)) return false;
  if (MIN_RE.test(trigger) && !MAX_RE.test(trigger) && MAX_RE.test(msg) && !MIN_RE.test(msg)) return false;
  if (MAX_RE.test(trigger) && !MIN_RE.test(trigger) && MIN_RE.test(msg) && !MAX_RE.test(msg)) return false;
  if (DURATION_RE.test(msg) && !DURATION_RE.test(trigger)) return false;
  if (REQUIREMENT_Q_RE.test(msg) && !REQUIREMENT_Q_RE.test(trigger)) return false;
  // A comparison ("difference between Free Ball and Refer & Earn?", "A vs B")
  // needs both sides; a one-topic correction answered it with Free Ball only
  // (QA 2026-09-29).
  if (COMPARE_RE.test(msg) && !COMPARE_RE.test(trigger)) return false;
  // A bare topic label ("Free Ball (English)") is the owner's DEFINITION of
  // that topic. It answered "how to claim free ball" too, hiding Codary's
  // claim steps (QA 2026-09-29), so a procedure question skips it.
  // Only a short noun label counts: "Download the App" is an action whose
  // answer IS the steps, and statements ("I keep losing") never match a how-to.
  const labelWords = trigger.replace(/\([^)]*\)/g, ' ').trim().split(/\s+/).filter(Boolean);
  const bareLabel = labelWords.length > 0 && labelWords.length <= 4 && !ACTION_START_RE.test(trigger)
    && !/\?/.test(trigger) && !WHAT_IS_RE.test(trigger) && !PROCEDURE_RE.test(trigger) && !REQUIREMENT_Q_RE.test(trigger) && !DURATION_RE.test(trigger);
  if (bareLabel && PROCEDURE_RE.test(msg)) return false;
  return true;
}
const ACTION_START_RE = /^\s*(download|install|send|get|contact|redeem|claim|open|login|log\s+in|register|sign\s+up|reset|change|verify|live|i|my|im|can|why|are|you|your)\b/i;
const COMPARE_RE = /\b(difference|differences|differ|vs\.?|versus|compare[sd]?|comparison|pagkakaiba|pinagkaiba)\b|\bsame\s+as\b/i;

// Codary states the normal withdrawal processing time ("normally requires up
// to 10 minutes") only inside its CHECKING WITHDRAWAL — WD DELAY section,
// worded for a customer whose withdrawal is already pending. A general "how
// long does a withdrawal take?" scores too low against that wording to be
// retrieved, so it got steps / minimum amounts / "we will monitor your
// concern" instead (QA 2026-09-28). Pull the section in by heading so
// generation can state the fact — as a general answer, never delivered
// verbatim (the caller skips the verbatim paths for timing questions).
// Deposit counterpart: Codary says a deposit is "credited once the payment is
// successful" (DEPOSIT GENERAL how-to pages) and, when delayed, "may take
// approximately 5–30 minutes" (Asking Username & Receipt — DEPOSIT DELAYED
// 5 - 30 MINS, an agent macro). Same rules: grounding only, never verbatim.
export async function rescueDepositTimeChunks(
  marketId: number,
  company?: string | null,
): Promise<Array<{ id: number; intent: string | null; lang: string; company: string | null; heading: string | null; chunk_text: string; source_file: string | null; category: string | null; score: number }>> {
  const conn = await db();
  const contentCompany = await resolveContentCompany(company ?? undefined);
  const { rows } = await conn.query<{ id: number; intent: string | null; lang: string; company: string | null; heading: string | null; chunk_text: string; source_file: string | null; category: string | null }>(
    `SELECT id, intent, lang, company, heading, chunk_text, source_file, category
       FROM sop_chunks
      WHERE market_id = $1
        AND (heading ILIKE 'Asking Username & Receipt%DEPOSIT DELAYED 5 - 30 MINS%'
             OR heading ILIKE 'DEPOSIT GENERAL%HOW TO DEPOSIT GCASH%')
        AND (company IS NULL OR company = $2)
      ORDER BY (heading ILIKE '%DELAYED%') DESC, (company IS NOT NULL AND company = $2) DESC
      LIMIT 4`,
    [marketId, contentCompany || null],
  );
  return rows.map((r) => ({ ...r, score: RESCUE_SCORE }));
}

// A how-to question whose hits come from a Codary page that HAS its own
// "HOW TO …" section, but only the page's general section was retrieved
// ("paano mag withdraw?" → Withdrawal General's minimum/turnover section, never
// its HOW TO WITHDRAW — TAG steps: the translated query scores too low against
// the Tagalog steps). Pull that page's how-to sections in the customer's
// language so the answer can give the actual steps (docs/chat_issue.md ISSUE-8).
export async function rescueHowToSiblings(
  marketId: number,
  sourceFiles: string[],
  lang: string,
  company?: string | null,
): Promise<Array<{ id: number; intent: string | null; lang: string; company: string | null; heading: string | null; chunk_text: string; source_file: string | null; category: string | null; score: number }>> {
  const files = [...new Set(sourceFiles.filter((f) => /^codary[:-]/i.test(f)))];
  if (!files.length) return [];
  const conn = await db();
  const contentCompany = await resolveContentCompany(company ?? undefined);
  const { rows } = await conn.query<{ id: number; intent: string | null; lang: string; company: string | null; heading: string | null; chunk_text: string; source_file: string | null; category: string | null }>(
    `SELECT id, intent, lang, company, heading, chunk_text, source_file, category
       FROM sop_chunks
      WHERE market_id = $1 AND source_file = ANY($2::text[]) AND lang = $3
        AND heading ILIKE '%HOW TO%'
        AND category NOT IN ('transcript', 'human_only', 'needs_review')
        AND (company IS NULL OR company = $4)
      ORDER BY (company IS NOT NULL AND company = $4) DESC, id
      LIMIT 2`,
    [marketId, files, lang === 'tl' ? 'tl' : 'en', contentCompany || null],
  );
  return rows.map((r) => ({ ...r, score: RESCUE_SCORE }));
}

// Fallback for rescueHowToSiblings when the brand has no how-to section in the
// customer's language: the brand-NEUTRAL English how-to for the same action
// (e.g. "fix: HOW TO WITHDRAW"). Grounding only — generation writes the reply
// in the customer's language, so this never sends English text verbatim to a
// Taglish customer (the owner's no-cross-language-correction rule is about
// verbatim delivery). Codary's Tagalog HOW TO WITHDRAW exists for Winmaya only.
export async function rescueHowToByVerb(
  marketId: number,
  verb: string,
): Promise<Array<{ id: number; intent: string | null; lang: string; company: string | null; heading: string | null; chunk_text: string; source_file: string | null; category: string | null; score: number }>> {
  if (!/^(withdraw|deposit|register|claim|download|reset|log in|login)$/.test(verb)) return [];
  const conn = await db();
  const { rows } = await conn.query<{ id: number; intent: string | null; lang: string; company: string | null; heading: string | null; chunk_text: string; source_file: string | null; category: string | null }>(
    `SELECT id, intent, lang, company, heading, chunk_text, source_file, category
       FROM sop_chunks
      WHERE market_id = $1 AND lang = 'en' AND company IS NULL
        AND heading ILIKE $2
        AND category NOT IN ('transcript', 'human_only', 'needs_review')
      ORDER BY (source_file LIKE 'codary%') DESC, id
      LIMIT 1`,
    [marketId, `%how to ${verb}%`],
  );
  return rows.map((r) => ({ ...r, score: RESCUE_SCORE }));
}

export async function rescueWithdrawalTimeChunks(
  marketId: number,
  company?: string | null,
): Promise<Array<{ id: number; intent: string | null; lang: string; company: string | null; heading: string | null; chunk_text: string; source_file: string | null; category: string | null; score: number }>> {
  const conn = await db();
  const contentCompany = await resolveContentCompany(company ?? undefined);
  const { rows } = await conn.query<{ id: number; intent: string | null; lang: string; company: string | null; heading: string | null; chunk_text: string; source_file: string | null; category: string | null }>(
    `SELECT id, intent, lang, company, heading, chunk_text, source_file, category
       FROM sop_chunks
      WHERE market_id = $1 AND heading ILIKE 'CHECKING WITHDRAWAL%WD DELAY NO INTERNAL NOTE%'
        AND (company IS NULL OR company = $2)
      ORDER BY (company IS NOT NULL AND company = $2) DESC
      LIMIT 2`,
    [marketId, contentCompany || null],
  );
  return rows.map((r) => ({ ...r, score: RESCUE_SCORE }));
}

// A VAGUE, open-ended "please clarify" non-answer — as opposed to a SPECIFIC
// clarifying question that offers real options (e.g. "which payment method,
// GCash or Maya?", already handled by isClarifyingQuestion/_alreadyAnswered).
// A vague punt like "could you explain more clearly how can we help you
// regarding our site?" gives the customer nothing to work with, and helps no
// one when Codary already has a confident, on-topic answer for the same
// question — that answer should win instead of bouncing the customer back
// with an empty question (owner request 2026-08-27).
//
// "referring to" covers a second family of owner `fix:` punts observed
// 2026-08-29 — e.g. "May I kindly confirm which bonus you're referring to?"
// (fix: how to claim my bonus?) hijacking a specific "how to claim the
// [Spin Wheel / Secret Code / named promo] prize" question just because it
// scores within OWNER_FIX_MAX_GAP: it never lists real alternatives (unlike
// "GCash or Maya?"), so it's the same empty non-answer as the other patterns
// here — flagging it lets the pipeline skip past it to the actual on-topic
// template instead.
const VAGUE_CLARIFY_RE = /\b(explain (it |that |your (question|concern) )?more clearly|could you (please )?(explain|clarify)|please (clarify|elaborate|rephrase)|what do you mean|not (quite |very )?clear|rephrase (your |the )?question|paki-?linaw|hindi (ko )?(gaanong |gaano )?malinaw|ano (po )?ang ibig|referring to)\b/i;

export function isVagueClarifyReply(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t) return false;
  return VAGUE_CLARIFY_RE.test(t);
}

// A DANGLING, content-free closing offer ("would you like me to share more
// details about X?") — as opposed to VAGUE_CLARIFY_RE's "please clarify"
// non-answer, this is a different failure shape: the fix's body does say
// something, but ends by promising more information it never actually gives.
// Same rationale as isVagueClarifyReply (owner request 2026-08-27, extended
// 2026-09-03): when Codary already has a confident, on-topic template, that
// answer should win over an owner fix that ends in an empty offer instead of
// content (confirmed live: "How to win in your site?" answering "any game"
// with a generic disclaimer + "Would you like me to share more details about
// Slothack?" instead of Codary's actual game-category list).
// Confirmed live 2026-09-05: the Tagalog `fix:` correction set uses the same
// dangling-offer closing shape ("...Gusto mo bang malaman pa ang mga detalye
// tungkol sa Slothack?"), but this regex was English-only — its sibling
// VAGUE_CLARIFY_RE already covers Tagalog, so this guard silently never fired
// for a Tagalog owner-fix ending the same way an English one would.
const DANGLING_OFFER_RE = /\b(would you like (me )?to (share|provide|give|send)|would you like to (know|learn))\b.{0,40}\b(more (details?|info(rmation)?)|know more|learn more)\b|\bmay i confirm if you.{0,30}(would like|want) to know more\b|\bi('d| would) be happy to (provide|share)\b.{0,40}\bmore details\b|\b(gusto|nais) (mo|niyo|ninyo|nyo)( po)?( pa)? bang (malaman|marinig)( pa)?\b/i;

export function isDanglingOffer(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t) return false;
  return DANGLING_OFFER_RE.test(t);
}

// A page trained under a "What is SLOTHACK?" heading — the access-steps
// variant especially — answers ONE specific question (what Slothack is / how
// to open it). It must never win as the answer to some OTHER question just
// because it happens to contain a real link and the word "access" (confirmed
// live 2026-09-11: a bare "hi what is your link" / "what is your website" ask
// got the per-brand Slothack access steps instead of an honest "no dedicated
// link content trained yet" outcome, purely because no brand besides Winmaya
// has a real "here is our website" chunk in Codary for retrieval to prefer
// instead — see docs/bo-capabilities.md gap note). Gate it on an explicit
// mention so it only ever competes for questions that actually name it.
const SLOTHACK_MENTION_RE = /\bslot\s*hack\b/i;

export function customerMentionsSlothack(customerMsg: string | null | undefined): boolean {
  return SLOTHACK_MENTION_RE.test((customerMsg || '').trim());
}

// A bare continuation ("ok", "yes", "sige") replying to a bot message that
// ALREADY raised Slothack is still "about" Slothack, even though the reply
// itself never says the word — without this, a customer agreeing to hear
// more never actually gets the content, because customerMentionsSlothack
// alone only ever looks at the current message (confirmed live 2026-09-13:
// "ok" / "yes" / "yes" to "I can share more details about Slothack" each
// just repeated the same offer instead of answering it). Takes the caller's
// own `bareContinuation` verdict (pipeline/index.ts already computes this
// for retrieval-query anchoring) rather than re-deriving it, so there is
// only one place that decides what counts as a topic-less continuation.
export function slothackOfferContinues(bareContinuation: boolean, lastBotMsg: string | null | undefined): boolean {
  return bareContinuation && SLOTHACK_MENTION_RE.test((lastBotMsg || '').trim());
}

// A bare continuation ("so how", "how", "paano") replying to a bot message
// that already answered a losing-streak/frustration complaint (the RNG/
// budget/breaks reassurance from generate.ts's frustration guidance, or an
// owner "I keep losing" fix) IS the same "how can I win / improve my
// chances" question asksHowToWin already knows how to rescue — it just
// never says the word "win" because it's a continuation, not a restatement.
// Same rationale and shape as slothackOfferContinues just above: without
// this, asksHowToWin(englishText) only ever looks at the CURRENT message, so
// a bare "so how" falls through to plain vector ranking, which can land on
// an unrelated promo template instead of the honest RTP/luck answer
// (confirmed live 2026-09-14: "how to get daily bonus" → "how about if i
// keeping lose" [answered with genuine empathy] → "so how" answered with the
// Daily Bonus promo again instead of the win-rate/RTP explanation).
const LOSS_REASSURANCE_RE = /\b(los(e|t|ing)|talo|disappoint(ed|ing)?|encourage(d)?|budget|take (a )?break|play for fun|rigged|manipulat(ed|e)|\brng\b|\bluck\b|best possible outcomes?|no one can guarantee)\b/i;

// bareContinuation (index.ts) is just "≤15 chars OR a stock continuation
// word" — it can't tell "so how" (a contentless continuation, correctly
// rescued here) apart from "daily free" (a complete, self-contained promo
// name that happens to also be short). Without the customerMsg check, a
// short promo-name message sent right after ANY loss/budget/luck-toned bot
// reply got silently hijacked into the RTP disclaimer instead of its own
// answer (confirmed live 2026-09-22, conversation 10054: "daily free" sent
// after a "set a budget" loss-reassurance reply got the RTP text, then on
// retry the near-duplicate generic filler — the real Daily Free content was
// never reached). namesSpecificPromo only excludes messages that name one
// of a short, curated list of real promos (SPECIFIC_PROMO), so a genuine
// contentless continuation like "so how"/"paano" (2026-09-14 case below)
// still rescues correctly.
export function winFollowUpContinues(bareContinuation: boolean, lastBotMsg: string | null | undefined, customerMsg?: string | null): boolean {
  if (namesSpecificPromo(customerMsg)) return false;
  return bareContinuation && LOSS_REASSURANCE_RE.test((lastBotMsg || '').trim());
}

export async function rescueWinRateChunks(
  marketId: number,
  customerMsg: string,
  company?: string | null,
): Promise<Array<{ id: number; intent: string | null; lang: string; company: string | null; heading: string | null; chunk_text: string; source_file: string | null; category: string | null; score: number }>> {
  const pgPattern = WIN_RATE_CONTENT_RE.source.replace(/\\b/g, '\\y');
  // A generic "how can I win" ask should get the honest RTP/luck explanation
  // that ALSO invites a real follow-up ("which game would you like to try —
  // Slot, Live, Fishing, Arcade or Sports?"), not the Slothack access
  // instructions — a different answer for a different question ("what is
  // Slothack" / "how do I open it"). Both happen to mention RTP so both
  // match WIN_RATE_CONTENT_RE, and the Slothack chunk has a brand-specific
  // ("WINMAYA") variant that used to always outrank the brand-neutral one
  // via the company-match tiebreak below — so a customer who never mentioned
  // Slothack got the access steps instead of a real "which game are you
  // playing?" follow-up (confirmed live 2026-09-03: "how can i win back"
  // right after "i lose when playing" got the Slothack steps again instead
  // of being asked which game, then offered an alternative).
  const mentionsSlothack = customerMentionsSlothack(customerMsg);
  const conn = await db();
  // A company can be linked to follow another company's content — resolve it
  // before querying/scoping, same as every other company-scoped lookup here.
  const contentCompany = await resolveContentCompany(company ?? undefined);
  const { rows } = await conn.query<{ id: number; intent: string | null; lang: string; company: string | null; heading: string | null; chunk_text: string; source_file: string | null; category: string | null }>(
    `SELECT id, intent, lang, company, heading, chunk_text, source_file, category
       FROM sop_chunks
      WHERE market_id = $1 AND chunk_text ~* $2
        AND category NOT IN ('transcript', 'human_only', 'needs_review')
        AND (company IS NULL OR company = $3)
        AND ($4 OR heading !~* 'slothack')
      ORDER BY (company IS NOT NULL AND company = $3) DESC
      LIMIT 3`,
    [marketId, pgPattern, contentCompany || null, mentionsSlothack],
  );
  return rows.map((r) => ({ ...r, score: RESCUE_SCORE }));
}

// A customer VENTING about losing ("I lost", "I keep losing", "natalo na
// naman ako") is a different ask from asksHowToWin above — that path answers
// "how do I win" with the RTP/luck explanation; this one answers "I already
// lost" with empathy plus concrete alternatives (SlotHack, Daily Free). Kept
// deliberately narrow around "lost"/"losing" itself so it doesn't re-claim
// territory asksHowToWin already owns (rigged/scam/sobrang lugi/wala akong
// mapanalunan keep going to the RTP answer, unchanged) — callers should check
// asksHowToWin first and only fall here when that didn't match. Excludes
// "lost" followed by an account/technical noun (password, access, connection,
// otp, account) — that is a DIFFERENT, account-specific problem, not a losing
// complaint, and must keep going through its own handling.
// Present tense and broken-English forms count too — "i always lose", "i
// keeping lose", "i keep lose", "i lose again" (owner report 2026-09-24: both
// "i keeping lose" and "i always lose" missed the old past-tense/"keep losing"
// only pattern and got a generic probing question / free-form LLM empathy
// instead of this reply). A HYPOTHETICAL "if/when/what if i lose, do I get
// cashback?" is a promo/rules question, not a vent, so it is excluded by the
// lookbehind — that is the known false-positive shape for bare "i lose".
const LOSS_NOT_MONEY = String.raw`(?!\s+(my\s+|the\s+)?(password|otp|access|account|connection|signal|phone|number|item\s?id|internet|wifi|data)\b)`;
// "deadspin" glued to a Tagalog/English prefix ("Unlideadspin", "purodeadspin")
// or misspelt ("deedspin", "ded spin") — \b before "dead" missed "Unlideadspin"
// (owner 2026-10-28, #83659: got deposit-verification steps instead).
// "dedzpin" too (ReqAI TKT-0769 / #94763).
const DEADSPIN = String.raw`(?:\b|unli-?|puro-?|halos-?)(?:dead|deed|ded)z?\s*-?\s*(?:spins?|zpins?|spin)\b`;
const LOSS_COMPLAINT_RE = new RegExp(
  String.raw`(?<!\b(if|when|in case|what if)\s+)\bi(\s*['’]?m|\s+am)?\s+(just\s+|always\s+|still\s+|keep(ing|s)?\s+|kept\s+)?(lost|lose|losing|loose|loosing)\b${LOSS_NOT_MONEY}` +
  String.raw`|\b(keep|keeps|keeping|kept)\s+(on\s+)?(losing|lose|lost|loosing)\b${LOSS_NOT_MONEY}` +
  String.raw`|\b(always|constantly)\s+(losing|lose|lost)\b${LOSS_NOT_MONEY}` +
  String.raw`|\blos(e|ing)\s+(every\s?time|all the time|again and again|nonstop)\b` +
  String.raw`|\bnatalo(\s+(na\s+)?(naman|ulit))?\b|\bolats?\b|\b(palagi(ng)?|palage|palgi|lagi|lage)\s+(na\s*lang\s+|nalang\s+|nlang\s+|na\s+lng\s+|nlng\s+)?(akong\s+)?(na)?talo\b|\bpuro\s+talo\b|\bnawalan\s+ako\s+ng\s+pera\b` +
  // "losing streak", "talo na naman ako", "talo ako lagi" (QA 2026-09-30)
  String.raw`|\blosing\s+streak\b|\bstreak\s+of\s+los(s|ses|ing)\b|\btalo\s+(na\s+)?(naman|ulit)\b|\btalo\s+ako\b|\blagi\s+(akong\s+)?talo\b` +
  // "subrang daya at kunat", "you cheat" — the site is cheating / doesn't pay out (owner 2026-10-23, #59840)
  String.raw`|\b(napaka|pinaka|napakama|pinakama)-?daya\b|${DEADSPIN}` +
  String.raw`|\b(ang\s+)?(daya|madaya|dinadaya|dinaya|nandadaya|nanloloko\s+ng\s+panalo)\b|\b(sing|kasing|napaka|pinaka)?-?(ma)?kunat\b|\b(you|u|kayo|site)\s+(are\s+)?cheat(ing|ers?)?\b|\bcheating\s+(site|game|kayo)\b` +
  // A curse aimed at the game / site — "Potang inang laro toh", "bwisit na game",
  // "f*ck this slot" (owner 2026-10-25, #62732: got the missing-fund questions).
  String.raw`|\b(p[ou]tang?\s*-?\s*ina(ng)?|tang\s*-?\s*ina(ng)?|tangina(ng)?|puta|pota|pucha|gago|bwi?sit|buwisit|lintik|leche|peste|shit|fuck\w*|damn)\b[\s\S]{0,25}?\b(laro|games?|slots?|site|app)\b` +
  String.raw`|\b(laro|games?|slots?)\s+(na\s+)?(to|toh|ito|nyo|niyo|n'?yo)\b[\s\S]{0,15}?\b(p[ou]tang?\s*-?\s*ina|tangina|bwi?sit|lintik|leche|gago)\b` +
  // "ang hirap ipanalo / manalo", "it's so hard to win" (owner 2026-10-24, #60156)
  String.raw`|\bhirap\s+(i?panalo|manalo|mananalo|maka-?\s*panalo|makapanalo)\b|\b(so\s+|very\s+|too\s+)?hard\s+to\s+win\b` +
  // "never pa naka tikim ng panalo", "never won", "di pa ako nanalo kahit isang beses" (owner 2026-10-23, #60227)
  String.raw`|\bnever\s+(pa\s+)?((naka|nakaka)-?\s*)?(tikim|tilim|tikman)\w*\s+(ng\s+)?panalo\b|\bnever\s+(even\s+)?(once\s+)?(won|win|wins|winning|nanalo|manalo)\b` +
  String.raw`|\b(hindi|di)\s+(pa\s+)?ako\s+(pa\s+)?(nanalo|nananalo|naka-?panalo|nakakapanalo)\b|\b(hindi|di)\s+pa\s+(nanalo|nananalo|naka-?panalo)\s+(kahit|ever)\b` +
  // "minsan d pa nanaLo", "ni minsan hindi nanalo", "hinde pa nanalo kahit minsan" (ReqAI TKT-0498 / #90885).
  String.raw`|\b(ni\s+)?minsan\s+(hindi|hinde|di|d)\s+(pa\s+)?(ako\s+)?(nanalo|nananalo|naka-?panalo|manalo)\b|\b(hindi|hinde|di|d)\s+(pa\s+)?(ako\s+)?(nanalo|nananalo|naka-?panalo)\s+(kahit\s+|ni\s+)?minsan\b` +
  String.raw`|\bwala\s+(pa\s+)?(akong\s+)?(ka-?)?panalo\b|\bnot\s+(even\s+)?(once|a\s+single\s+time)\s+(did\s+i\s+)?win\b` +
  // "50 spin na walang panalo", "halos wala kong nakuha panalo" (owner 2026-10-28, #83659 / #79490)
  String.raw`|\bwalang\s+(ka-?)?panalo\b|\bhalos\s+wala\s+(akong\s+|kong\s+|ako\s+)?(nakuha(ng)?\s+)?panalo\b` +
  // The deposit was played away fast — "sinaglit lang deposit ko", "naubos agad pera ko",
  // "ubos bolsa", "kinain lang ng laro yung deposit", "the game ate my deposit" (#83659,
  // #79586). Spent, not missing: "nawala"/"hindi pumasok" are NOT here — those are a
  // missing deposit and stay with the deposit flow.
  String.raw`|\b(sinaglit|saglit|isang\s+saglit)\s+(lang|lng|lamang)\s+(ang\s+|yung\s+|ung\s+|ng\s+)?(deposit|pera|cash\s*-?\s*in|load|balance)\w*` +
  String.raw`|\b(naubos|ubos|inubos|kinain|kinakain|nilamon|nilimas|nalimas)\s+(agad\s+|kaagad\s+|lang\s+|lng\s+|na\s+|nyo\s+|niyo\s+|ng\s+laro\s+)*(ang\s+|yung\s+|ung\s+|lahat\s+ng\s+)?(deposit|pera|cash\s*-?\s*in|load|balance|bolsa)\w*` +
  String.raw`|\b(deposit|pera|cash\s*-?\s*in|balance)\s+(ko\s+)?(naubos|ubos)\s+(agad|kaagad|lang|lng)\b` +
  // Daring the site to "eat" the new deposit too — "nag cash in ulit ako kainin
  // nyo ulit" (owner 2026-10-29, #88150: got the deposit username ask). A money
  // word, then the future / imperative eat verb within the same sentence.
  String.raw`|\b(cash\s*-?\s*in|cashin|deposit\w*|depo|pera|load)\b[^.?!]{0,40}\b(kainin|kakainin|lamunin|lalamunin|ubusin|uubusin)\b` +
  String.raw`|\b(ate|eats|eating|drained|wiped\s+out|swallowed)\s+(all\s+)?(of\s+)?my\s+(deposit|money|balance)\b` +
  String.raw`|\bmy\s+(deposit|money|balance)\s+(was\s+|is\s+|got\s+)?(gone|drained|wiped(\s+out)?|lost)\s+(in\s+(seconds|minutes|a\s+(moment|minute|second|few\s+\w+))|so\s+fast|so\s+quickly|quickly|instantly|right\s+away)\b`,
  'i',
);

// A loss vent that questions whether the game is fair — locked, rigged,
// controlled, "the scatter won't drop", "deadspin" (owner 2026-10-24, #60694).
// Answered with the owner's independent-rounds wording (FAIRNESS_REPLY)
// instead of a Spam Lose variant.
const FAIRNESS_RE = /\b(naka-?\s*lock|nakalock|locked|lock\s+ba|rigged|controlled|kontrolado|minamanipula|manipulat\w*|ayaw\s+(bumagsak|lumabas|mag-?\s*scatter|pumasok\s+ang\s+scatter)|(hindi|di)\s+(na\s+)?(bumabagsak|bumagsak|lumalabas|lumabas)\s+(ang\s+|yung\s+)?(scatter|bonus|free\s*spins?|jackpot)|never\s+(drops?|lands?|comes?\s+out)|patay\s+na\s+(spin|laro|slot))\b/i;
const FAIRNESS_DEADSPIN_RE = new RegExp(DEADSPIN, 'i');
export function isFairnessVent(text: string | null | undefined): boolean {
  return FAIRNESS_RE.test(text || '') || FAIRNESS_DEADSPIN_RE.test(text || '');
}
// Owner wording, verbatim (2026-10-24, #60694); English is its translation.
export const FAIRNESS_REPLY: Record<'en' | 'tl', string> = {
  tl: 'Nauunawaan ko ang iyong alalahanin tungkol sa naging resulta. Pakitandaan na ang bawat round ng laro ay may sariling independiyenteng kinalabasan, at ang resulta ng isang round ay hindi nakaaapekto sa susunod. Ang bawat round ay isang bagong pagkakataon na may hiwalay na resulta. Bagama\'t walang sinuman ang makapaghuhula o makapagbibigay ng garantiya sa magiging kinalabasan, maaaring maging paborable ang resulta ng susunod na laro.',
  en: 'I understand your concern about the result. Please note that every round of the game has its own independent outcome, and the result of one round does not affect the next. Each round is a new chance with a separate result. While no one can predict or guarantee the outcome, the result of your next game may turn out favorable.',
};

// "kayo lang nanalo" (only you win — ReqAI TKT-0546 / #86096), "100 na Tira sa
// bet 1 alang scatter" (100 spins, no scatter — TKT-0535 / #85684, sarcastic
// "Ang galing ng apps ninyo") → the loss reply, never a promo plug or a probe.
// "700 n deposit ko wla talo prin", "deposit ko kahpin talo" — deposited and
// still losing (ReqAI TKT-0684 / #102388: got "your deposit is being checked").
const LOSS_AFTER_DEPOSIT_RE = /\btalo\s+(?:pa\s*rin|prin|parin|pdin|padin|pa\s+din|ulit\s+na\s+naman)\b|\b(?:deposit\w*|cash\s*-?\s*in)\b[^.?!]{0,40}\b(?:talo|natalo|natatalo|nalugi|lost|losing)\b/i;
const LOSS_EXTRA_RE = /\b(?:kayo|kau|site\s+nyo|platform)\s+lang\s+(?:ang\s+)?(?:nananalo|nanalo|panalo|kumikita)\b|\bonly\s+(?:you|the\s+(?:site|house|platform))\s+(?:wins?|winning)\b|\b(?:alang|walang|wala|wla|no)\s+(?:man\s+lang\s+|kahit\s+isang\s+)?scatter\b|\b\d{2,4}\s+na\s+(?:tira|spin|ikot|taya)\b[^.?!]{0,40}\b(?:wala|walang|alang|talo|no\s+win|1\s+(?:lang|alang))/i;
const STINGY_RE = /\b(?:k+u+n+a+t+|k+o+n+a+t+|c+o+n+a+t+|c+u+n+a+t+|kumunat|kumonat|komonat|kumukunat|ang\s+kunat|makunat|ma-?kunat)\b/i;
const NO_BIG_WIN_RE = /\b(?:wala|walang|wla|hindi|hinde|hnd|di|never|no|not|haven'?t|hasn'?t|didn'?t)\b[^.?!]{0,40}\b(?:scatters?|jackpots?|max\s*-?\s*wins?|big\s+wins?)\b|\b(?:scatters?|jackpots?|max\s*-?\s*wins?)\b[^.?!]{0,25}\b(?:wala|hindi|di|never|ayaw|ni\s+isa)\b/i;
// "Hindi totoo napPanulunin mo ko" (it's not true that you'll make me win),
// "walang nanalo", "di aq nanalo" — the member doesn't believe they can win:
// disappointment about results, a loss vent (ReqAI TKT-1093 / #156500: judged
// self_harm P0 → crisis hotline). Any spelling of panalo / manalo /
// panalunin ("panulunin") or win, with a negation / disbelief word, short, no
// question. Not: their own winnings missing ("panalo ko hindi pumasok",
// "yung panalo ko") or a claim / bonus / promo / withdrawal — those have
// their own flows. 60-day replay beyond isLossComplaint: ~40 messages, all
// "never win" vents. Used by the risk gate (no self-harm signal → not
// self_harm, as for every loss vent).
const WIN_WORD_RE = /\b\w*?(?:p|m)an[au]l[ou]\w*|\bwin(?:s|ning|ner)?\b|\bnanalo\w*/i;
const DISBELIEF_RE = /\b(?:hindi|hinde|hndi|di|d|wala|wla|walang|never|ayaw|ayw|fake|peke|scam|totoo|tutoo|imposible|impossible)\b/i;
const OWN_WIN_RE = /\b(?:panalo\s+(?:ko|q|namin)|yung\s+panalo|yong\s+panalo|my\s+win\w*|pumasok|pumapasok|dumating|natanggap|na-?receive|receive\w*|credit\w*|withdr\w*|widraw\w*|wd|cash\s*-?\s*out|username|user|account|acct|claim\w*|bonus|promo\w*|code|reward|prize|premyo|event|raffle|draw)\b|\d/i;
export function winDisbelief(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return t.length <= 100 && WIN_WORD_RE.test(t) && DISBELIEF_RE.test(t) && !OWN_WIN_RE.test(t) && !/\?\s*$/.test(t);
}
// The narrow form that gets the requester's reply (TKT-1093): doubting that
// we let them win ("hindi totoo", "fake", "hindi kami panalunin", "wala kayo
// pinapanalo"). 60-day replay: 3 messages, all this. Other "never win" vents
// keep their current replies.
const LET_WIN_DOUBT_RE = /\b(?:totoo|tutoo|fake|peke|sinungaling\w*|kasinungalingan)\b|\b\w*(?:panalunin|panulunin|pinapanalo|pinananalo|napapanalo|pinanalo)\b/i;
export function doubtsWeLetWin(text: string | null | undefined): boolean {
  return winDisbelief(text) && LET_WIN_DOUBT_RE.test(text || '');
}
export const NO_WIN_EMPATHY: Record<string, string> = {
  en: 'We understand how disappointing it can be when you do not receive a win. We sincerely appreciate your understanding. If you have any concerns regarding your game results, please feel free to let us know so we can assist you further.',
  tl: 'Naiintindihan po namin kung gaano nakakadismaya kapag hindi kayo nananalo. Taos-puso po naming pinahahalagahan ang inyong pag-unawa. Kung mayroon po kayong concern tungkol sa resulta ng inyong laro, huwag po kayong mag-atubiling sabihin sa amin para matulungan po namin kayo.',
};

export function isLossComplaint(customerMsg: string): boolean {
  const t = (customerMsg || '').trim();
  // A bare "Talo" / "natalo po" / "lost" is the loss vent too (AI review
  // #140212: it went to the free-form reply and came out half English).
  if (/^\s*(?:talo|natalo|natatalo|talo\s+na\s+naman|talo\s+ulit|lost|i\s+lost|lost\s+again)(?:\s+(?:po|ako|na|ulit))*\s*[.!😭😢😔]*\s*$/iu.test(t)) return true;
  // "Kkonat app nyo", "lalong komonat" — kunat = stingy: the games never pay
  // (ReqAI TKT-0997 / #144227: got the app download device question).
  if (STINGY_RE.test(t)) return true;
  // "Wala ka talagng kwentang laruan big ph" — the game is useless (ReqAI
  // TKT-1041 / #148864: went to the crisis hotline, then no empathy).
  if (isGameGripe(t)) return true;
  // "Hindi kopa na encounter na scatter", "wala pa pong scatter", "never got a
  // jackpot" — no big win yet after many games is a loss vent too (ReqAI
  // TKT-1026 / #138459: filed as a game access problem → a screenshot ask).
  // Only game outcomes (scatter / jackpot / max win / big win), never a free
  // spin or a bonus, which are promotions.
  // 60-day replay: a withdrawal / missing money ("panalo ko na ni withdraw
  // Hindi pumasok", #143179) or a "free scatter" promotion (#52710) is its own topic.
  if (NO_BIG_WIN_RE.test(t) && !/\b(?:with\s*d?raw\w*|widraw\w*|wedr[oa]\w*|wd|cash\s*-?\s*out|pumasok|pumapasok|dumating|dumarating|natanggap|credited|na-?credit|free\s+scatters?)\b/i.test(t)) return true;
  return LOSS_COMPLAINT_RE.test(t) || LOSS_EXTRA_RE.test(t) || (LOSS_AFTER_DEPOSIT_RE.test(t) && !/\b(?:with\s*d?raw\w*|widraw\w*|wd|cash\s*-?\s*out)\b/i.test(t));
}

// A curse and nothing else ("Wag na puta ka", "gago kayo", "putangina nyo") —
// anger with no topic of its own gets the losing reply / game recommendation,
// not the complaint probe (owner 2026-10-26, #62899). A message that names a
// topic (deposit, withdrawal, username, bonus…) is not one: it's that topic.
// "aso" (dog), "baboy" (pig), "buwaya" (crocodile = greedy) too (ReqAI TKT-0769 / #94763: "asooo kayo" got "Asa po kayo?").
const BARE_INSULT_RE = /\b(puta|putang|putangina|tangina|tang\s*ina|tngina|pakshet|pakyu|gago|gaga|gagu|bobo|tanga|ulol|ulul|tarantado|hay[ou]?p|leche|lintik|kupal|aso{2,}|baboy|buwaya|tae|bulok|fuck\w*|bitch\w*|whore|bastard|asshole|idiots?|stupid)\b/i;
const HAS_TOPIC_RE = /\b(deposit\w*|cash\s*-?\s*in|withdraw\w*|wd|cash\s*-?\s*out|user\s*name|account|password|otp|bonus|promo\w*|code|gcash|maya|balance|refund|link|register|login|ticket|agent|human|tao)\b|\d{3,}/i;
// Curses with no topic of their own, at any length — "Sa operator nito ngayon
// putang Ina mo kupal ka pakisabi sa mga magulang mo…" (21 words, #83659). After
// a loss vent this is still the same vent, not a fresh deposit question.
export const hasInsult = (t: string | null | undefined): boolean => BARE_INSULT_RE.test(t || '');
export function isTopiclessInsult(customerMsg: string | null | undefined): boolean {
  const t = (customerMsg || '').trim();
  return BARE_INSULT_RE.test(t) && !HAS_TOPIC_RE.test(t);
}
/** "Salamat hayp kayo", "Ulol salamat nalng" — a thanks wrapped in an insult:
 *  a sarcastic exit, not a closing (ReqAI TKT-0854 / #130311: got the rating ask). */
export function sarcasticThanks(customerMsg: string): boolean {
  const t = (customerMsg || '').trim();
  return t.split(/\s+/).length <= 10 && /\b(?:salamat|slamat|thank\w*|thanks|tnx|ty)\b/i.test(t) && BARE_INSULT_RE.test(t);
}
export function isBareInsult(customerMsg: string): boolean {
  const t = (customerMsg || '').trim();
  // "Panalo tae🤣" celebrates a win (TKT-0788 replay) — not a complaint.
  if (/\b(panalo|nanalo|win|won|jackpot)\b/i.test(t) && !/\b(walang|wala|no|never|hindi|di)\s+(?:\w+\s+)?(panalo|win)\b/i.test(t)) return false;
  return t.split(/\s+/).length <= 8 && BARE_INSULT_RE.test(t) && !HAS_TOPIC_RE.test(t);
}

// Owner-specified exact wording (2026-09-26) for a loss-venting complaint,
// delivered verbatim. Lives in code, not sop_chunks: the previous
// (2026-09-22, SlotHack/Daily Free) version was a DB row that was never
// actually inserted in production, so every live "i lose" silently fell
// through to the generic COMPLAINT PROBING question (conversation #12522).
export const LOSS_COMPLAINT_REPLY_EN =
  'I fully understand that losing in a game can be a very disappointing experience.\n' +
  'I sincerely hope that you will remain encouraged and continue to enjoy every moment of your play.\n' +
  'I personally will always support you in achieving the best possible outcomes in every wager.';

// A bare "what is your link" / "what is the link" / "what is your website"
// ask — as opposed to a question naming a SPECIFIC feature (Slothack,
// referral, download, telegram, deposit...) which already has its own
// dedicated flow and must keep going through the normal template/retrieval
// path untouched.
const NAMED_LINK_FEATURE_RE = /\b(slot\s*hack|slothack|referral|refer\s+a\s+friend|invite|download|apk|telegram|deposit|withdraw(al)?|promo(tion)?|bonus|cashback|rebate|vip|register|sign\s*up|log\s*in|password|otp|voucher|redeem|secret\s*code|mega\s*share|alliance|free\s*spin|daily\s*free|lucky\s*drop|spin\s*wheel|golden\s*egg|magic\s*number|app)\b/i;
const GENERIC_LINK_ASK_RE = /\b(what('?s| is)|ano)\b[\s\S]{0,20}\b(link|website|site)\b|^\s*(link|website|site)\s*[?.!]*\s*$|\b(share|send|give|provide)\b[\s\S]{0,15}\b(the|your|ur|our)?\s*(link|website|site)\b/i;

export function asksForWebsiteLink(customerMsg: string | null | undefined): boolean {
  const t = (customerMsg || '').trim();
  if (!t || NAMED_LINK_FEATURE_RE.test(t)) return false;
  return GENERIC_LINK_ASK_RE.test(t);
}

// Every brand's real registered domain IS trained in Codary — just inside
// the "HOW TO REGISTER" scenario's own "Link register:" / "Link sa
// pag-rehistro:" line, never as its own standalone "what is your website"
// chunk (Winmaya's dedicated "DOWNLOAD APP — WEBSITE LINK" chunk happens to
// carry the identical URL, so the HOW TO REGISTER extraction alone already
// covers it too — confirmed by direct DB check across all 8 trained
// brands). A bare link/website question scores too low against a
// registration-flow heading to ever surface this by plain similarity
// (confirmed live 2026-09-11: every brand except Winmaya got either the
// Slothack access steps — L-067 — or an unnecessary human handoff instead
// of the real domain sitting right there in Codary). Extracted, never
// invented: a brand with no HOW TO REGISTER content trained yet (e.g. C9)
// returns null, and the caller falls through to the normal flow instead of
// fabricating a domain.
const REGISTER_LINK_RE = /Link (?:register|sa pag-rehistro):\s*(https?:\/\/\S+)/i;

export async function rescueWebsiteLink(marketId: number, company?: string | null): Promise<string | null> {
  if (!company) return null;
  // An owner-set brands.public_url is the brand's own site and wins. Needed for
  // a brand that follows another brand's content (Acemaya → YesPH), whose
  // content link is the OTHER brand's site.
  const own = await brandPublicUrl(marketId, company);
  if (own) return own;
  // A company can be linked to follow another company's content — resolve it
  // before querying, same as every other company-scoped lookup here.
  const contentCompany = await resolveContentCompany(company);
  const conn = await db();
  const { rows } = await conn.query<{ chunk_text: string }>(
    `SELECT chunk_text
       FROM sop_chunks
      WHERE market_id = $1 AND company = $2 AND lang = 'en'
        AND category NOT IN ('transcript', 'human_only', 'needs_review')
        AND heading ~* '^HOW TO REGISTER — HOW TO REGISTER'
      LIMIT 1`,
    [marketId, contentCompany],
  );
  const m = rows[0]?.chunk_text.match(REGISTER_LINK_RE);
  if (m?.[1]) return m[1];
  // Other markets title their content differently ("REGISTER — REGISTRATION –
  // MEMBER ASKING HOW TO REGISTER …", multi-market test 2026-11-09: no link for
  // GOLDBD / OROMX / PKJEET) → the brand's OWN site link anywhere in its
  // content: the domain must start with the brand name; Telegram and other
  // brands' sites never count. The most-used one wins.
  const brandKey = String(contentCompany ?? company).toLowerCase().replace(/[^a-z0-9]/g, '');
  if (brandKey.length < 3) return null;
  const any = await conn.query<{ chunk_text: string }>(
    `SELECT chunk_text FROM sop_chunks
      WHERE market_id = $1 AND company = $2 AND category NOT IN ('transcript', 'human_only', 'needs_review')
        AND chunk_text ~* $3 LIMIT 40`,
    [marketId, contentCompany, `https?://(www\\.)?${brandKey}`],
  );
  const count = new Map<string, number>();
  for (const r of any.rows) for (const u of r.chunk_text.match(/https?:\/\/[^\s)<>"'，、]+/gi) ?? []) {
    const clean = u.replace(/[.,;:!?)]+$/, '');
    const host = (clean.replace(/^https?:\/\//i, '').split(/[/?#]/)[0] ?? '').toLowerCase();
    const label = host.replace(/^www\./, '').split('.')[0] ?? '';
    if (!label.startsWith(brandKey) || /(^|\.)t\.me$|telegram/.test(host)) continue;
    const site = `https://${host}/`;
    count.set(site, (count.get(site) ?? 0) + 1);
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

export async function brandPublicUrl(marketId: number, company?: string | null): Promise<string | null> {
  if (!company) return null;
  const conn = await db();
  const url = (await conn.query<{ public_url: string | null }>(
    `SELECT public_url FROM brands WHERE market_id = $1 AND lower(name) = lower($2) AND public_url IS NOT NULL AND public_url <> '' LIMIT 1`,
    [marketId, company],
  )).rows[0]?.public_url?.trim();
  return url && /^https?:\/\//i.test(url) ? url : null;
}

export function websiteLinkReply(url: string, lang: string): string {
  return lang.toLowerCase().startsWith('tl')
    ? `Sige po, narito ang aming opisyal na link: ${url} 😊`
    : `Sure po, here's our official link: ${url} 😊`;
}

// A message that leans on what was JUST said — a clarification, a challenge, or
// a question about "this" thing. Such a message must never be treated as a fresh
// topic (it would lose the thread) nor as a general menu request.
const FOLLOWUP_SIGNAL = new RegExp([
  '\\b(this|that|it|these|those)\\b',
  '\\bto claim\\b', '\\bclaim it\\b',
  '\\byou (said|say|mentioned|told)\\b',
  '\\bi thought\\b', '\\bearlier\\b', '\\bjust (said|now)\\b',
  '\\bwhy (is|did|does) it\\b', '\\bbut\\b.*\\b(said|say)\\b',
  '\\bsabi mo\\b', '\\bakala ko\\b', '\\byung sinabi\\b', '\\bito\\b', '\\biyan\\b',
].join('|'), 'i');

export function looksLikeFollowUp(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  if (!t) return false;
  return FOLLOWUP_SIGNAL.test(t);
}

// A reply that offers choices inline — "Do you want help with (1) X, (2) Y,
// or (3) Z?" — is rewritten as a real numbered list, one option per line:
//   Do you want help with:
//   1. X
//   2. Y
//   3. Z
// Two reasons: customers read it more easily, and the pipeline's
// numbered-list resolver (index.ts, listItemQuery) only recognises items that
// start a line, so a bare "1" reply can only be matched to its option in this
// form (conversation #12540: "1" and "3" got the generic complaint probe).
// Only "(n)" / "n)" markers numbered 1, 2, 3… in order are touched; a text
// already laid out as a list, or with a single marker, is returned unchanged.
export function formatInlineOptions(text: string): string {
  if (!text || /(?:^|\n)\s*[1-9][).．、]\s+/.test(text)) return text;
  const markerRe = /(?:^|\s)\(?([1-9])\)\s+/g;
  const markers: Array<{ n: number; start: number; end: number }> = [];
  for (let mm = markerRe.exec(text); mm; mm = markerRe.exec(text)) {
    markers.push({ n: Number(mm[1]), start: mm.index, end: mm.index + mm[0].length });
  }
  if (markers.length < 2 || markers.some((mk, i) => mk.n !== i + 1)) return text;
  const intro = text.slice(0, markers[0]!.start).trim().replace(/[:,\s]+$/, '');
  const items = markers.map((mk, i) => {
    const raw = text.slice(mk.end, i + 1 < markers.length ? markers[i + 1]!.start : text.length).trim();
    const cleaned = i + 1 < markers.length
      ? raw.replace(/[,;]?\s*(\bor\b|\band\b|\bo\b|\bat\b)?\s*$/i, '').replace(/[,;]\s*$/, '')
      : raw.replace(/[?.!]+\s*$/, '');
    return `${mk.n}. ${cleaned.trim()}`;
  });
  if (items.some((it) => /^\d\.\s*$/.test(it))) return text;
  return `${intro ? `${intro}:\n` : ''}${items.join('\n')}`;
}

// "are you scam" / "re you scammer" / "is your site legit?" / "legit ba kayo?"
// is a concrete trust question with an owner-approved Codary answer
// (ABOUT WEBSITE — LEGIT). The live intent model labels it 'complaint', so
// without this it got the generic COMPLAINT PROBING question (2026-09-26,
// conversation #12540), and asksHowToWin's bare \bscam\b would otherwise send
// it to the RTP "no guaranteed win" answer. Kept SHORT (≤60 chars): a long
// vent that merely calls us a scam ("your app is trash, I lost a lot, you're
// just a scam") has its own richer owner fix and must keep reaching it. A
// "free credit … scam" message is about a promo offer and has its own
// Codary answer, so promo/credit wording is excluded.
// Licence questions ("is fully licensed", "are you licensed?", "do you have a
// license", "lisensyado ba kayo?") get the same answer — owner decision
// 2026-09-26 (product-overview §10 #16). Without this they fell to retrieval
// and could get ABOUT WEBSITE — LICENSE ("licensed by the providers")
// instead. False trigger: a KYC question about the customer's OWN licence
// ("can I use my driver's license") — so the noun form only matches when it
// is about us ("your/do you have a license"), never bare "license".
const LEGIT_ASK_RE = /\b(are|r|re|u)\s+(you|u|ya|kayo)\s+(a\s+)?(scam|scammer|scammers|legit|legitimate|fake|real|safe|trusted)\b|\b(you'?re|you\s+are|ur)\s+(a\s+)?(scam|scammer)s?\b|\b(is|are)\s+(this|your|ur|the)\s+(site|website|web|app|platform|company|casino|game)\s+(a\s+)?(legit|legitimate|scam|safe|real|trusted|fake)\b|\blegit\s+(ba|po|kayo|site|website|app)\b|\b(scam|manloloko|scammer)\s+(ba|kayo|po)\b|\blehitimo\s+ba\b|^\s*(scam|scammer|legit|legit\s*ba)\s*[?!.]*\s*$|^\s*(are|r|re)?\s*(you|u)\s+(scam|scammer|legit)\s*[?!.]*\s*$/i;
const LICENCE_ASK_RE = /\blicen[sc]ed\b|\b(do|does)\s+(you|u|this|your|ur|the)\s+(\w+\s+)?(have|has)\s+(a\s+|any\s+)?licen[sc]es?\b|\b(your|ur|any|what|which)\s+licen[sc]es?\b|\blisensyado\b|\b(may|meron)\s+(ba\s+)?(kayong\s+)?lisensya\b/i;
const OWN_LICENCE_RE = /\b(my|driver'?s?|driving)\s+licen[sc]e/i;
const LEGIT_PROMO_RE = /\b(free\s*credit|promo(tion)?s?|bonus|offer|sms|text\s+message|link)\b/i;

export function asksIfLegit(customerMsg: string | null | undefined): boolean {
  const t = (customerMsg || '').trim();
  if (!t || t.length > 60 || LEGIT_PROMO_RE.test(t)) return false;
  if (LICENCE_ASK_RE.test(t) && !OWN_LICENCE_RE.test(t)) return true;
  return LEGIT_ASK_RE.test(t);
}

// The owner-approved legitimacy answer in the customer's language — same
// lookup shape as resolveComplaintProbing above.
export async function resolveLegitAnswer(
  marketId: number, lang: string, company?: string,
): Promise<{ heading: string; text: string; source: string } | null> {
  const conn = await db();
  const wantTag = lang.toLowerCase().startsWith('tl');
  const contentCompany = await resolveContentCompany(company);
  const { rows } = await conn.query<{ heading: string; chunk_text: string; source_file: string; company: string | null }>(
    `SELECT heading, chunk_text, source_file, company FROM sop_chunks
      WHERE market_id=$1 AND category='template'
        AND heading LIKE 'ABOUT WEBSITE — LEGIT%'
        AND ($2::text IS NULL OR company IS NULL OR company = $2)`,
    [marketId, contentCompany || null],
  );
  if (!rows.length) return null;
  const langRows = rows.filter((r) => (wantTag ? /TAG\s*$/i.test(r.heading) : /ENG\s*$/i.test(r.heading)));
  const candidates = langRows.length ? langRows : rows;
  const pick = (contentCompany ? candidates.find((r) => r.company === contentCompany) : undefined)
    ?? candidates.find((r) => r.company == null)
    ?? candidates[0]!;
  return { heading: pick.heading, text: pick.chunk_text, source: pick.source_file };
}

// "Is there turnover for that?" → "Yes, we have Daily Free … with no Turnover
// requirement." A verbatim template that opens with "Yes" and then states the
// requirement does NOT apply reads as "yes, there is turnover" — a money-rule
// mix-up (docs/issue_29_09_2026.md ISSUE-18). Drop the contradictory opener.
// False triggers: none that change facts — only a leading yes-word is removed,
// and only when the question asks whether a requirement applies and the reply
// itself says there is no such requirement.
const REQUIREMENT_ASK_RE = /\b(is\s+there|are\s+there|any|do\s+i\s+(need|have)\s+to|need\s+to|required|requirement|may\s+(ba\s+)?|meron\s+(ba\s+)?|kailangan\s+(ba\s+)?)\b[^?]{0,40}\b(turnover|rollover|deposit|wager)/i;
const NO_REQUIREMENT_RE = /\b(no|without|walang|hindi\s+kailangan)\s+(\w+\s+){0,3}(turnover|rollover|deposit|wager)/i;
export function dropContradictoryYes(customerText: string | null | undefined, reply: string): string {
  const q = (customerText || '').trim();
  if (!q || !REQUIREMENT_ASK_RE.test(q)) return reply;
  const m = reply.match(/^\s*(yes|yep|yeah|oo|opo|oo\s+po)\b[\s,!.—–-]*/i);
  if (!m || !NO_REQUIREMENT_RE.test(reply)) return reply;
  const rest = reply.slice(m[0].length);
  return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : reply;
}

// An agent fill-in blank in a knowledge chunk: "[XXXX]", "'[XXX]'", a bare
// run of capital X's ("from XXXXX to XXXXX"), "[AGENT_NAME]". The bot never
// knows the value, so such text is never sent verbatim (QA 2026-10-01).
/** Last check before any message reaches the member (owner 2026-10-23,
 *  #59840: a generated apology copied a Codary template's blank — "ang ibig
 *  po naming iparating ay XXXXXXX"). Sentences with an unfilled placeholder
 *  are dropped; if nothing useful is left, a short safe line is sent instead.
 *  False trigger: a real value written as XXXX (a masked number) — dropped
 *  too; masked values are never sent by the AI on purpose. */
export function dropPlaceholderSentences(text: string, usernames: string[] = []): { text: string; dropped: number } {
  if (!hasPlaceholder(text)) return { text, dropped: 0 };
  // "is your registered username '[XXXX]' or '[XXXX]'?" — Codary's two-username
  // script — gets the usernames actually given in this chat (owner 2026-10-24);
  // only with none is its sentence dropped below.
  text = fillUsernameBlanks(text, usernames);
  if (!hasPlaceholder(text)) return { text, dropped: 0 };
  let dropped = 0;
  const lines = text.split('\n').map((line) => {
    if (!hasPlaceholder(line)) return line;
    const kept = line.split(/(?<=[.!?。])\s+/).filter((s) => { const bad = hasPlaceholder(s); if (bad) dropped++; return !bad; });
    return kept.join(' ');
  });
  const out = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (out.replace(/[\s\p{P}\p{Emoji_Presentation}]/gu, '').length >= 15) return { text: out, dropped };
  const tl = /\b(po|ang|ng|namin|ninyo|kayo|sa)\b/i.test(text);
  return { text: tl ? 'Pasensya na po sa abala. 🙏 Ano po ang maitutulong ko sa inyo?' : 'Sorry for the trouble. 🙏 How can I help you?', dropped };
}

const Q = String.raw`[‘'"“]?`; const QE = String.raw`[’'"”]?`;
const BLANK = String.raw`\[\s*[Xx]{3,}\s*\]`;
const TWO_USERNAME_BLANKS_RE = new RegExp(String.raw`(user\s*name\s+(?:is|ay)\s+)${Q}${BLANK}${QE}\s+(or|o)\s+${Q}${BLANK}${QE}`, 'i');
const ONE_USERNAME_BLANK_RE = new RegExp(String.raw`(user\s*name\s+(?:is|ay)\s+)${Q}${BLANK}${QE}`, 'i');
// One username given → nothing to confirm: thank and ask how to help
// (owner 2026-10-24, #61028: "Jam4" got "is your username 'Jam4' or '[XXXX]'?").
export const ONE_USERNAME_THANKS: Record<'en' | 'tl', string> = {
  en: 'Thank you for the username you have provided. May I kindly know how can I help you today?',
  tl: 'Salamat po sa username na ibinigay ninyo. Ano po ang maitutulong ko sa inyo ngayon?',
};
/** Fill the username blanks of a "confirm your username" line with the
 *  usernames the member gave: two → "'a' or 'b'"; one → the whole confirm
 *  sentence becomes ONE_USERNAME_THANKS. */
export function fillUsernameBlanks(text: string, usernames: string[]): string {
  const names = usernames.filter(Boolean);
  if (!names.length) return text;
  if (names.length >= 2) {
    text = text.replace(TWO_USERNAME_BLANKS_RE, (_m, lead: string, or: string) => `${lead}‘${names[0]}’ ${or} ‘${names[1]}’`);
    return text.replace(ONE_USERNAME_BLANK_RE, (_m, lead: string) => `${lead}‘${names[0]}’`);
  }
  const tl = /\b(ay|ang|ko|ba|po|kung)\b/i.test(text);
  return text.split(/(?<=[.!?。])\s+/).map((s) => (TWO_USERNAME_BLANKS_RE.test(s) || ONE_USERNAME_BLANK_RE.test(s) || (/user\s*name/i.test(s) && hasPlaceholder(s))
    ? ONE_USERNAME_THANKS[tl ? 'tl' : 'en'] + (/[\u{1F300}-\u{1FAFF}]/u.exec(s)?.[0] ? ` ${/[\u{1F300}-\u{1FAFF}]/u.exec(s)![0]}` : '')
    : s)).join(' ');
}

export function hasPlaceholder(t: string | null | undefined): boolean {
  return /\[\s*['‘’"]?\s*[Xx]{3,}\s*['‘’"]?\s*\]|(?<![A-Za-z])X{4,}(?![A-Za-z])|\[\s*(?:AGENT|NAME|USERNAME|AMOUNT|BRAND)[_\s]*\w*\s*\]/.test(t || '');
}
// An agent STATUS script with blanks: "GCash is currently undergoing system
// maintenance from XXXXX to XXXXX", "here is the ticket number: [XXXXXXXX]",
// "your withdrawal has been successfully released to your [XXXX] account".
// An agent sends these only when the situation is real, values filled in. As
// grounding they made the bot announce a GCash outage that did not exist
// (QA 2026-10-01). Dropped from the evidence entirely.
export function isStatusScript(heading: string | null | undefined, text: string | null | undefined): boolean {
  if (!hasPlaceholder(text)) return false;
  return /\b(maintenance|unstable|undergoing|ticket\s+number|has\s+been\s+(?:successfully\s+)?(?:approved|released|credited|returned|processed)|upon\s+checking|could\s+not\s+be\s+found|limited\s+to\s+the\s+first|currently\s+(?:undergoing|unavailable|down))\b/i.test(`${heading ?? ''}\n${text ?? ''}`);
}

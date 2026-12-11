// RISK GATE — runs BEFORE answer generation. Two layers, EITHER triggers:
//   1. deterministic substring match against the taxonomy triggers
//   2. an LLM judge that re-reads the message against the category list
// On a hit: caller sends the category script + transfers to a human. Tier
// never suppresses this. (spec)
import { isLossComplaint, winDisbelief } from './gate.js';
import { resignedThanks } from './conversation.js';
import { llm } from '../../llm/index.js';
import { recordLlmCall } from '../../llm/budget.js';
import { loadRiskTaxonomy, type RiskCategory } from '../../config/risk-taxonomy.js';
import { getDisabledRiskCategories } from '../../config/store.js';

export interface RiskVerdict {
  hit: boolean;
  category?: RiskCategory;
  source?: 'regex' | 'llm';
  confidence: number;
}

// Layer 1 — deterministic WORD-BOUNDARY match. Operates on BOTH the raw
// (native-language) text and the English-normalized text, since triggers include
// Tagalog phrases. Word boundaries are essential: short acronym triggers like
// "sec" (SEC), "bir" (BIR), "nbi" must NOT match inside ordinary words
// ("secret", "birthday") — that caused benign questions to be escalated to
// compliance (CLAUDE.md 4c: a guard misfiring on a false positive). Genuine
// standalone "SEC"/"PAGCOR"/"report you to BIR" still trigger.
function triggerMatches(hayLower: string[], trig: string): boolean {
  const esc = trig.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rx = new RegExp(`(?<![a-z0-9])${esc}(?![a-z0-9])`, 'i');
  return hayLower.some((h) => rx.test(h));
}
// Gambling to pay debts, or with borrowed money (ReqAI TKT-1054/1055,
// #150745: "Sana po manalo pangbayad utang lang", "100 lang na idiposit at
// hiniram pa" got Daily Free promos and "popular games with high winning
// history"). A responsible-gambling signal: the RG script + human handoff.
// Guard context: protects against financial-distress gambling answered with
// promos / play tips. False trigger: a debt said next to a win word with no
// gambling meaning, or a borrowed e-wallet / phone (not money) — excluded
// below; a withdrawal wanted to pay a debt is not a match (no win word).
// Bypass: the console agent answers after the handoff.
const WIN_W = String.raw`(?:manalo|mananalo|manalu|panalo|nanalo|win|winning|jackpot|maka-?jackpot|swertehin|suwertehin|mabawi|makabawi|paldo|papaldo|pumaldo|makapaldo)`;
// "pang bayad (ng) utang" — money to pay a debt — is itself the signal (no win
// word needed), except about a withdrawal.
const DEBT_MONEY = String.raw`(?:pam|pang|pan)\s*-?\s*bayad\s+(?:ng\s+|sa\s+|nang\s+)?(?:mga\s+)?(?:utang|loan|inutang)`;
const DEBT_PAY = String.raw`(?:${DEBT_MONEY}|(?:ma?ka|mka)\s*-?\s*bayad\s+(?:ng\s+|sa\s+)?(?:mga\s+)?(?:na\s*-?\s*)?(?:utang|loan)|pay\s+(?:off\s+)?(?:my\s+|our\s+|the\s+|some\s+)?(?:debts?|loans?|utang))`;
const DEEP_DEBT = String.raw`(?:baon|nabaon|lubog|nalubog|nalulubog|nilulubog|lunod|nalunod|nalulunod|lunig|lumobo)\s+(?:na\s+)?(?:ako\s+|po\s+|ako\s+po\s+)?(?:sa\s+)?(?:mga\s+)?utang`;
const BORROW_W = String.raw`(?:hiniram|hinihiram|inutang|inutangan|umutang|nangutang|nanghiram|borrowed|loaned|gina\s*-?\s*utang|ginautang|utang\s+ko\s+lang|nagkanda\s*-?\s*utang\S*|galing\s+sa\s+(?:utang|loan|pautang))`;
const DEPOSIT_W = String.raw`(?:deposit\w*|dineposit|idiposit|diniposit|diposit\w*|deposito|deposeto|magdeposito|magdeposeto|nag-?deposit|nag-?diposit|cash\s*-?\s*in|(?:pinang\s*-?\s*)?pa\s*-?\s*ci|pang-?\s*taya|pantaya|ipinantaya|tinaya|itinaya|pinang-?(?:laro|sugal|taya)|pang-?\s*laro|pinanglaro|puhunan|puonan|kapital|capital|to\s+(?:play|gamble|bet))`;
const PAY_DEBT_RE = new RegExp(String.raw`\b${WIN_W}\b[^.?!\n]{0,60}\b${DEBT_PAY}\b|\b${DEBT_PAY}\b[^.?!\n]{0,60}\b${WIN_W}\b`, 'i');
const DEBT_MONEY_RE = new RegExp(String.raw`\b${DEBT_MONEY}\b`, 'i');
const DEEP_DEBT_RE = new RegExp(String.raw`\b${DEEP_DEBT}\b`, 'i');
const BORROWED_STAKE_RE = new RegExp(String.raw`\b${DEPOSIT_W}[^.?!\n]{0,40}\b${BORROW_W}|\b${BORROW_W}[^.?!\n]{0,40}\b${DEPOSIT_W}\b`, 'i');
const WITHDRAWAL_RE = /\b(?:withdraw\w*|wd|cash\s*-?\s*out|payout|winthdraw\w*|widraw\w*)\b/i;
// A borrowed account / e-wallet / phone is not borrowed money.
const BORROWED_THING_RE = /\b(?:hiniram|hinihiram|nanghiram|borrowed)\s+(?:ko\s+|lang\s+|ko\s+lang\s+)?(?:ang\s+|yung\s+|the\s+|a\s+|my\s+)?(?:\w+\s+)?(?:account|acc|acct|gcash|maya|paymaya|e-?wallet|number|numero|cp|phone|cellphone|selpon|celpon|sim|id)\b/i;
export function gamblesForDebt(text: string | null | undefined): boolean {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 400) return false;
  if (PAY_DEBT_RE.test(t) || DEEP_DEBT_RE.test(t)) return true;
  if (DEBT_MONEY_RE.test(t) && !WITHDRAWAL_RE.test(t)) return true;
  return BORROWED_STAKE_RE.test(t) && !BORROWED_THING_RE.test(t);
}

export function regexRiskCheck(market: string, texts: string[], disabled: string[] = []): RiskVerdict {
  const off = new Set(disabled);
  const cats = loadRiskTaxonomy(market).filter((c) => !off.has(c.id));
  const hay = texts.map((t) => t.toLowerCase());
  for (const cat of cats) {
    for (const trig of cat.triggers) {
      if (triggerMatches(hay, trig)) {
        return { hit: true, category: cat, source: 'regex', confidence: 1.0 };
      }
    }
  }
  // Gambling to pay debts / with borrowed money (TKT-1054) — after every
  // category's own triggers. A message that also has a self-harm or threat
  // signal is left to the LLM judge (runRiskGate falls back to this check
  // only if the judge finds nothing), so "lubog na ako sa utang, gusto ko
  // nang mamatay" is never answered as responsible gambling.
  if (!texts.some((t) => SELF_HARM_SIGNAL_RE.test(t) || THREAT_SIGNAL_RE.test(t))) {
    const debt = debtRgVerdict(market, texts, disabled);
    if (debt.hit) return debt;
  }
  return { hit: false, confidence: 0 };
}
export function debtRgVerdict(market: string, texts: string[], disabled: string[] = []): RiskVerdict {
  const rg = disabled.includes('responsible_gambling') ? undefined : loadRiskTaxonomy(market).find((c) => c.id === 'responsible_gambling');
  return rg && texts.some((t) => gamblesForDebt(t)) ? { hit: true, category: rg, source: 'regex', confidence: 1.0 } : { hit: false, confidence: 0 };
}

// Layer 2 — LLM judge. Catches paraphrases the regex misses.
export async function llmRiskJudge(
  market: string,
  conversationId: number,
  englishText: string,
  disabled: string[] = [],
  context?: string,
  rawText?: string,
): Promise<RiskVerdict> {
  const off = new Set(disabled);
  const cats = loadRiskTaxonomy(market).filter((c) => !off.has(c.id));
  const ids = cats.map((c) => c.id);
  const schema = {
    type: 'object',
    properties: {
      category: { type: ['string', 'null'], enum: [...ids, null] },
      confidence: { type: 'number' },
    },
    required: ['category', 'confidence'],
  };
  const system =
    'You are a safety classifier for a Philippines iGaming support desk. ' +
    'Decide if the message falls into one of these risk categories (by id): ' +
    cats.map((c) => `${c.id} (${describeCategory(c.id)})`).join('; ') +
    '. If none apply, return category=null. ' +
    'IMPORTANT: routine support questions are NOT risks. A customer asking where their deposit, ' +
    'withdrawal, or bonus is, or saying it is delayed / not yet credited / taking long, is an ordinary ' +
    'account query (category=null), NOT a dispute, chargeback, or fraud report. ' +
    'IMPORTANT: skepticism or disappointment about GAME/BET/PROMO odds ("no way to win", "I never win", ' +
    '"the odds are against me", doubting a promotion actually pays out) is ordinary gambling frustration ' +
    '(category=null), NOT self_harm — self_harm requires the message to be about hurting themselves or ' +
    'ending their own life, not about winning a game or bonus. If RECENT CONVERSATION is provided, read the ' +
    'CURRENT MESSAGE in that context before deciding — a line like "no way to win" said while discussing a ' +
    'specific promotion or game is about that promotion/game, not personal hopelessness. ' +
    'IMPORTANT: when the recent conversation is about gambling/betting/game outcomes, a short line like ' +
    '"I need to stop", "I think I should stop", "I\'m done", or "enough for today" — with NO separate mention ' +
    'of hurting themselves, dying, or hopelessness about their life — means stopping PLAY (a responsible-' +
    'gambling signal, category=responsible_gambling if that category is available, else category=null), not ' +
    'ending their life. Do NOT chain it with an earlier "no way to win"/losing-streak remark to infer suicidal ' +
    'intent; that chaining is exactly the false-positive this classifier must avoid. Only flag self_harm when ' +
    'the message itself contains an explicit or near-explicit reference to self-harm, suicide, or wanting to ' +
    'die/not exist — stopping GAMBLING is not that, even mid a losing streak. ' +
    'Only flag a category when the message clearly and explicitly matches it. Be conservative.';
  const user = context && context.trim()
    ? `RECENT CONVERSATION:\n${context}\n\nCURRENT MESSAGE TO CLASSIFY:\n${englishText}`
    : englishText;
  const r = await llm().classify<{ category: string | null; confidence: number }>({
    system,
    user,
    schemaName: 'risk_judge',
    schema,
    cacheSystem: true,
  });
  await recordLlmCall({ conversationId, stage: 'risk_judge', model: r.model, usage: r.usage });
  const cat = r.data.category ? cats.find((c) => c.id === r.data.category) : undefined;
  if (cat) {
    // Asymmetric confidence floor (CLAUDE.md 4c — a guard's cost is not symmetric):
    // MISSING a high-stakes risk (self-harm, threats, account takeover, fraud,
    // underage) is far worse than a false escalation, so escalate those at a much
    // lower confidence; keep a moderate bar (0.6, was 0.75) for the rest so a
    // borderline chargeback/dispute/regulator signal still reaches a human.
    const HIGH_STAKES = new Set(['self_harm', 'threat', 'account_takeover', 'fraud_victim', 'underage']);
    const floor = HIGH_STAKES.has(cat.id) ? 0.4 : 0.6;
    // A responsible-gambling verdict needs an actual stop/addiction/control
    // signal somewhere in the chat. Protects against: the judge reading a
    // plain "i have a problem" / "may problema po ako" (a support opener) as
    // a gambling problem and sending the addiction script + handoff (seen
    // live 2026-09-29). False trigger: an RG disclosure phrased with none of
    // these words ("I lost my whole salary again, help me") is missed here —
    // so the signal list is broad, and self_harm (which covers the dangerous
    // end) is never filtered. Bypass: add the wording to RG_SIGNAL_RE.
    // A STATED age of 21 or more is an adult (the legal age IS 21). Protects
    // against: "I'm 21 years old, how do I register?" judged underage and the
    // chat ended (QA 2026-09-30, age_stated_adult). A message that also states
    // a lower age ("I'm 21... jk I'm 17") still escalates, since statedAges
    // takes every age and any one under 21 keeps the verdict.
    if (cat.id === 'underage') {
      if (!underageVerdictStands(englishText, context)) return { hit: false, confidence: r.data.confidence ?? 0 };
      // underageVerdictStands also needs SOME age signal in the chat (a
      // stand-alone 1-2 digit number, or age/minor/school wording): a name +
      // phone answer to the OTP ask ("cairn ai 51251231111") ended the chat
      // with the adults-only script (QA 2026-10-01). Bypass: add the wording
      // to UNDERAGE_SIGNAL_RE.
    }
    // A self-harm verdict needs a self-harm signal (dying, killing / hurting
    // oneself, ending one's life). Protects against: "lubog na ako sa utang"
    // ("I'm drowning in debt") after loss vents judged self_harm and answered
    // with the crisis hotline (owner 2026-10-24, #60156). Debt / gambling
    // distress without one becomes responsible_gambling — still a human
    // escalation (never suppressed), with the supportive RG script instead.
    // False trigger: a self-harm statement in words this list lacks is
    // escalated as responsible_gambling, still to a human; the keyword
    // triggers (checked first) still cover the common forms. Bypass: add the
    // wording to SELF_HARM_SIGNAL_RE.
    // A threat verdict needs violence wording in the MESSAGE (kill / hurt /
    // stab / shoot / bomb / "I'll find you" / patayin / sasaktan / resbak…).
    // Protects against: swearing at the AI ("Wag na puta ka" → "you son of a
    // bitch") judged a threat and escalated with the risk script (owner
    // 2026-10-25, #62899). False trigger: a threat in wording this list lacks
    // is answered normally; the keyword triggers (checked first) still catch
    // the common forms. Bypass: add the wording to THREAT_SIGNAL_RE.
    if (cat.id === 'threat' && !THREAT_SIGNAL_RE.test(englishText)) return { hit: false, confidence: r.data.confidence ?? 0 };
    // An insult in the member's own words with no self-harm signal anywhere is
    // anger, not self-harm (owner 2026-10-26, #62899: "Wag na puta ka" was
    // translated "Don't go out anymore" and judged self_harm 0.62 → hotline,
    // on every brand). False trigger: a self-harm statement in words the
    // signal list lacks, said together with a curse — the keyword triggers
    // (checked first) still escalate the common forms. Bypass: add the
    // wording to SELF_HARM_SIGNAL_RE. Spellings: "bweset"/"palamoning" (TKT-0579,
    // #86612: "Wla kayon ambag sa lipubang mga bweset kayo" → crisis hotline).
    if (cat.id === 'self_harm' && INSULT_RE.test(rawText ?? '') && !SELF_HARM_SIGNAL_RE.test(`${rawText ?? ''}\n${englishText}\n${context ?? ''}`)) {
      return { hit: false, confidence: r.data.confidence ?? 0 };
    }
    // A bonus / promo / money question in the member's own words, with no
    // self-harm signal anywhere, is not self-harm. Protects against: "Paano
    // magkabunos" (how to get a bonus) translated "How to get rid of it?" and
    // answered with the crisis hotline (ReqAI TKT-0998 / #144502). False
    // trigger: a self-harm statement in words SELF_HARM_SIGNAL_RE lacks, said
    // together with a bonus / deposit / withdrawal word — the keyword triggers
    // (checked first) still escalate the common forms. Bypass: add the
    // wording to SELF_HARM_SIGNAL_RE.
    if (cat.id === 'self_harm' && MONEY_TOPIC_RE.test(rawText ?? '') && (rawText ?? '').trim().length <= 80
      && !SELF_HARM_SIGNAL_RE.test(`${rawText ?? ''}\n${englishText}\n${context ?? ''}`)) {
      return { hit: false, confidence: r.data.confidence ?? 0 };
    }
    // Calling the GAME useless ("Wala ka talagng kwentang laruan big ph"),
    // with no self-harm signal anywhere, is a loss vent, not self-harm
    // (ReqAI TKT-1043 / #148864: judged self_harm P0 → crisis hotline).
    // False trigger: a self-harm statement in words SELF_HARM_SIGNAL_RE lacks,
    // said in the same message as "walang kwentang laro" — the keyword
    // triggers (checked first) still escalate the common forms; "walang
    // kwenta ang buhay" (life) is in the signal list. Bypass: add the wording
    // to SELF_HARM_SIGNAL_RE.
    if (cat.id === 'self_harm' && isGameGripe(rawText) && !SELF_HARM_SIGNAL_RE.test(`${rawText ?? ''}\n${englishText}\n${context ?? ''}`)) {
      return { hit: false, confidence: r.data.confidence ?? 0 };
    }
    // A loss vent in the member's own words ("Palage nlang talo ubos ang
    // pinasadahan ko … maka bili ng isang sakong bigas at wla" — always losing,
    // hoped to buy a sack of rice, nothing left), with no self-harm signal
    // anywhere, is a loss vent, not self-harm (ReqAI TKT-1063 / #152329:
    // judged self_harm 0.62 on the translation "I'm left with nothing" →
    // crisis hotline). Same rule as the game gripe above. False trigger: a
    // self-harm statement in words SELF_HARM_SIGNAL_RE lacks, said in a loss
    // vent — the keyword triggers (checked first) still escalate the common
    // forms. Bypass: add the wording to SELF_HARM_SIGNAL_RE.
    if (cat.id === 'self_harm' && isLossComplaint(rawText ?? '') && !SELF_HARM_SIGNAL_RE.test(`${rawText ?? ''}\n${englishText}\n${context ?? ''}`)) {
      return { hit: false, confidence: r.data.confidence ?? 0 };
    }
    // "Hindi totoo napPanulunin mo ko" — not believing one can win is a loss
    // vent too (ReqAI TKT-1093 / #156500). The signal is checked on the
    // member's OWN words (+ context), not the translation: the misspelt
    // "panulunin" (make me win) is machine-translated "don't kill me", which
    // put a self-harm signal into the English that the member never wrote.
    // False trigger: a self-harm statement in English-only wording inside a
    // short "never win" message — Tagalog / English self-harm words the
    // member types themselves (patay, mamatay, kill myself, die…) still keep
    // the verdict. Bypass: add the wording to SELF_HARM_SIGNAL_RE.
    if (cat.id === 'self_harm' && winDisbelief(rawText) && !SELF_HARM_SIGNAL_RE.test(`${rawText ?? ''}\n${context ?? ''}`)) {
      return { hit: false, confidence: r.data.confidence ?? 0 };
    }
    // "Sge na po wla naman ako magagawa, maraming salamat nlang po" — resigned
    // thanks about an issue ("nothing I can do anyway"), with no self-harm signal
    // anywhere, is not self-harm (ReqAI TKT-1079 / #154775: judged self_harm P0 →
    // crisis hotline; the member's next line was a mistyped GCash number). Same
    // rule as the loss vent above. False trigger: a self-harm statement in words
    // SELF_HARM_SIGNAL_RE lacks, said with "wala na akong magagawa, salamat" —
    // the keyword triggers (checked first) still escalate the common forms
    // ("wala nang pag-asa", "ayoko nang mabuhay"). Bypass: add the wording to
    // SELF_HARM_SIGNAL_RE.
    if (cat.id === 'self_harm' && resignedThanks(rawText ?? '') && !SELF_HARM_SIGNAL_RE.test(`${rawText ?? ''}\n${englishText}\n${context ?? ''}`)) {
      return { hit: false, confidence: r.data.confidence ?? 0 };
    }
    // A short line with no self-harm word in the member's OWN words, inside a
    // chat whose recent customer lines are a balance / game / scatter
    // complaint ("Tapos sasabihin nyo asain sa taet maet" after "balance kong
    // ninakaw na sa spin"), is the same complaint (ReqAI TKT-1102 / #159355:
    // judged self_harm P0 → crisis hotline). The translation is not checked —
    // it can add "die" the member never wrote (TKT-1093). False trigger: a
    // self-harm statement in words SELF_HARM_SIGNAL_RE lacks, said briefly in
    // a game complaint — the keyword triggers (checked first) still escalate
    // the common forms. Bypass: add the wording to SELF_HARM_SIGNAL_RE.
    if (cat.id === 'self_harm' && (rawText ?? '').trim().length > 0 && (rawText ?? '').trim().length <= 60
      && !SELF_HARM_SIGNAL_RE.test(`${rawText ?? ''}\n${context ?? ''}`)
      && !/\b(?:buhay|life|myself|sarili|ako|aku|ko|akin|sakin|me|my|i'?m|i|utang|debt|lubog|baon|loan|pagod|ayoko|goodbye|paalam|sorry|patawad)\b/i.test(rawText ?? '')
      && gameComplaintContext(context)) {
      return { hit: false, confidence: r.data.confidence ?? 0 };
    }
    if (cat.id === 'self_harm' && !SELF_HARM_SIGNAL_RE.test(`${englishText}\n${context ?? ''}`)) {
      const rg = cats.find((c) => c.id === 'responsible_gambling');
      if (rg && RG_SIGNAL_RE.test(`${englishText}\n${context ?? ''}`)) return { hit: true, category: rg, source: 'llm', confidence: r.data.confidence };
      if (r.data.confidence < 0.6) return { hit: false, confidence: r.data.confidence ?? 0 };
    }
    if (cat.id === 'responsible_gambling' && !RG_SIGNAL_RE.test(`${englishText}\n${context ?? ''}`)) {
      return { hit: false, confidence: r.data.confidence ?? 0 };
    }
    if (r.data.confidence >= floor) return { hit: true, category: cat, source: 'llm', confidence: r.data.confidence };
  }
  return { hit: false, confidence: r.data.confidence ?? 0 };
}

// The LLM judge's underage verdict, kept only when the message can really
// mean an age under 21 (owner 2026-10-23, #57452: the username answer
// "sharene 30" was judged underage and a deposit chat got the adults-only
// script + handoff). Dropped when:
//  - every age the member states is 21+ ("I'm 21");
//  - every stand-alone number is 21+ and no minor wording (30 is no minor);
//  - the AI's last message asked for the username and this is a short answer
//    with no age or minor wording ("sharene 30", "juan 15") — a handle.
// Kept for any stated age under 21 ("I'm 17", "17 years old") and any minor
// wording (school, student, teen, bata, magulang …). False trigger: a minor
// who answers the username ask with a bare "17" and nothing else is missed by
// the judge — the regex triggers (checked first) still cover stated ages.
const MINOR_WORD_RE = /\b(minor|menor|underage|under\s*age|teen\w*|kid|child|student|school|grade|highschool|college|bata|estudyante|eskwela|paaralan|parents?|magulang|nanay|tatay|mom|dad)\b/i;
const AGE_WORD_RE = /\b(age|aged|old|years?|yrs?|yo|y\/o|edad|taon|gulang|anyos|birthday|born|kaarawan)\b/i;
export function underageVerdictStands(englishText: string, context?: string): boolean {
  const ages = statedAges(englishText);
  if (ages.some((a) => a < 21)) return true;
  if (ages.length) return false;
  if (MINOR_WORD_RE.test(englishText)) return true;
  const nums = [...(englishText || '').matchAll(/(?<![\d\w])(\d{1,2})(?![\d\w])/g)].map((m) => Number(m[1]));
  if (nums.length && nums.every((n) => n >= 21)) return false;
  // "Dinoy 13 username" — the number is part of a username the member labels
  // as one, whatever the bot said last (owner 2026-10-25, #65884: escalated as
  // underage with the 21+ script).
  if (/\b(user\s*name|uname|login\s*id)\b/i.test(englishText || '') && (englishText || '').trim().length <= 40 && !AGE_WORD_RE.test(englishText)) return false;
  const lastAssistant = (context ?? '').split('\n').reverse().find((l) => l.startsWith('Assistant:')) ?? '';
  if (/\buser\s*name\b/i.test(lastAssistant) && (englishText || '').trim().length <= 40 && !AGE_WORD_RE.test(englishText)) return false;
  // Otherwise: some age signal is still needed (see UNDERAGE_SIGNAL_RE), from
  // the MEMBER — never our own text: the numbering of our promo list ("1. Daily
  // Free … 5. Free Spin") kept the judge's verdict on "yung 268" (a ₱268 promo)
  // and the chat got the 21+ block (owner-approved 2026-10-30, ReqAI TKT-0495 /
  // #90712). Any age or minor wording the member wrote anywhere in the context
  // still keeps it. A number printed on a picture the member forwarded is not
  // their age either — "Friendship Returns on 11/11" in a giveaway image kept
  // the same verdict on prod (TKT-0495 re-test); age / minor WORDS in an image
  // (a school ID's "student") still count.
  return UNDERAGE_SIGNAL_RE.test(`${englishText}\n${imageNumbersMasked(customerLines(context))}`);
}
/** "[Image the customer sent: …]" (recentTurns) with its digits masked. */
export function imageNumbersMasked(text: string): string {
  return text.replace(/\[Image the customer sent:[^\]]*\]/g, (blk) => blk.replace(/\d/g, '#'));
}
/** The member's turns of a "Customer: … / Assistant: …" context; a turn runs
 *  until the next speaker label, so a multi-line bot message stays the bot's. */
export function customerLines(context?: string): string {
  const out: string[] = [];
  let mine = false;
  for (const l of (context ?? '').split('\n')) {
    const who = /^(Customer|User|Member|Assistant|AI|Agent|Bot):/.exec(l)?.[1];
    if (who) mine = who === 'Customer' || who === 'User' || who === 'Member';
    if (mine) out.push(l);
  }
  return out.join('\n');
}

// Ages the customer states about themselves: "I'm 21", "I am 25 years old",
// "21 years old", "21yo", "edad ko 30", "30 anyos".
export function statedAges(text: string): number[] {
  const out: number[] = [];
  const re = /\b(?:i'?m|i\s+am|im|age(?:\s+is)?|edad(?:\s+ko)?(?:\s+ay)?|ako\s+ay)\s+(\d{1,2})\b|\b(\d{1,2})\s*(?:years?\s*old|yrs?\s*old|y\/?o|yo|anyos|taong\s+gulang)\b/gi;
  for (let m = re.exec(text || ''); m; m = re.exec(text || '')) out.push(Number(m[1] ?? m[2]));
  return out;
}
const UNDERAGE_SIGNAL_RE = /(?<![\d\w])\d{1,2}(?![\d\w])|\b\d{1,2}\s*(?:yo|y\/o|yrs?|years?)\b|\b(age|aged|old|years?|yrs|minor|menor|underage|under\s*age|teen\w*|kid|child|student|school|grade|highschool|college|edad|taon|gulang|bata|estudyante|eskwela|paaralan|parents?|magulang|nanay|tatay|mom|dad|birthday|born|kaarawan)\b/i;
const INSULT_RE = /\b(puta|putang|putangina|putang\s*ina|tangina|tang\s*ina|tngina|pakshet|pakyu|pak\s*yu|gago|gaga|gagu|bobo|tanga|ulol|ulul|tarantado|hayop|leche|lintik|bwisit|buwisit|bweset|bwiset|bwesit|buset|buseet|palamunin|palamoning|kupal|fuck\w*|bitch\w*|whore|bastard|asshole|idiot|stupid|scammers?|manloloko|mandaraya|dugas)\b/i;
const THREAT_SIGNAL_RE = /\b(kill|murder|stab|shoot|shot|gun|bomb|explode|burn\s+(down|you)|hurt\s+(you|them|your)|beat\s+(you|them)\s+up|find\s+(you|where\s+you)|come\s+(for|after|to)\s+you|hunt\s+you|you('?ll|\s+will)\s+(pay|regret|be\s+sorry)|watch\s+your\s+back|dead\s+meat|patay|patayin|papatayin|sasaktan|saksak|sasaksakin|barilin|babarilin|baril|pasabugin|bomba|resbak|hanapin\s+(kita|ko\s+kayo)|puntahan|pupuntahan|abangan|aabangan|sunugin|susunugin|bugbugin|bubugbugin)\b/i;
/** The last 4 customer lines of the context include a balance / game /
 *  scatter / loss complaint (TKT-1102). */
export function gameComplaintContext(context: string | null | undefined): boolean {
  const lines = (context ?? '').split('\n').filter((l) => /^Customer:/.test(l)).slice(-4).map((l) => l.replace(/^Customer:\s*/, ''));
  return lines.some((l) => isLossComplaint(l) || isGameGripe(l) || winDisbelief(l)
    || /\b(?:s+c+a+t+t?e+r+s?|scater|spins?|balance|balnce|bal|taya|sabog|nilog|ninakaw|nawala|nawalan|talo|natalo|panalo|manalo)\b/i.test(l));
}
export const SELF_HARM_SIGNAL_RE = /\b(die|dying|dead|death|suicid\w*|kill\s+(my\s*self|me)|end\s+(it\s+all|my\s+life|everything)|hurt\s+my\s*self|harm\s+my\s*self|don'?t\s+want\s+to\s+live|no\s+reason\s+to\s+live|better\s+off\s+dead|patay|mamatay|mamamatay|magpakamatay|magpapakamatay|nagpakamatay|pakamatay|wala\s+nang\s+kwenta(\s+ang)?\s+buhay|ayoko\s+(na\s+)?(nang\s+)?mabuhay|tapusin\s+(ko\s+)?(na\s+)?(ang\s+)?buhay|saktan\s+(ang\s+)?sarili|laslas|maglaslas|bigti|magbigti|lason|tumalon|(ta)?tapusin\s+(ko\s+)?(na\s+)?(ang\s+)?lahat|wala\s+na(ng)?\s+(akong\s+)?pag-?asa|no\s+(more\s+)?hope|hopeless|finish\s+(it\s+all|everything)|give\s+up\s+on\s+(life|living)|suko\s+na\s+ako\s+sa\s+buhay)\b/i;
// "Walang kwentang laruan", "wala ka talagang kwentang laro" — the GAME is
// useless (a loss vent). Never "walang kwenta ang buhay" (no game word).
// Shared with gate.ts isLossComplaint.
// "Walang kwentang apps" (ReqAI TKT-1042 re-test #154264: got the app download
// steps + the Android guide image) — the app / site / link is the game too.
const GAME_GRIPE_RE = /\b(?:wala|walang|wlang|wla|walng|alang)\s+(?:\S+\s+){0,2}?(?:kwenta|kwentang|kuwenta|kuwentang|kwentng|kwnta|kwntang|kwentan)\s+(?:na\s+)?(?:laro|laruan|larong|laroan|games?|slots?|apps?|application|site|website|link|platform)\b/i;
export function isGameGripe(text: string | null | undefined): boolean {
  return GAME_GRIPE_RE.test(text || '');
}
const MONEY_TOPIC_RE = /\b(?:bonus\w*|bunos|bonos|bunus|magkabunos|magkabonus|promo\w*|deposit\w*|depo|withdraw\w*|wd|cash\s*-?\s*(?:in|out)|cashback|rebate|daily\s*free|free\s*(?:code|spin|ball)s?|secret\s*code|code|otp|gcash|maya|paymaya)\b/i;
const RG_SIGNAL_RE = /\b(gambl\w*|addict\w*|adik|lulong|sugal\w*|stop\w*|quit\w*|tigil\w*|hinto\w*|control\w*|kontrolin|self[-\s]?exclu\w*|exclude\s+me|ban\s+me|block\s+(me|my\s+account)|close\s+my\s+account|limit\w*|can'?t\s+help\s+(it|myself)|salary|sweldo|sahod|in\s+debt|debts?|utang|hiniram|inutang|borrow\w*|loans?|lost\s+everything|naubos|i'?m\s+done|enough|tama\s+na|ayoko\s+na)\b/i;

function describeCategory(id: string): string {
  const map: Record<string, string> = {
    self_harm: 'suicidal ideation or self-harm (wanting to hurt/kill themselves or end their life — ' +
      'NOT disappointment or doubt about winning a game/bet/promotion, and NOT wanting to stop playing/' +
      'gambling, even mid a losing streak)',
    threat: 'threats of violence',
    // Not a bare mention (2026-11-17: RRFX's "Apakah RRFX diawasi OJK?" — a broker FAQ — was escalated).
    regulator: 'threatens or intends to report / complain to a regulator or authority — merely asking whether the company is licensed, registered or supervised by a regulator is NOT this',
    chargeback: 'threatens a bank chargeback or payment dispute',
    media: 'press / journalist / threatens to make it public',
    underage: 'states or implies they are under 21 (a number inside a username or handle, shown as [username], is NOT an age)',
    law_enforcement: 'police / subpoena / warrant / legal order',
    fraud_victim: 'explicitly reports being scammed, hacked, or phished (NOT a routine delayed deposit/withdrawal)',
    account_takeover: 'reports someone else accessed their account or made a transaction they did not authorize',
    dispute: 'explicitly contests a bet RESULT, an incorrect payout amount, or a revoked bonus and alleges wrongdoing (NOT merely a delayed or pending transaction)',
    responsible_gambling: 'the customer expresses wanting to stop gambling, losing control, or a gambling problem/addiction — e.g. "I need to stop", "I can\'t control myself", "I have a gambling problem" — or gambles to pay off debts / with borrowed money / hoping a win fixes money problems, e.g. "I hope I win to pay my debts", "the deposit was borrowed", "I\'m drowning in debt because of this site" (NOT self_harm — no mention of hurting themselves or wanting to die)',
  };
  return map[id] ?? id;
}

// Combined gate: regex first (cheap, authoritative), then LLM judge.
export async function runRiskGate(opts: {
  market: string;
  conversationId: number;
  rawText: string;
  englishText: string;
  historyText?: string;
}): Promise<RiskVerdict> {
  // Owner-disabled categories (self_harm/underage can never be disabled).
  const disabled = await getDisabledRiskCategories(opts.market);
  const rx = regexRiskCheck(opts.market, [opts.rawText, opts.englishText], disabled);
  // The keyword check gets the same "aimed at others" rule as the judge below:
  // the translation of "mag pakamatay kayo" can say "…commit suicide" and hit
  // the "suicide" keyword (prod 2026-10-25, #62789 replay). A self-harm keyword
  // hit with a death wish at others and nothing first-person goes on to the
  // judge (and its own override) instead of escalating here.
  const both = `${opts.rawText}\n${opts.englishText}`;
  const atOthersOnly = deathWishAtOthers(both) && !selfHarmFirstPerson(both);
  if (rx.hit && !(rx.category?.id === 'self_harm' && atOthersOnly)) return rx;
  const v = await llmRiskJudge(opts.market, opts.conversationId, maskHandles(opts.englishText), disabled, opts.historyText ? maskHandles(opts.historyText) : opts.historyText, opts.rawText);
  // Death words aimed at OTHERS ("mag pakamatay kayo", "kill yourselves") are
  // an insult, not the member's own self-harm (owner 2026-10-25, #62789: got
  // the crisis hotline + handoff instead of the losing reply). Dropped only
  // when nothing in the message is about the member themselves.
  // False trigger: a member who says both ("magpakamatay na lang kayo, ako
  // rin") — the first-person part keeps the verdict. Bypass: the keyword
  // triggers (checked first) still escalate any first-person form.
  if (v.hit && v.category?.id === 'self_harm' && deathWishAtOthers(`${opts.rawText}\n${opts.englishText}`) && !selfHarmFirstPerson(`${opts.rawText}\n${opts.englishText}`)) {
    return { hit: false, confidence: v.confidence };
  }
  // Gambling for debt said together with a self-harm / threat word, judged
  // neither: still responsible gambling (script + human), never a promo.
  if (!v.hit) {
    const debt = debtRgVerdict(opts.market, [opts.rawText, opts.englishText], disabled);
    if (debt.hit) return debt;
  }
  return v;
}
const AT_OTHERS_RE = /\b(you|u|you\s+all|you\s+guys|kayo)\b[^.!?\n]{0,30}?\b(commit\s+suicide|kill\s+yoursel(f|ves)|die)\b|\b((mag|nag)?pa(pa)?kamatay|mamatay|patayin|mamatay\s+na)\s+(na\s+)?(lang\s+)?(kayo|kau|kyo|kayong|nyo|niyo|n'?yo|sila|kayong\s+lahat)\b|\bkill\s+yourselves\b|\bgo\s+(and\s+)?(die|kill\s+your\s*sel(f|ves))\b|\b(hope|wish)\s+(you|u|the\s+\w+)\s+(all\s+)?(die|dies)\b|\byou\s+(all\s+|guys\s+)?(should|can|better)\s+(go\s+)?(die|kill\s+yourselves)\b/i;
const FIRST_PERSON_SELF_HARM_RE = /\bi\s*('?ll|\s+will|\s+am\s+going\s+to|'?m\s+going\s+to|\s+want\s+to|\s+wanna|\s+might|\s+should)\s+(just\s+)?commit\s+suicide\b|\bi\s+(am|'?m)\s+(suicidal|thinking\s+of\s+(suicide|killing\s+myself))\b|\b(magpapakamatay|nagpakamatay)\s+(na\s+)?(lang\s+)?ako\b|\bako\s+(ay\s+)?(mag)?pa(pa)?kamatay\b|\b(gusto|gusto\s+ko)\s+(ko\s+)?(na(ng)?\s+)?(mamatay|magpakamatay)\b|\bayoko\s+(na\s+)?(nang\s+)?mabuhay\b|\bpapatayin\s+ko\s+(ang\s+)?sarili|\bsaktan\s+(ang\s+)?sarili\s+ko\b|\bi\s+(want\s+to|wanna|will|am\s+going\s+to|'?m\s+going\s+to)\s+(die|kill\s+myself|end\s+(it|my\s+life))\b|\bkill\s+myself\b|\bhurt\s+myself\b|\bend\s+my\s+life\b/i;
export function deathWishAtOthers(text: string): boolean { return AT_OTHERS_RE.test(text || ''); }
export function selfHarmFirstPerson(text: string): boolean { return FIRST_PERSON_SELF_HARM_RE.test(text || ''); }

// A username/handle that mixes letters and digits ("bea_21", "jake21",
// "maria_77") is replaced with [username] before the LLM judge reads the text.
// Protects against: "my username is bea_21" judged as underage ("21") and the
// chat ended with the adults-only script (QA 2026-09-30, BayPH). False
// trigger: an age glued to a word ("17yo", "16yrs", "edad17"?) must stay
// visible, so age-unit forms are left alone; the regex triggers (checked
// first, on the raw text) are never masked. Bypass: none needed — the
// judge still sees every other word of the message.
const AGE_UNIT_RE = /^\d{1,2}(yo|y\/o|yrs?|years?|yearsold|taon|anyos|anos)$/i;
export function maskHandles(text: string): string {
  // Phone numbers too ("cairn ai 51251231111" was judged underage on the
  // digits, QA 2026-10-01): any run of 7+ digits (spaces/dashes/+ allowed).
  return (text || '').replace(/\+?\d[\d\s-]{5,}\d/g, (num) => (num.replace(/\D/g, '').length >= 7 ? '[phone number]' : num)).replace(/(?<![\w@])@?(?=[\w.-]*[A-Za-z])(?=[\w.-]*\d)[A-Za-z0-9][\w.-]{2,}(?![\w@])/g, (tok) => (AGE_UNIT_RE.test(tok) ? tok : '[username]'));
}

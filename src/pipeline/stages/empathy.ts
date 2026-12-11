import { llm } from '../../llm/index.js';
import { recordLlmCall } from '../../llm/budget.js';
import type { EmotionResult } from './emotion.js';

// Empathy-first replies (owner request 2026-10-12): when a member expresses
// frustration, dissatisfaction or disappointment, the reply must acknowledge
// their feelings BEFORE giving the solution or next instruction.
//
// Two layers:
//  1. The LLM reply paths (generateReply / adaptTemplateReply /
//     generateGeneralReply) get empathyFirstInstruction() and usually comply.
//  2. ENFORCEMENT at the sendReply chokepoint (pipeline/index.ts): the first
//     customer-facing message of an emotional turn is checked with
//     opensWithEmpathy(); if it doesn't already acknowledge the customer
//     (verbatim templates, owner corrections, promo lists, canned asks,
//     handoff acks, or an LLM draft that ignored the instruction), a short
//     opener is prepended. Only ONE message per turn gets this.
//
// Never touches the RISK GATE script: the turn is only armed AFTER the risk
// gate has passed, so console scripts stay verbatim. Tone only — this never
// escalates or suppresses escalation. Kill switch: EMPATHY_OPENER=false.

export type EmotionSignal = Pick<EmotionResult, 'emotional' | 'sentiment' | 'sentimentScore'>;

const NEGATIVE = new Set(['frustrated', 'angry', 'critical']);

// Frustrated / dissatisfied / disappointed / angry → acknowledge first. A
// classifier that says "emotional" with a negative score but labels the
// sentiment neutral still counts (the two fields come from one call but can
// disagree at the margins).
export function needsEmpathy(e: EmotionSignal): boolean {
  return NEGATIVE.has(e.sentiment) || (e.emotional && e.sentimentScore < 0);
}

// The model-facing instruction shared by every LLM reply path.
export function empathyFirstInstruction(): string {
  return 'EMPATHY FIRST: the customer sounds frustrated, dissatisfied or disappointed. Your reply MUST OPEN with ONE short, ' +
    'sincere sentence acknowledging how they feel, tied to what they actually said (e.g. "I\'m sorry your withdrawal is taking ' +
    'longer than expected — I understand how frustrating that is."), and only THEN give the answer / next step. Keep it to one ' +
    'sentence, do not over-apologize, do not admit fault, and do not promise an outcome the facts do not support.';
}

function firstSentence(text: string): string {
  const t = text.trim();
  const m = t.match(/^[\s\S]*?(?:[.!?。](?=\s|$)|\n)/);
  return (m ? m[0] : t).slice(0, 220);
}

const ACK_EN =
  /\b(sorry|apologi[sz]e|apologies|frustrat\w*|disappoint\w*|upsetting|inconvenien\w*|that must|hear (?:that|this|you)|thank you for your patience|appreciate your patience)\b|\bi\s+(?:completely\s+|totally\s+|truly\s+|really\s+|fully\s+)?(?:understand|know how|can (?:see|imagine|understand))\b/i;
const ACK_TL = /(paumanhin|pasensya|pasensiya|naiintindihan|nauunawaan|nakakainis|nakakadismaya|nakakalungkot|ikinalulungkot|ramdam ko)/i;

// Does the reply's FIRST sentence already acknowledge the customer's feelings?
// Only the opening counts — an apology buried at the end is exactly what this
// feature exists to fix.
// Spanish / Urdu (Roman + script) / Bangla acknowledgements — multi-market
// (staging 2026-11-09): "Lamento la demora…" already opens with empathy, so no
// second (English) opener goes in front of it.
const ACK_LOCAL = /\b(lamento|lamentamos|siento\s+mucho|lo\s+siento|entiendo|entendemos|comprendo|comprendemos|disculp\w*|maazrat|maafi|muafi|afsos|samajh\s+(?:sakta|sakti|raha|rahi|sakte)|pareshani)\b|معذرت|معافی|افسوس|سمجھ|দুঃখিত|বুঝতে\s+পারছি|ক্ষমা|অসুবিধার\s+জন্য/i;
export function opensWithEmpathy(text: string): boolean {
  const s = firstSentence(text);
  return ACK_EN.test(s) || ACK_TL.test(s) || ACK_LOCAL.test(s);
}

// L1 self-check on a model-written opener. It is prepended to OWNER-APPROVED
// text, so it must carry no facts of its own.
//   Protects against: invented amounts/times ("within 5 minutes"), promised
//   outcomes ("you'll get a refund"), tier/value leaks ("as a VIP"), fault
//   admissions, links, and a question that would compete with the reply's own.
//   Falsely triggers on: a harmless digit ("sorry for the 2-day wait") or a
//   long-but-fine sentence — the cost is only the generic fallback opener.
//   Bypass: EMPATHY_OPENER=false disables the whole enforcement layer.
export function validateOpener(text: string): { ok: boolean; why?: string } {
  const t = text.trim();
  if (!t) return { ok: false, why: 'empty' };
  if (t.length > 220) return { ok: false, why: 'too-long' };
  if ((t.match(/[.!?](?=\s|$)/g) ?? []).length > 2) return { ok: false, why: 'too-many-sentences' };
  if (/\d/.test(t)) return { ok: false, why: 'has-number' };
  if (/https?:|www\.|@/i.test(t)) return { ok: false, why: 'has-link' };
  if (t.includes('?')) return { ok: false, why: 'asks-question' };
  if (/\b(tier|vip|vvip|high[- ]value|loyal(?:ty)?|valued)\b/i.test(t)) return { ok: false, why: 'tier-leak' };
  if (/\b(refund|guarantee\w*|compensat\w*|bonus|will be (?:credited|processed|resolved|fixed|approved)|right away|immediately)\b|garantiya|ibabalik/i.test(t)) {
    return { ok: false, why: 'promise' };
  }
  if (/\b(our (?:fault|mistake|error)|we (?:made a mistake|messed up)|kasalanan namin)\b/i.test(t)) return { ok: false, why: 'fault-admission' };
  if (!opensWithEmpathy(t)) return { ok: false, why: 'not-empathetic' };
  return { ok: true };
}

const FALLBACK: Record<'en' | 'tl', { general: string[]; disappointed: string[] }> = {
  en: {
    general: [
      "I understand how frustrating this must be, and I'm sorry for the trouble. 🙏",
      "I'm sorry you're dealing with this — I completely understand your frustration.",
      "I hear you, and I'm sorry this has been such a hassle.",
    ],
    disappointed: [
      "I'm sorry this has been disappointing — I understand how you feel. 🙏",
      "I'm really sorry this didn't meet your expectations, and I understand your disappointment.",
    ],
  },
  tl: {
    general: [
      'Naiintindihan ko po kung gaano ito nakakainis, at pasensya na po sa abala. 🙏',
      'Pasensya na po talaga sa abala — naiintindihan ko po ang inyong nararamdaman.',
      'Ramdam ko po kayo, at paumanhin po na naranasan ninyo ito.',
    ],
    disappointed: [
      'Paumanhin po na nakakadismaya ito — naiintindihan ko po ang nararamdaman ninyo. 🙏',
      'Pasensya na po at hindi ito ang inaasahan ninyo — nauunawaan ko po ang inyong pagkadismaya.',
    ],
  },
};

// Deterministic fallback: rotates by conversation and never repeats the line
// the bot opened with last time (a stock apology every turn reads as robotic).
export function fallbackOpener(lang: string, customerText: string, seed: number, lastBot = ''): string {
  const pack = FALLBACK[lang === 'tl' ? 'tl' : 'en'];
  const pool = /disappoint|dismaya|expected more|let ?down/i.test(customerText) ? pack.disappointed : pack.general;
  const start = Math.abs(seed) % pool.length;
  const last = lastBot.trim().toLowerCase();
  for (let i = 0; i < pool.length; i++) {
    const pick = pool[(start + i) % pool.length]!;
    if (!last.startsWith(pick.toLowerCase().slice(0, 25))) return pick;
  }
  return pool[start]!;
}

// Join the opener to the reply. A reply that starts with a list/step gets its
// own paragraph; prose just continues the sentence flow.
export function prependOpener(opener: string, reply: string): string {
  const body = reply.trim();
  if (!body) return opener;
  return /^(\d+[.)]|[-•*])\s/.test(body) ? `${opener}\n\n${body}` : `${opener} ${body}`;
}

function stripFences(s: string): string {
  const t = s.trim();
  if (t.startsWith('```')) return t.replace(/^```[a-z]*\n?/i, '').replace(/```$/, '').trim();
  return t;
}

export interface EmpathyResult {
  text: string;
  source: 'already' | 'llm' | 'fallback';
  why?: string;
}

// Ensure `reply` opens with an acknowledgement. Never throws — any failure
// degrades to the deterministic fallback opener.
export async function ensureEmpathyFirst(opts: {
  conversationId: number;
  customerText: string;
  lang: string;
  reply: string;
  lastBot?: string;
  /** A market language the reply is written in (Spanish / Urdu / Bangla — multi-market, staging): the opener is written in it too. */
  localStyle?: string;
}): Promise<EmpathyResult> {
  if (opensWithEmpathy(opts.reply)) return { text: opts.reply, source: 'already' };
  let why = 'llm-error';
  try {
    const langLine = opts.localStyle ? `Write it in ${opts.localStyle}, the same language as the reply that follows.` : opts.lang === 'tl'
      ? 'Write it in warm, natural Taglish (Tagalog–English mix, polite "po"), like a real Filipino agent.'
      : 'Write it in warm, natural English.';
    const r = await llm().generate({
      system: [
        'You write ONE short empathetic opening sentence for a customer-support reply in an online gaming/betting brand chat.',
        'The customer is frustrated, dissatisfied or disappointed. Acknowledge THEIR feeling about THEIR situation in plain, sincere words.',
        'The reply that will follow your sentence is given — do NOT repeat or summarise it, and do NOT state any fact, amount, time, link, promise or outcome.',
        'No question, no greeting, no fault admission, never mention customer tier/VIP/value. At most ~25 words.',
        'Do not reuse the wording of the previous bot message.',
        langLine,
        'Output ONLY a JSON object: {"opener": string}. No markdown fences.',
      ].join('\n'),
      user: [
        `CUSTOMER MESSAGE: ${opts.customerText}`,
        opts.lastBot ? `PREVIOUS BOT MESSAGE: ${opts.lastBot.slice(0, 400)}` : '',
        `REPLY THAT FOLLOWS: ${opts.reply.slice(0, 600)}`,
      ].filter(Boolean).join('\n\n'),
    });
    try { await recordLlmCall({ conversationId: opts.conversationId, stage: 'empathy', model: r.model, usage: r.usage }); } catch { /* telemetry */ }
    const parsed = JSON.parse(stripFences(r.text)) as { opener?: unknown };
    const opener = String(parsed.opener ?? '').trim();
    const v = validateOpener(opener);
    if (v.ok) return { text: prependOpener(opener, opts.reply), source: 'llm' };
    why = v.why ?? 'invalid';
  } catch { /* fall through to fallback */ }
  const opener = fallbackOpener(opts.lang, opts.customerText, opts.conversationId, opts.lastBot);
  return { text: prependOpener(opener, opts.reply), source: 'fallback', why };
}

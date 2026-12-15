// When the answer ladder may ASK the customer for more detail (rung 2) —
// owner 2026-12-15, chat #4516: a new client sent seven numbered, fully
// specific questions about "the $30 No Deposit Bonus" to a company with no
// knowledge on it; the bot replied "Could you please specify which bonus you
// are referring to?" — no handoff, the customer left, the chat auto-closed.
//
// GUARD (rule 4c): a message that is already specific is never answered with
// a clarifying question; it goes to a human (with the AI draft as a note).
// Protects against: asking someone who spelled everything out to "specify",
// which reads as the bot not reading and leaves their questions unanswered.
// False trigger: a long but genuinely vague message (a rambling story with no
// concrete ask) skips the one clarifying question and reaches a human sooner —
// the safe side. Bypass: config `ask_details_skip_specific` = false (per market)
// restores asking for every knowledge gap.

const WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}'’$%.,-]*/gu;
const NUMBERED_RE = /(?:^|\n)\s*(?:[1-9]|[a-h])[).:]\s+\S[^\n]*\n(?:[^\n]*\n)*?\s*(?:[2-9]|[b-h])[).:]\s+\S/i;
const BULLETS_RE = /(?:^|\n)\s*[-•*]\s+\S[^\n]*\n\s*[-•*]\s+\S/;

/** True when the message already says exactly what the customer wants. */
export function alreadySpecific(text: string): boolean {
  const t = (text || '').trim();
  if (!t) return false;
  const words = (t.match(WORD_RE) || []).length;
  const questions = (t.match(/\?/g) || []).length;
  if (NUMBERED_RE.test(t) || BULLETS_RE.test(t)) return words >= 12;
  if (questions >= 2 && words >= 16) return true;
  return words >= 45;
}

export const ASK_DETAILS_SYSTEM =
  'You are a friendly iGaming support agent who does not have the information to answer the customer yet. ' +
  'First decide: is a concrete detail actually MISSING from what the customer wrote (for example they said ' +
  '"the bonus" without saying which one, "a game" without naming it, or "an error" without saying what it shows)? ' +
  'If the customer already named the thing they are asking about (a named promotion, amount, game, payment ' +
  'method, account type, country…), nothing is missing: you simply do not have the information — set ' +
  'detailMissing=false. NEVER ask the customer to repeat or "specify" something they already stated. ' +
  'Only when something is truly missing, set detailMissing=true and write ONE short, warm question asking for ' +
  'that single detail. Do not over-apologize and do not say you will transfer them. Write the question in English.';

export const ASK_DETAILS_SCHEMA = {
  type: 'object',
  properties: {
    detailMissing: { type: 'boolean' },
    question: { type: 'string' },
  },
  required: ['detailMissing', 'question'],
};
